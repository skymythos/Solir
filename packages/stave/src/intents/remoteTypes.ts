import type {
  AppshotModeName,
  DictationDictionaryEntry,
  UnifiedAnnotationSourceName,
} from "@solir/protocol";
import type { JsonObject } from "../types/json";
import type { NonEmptyTrimmedString } from "./parsePrimitives";

export type RemoteAppIntent =
  | ({ readonly kind: "ssh.refresh" } & JsonObject)
  | ({
      readonly kind: "ssh.upsert";
      readonly id?: string;
      readonly name: string;
      readonly host: string;
      readonly port?: number;
      readonly username: string;
      readonly identityPath?: string;
      readonly fidoResidentAuth?: boolean;
      readonly strictKnownHosts?: boolean;
      readonly knownHostsPath?: string;
      readonly remoteSocketPath?: string;
    } & JsonObject)
  | ({ readonly kind: "ssh.delete"; readonly hostId: string } & JsonObject)
  | ({ readonly kind: "ssh.connect"; readonly hostId: string } & JsonObject)
  | ({ readonly kind: "ssh.disconnect"; readonly hostId: string } & JsonObject)
  | ({
      readonly kind: "window.detachTab";
      readonly tabId: string;
      readonly tabKind: string;
      readonly title: string;
    } & JsonObject)
  | ({ readonly kind: "window.restoreTab"; readonly tabId: string } & JsonObject)
  | ({ readonly kind: "window.markDetachedClosed"; readonly tabId: string } & JsonObject)
  | ({
      readonly kind: "annotation.add";
      readonly source: UnifiedAnnotationSourceName;
      readonly targetPath: string;
      readonly location: string;
      readonly excerpt: string;
      readonly comment: string;
    } & JsonObject)
  | ({ readonly kind: "annotation.remove"; readonly annotationId: string } & JsonObject)
  | ({ readonly kind: "annotation.clear" } & JsonObject)
  | ({ readonly kind: "annotation.deliverAll" } & JsonObject)
  | ({ readonly kind: "appshot.setMode"; readonly mode: AppshotModeName } & JsonObject)
  | ({
      readonly kind: "appshot.recordCapture";
      readonly windowTitle: string;
      readonly appName: string;
      readonly mode: AppshotModeName;
      readonly screenshotDataUrl?: string;
      readonly axTreeText?: string;
    } & JsonObject)
  | ({ readonly kind: "appshot.attachToComposer" } & JsonObject)
  | ({ readonly kind: "appshot.clear" } & JsonObject)
  | ({ readonly kind: "dictation.setActive"; readonly active: boolean } & JsonObject)
  | {
      readonly kind: "dictation.setDictionary";
      readonly entries: readonly DictationDictionaryEntry[];
    }
  | ({ readonly kind: "dictation.applyTranscript"; readonly transcript: string } & JsonObject);

export type RemoteParsedOverrides = {
  readonly "ssh.upsert": {
    readonly kind: "ssh.upsert";
    readonly id?: NonEmptyTrimmedString;
    readonly name: NonEmptyTrimmedString;
    readonly host: NonEmptyTrimmedString;
    readonly port: number;
    readonly username: NonEmptyTrimmedString;
    readonly identityPath?: NonEmptyTrimmedString;
    readonly fidoResidentAuth: boolean;
    readonly strictKnownHosts: boolean;
    readonly knownHostsPath?: NonEmptyTrimmedString;
    readonly remoteSocketPath: NonEmptyTrimmedString;
  };
  readonly "ssh.delete": {
    readonly kind: "ssh.delete";
    readonly hostId: NonEmptyTrimmedString;
  };
  readonly "ssh.connect": {
    readonly kind: "ssh.connect";
    readonly hostId: NonEmptyTrimmedString;
  };
  readonly "ssh.disconnect": {
    readonly kind: "ssh.disconnect";
    readonly hostId: NonEmptyTrimmedString;
  };
  readonly "window.detachTab": {
    readonly kind: "window.detachTab";
    readonly tabId: NonEmptyTrimmedString;
    readonly tabKind: NonEmptyTrimmedString;
    readonly title: NonEmptyTrimmedString;
  };
  readonly "window.restoreTab": {
    readonly kind: "window.restoreTab";
    readonly tabId: NonEmptyTrimmedString;
  };
  readonly "window.markDetachedClosed": {
    readonly kind: "window.markDetachedClosed";
    readonly tabId: NonEmptyTrimmedString;
  };
  readonly "annotation.add": {
    readonly kind: "annotation.add";
    readonly source: UnifiedAnnotationSourceName;
    readonly targetPath: NonEmptyTrimmedString;
    readonly location: string;
    readonly excerpt: string;
    readonly comment: NonEmptyTrimmedString;
  };
  readonly "annotation.remove": {
    readonly kind: "annotation.remove";
    readonly annotationId: NonEmptyTrimmedString;
  };
  readonly "appshot.setMode": {
    readonly kind: "appshot.setMode";
    readonly mode: AppshotModeName;
  };
  readonly "appshot.recordCapture": {
    readonly kind: "appshot.recordCapture";
    readonly windowTitle: NonEmptyTrimmedString;
    readonly appName: NonEmptyTrimmedString;
    readonly mode: AppshotModeName;
    readonly screenshotDataUrl?: NonEmptyTrimmedString;
    readonly axTreeText?: NonEmptyTrimmedString;
  };
  readonly "dictation.setActive": {
    readonly kind: "dictation.setActive";
    readonly active: boolean;
  };
  readonly "dictation.setDictionary": {
    readonly kind: "dictation.setDictionary";
    readonly entries: readonly DictationDictionaryEntry[];
  };
  readonly "dictation.applyTranscript": {
    readonly kind: "dictation.applyTranscript";
    readonly transcript: NonEmptyTrimmedString;
  };
};
