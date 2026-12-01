import AVFoundation
import Capacitor
import UIKit

/// 条码扫描（与 Android 的 BarcodeScanner 同名同语义，仅 Android / iOS）。
/// scan({ torch? }) -> { text, format }；用户取消 reject CANCELLED（PERMISSION_DENIED 表示没有相机权限）。
@objc(BarcodeScannerPlugin)
final class BarcodeScannerPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "BarcodeScannerPlugin"
    let jsName = "BarcodeScanner"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "scan", returnType: CAPPluginReturnPromise),
    ]

    private var active = false

    @objc func scan(_ call: CAPPluginCall) {
        let torch = call.getBool("torch") ?? false
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            self.present(call, torch: torch)
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { granted in
                DispatchQueue.main.async {
                    if granted {
                        self.present(call, torch: torch)
                    } else {
                        call.reject("camera permission denied", "PERMISSION_DENIED")
                    }
                }
            }
        default:
            call.reject("camera permission denied", "PERMISSION_DENIED")
        }
    }

    private func present(_ call: CAPPluginCall, torch: Bool) {
        DispatchQueue.main.async {
            guard !self.active else {
                call.reject("a scan is already in progress", "FAILED")
                return
            }
            guard let presenter = self.bridge?.viewController else {
                call.reject("bridge view controller unavailable", "FAILED")
                return
            }
            self.active = true
            let scanner = BarcodeScannerViewController(torch: torch)
            scanner.modalPresentationStyle = .fullScreen
            scanner.completion = { [weak self] result in
                DispatchQueue.main.async {
                    self?.active = false
                    presenter.dismiss(animated: true)
                    switch result {
                    case .success(let payload):
                        call.resolve(payload)
                    case .cancelled:
                        call.reject("scan cancelled", "CANCELLED")
                    case .failure(let message):
                        call.reject(message, "FAILED")
                    }
                }
            }
            presenter.present(scanner, animated: true)
        }
    }
}

/// 全屏取景：AVCaptureMetadataOutput 识别到第一个码就结束；左上角按钮取消。
final class BarcodeScannerViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    enum ScanResult {
        case success([String: Any])
        case cancelled
        case failure(String)
    }

    var completion: ((ScanResult) -> Void)?

    private let session = AVCaptureSession()
    private let sessionQueue = DispatchQueue(label: "appshell.barcodeScanner")
    private let torch: Bool
    private var preview: AVCaptureVideoPreviewLayer?
    private var finished = false

    private static let supportedTypes: Set<AVMetadataObject.ObjectType> = [
        .qr, .ean13, .ean8, .code128, .code39, .code93, .pdf417, .aztec, .dataMatrix, .upce,
    ]

    init(torch: Bool) {
        self.torch = torch
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder _: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        self.view.backgroundColor = .black

        guard let device = AVCaptureDevice.default(for: .video),
              let input = try? AVCaptureDeviceInput(device: device),
              self.session.canAddInput(input) else {
            self.finish(.failure("camera is unavailable"))
            return
        }
        self.session.addInput(input)

        let output = AVCaptureMetadataOutput()
        guard self.session.canAddOutput(output) else {
            self.finish(.failure("camera output is unavailable"))
            return
        }
        self.session.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        let types = output.availableMetadataObjectTypes.filter { Self.supportedTypes.contains($0) }
        output.metadataObjectTypes = types.isEmpty ? output.availableMetadataObjectTypes : types

        if self.torch, device.hasTorch {
            try? device.lockForConfiguration()
            device.torchMode = .on
            device.unlockForConfiguration()
        }

        let preview = AVCaptureVideoPreviewLayer(session: self.session)
        preview.videoGravity = .resizeAspectFill
        preview.frame = self.view.bounds
        self.view.layer.addSublayer(preview)
        self.preview = preview

        let cancel = UIButton(type: .system)
        cancel.setTitle("Cancel", for: .normal)
        cancel.tintColor = .white
        cancel.titleLabel?.font = .systemFont(ofSize: 17, weight: .semibold)
        cancel.translatesAutoresizingMaskIntoConstraints = false
        cancel.addTarget(self, action: #selector(self.cancelTapped), for: .touchUpInside)
        self.view.addSubview(cancel)
        NSLayoutConstraint.activate([
            cancel.leadingAnchor.constraint(equalTo: self.view.safeAreaLayoutGuide.leadingAnchor, constant: 16),
            cancel.topAnchor.constraint(equalTo: self.view.safeAreaLayoutGuide.topAnchor, constant: 12),
        ])
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        // AVCaptureVideoPreviewLayer 不接受 UIView.AutoresizingMask；布局变化时手动同步 bounds。
        self.preview?.frame = self.view.bounds
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        let session = self.session
        self.sessionQueue.async {
            if !session.isRunning { session.startRunning() }
        }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        let session = self.session
        self.sessionQueue.async {
            if session.isRunning { session.stopRunning() }
        }
    }

    @objc private func cancelTapped() {
        self.finish(.cancelled)
    }

    private func finish(_ result: ScanResult) {
        guard !self.finished else { return }
        self.finished = true
        self.completion?(result)
    }

    func metadataOutput(_: AVCaptureMetadataOutput, didOutput metadataObjects: [AVMetadataObject],
                        from _: AVCaptureConnection)
    {
        guard let object = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
              let text = object.stringValue else { return }
        self.finish(.success(["text": text, "format": Self.formatName(object.type)]))
    }

    private static func formatName(_ type: AVMetadataObject.ObjectType) -> String {
        switch type {
        case .qr: return "QR_CODE"
        case .ean13: return "EAN_13"
        case .ean8: return "EAN_8"
        case .code128: return "CODE_128"
        case .code39: return "CODE_39"
        case .code93: return "CODE_93"
        case .pdf417: return "PDF_417"
        case .aztec: return "AZTEC"
        case .dataMatrix: return "DATA_MATRIX"
        case .upce: return "UPC_E"
        default: return type.rawValue
        }
    }
}
