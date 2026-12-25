import SwiftUI
import UIKit

/// The chat list over Biny's conversation comes in from the left, the side
/// its button is on, and leaves back to it (Discord: 顺子). A stack push
/// always comes from the right, so for that one page the navigation
/// controller is handed a slide of ours: in from the leading edge, the
/// conversation easing a third of the way right under a dim, and out the
/// same way. A swipe in from the right edge takes the list away again,
/// following the finger; the stack's own swipes back (from the left, and
/// iOS 26's anywhere-on-the-page one) stand down while the list is on top,
/// as they would pull it the wrong way.
///
/// SwiftUI owns the navigation controller's delegate and has to stay it.
/// With another object there before the first page has been shown, however
/// faithfully it hands everything on, SwiftUI asks UIKit for every push and
/// pop of its own without animation for as long as the stack lives: a chat
/// tapped in the list was simply there, and so was the list (PM-426). Its
/// own delegate is taught the list's transition instead (`Taught`), and
/// does everything else as before.
///
/// It says so only while the list may be next to move. UIKit turns its own
/// swipes back off for as long as the delegate has transitions to give,
/// whatever it gives: a chat opened from a list that is home, and every page
/// with the system's bar (Recently Deleted, Archived), could not be swiped
/// away (PM-427).
struct LeadingPush: UIViewRepresentable {
    /// The page at the stack's first level comes from the leading edge;
    /// read at the push, as the path has it then.
    var firstIsLeading: () -> Bool

    func makeUIView(context: Context) -> Probe { Probe() }

    func updateUIView(_ view: Probe, context: Context) {
        view.firstIsLeading = firstIsLeading
        view.install()
    }

    final class Probe: UIView {
        var firstIsLeading: () -> Bool = { false }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            install()
        }

        func install() {
            guard window != nil else { return }
            var next: UIResponder? = self
            while let r = next, !(r is UINavigationController) { next = r.next }
            guard let nav = next as? UINavigationController else { return }
            let front = Front.install(on: nav)
            front.firstIsLeading = firstIsLeading
            // A page on its way is seen to when it is there (didShow).
            if nav.transitionCoordinator == nil { front.settle(nav) }
        }
    }

    /// Is the page on top the one that came in from the leading edge?
    @MainActor static func leadingOnTop(_ nav: UINavigationController) -> Bool {
        guard let front = Front.of(nav), let page = front.leadingPage else { return false }
        return nav.topViewController === page
    }

    @MainActor final class Front: NSObject, UIGestureRecognizerDelegate {
        private static var key: UInt8 = 0
        weak var nav: UINavigationController?
        var firstIsLeading: () -> Bool = { false }
        /// The list, while it is on the stack.
        weak var leadingPage: UIViewController?
        private var edge: UIScreenEdgePanGestureRecognizer?
        private var interaction: UIPercentDrivenInteractiveTransition?

        static func of(_ nav: UINavigationController) -> Front? {
            objc_getAssociatedObject(nav, &key) as? Front
        }

        static func install(on nav: UINavigationController) -> Front {
            let front: Front
            if let had = of(nav) {
                front = had
            } else {
                front = Front()
                front.nav = nav
                objc_setAssociatedObject(nav, &key, front, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
                let edge = UIScreenEdgePanGestureRecognizer(target: front, action: #selector(swipe(_:)))
                edge.edges = .right
                edge.delegate = front
                nav.view.addGestureRecognizer(edge)
                front.edge = edge
            }
            Taught.teach(nav)
            return front
        }

        // MARK: What SwiftUI's delegate asks

        func willShow(_ nav: UINavigationController) { note(nav) }

        func didShow(_ nav: UINavigationController) {
            note(nav)
            // Forgotten once it has gone, not as it starts to: asked for the
            // way out, the stack has already let go of the page.
            if let page = leadingPage, !nav.viewControllers.contains(where: { $0 === page }) { leadingPage = nil }
            standDown(nav)
            settle(nav)
        }

        /// The list can come in over the root and leave from the top; with
        /// any other page on top the stack's swipes back are UIKit's.
        func settle(_ nav: UINavigationController) {
            let top = nav.topViewController
            Taught.offerSlides(nav.viewControllers.count < 2 || (top != nil && top === leadingPage), on: nav)
        }

        /// The list's own slide, or nil: SwiftUI's answer then.
        func slide(_ nav: UINavigationController, _ op: UINavigationController.Operation,
                   from: UIViewController, to: UIViewController) -> Slide? {
            note(nav)
            if op == .push, to === leadingPage, nav.viewControllers.count == 2 { return Slide(presenting: true) }
            if op == .pop, from === leadingPage, nav.viewControllers.count == 1 { return Slide(presenting: false) }
            return nil
        }

        /// The finger's hold on the slide, while it swipes the list away.
        var hold: UIViewControllerInteractiveTransitioning? { interaction }

        /// Which page is the list: the first over the root while the path
        /// says so.
        private func note(_ nav: UINavigationController) {
            let vcs = nav.viewControllers
            if vcs.count >= 2, firstIsLeading() { leadingPage = vcs[1] }
        }

        /// The stack's swipes back pull from the left; on the list they'd
        /// drag it the wrong way, so they wait until it is gone.
        private func standDown(_ nav: UINavigationController) {
            let on = nav.topViewController !== leadingPage || leadingPage == nil
            nav.interactivePopGestureRecognizer?.isEnabled = on
            if #available(iOS 26.0, *) { nav.interactiveContentPopGestureRecognizer?.isEnabled = on }
        }

        // MARK: The swipe from the right edge

        func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
            guard let nav, let page = leadingPage else { return false }
            return nav.topViewController === page && nav.transitionCoordinator == nil
        }

        @objc private func swipe(_ g: UIScreenEdgePanGestureRecognizer) {
            guard let view = g.view, let nav else { return }
            let width = max(view.bounds.width, 1)
            let progress = min(max(-g.translation(in: view).x / width, 0), 1)
            switch g.state {
            case .began:
                interaction = UIPercentDrivenInteractiveTransition()
                nav.popViewController(animated: true)
            case .changed:
                interaction?.update(progress)
            case .ended, .cancelled:
                let v = -g.velocity(in: view).x
                if g.state == .ended, v > 500 || (progress > 0.5 && v > -300) {
                    interaction?.finish()
                } else {
                    interaction?.cancel()
                }
                interaction = nil
            default:
                break
            }
        }
    }

    /// SwiftUI's delegate with four of its methods overridden: a subclass of
    /// its class made while running, as key-value observing makes one, which
    /// the object is then moved to. It stays the same object, which is what
    /// SwiftUI looks for. Where that can't be done the list comes in from
    /// the right, as any page does.
    @MainActor private enum Taught {
        private static let prefix = "BinyLeadingPush_"
        /// On a taught delegate while it has the list's slide to give.
        nonisolated(unsafe) private static var offers: UInt8 = 0
        private typealias Responds = @convention(c) (AnyObject, Selector, Selector) -> Bool
        private typealias Show = @convention(c) (AnyObject, Selector, UINavigationController, UIViewController, Bool) -> Void
        private typealias Animator = @convention(c) (AnyObject, Selector, UINavigationController, Int, UIViewController, UIViewController) -> AnyObject?
        private typealias Interactor = @convention(c) (AnyObject, Selector, UINavigationController, AnyObject) -> AnyObject?

        static func teach(_ nav: UINavigationController) {
            guard let delegate = nav.delegate, let own = object_getClass(delegate) else { return }
            let name = NSStringFromClass(own)
            guard !name.hasPrefix(prefix), let taught = objc_lookUpClass(prefix + name) ?? make(prefix + name, over: own) else { return }
            object_setClass(delegate, taught)
            setAgain(delegate, on: nav)
        }

        /// Whether the delegate says it has transitions to give.
        static func offerSlides(_ on: Bool, on nav: UINavigationController) {
            guard let delegate = nav.delegate, let own = object_getClass(delegate), NSStringFromClass(own).hasPrefix(prefix),
                  (objc_getAssociatedObject(delegate, &offers) != nil) != on else { return }
            objc_setAssociatedObject(delegate, &offers, on ? NSNumber(value: true) : nil, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
            setAgain(delegate, on: nav)
        }

        /// UIKit asks once, when it is set, which methods a delegate has.
        private static func setAgain(_ delegate: UINavigationControllerDelegate, on nav: UINavigationController) {
            nav.delegate = nil
            nav.delegate = delegate
        }

        private static func make(_ name: String, over own: AnyClass) -> AnyClass? {
            guard let made = objc_allocateClassPair(own, name, 0) else { return nil }
            func add(_ sel: Selector, _ block: (IMP?) -> Any) {
                guard let types = protocol_getMethodDescription(UINavigationControllerDelegate.self, sel, false, true).types else { return }
                let had = class_getInstanceMethod(own, sel).map(method_getImplementation)
                class_addMethod(made, sel, imp_implementationWithBlock(block(had)), types)
            }
            let will = #selector(UINavigationControllerDelegate.navigationController(_:willShow:animated:))
            add(will) { had in
                { me, nav, page, animated in
                    Front.of(nav)?.willShow(nav)
                    if let had { unsafeBitCast(had, to: Show.self)(me, will, nav, page, animated) }
                } as @convention(block) @MainActor (AnyObject, UINavigationController, UIViewController, Bool) -> Void
            }
            let did = #selector(UINavigationControllerDelegate.navigationController(_:didShow:animated:))
            add(did) { had in
                { me, nav, page, animated in
                    if let had { unsafeBitCast(had, to: Show.self)(me, did, nav, page, animated) }
                    Front.of(nav)?.didShow(nav)
                } as @convention(block) @MainActor (AnyObject, UINavigationController, UIViewController, Bool) -> Void
            }
            let animator = #selector(UINavigationControllerDelegate.navigationController(_:animationControllerFor:from:to:))
            add(animator) { had in
                { me, nav, op, from, to in
                    if let op = UINavigationController.Operation(rawValue: op), let slide = Front.of(nav)?.slide(nav, op, from: from, to: to) { return slide }
                    return had.flatMap { unsafeBitCast($0, to: Animator.self)(me, animator, nav, op, from, to) }
                } as @convention(block) @MainActor (AnyObject, UINavigationController, Int, UIViewController, UIViewController) -> AnyObject?
            }
            let interactor = #selector(UINavigationControllerDelegate.navigationController(_:interactionControllerFor:))
            add(interactor) { had in
                { me, nav, by in
                    if by is Slide { return Front.of(nav)?.hold }
                    return had.flatMap { unsafeBitCast($0, to: Interactor.self)(me, interactor, nav, by) }
                } as @convention(block) @MainActor (AnyObject, UINavigationController, AnyObject) -> AnyObject?
            }
            // The two above are there only while the list may move; else
            // what SwiftUI's own class says.
            let responds = #selector(NSObjectProtocol.responds(to:))
            guard let asked = class_getInstanceMethod(own, responds) else { return nil }
            let had = method_getImplementation(asked)
            let already = [animator, interactor].filter { class_getInstanceMethod(own, $0) != nil }
            let answer: @convention(block) (AnyObject, Selector) -> Bool = { me, sel in
                if sel == animator || sel == interactor {
                    return already.contains(sel) || objc_getAssociatedObject(me, &offers) != nil
                }
                return unsafeBitCast(had, to: Responds.self)(me, responds, sel)
            }
            class_addMethod(made, responds, imp_implementationWithBlock(answer), method_getTypeEncoding(asked))
            objc_registerClassPair(made)
            return made
        }
    }

    /// In from the left over the page under it, or back out to the left.
    @MainActor final class Slide: NSObject, UIViewControllerAnimatedTransitioning {
        let presenting: Bool
        private var running: UIViewImplicitlyAnimating?

        init(presenting: Bool) { self.presenting = presenting }

        func transitionDuration(using ctx: UIViewControllerContextTransitioning?) -> TimeInterval { 0.4 }

        func animateTransition(using ctx: UIViewControllerContextTransitioning) {
            interruptibleAnimator(using: ctx).startAnimation()
        }

        func interruptibleAnimator(using ctx: UIViewControllerContextTransitioning) -> UIViewImplicitlyAnimating {
            if let running { return running }
            let box = ctx.containerView
            guard let from = ctx.view(forKey: .from), let to = ctx.view(forKey: .to),
                  let toVC = ctx.viewController(forKey: .to) else {
                let none = UIViewPropertyAnimator(duration: 0, curve: .linear)
                none.addCompletion { _ in ctx.completeTransition(!ctx.transitionWasCancelled) }
                running = none
                return none
            }
            let width = box.bounds.width
            let presenting = self.presenting
            let list = presenting ? to : from
            let under = presenting ? from : to
            to.frame = ctx.finalFrame(for: toVC)
            if presenting { box.addSubview(to) } else { box.insertSubview(to, belowSubview: from) }
            let dim = UIView(frame: under.bounds)
            dim.backgroundColor = .black
            dim.isUserInteractionEnabled = false
            under.addSubview(dim)
            // A soft shadow off the list's edge, as a push casts one.
            list.layer.shadowColor = UIColor.black.cgColor
            list.layer.shadowOpacity = 0.12
            list.layer.shadowRadius = 10
            list.layer.shadowOffset = .zero

            let shown = { (on: Bool) in
                list.transform = on ? .identity : CGAffineTransform(translationX: -width, y: 0)
                under.transform = on ? CGAffineTransform(translationX: width * 0.3, y: 0) : .identity
                dim.alpha = on ? 0.1 : 0
            }
            shown(!presenting)
            let animator = UIViewPropertyAnimator(duration: transitionDuration(using: ctx), dampingRatio: 1) { shown(presenting) }
            animator.addCompletion { _ in
                list.transform = .identity
                under.transform = .identity
                list.layer.shadowOpacity = 0
                dim.removeFromSuperview()
                let done = !ctx.transitionWasCancelled
                if !done, presenting { to.removeFromSuperview() }
                ctx.completeTransition(done)
            }
            running = animator
            return animator
        }

        func animationEnded(_ transitionCompleted: Bool) { running = nil }
    }
}
