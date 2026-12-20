export function browserNotes(body: string): string[] | undefined {
  if (!body.startsWith("Browser UI Annotations (")) return;
  const [header, ...sections] = body.split(/\n\n(?=\d+\. Page: )/);
  if (!sections.length || header !== `Browser UI Annotations (${sections.length}):`) return;
  const notes: string[] = [];
  for (const section of sections) {
    if (!section.startsWith(`${notes.length + 1}. Page: `)) return;
    const [context, ...parts] = section.split("\n   Note: ");
    const note = parts.join("\n   Note: ");
    if (!context?.includes("\n   Element: <") || !note.trim()) return;
    notes.push(note);
  }
  return notes;
}
