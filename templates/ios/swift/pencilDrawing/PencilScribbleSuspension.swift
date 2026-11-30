import UIKit

/// Keep the exact UIKit interaction and its owner; never replace WebKit delegates.
final class PencilScribbleSuspension {
    private struct Binding {
        weak var view: UIView?
        let interaction: UIInteraction
    }
    private var bindings: [Binding] = []

    func suspend(in root: UIView) {
        var views = [root]
        while let view = views.popLast() {
            for interaction in view.interactions where interaction is __UIIndirectScribbleInteraction {
                bindings.append(Binding(view: view, interaction: interaction))
                view.removeInteraction(interaction)
            }
            views.append(contentsOf: view.subviews)
        }
    }
    func restore(in root: UIView) {
        let previous = bindings
        bindings.removeAll()
        for binding in previous {
            guard let view = binding.view, view === root || view.isDescendant(of: root),
                  binding.interaction.view == nil else { continue }
            view.addInteraction(binding.interaction)
        }
    }
}
