import AppKit
import NotchKit

// Flockbook Notch: shows the Flockbook mod's notes in (or beside) the MacBook notch and writes the owner's clicks to
// actions.json. It owns the notch folder, never types into a terminal and never opens a network connection.
//   flockbook-notch [--dir <folder>]    (--dir is for tests; the default is the mod's notch folder)

var folder = NotchFolder.defaultURL()
let args = CommandLine.arguments
if let i = args.firstIndex(of: "--dir"), i + 1 < args.count { folder = URL(fileURLWithPath: args[i + 1], isDirectory: true) }

let app = NSApplication.shared
app.setActivationPolicy(.accessory)

let controller = NotchController(folder: folder)
controller.start()
notchLog("flockbook-notch started (pid \(ProcessInfo.processInfo.processIdentifier), folder \(folder.path))")

// A polite exit leaves a "not presenting" heartbeat so banners come back at once instead of after 15 s.
let terminate = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
signal(SIGTERM, SIG_IGN)
terminate.setEventHandler {
    MainActor.assumeIsolated {
        controller.stop()
        exit(0)
    }
}
terminate.resume()

app.run()
