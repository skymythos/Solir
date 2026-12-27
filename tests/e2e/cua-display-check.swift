import CoreGraphics
import Foundation

func stop(_ message: String) -> Never {
    FileHandle.standardError.write(Data(("Desktop isolation stopped. " + message + "\n").utf8))
    exit(EXIT_FAILURE)
}

func requireSession() {
    guard let session = CGSessionCopyCurrentDictionary() as? [String: Any],
          session["kCGSessionLoginDoneKey"] as? Bool == true,
          session["kCGSSessionOnConsoleKey"] as? Bool == true else {
        stop("An active macOS console session is required.")
    }
    guard session["CGSSessionScreenIsLocked"] as? Bool != true else {
        stop("The macOS session is locked.")
    }
    let primary = CGMainDisplayID()
    guard CGDisplayIsActive(primary) == 1, CGDisplayIsAsleep(primary) == 0 else {
        stop("The primary display is asleep or inactive.")
    }
}

func onlineDisplays() -> Set<CGDirectDisplayID> {
    var count: UInt32 = 0
    guard CGGetOnlineDisplayList(0, nil, &count) == .success, count > 0 else {
        stop("Could not enumerate online displays.")
    }
    var displays = [CGDirectDisplayID](repeating: 0, count: Int(count))
    guard CGGetOnlineDisplayList(count, &displays, &count) == .success, count > 0 else {
        stop("Could not verify online displays.")
    }
    return Set(displays.prefix(Int(count)))
}

func waitForDisplay(_ id: CGDirectDisplayID, released: Bool) {
    let deadline = ProcessInfo.processInfo.systemUptime + 5
    repeat {
        let online = onlineDisplays().contains(id)
        if released && !online { return }
        if !released && online && CGDisplayIsActive(id) == 1 {
            guard CGDisplayIsMain(id) == 0, CGDisplayIsInMirrorSet(id) == 0 else {
                stop("Refusing a primary or mirrored display.")
            }
            return
        }
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.1))
    } while ProcessInfo.processInfo.systemUptime < deadline
    if released { stop("The leased display is still online after teardown.") }
    stop("The leased display did not become active.")
}

let arguments = CommandLine.arguments
if arguments.count == 2 && arguments[1] == "preflight" {
    requireSession()
    exit(EXIT_SUCCESS)
}
guard arguments.count == 3, let display = CGDirectDisplayID(arguments[2]), display > 0 else {
    stop("A private display ID is required.")
}
switch arguments[1] {
case "ready":
    requireSession()
    waitForDisplay(display, released: false)
case "released":
    waitForDisplay(display, released: true)
default:
    stop("Unexpected display check.")
}
