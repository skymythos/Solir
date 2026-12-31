import { Box, Layers2, PanelsTopLeft } from "lucide-react";
import { cn } from "../../lib/utils";

const marks = [
  [PanelsTopLeft, "text-[#587797] dark:text-[#94b3ce]"],
  [Box, "text-[#527b73] dark:text-[#91b8ae]"],
  [Layers2, "text-[#7164a5] dark:text-[#b1a5da]"],
] as const;

function projectMark(name: string) {
  let hash = 0;
  for (const character of name.normalize().toLowerCase()) {
    hash = (Math.imul(hash, 31) + character.charCodeAt(0)) >>> 0;
  }
  return marks[hash % marks.length] ?? marks[0];
}

export function ProjectMark({ name }: { readonly name: string }) {
  const [Icon, tint] = projectMark(name);
  return <Icon aria-hidden="true" strokeWidth={1.75} className={cn("size-4 shrink-0", tint)} />;
}
