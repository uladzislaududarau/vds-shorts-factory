import AVFoundation
import Foundation
import WebKit

/// Plays completed voice files outside the WebKit audio device. Picture and timing stay in the editor.
final class PreviewVoice: NSObject, WKScriptMessageHandlerWithReply {
    static let messageName = "montageVoice"
    private let mediaDirectory: URL
    private let port: Int
    private var files = [String: AVAudioFile]()
    private var engine: AVAudioEngine?
    private var players = [String: AVAudioPlayerNode]()
    var foreground = true
    var trusted = false   // set by Desktop.swift once the server on the port has proved itself

    init(home: URL, port: Int) {
        mediaDirectory = home.appendingPathComponent("data/montage/media", isDirectory: true).resolvingSymlinksInPath()
        self.port = port
    }

    func stop() {
        for player in players.values { player.stop() }
        players.removeAll()
        engine?.stop()
        engine = nil
    }

    private func file(_ id: String) throws -> AVAudioFile {
        guard id.range(of: "^[0-9a-f]{32}$", options: .regularExpression) != nil else { throw VoiceError.invalid }
        if let file = files[id] { return file }
        // Generated takes are MP3. A deduplicated item may point at an earlier import of the same audio.
        for ext in ["mp3", "wav", "m4a", "aac", "flac", "ogg"] {
            let url = mediaDirectory.appendingPathComponent(id).appendingPathExtension(ext).resolvingSymlinksInPath()
            guard url.deletingLastPathComponent().path == mediaDirectory.path else { continue }
            if let file = try? AVAudioFile(forReading: url) {
                files[id] = file
                return file
            }
        }
        throw VoiceError.unavailable
    }

    private enum VoiceError: Error { case invalid, unavailable }

    private func play(_ tracks: [[String: Any]], rate: Double) throws {
        stop()
        guard !tracks.isEmpty else { return }
        guard tracks.count <= 30, rate.isFinite, (0.5 ... 2).contains(rate) else { throw VoiceError.invalid }

        let nextEngine = AVAudioEngine()
        let mixer = nextEngine.mainMixerNode
        var scheduled = [(key: String, player: AVAudioPlayerNode, delay: Double)]()
        for track in tracks {
            guard let id = track["media"] as? String, let key = track["key"] as? String, key.count <= 40,
                  let offset = track["offset"] as? Double, offset.isFinite, (0 ... 10800).contains(offset),
                  let length = track["length"] as? Double, length.isFinite, (0 ... 10800).contains(length),
                  let delay = track["delay"] as? Double, delay.isFinite, (0 ... 21600).contains(delay),
                  let gain = track["gain"] as? Double, gain.isFinite, (0 ... 2).contains(gain) else { throw VoiceError.invalid }
            let audio = try file(id)
            let format = audio.processingFormat
            let start = AVAudioFramePosition(offset * format.sampleRate)
            let count = min(audio.length - start, AVAudioFramePosition(length * format.sampleRate))
            guard count > 0, count <= Int64(UInt32.max) else { continue }

            let player = AVAudioPlayerNode()
            let boost = AVAudioUnitEQ(numberOfBands: 1)
            let speed = AVAudioUnitVarispeed()
            boost.bands[0].bypass = true
            boost.globalGain = 20 * log10(Float(2))
            speed.rate = Float(rate)
            player.volume = Float(gain / 2)
            nextEngine.attach(player)
            nextEngine.attach(boost)
            nextEngine.attach(speed)
            nextEngine.connect(player, to: boost, format: format)
            nextEngine.connect(boost, to: speed, format: format)
            nextEngine.connect(speed, to: mixer, format: format)
            player.scheduleSegment(audio, startingFrame: start, frameCount: AVAudioFrameCount(count), at: nil)
            scheduled.append((key, player, delay))
        }
        guard !scheduled.isEmpty else { return }
        nextEngine.prepare()
        try nextEngine.start()
        let anchor = mach_absolute_time() + AVAudioTime.hostTime(forSeconds: 0.025)
        engine = nextEngine
        for entry in scheduled {
            players[entry.key] = entry.player
            entry.player.play(at: AVAudioTime(hostTime: anchor + AVAudioTime.hostTime(forSeconds: entry.delay)))
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame, origin.protocol == "http", origin.host == "127.0.0.1", origin.port == port,
              let body = message.body as? [String: Any], let action = body["action"] as? String,
              trusted || action == "stop" else {   // only the page of the verified server (Desktop.swift reload)
            replyHandler(nil, "Invalid preview request")
            return
        }
        do {
            switch action {
            case "prepare":
                guard let ids = body["media"] as? [String], ids.count <= 30 else { throw VoiceError.invalid }
                let wanted = Set(ids)
                files = files.filter { wanted.contains($0.key) }
                for id in wanted { _ = try file(id) }
            case "start":
                guard foreground, let tracks = body["tracks"] as? [[String: Any]],
                      let rate = body["rate"] as? Double else { throw VoiceError.invalid }
                try play(tracks, rate: rate)
            case "levels":
                guard let levels = body["levels"] as? [String: Double], levels.count <= 30 else { throw VoiceError.invalid }
                for (key, gain) in levels where gain.isFinite && (0 ... 2).contains(gain) {
                    players[key]?.volume = Float(gain / 2)
                }
            case "stop": stop()
            default: throw VoiceError.invalid
            }
            replyHandler(true, nil)
        } catch {
            replyHandler(nil, "Voice preview unavailable")
        }
    }
}
