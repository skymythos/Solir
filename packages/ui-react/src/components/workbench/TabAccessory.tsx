import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

export const TabAccessoryTarget = createContext<HTMLDivElement | null | undefined>(undefined);

export function TabAccessory({ children }: { children: ReactNode }) {
  const slot = useContext(TabAccessoryTarget);
  if (slot === undefined)
    return <div className="flex shrink-0 items-center justify-end gap-0.5 px-2">{children}</div>;
  if (!slot) return null;
  return createPortal(children, slot);
}
