import Cocoa
import CryptoKit
import WebKit

// System WebKit keeps the existing React UI; no bundled Chromium runtime.
@main
final class FactoryApp: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, NSWindowDelegate {
    var window: NSWindow!
    var web: WKWebView!
    var child: Process?
    var log: FileHandle?
    var timer: Timer?
    var quitting = false
    var windowControls: WindowControls?
    var crashed: [Date] = []
    var downloads: [WKDownload] = []
    var splash: NSView?
    var splashLogo: NSImageView?
    var previewVoice: PreviewVoice?
    let env = ProcessInfo.processInfo.environment
    var home: URL { URL(fileURLWithPath: env["SHORTS_HOME"] ?? NSHomeDirectory()+"/Library/Application Support/VDS Shorts Factory") }
    // 8765, or the next free port when another program (a dev server, for example) already listens there: the studio
    // then works alongside it. Projects do not depend on the port.
    lazy var port: Int = {
        if let fixed = self.env["SHORTS_PORT"].flatMap({ Int($0) }) { return fixed }
        return (8765...8784).first(where: FactoryApp.isFree) ?? 8765
    }()
    /// Whether the server could bind 127.0.0.1:port (scripts/macos/server.py binds the same way, with SO_REUSEADDR).
    static func isFree(_ port: Int) -> Bool {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { return false }
        defer { close(fd) }
        var reuse: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = in_port_t(UInt16(port).bigEndian)
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        return withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) == 0 }
        }
    }
    var origin: String { "http://127.0.0.1:\(port)" }
    var stopFlag: URL { home.appendingPathComponent(".run/stop-requested") }
    var smoke: Bool { CommandLine.arguments.contains("--smoke-test") }
    // A new key for every launch (backend/session.py). The server gets it; the window loads a page from the port, and
    // allows the microphone and native preview, only after the server there proves it holds the same key.
    let sessionKey: [UInt8] = (0..<32).map { _ in UInt8.random(in: 0...255) }
    var trusted = false { didSet { previewVoice?.trusted = trusted; guardPort() } }
    var portBlock: WKContentRuleList?
    lazy var checks = URLSession(configuration: .ephemeral)   // no cookies: the proof request carries no session
    enum ServerCheck { case verified, unreachable, foreign }

    @MainActor static func main() {
        let delegate = FactoryApp()
        NSApplication.shared.delegate = delegate
        withExtendedLifetime(delegate) { NSApplication.shared.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        makeMenu()
        let config = WKWebViewConfiguration()
        config.preferences.javaScriptCanOpenWindowsAutomatically = true
        let voice = PreviewVoice(home: home, port: port)
        previewVoice = voice
        config.userContentController.addScriptMessageHandler(voice, contentWorld: .page, name: PreviewVoice.messageName)
        let controls = WindowControls(port: port)
        windowControls = controls
        config.userContentController.add(controls, contentWorld: .page, name: WindowControls.messageName)
        config.userContentController.addUserScript(WindowControls.userScript)
        let frameless = FramelessWebView(frame: .zero, configuration: config)
        controls.web = frameless
        web = frameless
        // While the port is unverified, for example after the server stopped, the open page cannot reach it: another
        // program may be answering there and would get the page's requests and session cookie.
        let rule = #"[{"trigger":{"url-filter":"^http://127\\.0\\.0\\.1:\#(port)/"},"action":{"type":"block"}}]"#
        WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "unverified-port", encodedContentRuleList: rule) { [weak self] list, _ in
            self?.portBlock = list; self?.guardPort()
        }
        purgeCacheAfterUpdate()
        web.underPageBackgroundColor = NSColor(calibratedWhite: 0.055, alpha: 1)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.autoresizingMask = [.width, .height]
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1380, height: 900),
            styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "VDS Shorts Factory"
        WindowControls.frameless(window)
        controls.window = window
        window.minSize = NSSize(width: 900, height: 640)
        let canvas = NSView(frame: NSRect(x: 0, y: 0, width: 1380, height: 900))
        web.frame = canvas.bounds
        canvas.addSubview(web)
        window.contentView = canvas
        showSplash(in: canvas)
        window.delegate = self
        window.isReleasedWhenClosed = false
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        if CommandLine.arguments.contains("--smoke-splash") {
            DispatchQueue.main.asyncAfter(deadline: .now()+0.8) { self.captureSplash(); NSApp.terminate(nil) }
            return
        }
        do { try startServer() } catch { fail(error.localizedDescription) }
    }

    func showSplash(in canvas: NSView) {
        let cover = NSView(frame: canvas.bounds)
        cover.autoresizingMask = [.width, .height]
        cover.wantsLayer = true
        cover.layer?.backgroundColor = NSColor(calibratedWhite: 0.055, alpha: 1).cgColor
        let logo = NSImageView()
        logo.image = NSImage(contentsOf: Bundle.main.resourceURL!.appendingPathComponent("app/frontend/dist/brand/mark-1024.png"))
        logo.imageScaling = .scaleProportionallyUpOrDown
        logo.translatesAutoresizingMaskIntoConstraints = false
        logo.setAccessibilityLabel("VDS Shorts Factory")
        cover.addSubview(logo)
        NSLayoutConstraint.activate([
            logo.centerXAnchor.constraint(equalTo: cover.centerXAnchor),
            logo.centerYAnchor.constraint(equalTo: cover.centerYAnchor),
            logo.widthAnchor.constraint(equalToConstant: 160),
            logo.heightAnchor.constraint(equalToConstant: 160)
        ])
        canvas.addSubview(cover)
        splash = cover; splashLogo = logo
        if !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            logo.wantsLayer = true
            let pulse = CABasicAnimation(keyPath: "opacity")
            pulse.fromValue = 0.45; pulse.toValue = 1
            pulse.duration = 1.15; pulse.autoreverses = true; pulse.repeatCount = .infinity
            pulse.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            logo.layer?.add(pulse, forKey: "startupPulse")
        }
    }

    func dismissSplash() {
        guard let cover = splash else { return }
        splash = nil
        let finish = { cover.removeFromSuperview(); self.splashLogo = nil }
        if NSWorkspace.shared.accessibilityDisplayShouldReduceMotion { finish(); return }
        NSAnimationContext.runAnimationGroup({ context in
            context.duration = 0.2
            cover.animator().alphaValue = 0
        }, completionHandler: finish)
    }

    func captureSplash() {
        guard let cover = splash, let logo = splashLogo else { return }
        let run = home.appendingPathComponent(".run")
        try? FileManager.default.createDirectory(at: run, withIntermediateDirectories: true)
        cover.layoutSubtreeIfNeeded()
        if let bitmap = cover.bitmapImageRepForCachingDisplay(in: cover.bounds) {
            cover.cacheDisplay(in: cover.bounds, to: bitmap)
            if let png = bitmap.representation(using: .png, properties: [:]) { try? png.write(to: run.appendingPathComponent("splash-smoke.png")) }
        }
        let report: [String: Any] = ["imageLoaded": logo.image != nil,
            "centered": abs(logo.frame.midX-cover.bounds.midX) < 1 && abs(logo.frame.midY-cover.bounds.midY) < 1,
            "animated": logo.layer?.animation(forKey: "startupPulse") != nil,
            "reducedMotion": NSWorkspace.shared.accessibilityDisplayShouldReduceMotion]
        if let json = try? JSONSerialization.data(withJSONObject: report, options: .prettyPrinted) { try? json.write(to: run.appendingPathComponent("splash-smoke.json")) }
    }

    func makeMenu() {
        let menu = NSMenu()
        let appItem = NSMenuItem(); menu.addItem(appItem)
        let appMenu = NSMenu(); appItem.submenu = appMenu
        appMenu.addItem(withTitle: "About VDS Shorts Factory", action: #selector(about), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Quit VDS Shorts Factory", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let editItem = NSMenuItem(); menu.addItem(editItem)
        let edit = NSMenu(title: "Edit"); editItem.submenu = edit
        for (title, action, key) in [("Undo", "undo:", "z"), ("Cut", "cut:", "x"), ("Copy", "copy:", "c"), ("Paste", "paste:", "v"), ("Select All", "selectAll:", "a")] {
            edit.addItem(withTitle: title, action: Selector(action), keyEquivalent: key)
        }
        let viewItem = NSMenuItem(); menu.addItem(viewItem)
        let view = NSMenu(title: "View"); viewItem.submenu = view
        view.addItem(withTitle: "Reload", action: #selector(reload), keyEquivalent: "r")
        view.addItem(withTitle: "Start Local Server", action: #selector(restart), keyEquivalent: "")
        view.addItem(withTitle: "Show Application Data", action: #selector(showData), keyEquivalent: "")
        view.addItem(withTitle: "Third-party Licenses", action: #selector(showLicenses), keyEquivalent: "")
        // The title bar buttons are drawn by the page; the Window menu keeps ⌘M, ⌘W and full screen.
        let windowItem = NSMenuItem(); menu.addItem(windowItem)
        let windowMenu = NSMenu(title: "Window"); windowItem.submenu = windowMenu
        windowMenu.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windowMenu.addItem(withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        let full = windowMenu.addItem(withTitle: "Enter Full Screen", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
        full.keyEquivalentModifierMask = [.command, .control]
        windowMenu.addItem(.separator())
        windowMenu.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        NSApp.windowsMenu = windowMenu
        NSApp.mainMenu = menu
    }
    @objc func about() { NSApp.orderFrontStandardAboutPanel(options: [.credits: NSAttributedString(string: "© 2026 VDS Shorts Factory by Uladzislau Dudarau\n\nFFmpeg/FFprobe: GPLv3 or later.\nOpenCV media libraries: LGPLv2.1 or later.\nCorresponding sources and license texts:\nView → Third-party Licenses")]) }
    // Open and Reload load only this app's own server: whatever answers on the port must first prove that it holds
    // this launch's key. The page itself is always fetched fresh, so an updated app never shows the previous interface.
    @objc func reload() {
        verifyServer { result in
            self.trusted = result == .verified
            switch result {
            case .verified: self.loadInterface()
            case .foreign: self.fail("Another program answers on port \(self.port) instead of VDS Shorts Factory. Quit it, then open VDS Shorts Factory again.")
            case .unreachable: if self.child?.isRunning != true { self.restart() }
            }
        }
    }
    func guardPort() {
        guard let block = portBlock, let content = web?.configuration.userContentController else { return }
        if trusted { content.remove(block) } else { content.add(block) }
    }
    func hex(_ bytes: some Sequence<UInt8>) -> String { bytes.map { String(format: "%02x", $0) }.joined() }
    func sign(_ parts: String...) -> String {
        hex(HMAC<SHA256>.authenticationCode(for: Data(parts.joined(separator: "|").utf8), using: SymmetricKey(data: sessionKey)))
    }
    func nonce() -> String { hex((0..<16).map { _ in UInt8.random(in: 0...255) }) }
    /// The server proves it holds the key by signing a fresh nonce; the key itself never leaves the app.
    func verifyServer(_ done: @escaping (ServerCheck) -> Void) {
        let challenge = nonce()
        var request = URLRequest(url: URL(string: origin+"/api/session/proof?nonce="+challenge)!, cachePolicy: .reloadIgnoringLocalCacheData)
        request.timeoutInterval = 2
        let expected = sign("proof", challenge)
        checks.dataTask(with: request) { data, response, _ in
            let answer = (data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any])?["proof"] as? String
            let result: ServerCheck = answer == expected ? .verified : response == nil ? .unreachable : .foreign
            DispatchQueue.main.async { done(result) }
        }.resume()
    }
    /// A one-time link: the server sets the session cookie and redirects to the interface.
    func loadInterface() {
        let issued = String(Int(Date().timeIntervalSince1970)), once = nonce()
        let ticket = "t1.\(issued).\(once).\(sign("ticket", issued, once))"
        web.load(URLRequest(url: URL(string: origin+"/api/session/start?ticket="+ticket)!, cachePolicy: .reloadIgnoringLocalCacheData))
    }
    /// After an update, drop WebKit's HTTP caches (not localStorage: language, theme and drafts stay).
    func purgeCacheAfterUpdate() {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        let key = "lastLaunchedVersion"
        guard UserDefaults.standard.string(forKey: key) != version else { return }
        let types: Set<String> = [WKWebsiteDataTypeDiskCache, WKWebsiteDataTypeMemoryCache, WKWebsiteDataTypeFetchCache,
                                  WKWebsiteDataTypeServiceWorkerRegistrations, WKWebsiteDataTypeOfflineWebApplicationCache]
        WKWebsiteDataStore.default().removeData(ofTypes: types, modifiedSince: .distantPast) {
            UserDefaults.standard.set(version, forKey: key)
        }
    }
    @objc func showData() { NSWorkspace.shared.open(home) }
    @objc func showLicenses() { NSWorkspace.shared.open(Bundle.main.resourceURL!.appendingPathComponent("licenses")) }
    @objc func restart() {
        if child?.isRunning == true { reload(); return }
        crashed = []
        do { try startServer() } catch { fail(error.localizedDescription) }
    }

    func startServer() throws {
        let resources = Bundle.main.resourceURL!
        let runtime = resources.appendingPathComponent("runtime")
        let code = resources.appendingPathComponent("app")
        try FileManager.default.createDirectory(at: home.appendingPathComponent(".run"), withIntermediateDirectories: true)
        try? FileManager.default.removeItem(at: stopFlag)
        let logURL = home.appendingPathComponent(".run/desktop.log")
        if !FileManager.default.fileExists(atPath: logURL.path) { FileManager.default.createFile(atPath: logURL.path, contents: nil) }
        log = try FileHandle(forWritingTo: logURL); log?.seekToEndOfFile()
        let process = Process()
        process.executableURL = runtime.appendingPathComponent("bin/python3.11")
        process.arguments = ["-s", "-B", code.appendingPathComponent("server.py").path]
        process.currentDirectoryURL = code
        // Do not inherit PYTHONPATH, API keys, or a developer's Python environment.
        process.environment = ["HOME": NSHomeDirectory(), "USER": NSUserName(), "TMPDIR": NSTemporaryDirectory(),
            "PATH": resources.appendingPathComponent("tools").path+":/usr/bin:/bin:/usr/sbin:/sbin",
            "PYTHONHOME": runtime.path, "PYTHONNOUSERSITE": "1", "PYTHONDONTWRITEBYTECODE": "1", "PYTHONUNBUFFERED": "1",
            "PYTHONUTF8": "1", "SHORTS_HOME": home.path, "SHORTS_PORT": String(port),
            "NUMBA_CACHE_DIR": home.appendingPathComponent("data/temp/numba").path,
            "XDG_CACHE_HOME": home.appendingPathComponent("data/temp/cache").path,
            "SSL_CERT_FILE": runtime.appendingPathComponent("lib/python3.11/site-packages/certifi/cacert.pem").path,
            "VDS_DESKTOP": "1", "VDS_SUPERVISED": "1", "VDS_SESSION_KEY": hex(sessionKey)]
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = log; process.standardError = log
        process.terminationHandler = { [weak self] process in
            DispatchQueue.main.async { self?.serverExited(process.terminationStatus) }
        }
        child = process
        try process.run()
        var attempts = 0
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
            guard let self = self else { return }
            attempts += 1
            guard self.child?.isRunning == true else { self.timer?.invalidate(); return }
            var request = URLRequest(url: URL(string: self.origin+"/api/health")!)
            request.timeoutInterval = 1
            URLSession.shared.dataTask(with: request) { data, _, _ in
                guard let data = data, let health = try? JSONSerialization.jsonObject(with: data) as? [String: Any], health["desktop"] as? Bool == true else { return }
                DispatchQueue.main.async {
                    if self.timer?.isValid == true { self.timer?.invalidate(); self.reload() }
                }
            }.resume()
            if attempts > 120 { self.timer?.invalidate(); self.fail("The local server did not start. See .run/desktop.log in Application Data.") }
        }
    }
    func serverExited(_ status: Int32) {
        trusted = false   // until the restarted server proves itself, another program could be on the port
        timer?.invalidate()
        log?.closeFile(); log = nil
        if quitting { NSApp.reply(toApplicationShouldTerminate: true); return }
        if FileManager.default.fileExists(atPath: stopFlag.path) { return }
        // A startup failure (for example occupied port) must not trigger a crash loop.
        if status != 0 && status != 15 { fail("The local server stopped (\(status)). Quit any other running Shorts Factory instance. Details: \(home.path)/.run/desktop.log"); return }
        crashed = crashed.filter { Date().timeIntervalSince($0) < 60 }; crashed.append(Date())
        if crashed.count > 3 { fail("The local server restarted too often. See Application Data → .run/desktop.log."); return }
        do { try startServer() } catch { fail(error.localizedDescription) }
    }
    func fail(_ message: String) {
        if smoke { fputs(message+"\n", stderr); NSApp.terminate(nil); return }
        let alert = NSAlert(); alert.messageText = "VDS Shorts Factory"; alert.informativeText = message
        alert.addButton(withTitle: "OK"); alert.runModal()
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool { window.makeKeyAndOrderFront(nil); return true }
    func applicationWillResignActive(_ notification: Notification) { pausePreview() }
    func applicationDidBecomeActive(_ notification: Notification) { previewVoice?.foreground = window?.isMiniaturized == false }
    func windowWillMiniaturize(_ notification: Notification) { pausePreview() }
    func windowDidDeminiaturize(_ notification: Notification) { previewVoice?.foreground = NSApp.isActive }
    func pausePreview() {
        previewVoice?.foreground = false
        previewVoice?.stop()
        web?.evaluateJavaScript("window.dispatchEvent(new Event('factory-preview-inactive'))", completionHandler:nil)
    }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard child?.isRunning == true else { return .terminateNow }
        if !smoke {
            let alert = NSAlert(); alert.messageText = "Quit VDS Shorts Factory?"
            alert.informativeText = "Running tasks will be paused. Your videos and projects will be kept."
            alert.addButton(withTitle: "Quit"); alert.addButton(withTitle: "Cancel")
            if alert.runModal() != .alertFirstButtonReturn { return .terminateCancel }
        }
        quitting = true; timer?.invalidate(); child?.terminate()
        previewVoice?.stop()
        if let process = child {
            DispatchQueue.main.asyncAfter(deadline: .now()+30) {
                if process.isRunning { kill(process.processIdentifier, SIGKILL) }
            }
        }
        return .terminateLater
    }

    func local(_ url: URL) -> Bool { url.scheme == "http" && url.host == "127.0.0.1" && url.port == port }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if url.scheme == "about" || url.scheme == "blob" { decisionHandler(.allow); return }
        if url.scheme == "shortsfactory" { restart(); decisionHandler(.cancel); return }
        if local(url) {
            // Nothing from the port while it is unverified, for example after the server stopped: verify, then reopen.
            if !trusted { decisionHandler(.cancel); if action.targetFrame?.isMainFrame == true { reload() }; return }
            decisionHandler(action.shouldPerformDownload ? .download : .allow); return
        }
        if ["https", "http", "mailto", "tg"].contains(url.scheme ?? "") { NSWorkspace.shared.open(url) }
        decisionHandler(.cancel)
    }
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url { if local(url) { web.load(action.request) } else if ["https", "http"].contains(url.scheme ?? "") { NSWorkspace.shared.open(url) } }
        return nil
    }
    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        let attachment = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition")?.lowercased().contains("attachment") == true
        decisionHandler(attachment || !response.canShowMIMEType ? .download : .allow)
    }
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { downloads.append(download); download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { downloads.append(download); download.delegate = self }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel(); panel.nameFieldStringValue = suggestedFilename
        panel.beginSheetModal(for: window) { result in completionHandler(result == .OK ? panel.url : nil) }
    }
    func downloadDidFinish(_ download: WKDownload) { downloads.removeAll { $0 === download } }
    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) { downloads.removeAll { $0 === download }; fail(error.localizedDescription) }
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel(); panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories; panel.canChooseFiles = true
        panel.beginSheetModal(for: window) { result in completionHandler(result == .OK ? panel.urls : nil) }
    }
    // Montage records a voice sample for local VoxCPM2: only Factory's own page may use the microphone, never the camera.
    // macOS still asks the user once (NSMicrophoneUsageDescription); recording is unavailable if they decline.
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        let own = frame.isMainFrame && origin.protocol == "http" && origin.host == "127.0.0.1" && origin.port == port
        decisionHandler(own && trusted && type == .microphone ? .grant : .deny)
    }
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert(); alert.messageText = message; alert.beginSheetModal(for: window) { _ in completionHandler() }
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert(); alert.messageText = message; alert.addButton(withTitle: "OK"); alert.addButton(withTitle: "Cancel")
        alert.beginSheetModal(for: window) { result in completionHandler(result == .alertFirstButtonReturn) }
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let url = webView.url, local(url) else { return }
        waitForInterface(webView)
    }
    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) { previewVoice?.stop() }

    func waitForInterface(_ webView: WKWebView, attempt: Int = 0) {
        // An opaque native splash can cause WebKit to throttle requestAnimationFrame.
        // Observe DOM/layout readiness from the native run loop instead.
        webView.evaluateJavaScript("Boolean(document.readyState === 'complete' && document.getElementById('root')?.childElementCount && document.getElementById('root').getBoundingClientRect().height > 0)") { result, _ in
            if result as? Bool == true {
                self.dismissSplash()
                if self.smoke { self.captureInterface() }
            } else if attempt < 600 {
                DispatchQueue.main.asyncAfter(deadline: .now()+0.05) { self.waitForInterface(webView, attempt: attempt+1) }
            } else {
                self.fail("The interface did not finish loading. Details: \(self.home.path)/.run/desktop.log")
            }
        }
    }

    func captureInterface() {
        DispatchQueue.main.asyncAfter(deadline: .now()+0.3) {
            self.web.evaluateJavaScript("JSON.stringify({title:document.title,text:document.body.innerText.slice(0,1200),width:innerWidth,overflow:document.documentElement.scrollWidth>innerWidth})") { result, error in
                if let report = result as? String, let bytes = report.data(using: .utf8), var ui = (try? JSONSerialization.jsonObject(with: bytes)) as? [String: Any] {
                    ui["startupOverlayVisible"] = self.splash != nil
                    ui["serverVerified"] = self.trusted
                    if let data = try? JSONSerialization.data(withJSONObject: ui, options: .prettyPrinted) { try? data.write(to: self.home.appendingPathComponent(".run/webview-smoke.json")) }
                }
                self.web.takeSnapshot(with: nil) { image, _ in
                    if let tiff = image?.tiffRepresentation, let bitmap = NSBitmapImageRep(data: tiff), let png = bitmap.representation(using: .png, properties: [:]) { try? png.write(to: self.home.appendingPathComponent(".run/webview-smoke.png")) }
                    NSApp.terminate(nil)
                }
            }
        }
    }
}
