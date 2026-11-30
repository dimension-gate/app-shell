import Foundation

/// Whether the shared drawing component currently owns Pencil input in this WebView.
struct PencilDrawingPolicy {
    private(set) var suspendsScribble = false
    mutating func update(_ message: [String: Any]) {
        suspendsScribble = false
        guard let width = message["width"] as? Double, let height = message["height"] as? Double,
              width.isFinite, height.isFinite, width > 0, height > 0,
              let editing = message["editing"] as? Bool, !editing,
              let regions = message["regions"] as? [[String: Double]], regions.count <= 100 else { return }
        suspendsScribble = regions.contains { region in
            guard let x = region["x"], let y = region["y"], let w = region["width"], let h = region["height"],
                  [x, y, w, h].allSatisfy({ $0.isFinite }), w > 0, h > 0 else { return false }
            return x < width && y < height && x + w > 0 && y + h > 0
        }
    }
}
