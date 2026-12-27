import Foundation

@main
struct SpeechReceiptChecks {
  static func main() {
    let auth = SpeechReceipt<Bool>(.permission)
    precondition(auth.finish(false))
    precondition(!auth.finish(true))
    precondition(auth.wait() == false)
    precondition(auth.wait() == nil)
    precondition(!auth.finish(true))

    let stream = SpeechReceipt<String>(.listening)
    var updates: [String] = []
    stream.whileWaiting { updates.append("partial") }
    precondition(stream.finish("final"))
    stream.whileWaiting { updates.append("late") }
    precondition(stream.wait() == "final")
    precondition(updates == ["partial"])

    let expired = SpeechReceipt<String>(expiredAt: .now())
    expired.whileWaiting { updates.append("expired") }
    precondition(updates == ["partial"])
    precondition(!expired.finish("late"))
    precondition(expired.wait() == nil)
    precondition(!expired.finish("after expiry"))
  }
}
