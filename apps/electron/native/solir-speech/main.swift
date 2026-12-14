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

struct TranscribeOutput: Encodable {
  let ok: Bool
  let text: String
  let locale: String
  let onDevice: Bool
  let error: String?
}

struct LiveStreamEvent: Encodable {
  let type: String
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
  let sem = DispatchSemaphore(value: 0)
  var resolved: SFSpeechRecognizerAuthorizationStatus = .notDetermined
  SFSpeechRecognizer.requestAuthorization { status in
    resolved = status
    sem.signal()
  }
  _ = sem.wait(timeout: .now() + 15)
  return resolved
}

func requestMicAuthSync() -> Bool {
  let current = AVCaptureDevice.authorizationStatus(for: .audio)
  if current == .authorized {
    return true
  }
  if current != .notDetermined {
    return false
  }
  let sem = DispatchSemaphore(value: 0)
  var granted = false
  AVCaptureDevice.requestAccess(for: .audio) { ok in
    granted = ok
    sem.signal()
  }
  _ = sem.wait(timeout: .now() + 15)
  return granted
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

  let sem = DispatchSemaphore(value: 0)
  var finalText = ""
  var failureMsg: String?
  var finished = false
  let lock = NSLock()

  let task = recognizer.recognitionTask(with: request) { result, err in
    lock.lock()
    defer { lock.unlock() }
    if finished {
      return
    }
    if let result = result {
      finalText = result.bestTranscription.formattedString
      if result.isFinal {
        finished = true
        sem.signal()
      }
      return
    }
    if let err = err {
      failureMsg = err.localizedDescription
      finished = true
      sem.signal()
    }
  }
  if sem.wait(timeout: .now() + 25) == .timedOut {
    task.cancel()
    emitJSON(TranscribeOutput(
      ok: false,
      text: finalText,
      locale: resolvedLocale,
      onDevice: true,
      error: "transcription_timeout"
    ))
    return 1
  }
  if let failureMsg = failureMsg, finalText.isEmpty {
    emitJSON(TranscribeOutput(
      ok: false,
      text: "",
      locale: resolvedLocale,
      onDevice: true,
      error: failureMsg
    ))
    return 1
  }
  emitJSON(TranscribeOutput(
    ok: true,
    text: finalText.trimmingCharacters(in: .whitespacesAndNewlines),
    locale: resolvedLocale,
    onDevice: true,
    error: nil
  ))
  return 0
}

func runListenCommand(localeID: String) -> Int32 {
  let speechAuth = requestSpeechAuthSync()
  if speechAuth != .authorized {
    emitJSON(LiveStreamEvent(type: "error", text: nil, error: "speech_permission_" + mapSpeechAuthStatus(speechAuth)))
    return 1
  }
  if !requestMicAuthSync() {
    emitJSON(LiveStreamEvent(type: "error", text: nil, error: "mic_permission_denied"))
    return 1
  }
  let (recognizerOpt, _) = resolveRecognizer(localeID: localeID)
  guard let recognizer = recognizerOpt, recognizer.supportsOnDeviceRecognition else {
    emitJSON(LiveStreamEvent(type: "error", text: nil, error: "on_device_model_not_installed"))
    return 1
  }

  let audioEngine = AVAudioEngine()
  let request = SFSpeechAudioBufferRecognitionRequest()
  request.requiresOnDeviceRecognition = true
  request.shouldReportPartialResults = true

  let inputNode = audioEngine.inputNode
  let format = inputNode.outputFormat(forBus: 0)
  inputNode.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
    request.append(buffer)
  }

  let stopSem = DispatchSemaphore(value: 0)
  let task = recognizer.recognitionTask(with: request) { result, err in
    if let result = result {
      let text = result.bestTranscription.formattedString
      var kind = "partial"
      if result.isFinal {
        kind = "final"
      }
      emitJSON(LiveStreamEvent(type: kind, text: text, error: nil))
      if result.isFinal {
        stopSem.signal()
      }
      return
    }
    if let err = err {
      emitJSON(LiveStreamEvent(type: "error", text: nil, error: err.localizedDescription))
      stopSem.signal()
    }
  }

  audioEngine.prepare()
  do {
    try audioEngine.start()
  } catch {
    task.cancel()
    emitJSON(LiveStreamEvent(type: "error", text: nil, error: error.localizedDescription))
    return 1
  }
  emitJSON(LiveStreamEvent(type: "ready", text: nil, error: nil))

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
    audioEngine.stop()
    inputNode.removeTap(onBus: 0)
    request.endAudio()
    stopSem.signal()
  }

  _ = stopSem.wait(timeout: .now() + 120)
  audioEngine.stop()
  inputNode.removeTap(onBus: 0)
  request.endAudio()
  task.finish()
  emitJSON(LiveStreamEvent(type: "stopped", text: nil, error: nil))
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
    emitJSON(LiveStreamEvent(type: "error", text: nil, error: "unknown_command"))
    exit(2)
  }
}
