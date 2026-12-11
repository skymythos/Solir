import { dialog, safeStorage, systemPreferences, type BrowserWindow } from "electron";
import type { ApprovalGrantScope, ApprovalPrompt } from "@solir/native-spec";
import type { SecretCipherAdapter } from "./secretCustody";
import type { ApprovalAuthPromptAdapter } from "./trustSigner";

export function createElectronSafeStorageCipher(): SecretCipherAdapter {
  return {
    isAvailable(): boolean {
      return safeStorage.isEncryptionAvailable();
    },
    encryptString(plaintext: string): Buffer {
      return safeStorage.encryptString(plaintext);
    },
    decryptString(ciphertext: Buffer): string {
      return safeStorage.decryptString(ciphertext);
    },
  };
}

async function promptLocalOsDialog(
  windowProvider: () => BrowserWindow | null,
  prompt: ApprovalPrompt
): Promise<{ readonly grantScope: ApprovalGrantScope; readonly actor: string }> {
  const buttons = ["Deny", "Approve Once"];
  if (prompt.allowRememberForProject) {
    buttons.push("Approve for Project");
  }
  const detailLines = [
    `Resource: ${prompt.targetResource}`,
    `Scope: ${prompt.impactScope}`,
    `Risk: ${prompt.riskLevel.toUpperCase()}`,
  ];
  const options: Electron.MessageBoxOptions = {
    type: "warning",
    title: "Solir Authorization Required",
    message: "Authorize privileged action",
    detail: detailLines.join("\n"),
    buttons,
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
  const win = windowProvider();
  const result = await showDialog(win, options);
  if (result.response === 1) {
    return { grantScope: "once", actor: "Electron Host" };
  }
  if (result.response === 2 && prompt.allowRememberForProject) {
    return { grantScope: "project", actor: "Electron Host" };
  }
  return { grantScope: "deny", actor: "Electron Host" };
}

function showDialog(
  win: BrowserWindow | null,
  options: Electron.MessageBoxOptions
): Promise<Electron.MessageBoxReturnValue> {
  if (win !== null && !win.isDestroyed()) {
    return dialog.showMessageBox(win, options);
  }
  return dialog.showMessageBox(options);
}

export function createElectronApprovalAuthAdapter(
  windowProvider: () => BrowserWindow | null
): ApprovalAuthPromptAdapter {
  return {
    async authorize(prompt: ApprovalPrompt) {
      if (process.platform === "darwin" && systemPreferences.canPromptTouchID()) {
        try {
          const reason = `authorize ${prompt.targetResource} (${prompt.impactScope})`;
          await systemPreferences.promptTouchID(reason);
          return { grantScope: "once", actor: "macOS TouchID" };
        } catch {
          return { grantScope: "deny", actor: "macOS TouchID" };
        }
      }
      return promptLocalOsDialog(windowProvider, prompt);
    },
  };
}
