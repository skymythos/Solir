import { useCallback } from "react";
import { useDispatch } from "./StaveContext";

export function useBrowserLayers() {
  const dispatch = useDispatch();
  return useCallback(
    (element: HTMLDivElement | null) => {
      if (!element || typeof MutationObserver !== "function") return;
      const owner = globalThis.crypto.randomUUID();
      const { body } = element.ownerDocument;
      let visible = false;
      const change = (next: boolean) => {
        if (visible === next) return;
        visible = next;
        void dispatch({ kind: "browser.setModalVisible", owner, visible });
      };
      const update = () =>
        change(
          !!(
            element.querySelector("[data-composer-suggestions]:not(:empty)") ||
            body.querySelector(
              ':scope > [data-radix-popper-content-wrapper],:scope > [role="dialog"],:scope > [role="alertdialog"]'
            )
          )
        );
      const observer = new MutationObserver(update);
      observer.observe(body, { childList: true });
      observer.observe(element, { childList: true, subtree: true });
      update();
      return () => {
        observer.disconnect();
        change(false);
      };
    },
    [dispatch]
  );
}
