/** Matches a local audio file name without a path. */
export const soundFileName = /^[^\\/:*?"<>|\x00-\x1f]{1,200}\.(mp3|wav|ogg)$/i;

/** Names a missing installed sound without displaying the stored key or a path. */
export function missingSoundLabel(value) {
  const [source, name, extra] = typeof value === "string" ? value.split(":") : [];
  return (source === "windows" || source === "copilot") && extra === undefined && soundFileName.test(name)
    ? `${name} (missing)` : "Sound unavailable";
}
