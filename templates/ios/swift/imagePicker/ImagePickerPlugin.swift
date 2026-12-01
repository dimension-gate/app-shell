import AVFoundation
import Capacitor
import PhotosUI
import UIKit
import UniformTypeIdentifiers

/// 图片 / 视频选择（与 Android 的 ImagePicker 同名同语义）。
/// pick({ source?, limit?, mediaType? }) -> { files: [{ name, mime, size, data }] }；
/// 相册用 PHPicker（不需要相册权限），相机用 UIImagePickerController（需要 permissions 里的 camera）。
/// 用户取消返回 { files: [] }。
@objc(ImagePickerPlugin)
final class ImagePickerPlugin: CAPPlugin, CAPBridgedPlugin,
    PHPickerViewControllerDelegate, UIImagePickerControllerDelegate, UINavigationControllerDelegate
{
    let identifier = "ImagePickerPlugin"
    let jsName = "ImagePicker"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "pick", returnType: CAPPluginReturnPromise),
    ]

    private var pending: CAPPluginCall?

    @objc func pick(_ call: CAPPluginCall) {
        guard self.pending == nil else {
            call.reject("a picker is already open", "FAILED")
            return
        }
        let source = call.getString("source") ?? "library"
        guard ["library", "camera"].contains(source) else {
            call.reject("source must be library or camera", "INVALID_ARGUMENT")
            return
        }
        let limit = call.getInt("limit") ?? 1
        guard (1...9).contains(limit) else {
            call.reject("limit must be between 1 and 9", "INVALID_ARGUMENT")
            return
        }
        let mediaType = call.getString("mediaType") ?? "image"
        guard ["image", "video", "any"].contains(mediaType) else {
            call.reject("mediaType must be image, video or any", "INVALID_ARGUMENT")
            return
        }
        if source == "camera" {
            guard limit == 1 else {
                call.reject("camera only supports limit 1", "INVALID_ARGUMENT")
                return
            }
            self.pending = call
            self.requestCamera(call, mediaType: mediaType)
        } else {
            self.pending = call
            DispatchQueue.main.async { self.presentLibrary(call, limit: limit, mediaType: mediaType) }
        }
    }

    private func finish(_ call: CAPPluginCall, _ files: [[String: Any]]) {
        if self.pending === call { self.pending = nil }
        call.resolve(["files": files])
    }

    private func fail(_ call: CAPPluginCall, _ message: String, _ code: String) {
        if self.pending === call { self.pending = nil }
        call.reject(message, code)
    }

    // MARK: - Camera

    private func requestCamera(_ call: CAPPluginCall, mediaType: String) {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            DispatchQueue.main.async { self.presentCamera(call, mediaType: mediaType) }
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { granted in
                DispatchQueue.main.async {
                    if granted {
                        self.presentCamera(call, mediaType: mediaType)
                    } else {
                        self.fail(call, "camera permission denied", "PERMISSION_DENIED")
                    }
                }
            }
        default:
            self.fail(call, "camera permission denied", "PERMISSION_DENIED")
        }
    }

    private func presentCamera(_ call: CAPPluginCall, mediaType: String) {
        guard UIImagePickerController.isSourceTypeAvailable(.camera) else {
            self.fail(call, "camera is unavailable", "UNSUPPORTED")
            return
        }
        guard let presenter = self.bridge?.viewController else {
            self.fail(call, "bridge view controller unavailable", "FAILED")
            return
        }
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        switch mediaType {
        case "image":
            picker.mediaTypes = [UTType.image.identifier]
        case "video":
            picker.mediaTypes = [UTType.movie.identifier]
        default:
            picker.mediaTypes = [UTType.image.identifier, UTType.movie.identifier]
        }
        picker.delegate = self
        presenter.present(picker, animated: true)
    }

    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
        let call = self.pending
        picker.dismiss(animated: true)
        if let call { self.finish(call, []) }
    }

    func imagePickerController(_ picker: UIImagePickerController,
                               didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any])
    {
        let call = self.pending
        picker.dismiss(animated: true)
        guard let call else { return }
        var files: [[String: Any]] = []
        if let image = info[.originalImage] as? UIImage, let data = image.jpegData(compressionQuality: 0.9) {
            files.append([
                "name": "camera-\(Int(Date().timeIntervalSince1970)).jpg",
                "mime": "image/jpeg",
                "size": data.count,
                "data": data.base64EncodedString(),
            ])
        } else if let url = info[.mediaURL] as? URL, let data = try? Data(contentsOf: url) {
            let mime = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
            files.append([
                "name": url.lastPathComponent,
                "mime": mime,
                "size": data.count,
                "data": data.base64EncodedString(),
            ])
        }
        self.finish(call, files)
    }

    // MARK: - Photo library

    private func presentLibrary(_ call: CAPPluginCall, limit: Int, mediaType: String) {
        guard let presenter = self.bridge?.viewController else {
            self.fail(call, "bridge view controller unavailable", "FAILED")
            return
        }
        var configuration = PHPickerConfiguration()
        configuration.selectionLimit = limit
        switch mediaType {
        case "image":
            configuration.filter = .images
        case "video":
            configuration.filter = .videos
        default:
            configuration.filter = .any(of: [.images, .videos])
        }
        let picker = PHPickerViewController(configuration: configuration)
        picker.delegate = self
        presenter.present(picker, animated: true)
    }

    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        guard let call = self.pending else { return }
        guard !results.isEmpty else {
            self.finish(call, [])
            return
        }
        var files = [[String: Any]?](repeating: nil, count: results.count)
        let lock = NSLock()
        let group = DispatchGroup()
        for (index, result) in results.enumerated() {
            group.enter()
            self.load(result.itemProvider) { file in
                lock.lock()
                files[index] = file
                lock.unlock()
                group.leave()
            }
        }
        group.notify(queue: .main) {
            self.finish(call, files.compactMap { $0 })
        }
    }

    private func load(_ provider: NSItemProvider, _ done: @escaping ([String: Any]?) -> Void) {
        let types = provider.registeredTypeIdentifiers
        if let identifier = types.first(where: { UTType($0)?.conforms(to: .image) == true }) {
            provider.loadDataRepresentation(forTypeIdentifier: identifier) { data, _ in
                guard let data else {
                    done(nil)
                    return
                }
                let type = UTType(identifier)
                let ext = type?.preferredFilenameExtension ?? "png"
                let mime = type?.preferredMIMEType ?? "image/png"
                let base = provider.suggestedName ?? "image-\(UUID().uuidString)"
                done([
                    "name": "\(base).\(ext)",
                    "mime": mime,
                    "size": data.count,
                    "data": data.base64EncodedString(),
                ])
            }
            return
        }
        if let identifier = types.first(where: { UTType($0)?.conforms(to: .movie) == true }) {
            provider.loadFileRepresentation(forTypeIdentifier: identifier) { url, _ in
                guard let url, let data = try? Data(contentsOf: url) else {
                    done(nil)
                    return
                }
                let type = UTType(identifier)
                let mime = type?.preferredMIMEType ?? "video/quicktime"
                done([
                    "name": url.lastPathComponent,
                    "mime": mime,
                    "size": data.count,
                    "data": data.base64EncodedString(),
                ])
            }
            return
        }
        provider.loadFileRepresentation(forTypeIdentifier: UTType.data.identifier) { url, _ in
            guard let url, let data = try? Data(contentsOf: url) else {
                done(nil)
                return
            }
            let mime = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
            done([
                "name": url.lastPathComponent,
                "mime": mime,
                "size": data.count,
                "data": data.base64EncodedString(),
            ])
        }
    }
}
