import Foundation
import Synchronization

enum SpeechLimit {
  case permission
  case transcription
  case listening

  var interval: DispatchTimeInterval {
    switch self {
    case .permission: return .seconds(15)
    case .transcription: return .seconds(25)
    case .listening: return .seconds(120)
    }
  }
}

final class SpeechReceipt<Value: Sendable>: Sendable {
  private enum State {
    case waiting
    case received(Value)
    case closed
  }

  private let deadline: DispatchTime
  private let state = Mutex<State>(.waiting)
  private let signal = DispatchSemaphore(value: 0)

  init(_ limit: SpeechLimit) {
    deadline = .now() + limit.interval
  }

  #if SPEECH_RECEIPT_CHECKS
  init(expiredAt: DispatchTime) {
    deadline = expiredAt
  }
  #endif

  @discardableResult
  func finish(_ value: Value) -> Bool {
    let accepted = state.withLock { current in
      guard case .waiting = current, DispatchTime.now() < deadline else { return false }
      current = .received(value)
      return true
    }
    if accepted { signal.signal() }
    return accepted
  }

  func whileWaiting(_ update: () -> Void) {
    state.withLock { current in
      guard case .waiting = current, DispatchTime.now() < deadline else { return }
      update()
    }
  }

  func wait() -> Value? {
    let closed = state.withLock { current in
      if case .closed = current { return true }
      return false
    }
    if closed { return nil }
    let signalled = signal.wait(timeout: deadline) == .success
    return state.withLock { current in
      defer { current = .closed }
      guard signalled, case .received(let value) = current else { return nil }
      return value
    }
  }
}
