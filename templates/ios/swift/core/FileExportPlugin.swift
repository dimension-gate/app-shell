import Capacitor
import Foundation
import UIKit

/// 把网页里的文件（Blob）存到「文件」App：网页分块写入（base64 编码后每块不超过 `chunkLimit` 字节，网页应留足余量），写满后弹系统的导出面板。
/// WKWebView 里的 <a download> 不会落盘，iOS 上下载类操作统一走这里。
/// 一次只有一个导出；暂存在临时目录，存完、取消、丢弃或下次启动都会清掉。
///
/// begin({ filename, size }) → { id }；append({ id, data })；save({ id }) → { status: "saved" | "cancelled" }；discard({ id })
/// 失败码：超过 `chunkLimit` 的块是 FILE_EXPORT_CHUNK_TOO_LARGE（网页该把块切小，不是重试），其余一律 FILE_EXPORT_FAILED。
@objc(FileExportPlugin)
final class FileExportPlugin: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate {
    let identifier = "FileExportPlugin"
    let jsName = "FileExport"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "begin", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "append", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "save", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "discard", returnType: CAPPluginReturnPromise),
    ]
    /// 单块 base64 的上限（字节）。与 iOS 2.0.0 及更早壳的 FileDownloads 相同，网页同一套分块两边都能用。
    static let chunkLimit = 262_144
    private static let directoryName = "AppShell-Exports"

    private struct Export {
        let id: String
        let directory: URL
        let file: URL
        let handle: FileHandle
        let size: Int
        var written = 0
        var touched = Date()
    }

    private enum Failure: Error { case busy, invalid, unavailable, incomplete, chunkTooLarge }
    private var export: Export?
    private var pending: CAPPluginCall?

    override func load() {
        try? FileManager.default.removeItem(at: Self.root)
    }

    private static var root: URL {
        FileManager.default.temporaryDirectory.appendingPathComponent(Self.directoryName, isDirectory: true)
    }

    @objc func begin(_ call: CAPPluginCall) {
        self.perform(call) {
            // 页面在暂存途中关掉会留下占用；超过 60 秒没动静就回收，但不动已经弹出的面板。
            if let export = self.export, self.pending == nil, Date().timeIntervalSince(export.touched) > 60 { self.cleanUp() }
            guard self.export == nil else { throw Failure.busy }
            guard let filename = call.getString("filename"), let size = call.getInt("size"), size >= 0 else { throw Failure.invalid }
            let id = UUID().uuidString
            let directory = Self.root.appendingPathComponent(id, isDirectory: true)
            do {
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                let file = directory.appendingPathComponent(Self.safeFilename(filename))
                guard FileManager.default.createFile(atPath: file.path, contents: nil) else { throw Failure.unavailable }
                self.export = try Export(id: id, directory: directory, file: file, handle: FileHandle(forWritingTo: file), size: size)
                call.resolve(["id": id])
            } catch {
                try? FileManager.default.removeItem(at: directory)
                throw error
            }
        }
    }

    @objc func append(_ call: CAPPluginCall) {
        self.perform(call) {
            guard let encoded = call.getString("data") else { throw Failure.invalid }
            // 先查大小再解码：超限的块不进内存解码，也和「参数不对」分开报，网页据此知道要把块切小
            guard encoded.utf8.count <= Self.chunkLimit else { throw Failure.chunkTooLarge }
            guard var export = self.export, call.getString("id") == export.id, self.pending == nil,
                  let data = Data(base64Encoded: encoded), data.count <= export.size - export.written
            else { throw Failure.invalid }
            try export.handle.write(contentsOf: data)
            export.written += data.count
            export.touched = Date()
            self.export = export
            call.resolve()
        }
    }

    @objc func save(_ call: CAPPluginCall) {
        self.perform(call) {
            guard let export = self.export, call.getString("id") == export.id, self.pending == nil else { throw Failure.invalid }
            guard export.written == export.size else { throw Failure.incomplete }
            guard let controller = self.bridge?.viewController, controller.viewIfLoaded?.window != nil,
                  controller.presentedViewController == nil else { throw Failure.unavailable }
            try export.handle.synchronize()
            try export.handle.close()
            let picker = UIDocumentPickerViewController(forExporting: [export.file], asCopy: true)
            picker.delegate = self
            picker.shouldShowFileExtensions = true
            self.pending = call
            controller.present(picker, animated: true)
            picker.presentationController?.delegate = self
        }
    }

    @objc func discard(_ call: CAPPluginCall) {
        self.perform(call) {
            if call.getString("id") == self.export?.id {
                guard self.pending == nil else { throw Failure.busy }
                self.cleanUp()
            }
            call.resolve()
        }
    }

    func documentPicker(_: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        self.complete(status: urls.isEmpty ? "cancelled" : "saved")
    }

    func documentPickerWasCancelled(_: UIDocumentPickerViewController) {
        self.complete(status: "cancelled")
    }

    func presentationControllerDidDismiss(_: UIPresentationController) {
        self.complete(status: "cancelled")
    }

    private func complete(status: String) {
        let call = self.pending
        self.pending = nil
        self.cleanUp()
        call?.resolve(["status": status])
    }

    private func cleanUp() {
        guard let export = self.export else { return }
        try? export.handle.close()
        try? FileManager.default.removeItem(at: export.directory)
        self.export = nil
    }

    private func perform(_ call: CAPPluginCall, operation: @escaping () throws -> Void) {
        DispatchQueue.main.async {
            do { try operation() }
            catch Failure.chunkTooLarge {
                call.reject("Chunk exceeds \(Self.chunkLimit) base64 bytes; split it smaller", "FILE_EXPORT_CHUNK_TOO_LARGE")
            }
            catch { call.reject("Unable to export this file", "FILE_EXPORT_FAILED") }
        }
    }

    /// 只取文件名的最后一段，去掉控制字符与冒号，保留扩展名，总长不超过 240 字节；取不到名字用「<App 名>-download」。
    static func safeFilename(_ value: String) -> String {
        let leaf = (value.replacingOccurrences(of: "\\", with: "/") as NSString).lastPathComponent
        let cleaned = leaf.components(separatedBy: .controlCharacters).joined().replacingOccurrences(of: ":", with: "-")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleaned.isEmpty, cleaned != ".", cleaned != ".." else { return "\(AppShellConfig.appName)-download" }
        let suffix = (cleaned as NSString).pathExtension
        let ext = suffix.utf8.count <= 20 && !suffix.isEmpty ? ".\(suffix)" : ""
        var stem = ext.isEmpty ? cleaned : String(cleaned.dropLast(ext.count))
        while (stem + ext).utf8.count > 240 {
            stem.removeLast()
        }
        return stem + ext
    }
}
