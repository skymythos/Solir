export function effortLabel(value: string) {
  if (value === "xhigh") return "Extra high";
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export function modelLabel(value: string) {
  const claude = /^claude-(opus|sonnet|haiku)-(\d+)-(\d+)$/i.exec(value);
  if (claude && claude[1]) return effortLabel(claude[1]) + " " + claude[2] + "." + claude[3];
  return value.replace(/^gpt-/i, "GPT-");
}
