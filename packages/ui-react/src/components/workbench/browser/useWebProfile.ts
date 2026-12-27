import { useCallback } from "react";
import { managedBrowser, type BrowserSlotTab } from "@solir/stave";
import type { BrowserControl, BrowserProfile } from "@solir/native-spec";
import { useDispatch, useSlice } from "../../../primitives/StaveContext";

export function useWebProfile(tab: BrowserSlotTab | null) {
  const dispatch = useDispatch();
  const profile = useSlice((s) => s.browserProfile);
  const problem = useSlice((s) => s.browserProfileProblem);
  const allowed = managedBrowser(tab);
  const id = tab?.tabId;
  const send = useCallback(
    (command: BrowserControl) => {
      if (id && allowed) void dispatch({ kind: "browser.manage", command, tabId: id });
    },
    [dispatch, id, allowed]
  );
  const request = useCallback(
    (node: HTMLElement | null) => {
      if (node) send({ kind: "inspect" });
    },
    [send]
  );
  return { profile, allowed, send, request, problem };
}
export type WebControls = { profile: BrowserProfile; send: (command: BrowserControl) => void };
