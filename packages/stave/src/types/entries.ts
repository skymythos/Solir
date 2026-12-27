export function upsertById<T extends { readonly id: string }>(
  entries: readonly T[],
  entry: T
): readonly T[] {
  const index = entries.findIndex((item) => item.id === entry.id);
  if (index < 0) return [...entries, entry];
  return entries.with(index, entry);
}

export function sortedCatalog<T extends { readonly id: string; readonly name: string }>(
  list: readonly T[],
  item: T
) {
  return [...list.filter((entry) => entry.id !== item.id), item].toSorted((a, b) => {
    const cmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
    if (cmp !== 0) return cmp;
    return a.id.localeCompare(b.id);
  });
}
