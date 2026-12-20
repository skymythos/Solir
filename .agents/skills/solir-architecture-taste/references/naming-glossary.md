# Solir Naming & Metaphor Glossary (Idiomatic American English)

Solir uses a clean musical-notation metaphor for its client-to-kernel architecture, paired with
direct American-English systems terminology for security and OS boundaries.

| Concept | Canonical Solir Name | Avoid / Legacy Drift |
| :--- | :--- | :--- |
| Client state/intent kernel (`packages/stave`) | **Stave** (`StaveState`, `IntentRegistry`, `ObjectGraph`) | `StoreManager`, `FrontendCore`, `AppContext` |
| Binary control-plane protocol & Go microkernel | **Clef** (`ClefGateway`, `ClefOp`, `ClefClient`) | `Msg`, `RpcHub`, `LegacyTransport`, `BridgeApi` |
| Zero-business device capabilities (`packages/native-spec`) | **NativeModules** (`NativeBaseModules`, `NativeDesktopModules`) | `HostApi`, `WebBridgeHelpers` |
| Unified native host bridges | **`window.solirDesktopBridge`** (Tauri 2 desktop) & **`solirBridge`** (iOS `WKScriptMessageHandler`) | `solirLink`, `solirTrust`, `solirComponentBridge`, `solirNativeBridge` |
| Local daemon binary & sidecar | **`solird`** (`SolirdSidecar`, `apps/desktop/src-tauri/src/sidecar.rs`) | `backend`, `server`, `daemon-http` |
| App executable binary (macOS / Windows / Linux / Mobile) | **`Solir`** (`Solir.app/Contents/MacOS/Solir`, Tauri `[[bin]] name = "Solir"`) | `SolirMacOS`, `solir-desktop`, `SolirApp` |
| Cryptographic approval authority | **Trust** (`TrustModule`, `TrustAuthority`, `OpTrustTier`, `ServerApprovedStamp`) | `AuthCheck`, `SignHelper`, `PermManager` |
| Dual-boundary isolation engine | **Sandbox** (`SandboxRoot`, `PathGrant`, `ProtectedPaths`, `DomainRule`, `DiscoveryAccess`) | `Jail`, `DockerWrapper`, `ScanConfig` |
| OS Keychain secret custody | **KeychainVault** / **RuntimeSecretStore** / `secrets.sync` | `TokenCache`, `ApiKeyStore`, `CredentialRpc` |
| Headless client-side UX actions | **Intents** (`secrets.set`, `sandbox.pickAndGrantPath`, `workspace.openInHost`, `approval.resolve`) | `dispatchAction`, `doSomething`, `handleClick` |
