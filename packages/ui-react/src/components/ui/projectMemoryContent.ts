const heading = "## Project memory <!-- solir:memory:v1 -->";
const goalHeading = "## Project goal <!-- solir:goal:v1 -->";
const separator = "\n\n";
const goalHeader = goalHeading + "\n> ";
export const projectGoalLimit = 1000;

export interface ProjectKnowledge {
  readonly goal?: string;
  readonly instructions: string;
  readonly notes: string;
}

function splitNotes(content: string) {
  const match =
    /(?:^|\r?\n(?:\r?\n)?)## Project memory <!-- solir:memory:v1 -->(?:\r?\n(?:\r?\n)?|$)/.exec(
      content
    );
  if (!match) return { instructions: content, notes: "" };
  return {
    instructions: content.slice(0, match.index),
    notes: content.slice(match.index + match[0].length),
  };
}

export function splitKnowledge(content: string): ProjectKnowledge {
  const parts = splitNotes(content);
  if (!parts.instructions.startsWith(goalHeader)) return parts;
  const [block, ...rest] = parts.instructions.slice(goalHeader.length).split(separator);
  if (!block || block.replaceAll("\n> ", "").includes("\n")) return parts;
  return {
    goal: block.replaceAll("\n> ", "\n"),
    instructions: rest.join(separator),
    notes: parts.notes,
  };
}

export function reservedHeading(text: string) {
  return text.split(/\r?\n/).some((line) => line === heading || line === goalHeading);
}

export function joinKnowledge({ goal, instructions, notes }: ProjectKnowledge) {
  const brief = goal?.trim().replaceAll("\r\n", "\n");
  return [
    brief && goalHeader + brief.replaceAll("\n", "\n> "),
    instructions,
    notes && heading + separator + notes,
  ]
    .filter(Boolean)
    .join(separator);
}

export function appendDecision(content: string, note: string) {
  const existing = splitKnowledge(content);
  return joinKnowledge({
    ...existing,
    notes: [existing.notes, note].filter(Boolean).join(separator),
  });
}
