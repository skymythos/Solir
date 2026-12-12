export type SshConnectionStateName = "disconnected" | "connecting" | "connected" | "error";

export interface SshHostProfileItem {
  readonly id: string;
  readonly name: string;
  readonly host: string;
  readonly port: number;
  readonly username: string;
  readonly identityPath?: string;
  readonly fidoResidentAuth: boolean;
  readonly strictKnownHosts: boolean;
  readonly knownHostsPath?: string;
  readonly remoteSocketPath: string;
  readonly localTunnelSocket?: string;
  readonly state: SshConnectionStateName;
  readonly lastError?: string;
  readonly lastConnectedAt?: string;
}

export type UnifiedAnnotationSourceName = "markdown" | "pdf" | "diff" | "browser";

export interface UnifiedAnnotationItem {
  readonly id: string;
  readonly source: UnifiedAnnotationSourceName;
  readonly targetPath: string;
  readonly location: string;
  readonly excerpt: string;
  readonly comment: string;
  readonly createdAt: string;
}

export type AppshotModeName = "screenshot" | "ax_tree" | "both";

export interface AppshotCaptureItem {
  readonly id: string;
  readonly windowTitle: string;
  readonly appName: string;
  readonly mode: AppshotModeName;
  readonly screenshotDataUrl?: string;
  readonly axTreeText?: string;
  readonly capturedAt: string;
}

export interface DictationDictionaryEntry {
  readonly spoken: string;
  readonly replacement: string;
}
