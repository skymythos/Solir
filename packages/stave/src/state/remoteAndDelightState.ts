import type {
  AppshotCaptureItem,
  AppshotModeName,
  DictationDictionaryEntry,
  SshHostProfileItem,
  UnifiedAnnotationItem,
} from "@solir/protocol";

export const DEFAULT_DICTATION_DICTIONARY: readonly DictationDictionaryEntry[] = [
  { spoken: "solar", replacement: "solir" },
  { spoken: "proto buff", replacement: "protobuf" },
  { spoken: "work tree", replacement: "worktree" },
  { spoken: "cleft", replacement: "clef" },
];

export interface StaveRemoteAndDelightState {
  readonly sshHosts: readonly SshHostProfileItem[];
  readonly composerTargetSshHostId: string;
  readonly dismissedAttentionAtMs: Readonly<Record<string, number>>;
  readonly detachedTabIds: readonly string[];
  readonly unifiedAnnotations: readonly UnifiedAnnotationItem[];
  readonly latestAppshot: AppshotCaptureItem | null;
  readonly appshotMode: AppshotModeName;
  readonly dictationActive: boolean;
  readonly dictationDictionary: readonly DictationDictionaryEntry[];
  readonly dictationLastTranscript: string;
}

export const INITIAL_REMOTE_AND_DELIGHT_STATE: StaveRemoteAndDelightState = {
  sshHosts: [],
  composerTargetSshHostId: "",
  dismissedAttentionAtMs: {},
  detachedTabIds: [],
  unifiedAnnotations: [],
  latestAppshot: null,
  appshotMode: "both",
  dictationActive: false,
  dictationDictionary: DEFAULT_DICTATION_DICTIONARY,
  dictationLastTranscript: "",
};
