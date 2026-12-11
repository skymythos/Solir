import { app, Menu, type BrowserWindow, type MenuItemConstructorOptions } from "electron";
import type { HostMenuAction, NativeContextMenuItem } from "../shared/bridgeContract";

function buildViewSubmenu(
  onAction: (action: HostMenuAction) => void
): MenuItemConstructorOptions[] {
  return [
    {
      label: "Command Palette",
      accelerator: "CommandOrControl+K",
      click: () => onAction("command-palette"),
    },
    {
      label: "Toggle Sidebar",
      accelerator: "CommandOrControl+B",
      click: () => onAction("toggle-sidebar"),
    },
    {
      label: "Toggle Inspector",
      accelerator: "CommandOrControl+Alt+I",
      click: () => onAction("toggle-inspector"),
    },
    {
      label: "Cycle Layout",
      accelerator: "CommandOrControl+Shift+B",
      click: () => onAction("cycle-layout"),
    },
    {
      label: "Toggle Terminal",
      accelerator: "CommandOrControl+J",
      click: () => onAction("toggle-terminal"),
    },
    {
      label: "Toggle Embedded Browser",
      accelerator: "CommandOrControl+Shift+E",
      click: () => onAction("toggle-browser"),
    },
    {
      label: "Review",
      accelerator: "CommandOrControl+Shift+R",
      click: () => onAction("open-review"),
    },
    { type: "separator" },
    { label: "Chat Mode", accelerator: "Control+1", click: () => onAction("mode-chat") },
    { label: "Code Mode", accelerator: "Control+2", click: () => onAction("mode-code") },
    { type: "separator" },
    {
      label: "Reload View",
      accelerator: "CommandOrControl+R",
      click: () => onAction("reload-view"),
    },
    { role: "togglefullscreen" },
  ];
}

export function installApplicationMenu(onAction: (action: HostMenuAction) => void): void {
  const template: MenuItemConstructorOptions[] = [];

  if (process.platform === "darwin") {
    template.push({
      label: app.name,
      submenu: [
        { role: "about" },
        { type: "separator" },
        {
          label: "Settings...",
          accelerator: "CommandOrControl+,",
          click: () => onAction("open-settings"),
        },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    });
  }

  template.push(
    {
      label: "File",
      submenu: [
        {
          label: "New Thread",
          accelerator: "CommandOrControl+N",
          click: () => onAction("new-thread"),
        },
        {
          label: "New Terminal",
          accelerator: "CommandOrControl+T",
          click: () => onAction("new-terminal"),
        },
        {
          label: "Reopen Closed Tab",
          accelerator: "CommandOrControl+Shift+T",
          click: () => onAction("reopen-closed-tab"),
        },
        { type: "separator" },
        { role: "close" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    { label: "View", submenu: buildViewSubmenu(onAction) },
    { label: "Window", submenu: [{ role: "minimize" }, { role: "zoom" }, { role: "front" }] }
  );

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

export function popupContextMenu(
  win: BrowserWindow | null,
  items: readonly NativeContextMenuItem[]
): Promise<string | null> {
  if (win === null || win.isDestroyed() || items.length === 0) {
    return Promise.resolve(null);
  }
  return new Promise<string | null>((resolve) => {
    let settled = false;
    const finish = (selectedId: string | null): void => {
      if (settled) return;
      settled = true;
      resolve(selectedId);
    };

    const template: MenuItemConstructorOptions[] = items.map((item) => {
      if (item.type === "separator") {
        return { type: "separator" };
      }
      return {
        label: item.label,
        enabled: item.enabled !== false,
        click: () => finish(item.id),
      };
    });

    const menu = Menu.buildFromTemplate(template);
    menu.popup({
      window: win,
      callback: () => finish(null),
    });
  });
}
