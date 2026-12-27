import AVFoundation
import Foundation
import Speech

struct SpeechStatusOutput: Encodable {
  let available: Bool
  let onDeviceSupported: Bool
  let speechAuth: String
  let micAuth: String
  let locale: String
}

struct TranscribeOutput: Encodable, Sendable {
  let ok: Bool
  let text: String
  let locale: String
  let onDevice: Bool
  let error: String?
}

enum LiveKind: String, Encodable {
  case ready, partial, final, stopped, error
}

struct LiveStreamEvent: Encodable, Sendable {
  let type: LiveKind
  let text: String?
  let error: String?
}

func emitJSON<T: Encodable>(_ value: T) {
  let encoder = JSONEncoder()
  guard let data = try? encoder.encode(value),
        let line = String(data: data, encoding: .utf8)
  else {
    return
  }
  FileHandle.standardOutput.write(Data((line + "\n").utf8))
}

func mapSpeechAuthStatus(_ status: SFSpeechRecognizerAuthorizationStatus) -> String {
  switch status {
  case .authorized:
    return "authorized"
  case .denied:
    return "denied"
  case .restricted:
    return "restricted"
  case .notDetermined:
    return "not_determined"
  @unknown default:
    return "unknown"
  }
}

func mapMicAuthStatus(_ status: AVAuthorizationStatus) -> String {
  switch status {
  case .authorized:
    return "authorized"
  case .denied:
    return "denied"
  case .restricted:
    return "restricted"
  case .notDetermined:
    return "not_determined"
  @unknown default:
    return "unknown"
  }
}

func parseArgValue(_ args: [String], flag: String) -> String? {
  guard let idx = args.firstIndex(of: flag), idx + 1 < args.count else {
    return nil
  }
  let trimmed = args[idx + 1].trimmingCharacters(in: .whitespacesAndNewlines)
  if trimmed.isEmpty {
    return nil
  }
  return trimmed
}

func resolveRecognizer(localeID: String) -> (SFSpeechRecognizer?, String) {
  let requested = Locale(identifier: localeID)
  if let rec = SFSpeechRecognizer(locale: requested) {
    return (rec, localeID)
  }
  if let fallback = SFSpeechRecognizer(locale: Locale(identifier: "en-US")) {
    return (fallback, "en-US")
  }
  return (SFSpeechRecognizer(), Locale.current.identifier)
}

func requestSpeechAuthSync() -> SFSpeechRecognizerAuthorizationStatus {
  let current = SFSpeechRecognizer.authorizationStatus()
  if current != .notDetermined {
    return current
  }
  let permission = SpeechReceipt<SFSpeechRecognizerAuthorizationStatus>(.permission)
  SFSpeechRecognizer.requestAuthorization { status in
    permission.finish(status)
  }
  return permission.wait() ?? .notDetermined
}

func requestMicAuthSync() -> Bool {
  let current = AVCaptureDevice.authorizationStatus(for: .audio)
  if current == .authorized {
    return true
  }
  if current != .notDetermined {
    return false
  }
  let permission = SpeechReceipt<Bool>(.permission)
  AVCaptureDevice.requestAccess(for: .audio) { granted in
    permission.finish(granted)
  }
  return permission.wait() ?? false
}

func runStatusCommand(localeID: String) -> Int32 {
  let (recognizer, resolvedLocale) = resolveRecognizer(localeID: localeID)
  let onDevice = recognizer?.supportsOnDeviceRecognition ?? false
  let avail = recognizer?.isAvailable ?? false
  let out = SpeechStatusOutput(
    available: avail && onDevice,
    onDeviceSupported: onDevice,
    speechAuth: mapSpeechAuthStatus(SFSpeechRecognizer.authorizationStatus()),
    micAuth: mapMicAuthStatus(AVCaptureDevice.authorizationStatus(for: .audio)),
    locale: resolvedLocale
  )
  emitJSON(out)
  return 0
}

func runTranscribeCommand(wavPath: String, localeID: String) -> Int32 {
  let auth = requestSpeechAuthSync()
  if auth != .authorized {
    emitJSON(TranscribeOutput(
      ok: false,
      text: "",
      locale: localeID,
      onDevice: true,
      error: "speech_permission_" + mapSpeechAuthStatus(auth)
    ))
    return 1
  }
  let (recognizerOpt, resolvedLocale) = resolveRecognizer(localeID: localeID)
  guard let recognizer = recognizerOpt else {
    emitJSON(TranscribeOutput(
      ok: false,
      text: "",
      locale: resolvedLocale,
      onDevice: true,
      error: "recognizer_unavailable"
    ))
    return 1
  }
  if !recognizer.supportsOnDeviceRecognition {
    emitJSON(TranscribeOutput(
      ok: false,
      text: "",
      locale: resolvedLocale,
      onDevice: false,
      error: "on_device_model_not_installed"
    ))
    return 1
  }
  let url = URL(fileURLWithPath: wavPath)
  let request = SFSpeechURLRecognitionRequest(url: url)
  request.requiresOnDeviceRecognition = true
  request.shouldReportPartialResults = false

  let receipt = SpeechReceipt<TranscribeOutput>(.transcription)
  let task = recognizer.recognitionTask(with: request) { result, err in
    if let err {
      receipt.finish(TranscribeOutput(ok: false, text: "", locale: resolvedLocale, onDevice: true, error: err.localizedDescription))
      return
    }
    guard let result, result.isFinal else { return }
    let text = result.bestTranscription.formattedString.trimmingCharacters(in: .whitespacesAndNewlines)
    receipt.finish(TranscribeOutput(ok: true, text: text, locale: resolvedLocale, onDevice: true, error: nil))
  }
  guard let output = receipt.wait() else {
    task.cancel()
    emitJSON(TranscribeOutput(ok: false, text: "", locale: resolvedLocale, onDevice: true, error: "transcription_timeout"))
    return 1
  }
  emitJSON(output)
  guard output.ok else { return 1 }
  return 0
}

private let speechBufferFrames: AVAudioFrameCount = 1024

func runListenCommand(localeID: String) -> Int32 {
  let speechAuth = requestSpeechAuthSync()
  if speechAuth != .authorized {
    emitJSON(LiveStreamEvent(type: .error, text: nil, error: "speech_permission_" + mapSpeechAuthStatus(speechAuth)))
    return 1
  }
  if !requestMicAuthSync() {
    emitJSON(LiveStreamEvent(type: .error, text: nil, error: "mic_permission_denied"))
    return 1
  }
  let (recognizerOpt, _) = resolveRecognizer(localeID: localeID)
  guard let recognizer = recognizerOpt, recognizer.supportsOnDeviceRecognition else {
    emitJSON(LiveStreamEvent(type: .error, text: nil, error: "on_device_model_not_installed"))
    return 1
  }

  let audioEngine = AVAudioEngine()
  let request = SFSpeechAudioBufferRecognitionRequest()
  request.requiresOnDeviceRecognition = true
  request.shouldReportPartialResults = true

  let inputNode = audioEngine.inputNode
  let format = inputNode.outputFormat(forBus: 0)
  inputNode.installTap(onBus: 0, bufferSize: speechBufferFrames, format: format) { buffer, _ in
    request.append(buffer)
  }

  let receipt = SpeechReceipt<LiveStreamEvent>(.listening)
  let task = recognizer.recognitionTask(with: request) { result, err in
    if let err {
      receipt.finish(LiveStreamEvent(type: .error, text: nil, error: err.localizedDescription))
      return
    }
    guard let result else { return }
    let text = result.bestTranscription.formattedString
    if result.isFinal {
      receipt.finish(LiveStreamEvent(type: .final, text: text, error: nil))
      return
    }
    receipt.whileWaiting { emitJSON(LiveStreamEvent(type: .partial, text: text, error: nil)) }
  }

  audioEngine.prepare()
  do {
    try audioEngine.start()
  } catch {
    task.cancel()
    emitJSON(LiveStreamEvent(type: .error, text: nil, error: error.localizedDescription))
    return 1
  }
  receipt.whileWaiting { emitJSON(LiveStreamEvent(type: .ready, text: nil, error: nil)) }

  DispatchQueue.global(qos: .utility).async {
    while true {
      let chunk = FileHandle.standardInput.availableData
      if chunk.isEmpty {
        break
      }
      if let text = String(data: chunk, encoding: .utf8), text.contains("stop") {
        break
      }
    }
    receipt.finish(LiveStreamEvent(type: .stopped, text: nil, error: nil))
  }

  let terminal = receipt.wait()
  audioEngine.stop()
  inputNode.removeTap(onBus: 0)
  request.endAudio()
  guard let terminal else {
    task.cancel()
    emitJSON(LiveStreamEvent(type: .error, text: nil, error: "listening_timeout"))
    return 1
  }
  if terminal.type == .error {
    task.cancel()
    emitJSON(terminal)
    return 1
  }
  task.finish()
  if terminal.type == .final { emitJSON(terminal) }
  emitJSON(LiveStreamEvent(type: .stopped, text: nil, error: nil))
  return 0
}

@main
struct SolirSpeechCLI {
  static func main() {
    let args = Array(CommandLine.arguments.dropFirst())
    let cmd = args.first ?? "status"
    let locale = parseArgValue(args, flag: "--locale") ?? Locale.current.identifier
    if cmd == "status" {
      exit(runStatusCommand(localeID: locale))
    }
    if cmd == "transcribe" {
      guard let wavPath = parseArgValue(args, flag: "--wav") else {
        emitJSON(TranscribeOutput(ok: false, text: "", locale: locale, onDevice: true, error: "missing_wav_path"))
        exit(2)
      }
      exit(runTranscribeCommand(wavPath: wavPath, localeID: locale))
    }
    if cmd == "listen" {
      exit(runListenCommand(localeID: locale))
    }
    emitJSON(LiveStreamEvent(type: .error, text: nil, error: "unknown_command"))
    exit(2)
  }
}
