import Capacitor
import UIKit

/// 保存 / 导出文件（与 Android 的 FileSaver 同名同语义）。
/// save({ name, mime, data })：先写临时目录，再弹系统分享面板（AirDrop、文件、其它 App）。
/// 分享完成 resolve { shared: true }；用户取消 reject CANCELLED。
@objc(FileSaverPlugin)
final class FileSaverPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "FileSaverPlugin"
    let jsName = "FileSaver"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "save", returnType: CAPPluginReturnPromise),
    ]

    private var saving = false

    @objc func save(_ call: CAPPluginCall) {
        guard !self.saving else {
            call.reject("another save is in progress", "FAILED")
            return
        }
        guard let name = call.getString("name"), !name.isEmpty,
              let mime = call.getString("mime"), !mime.isEmpty,
              let encoded = call.getString("data"), let data = Data(base64Encoded: encoded) else {
            call.reject("name, mime and base64 data are required", "INVALID_ARGUMENT")
            return
        }
        let safeName = URL(fileURLWithPath: name).lastPathComponent
        guard !safeName.isEmpty, safeName != "/", safeName != "." else {
            call.reject("name is invalid", "INVALID_ARGUMENT")
            return
        }
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("appshell-files/\(UUID().uuidString)", isDirectory: true)
        let file = directory.appendingPathComponent(safeName)
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try data.write(to: file, options: .atomic)
        } catch {
            call.reject("file could not be written", "FAILED")
            return
        }
        DispatchQueue.main.async {
            guard let presenter = self.bridge?.viewController else {
                try? FileManager.default.removeItem(at: directory)
                call.reject("bridge view controller unavailable", "FAILED")
                return
            }
            self.saving = true
            let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = presenter.view
            sheet.popoverPresentationController?.sourceRect = CGRect(
                x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 1, height: 1
            )
            sheet.completionWithItemsHandler = { [weak self] _, completed, _, error in
                DispatchQueue.main.async {
                    self?.saving = false
                    try? FileManager.default.removeItem(at: directory)
                    if error != nil {
                        call.reject("file could not be shared", "FAILED")
                    } else if completed {
                        call.resolve(["shared": true])
                    } else {
                        call.reject("save cancelled", "CANCELLED")
                    }
                }
            }
            presenter.present(sheet, animated: true)
        }
    }
}
