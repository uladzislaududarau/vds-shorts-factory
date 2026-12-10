import Cocoa
import ObjectiveC
import WebKit

/// Frameless window: the title bar is transparent and its buttons are hidden, so the web interface fills the
/// whole window. The page draws its own minimise / full screen / close buttons and drag area and reaches the
/// window through this message handler. The window stays a real macOS window (shadow, rounded corners,
/// resizing, Mission Control, ⌘M, ⌘W, full screen); its corners are rounded to match the sidebar.
final class WindowControls: NSObject, WKScriptMessageHandler {
    static let messageName = "windowControls"
    /// Tells the page it runs in the frameless desktop window (before any page script runs).
    static let userScript = WKUserScript(
        source: "window.__factoryFrameless=true;document.documentElement.classList.add('frameless');",
        injectionTime: .atDocumentStart, forMainFrameOnly: true)
    private let port: Int
    weak var window: NSWindow?
    weak var web: FramelessWebView?

    init(port: Int) { self.port = port }

    static func frameless(_ window: NSWindow) {
        window.styleMask.insert(.fullSizeContentView)
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.isMovableByWindowBackground = false
        for kind in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
            window.standardWindowButton(kind)?.isHidden = true
        }
        roundCorners(window)
    }

    /// The window corners follow the floating sidebar: its 22px radius + 10px gap to the window edge = 32pt
    /// (theme.css), so both curves run in parallel. macOS 26 rounds this window type at 16pt and has no public
    /// setting, so this uses NSWindow's private corner radius; the window shape, border and shadow follow it.
    /// If a future macOS drops the call, the window simply keeps the system radius. Full screen gets the
    /// system's own radius back and the custom one returns on exit.
    static let cornerRadius: CGFloat = 32

    static func roundCorners(_ window: NSWindow) {
        guard let system = cornerRadius(of: window), setCornerRadius(of: window, to: cornerRadius) else { return }
        let center = NotificationCenter.default
        center.addObserver(forName: NSWindow.willEnterFullScreenNotification, object: window, queue: .main) { [weak window] _ in
            if let window { _ = setCornerRadius(of: window, to: system) }
        }
        center.addObserver(forName: NSWindow.didExitFullScreenNotification, object: window, queue: .main) { [weak window] _ in
            if let window { _ = setCornerRadius(of: window, to: cornerRadius) }
        }
    }

    private static func cornerRadius(of window: NSWindow) -> CGFloat? {
        let selector = NSSelectorFromString("_cornerRadius")
        guard let method = class_getInstanceMethod(NSWindow.self, selector) else { return nil }
        typealias Getter = @convention(c) (AnyObject, Selector) -> CGFloat
        return unsafeBitCast(method_getImplementation(method), to: Getter.self)(window, selector)
    }

    private static func setCornerRadius(of window: NSWindow, to radius: CGFloat) -> Bool {
        let selector = NSSelectorFromString("_setCornerRadius:")
        guard let method = class_getInstanceMethod(NSWindow.self, selector) else { return false }
        typealias Setter = @convention(c) (AnyObject, Selector, CGFloat) -> Void
        unsafeBitCast(method_getImplementation(method), to: Setter.self)(window, selector, radius)
        window.invalidateShadow()
        return true
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame, origin.protocol == "http", origin.host == "127.0.0.1", origin.port == port,
              let body = message.body as? [String: Any], let action = body["action"] as? String,
              let window = window else { return }
        switch action {
        case "minimize": window.miniaturize(nil)
        case "fullscreen": window.toggleFullScreen(nil)
        case "close": window.performClose(nil)
        case "drag":
            // Move the window with the mouse-down that started this request (WebKit forwards it asynchronously).
            if let event = web?.lastMouseDown { window.performDrag(with: event) }
        case "doubleClick":
            // Same as double-clicking a native title bar: honours System Settings → Desktop & Dock.
            let choice = UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") ?? "Maximize"
            if choice == "Minimize" { window.miniaturize(nil) } else if choice != "None" { window.zoom(nil) }
        case "theme":
            let dark = body["dark"] as? Bool ?? true
            window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            let colour = dark ? NSColor(calibratedWhite: 0.055, alpha: 1) : NSColor(calibratedRed: 0.86, green: 0.88, blue: 0.89, alpha: 1)
            window.backgroundColor = colour
            web?.underPageBackgroundColor = colour
        default: break
        }
    }
}

/// Remembers the last mouse-down so a drag requested by the page can start from it.
final class FramelessWebView: WKWebView {
    private(set) var lastMouseDown: NSEvent?
    override func mouseDown(with event: NSEvent) {
        lastMouseDown = event
        super.mouseDown(with: event)
    }
}
