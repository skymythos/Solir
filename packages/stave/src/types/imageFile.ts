const maximumFileStem = 56;

export function imageFileName(name: string, url: string) {
  const type = /^data:image\/(png|jpeg|jpg|webp|gif|bmp|avif);base64,/iu
    .exec(url)?.[1]
    ?.toLowerCase();
  if (!type) return "";
  const ext = (type === "jpeg" && "jpg") || type;
  const stem = Array.from(
    name
      .replace(/\.[^.]+$/u, "")
      .replace(/[^\p{Letter}\p{Number}._ -]/gu, "-")
      .replace(/^[ .]+|[ .]+$/gu, "")
  )
    .slice(0, maximumFileStem)
    .join("");
  return (stem || "Image") + "." + ext;
}
