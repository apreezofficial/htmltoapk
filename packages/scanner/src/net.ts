export type UrlKind = "local" | "allowed" | "external" | "insecure" | "unknown";

export function classifyUrl(url: string | undefined, allowed: readonly string[]): UrlKind {
  if (url === undefined) return "unknown";
  const trimmed = url.trim();
  if (/^(http|ws):\/\//i.test(trimmed)) return "insecure";
  if (/^(https|wss):\/\//i.test(trimmed) || trimmed.startsWith("//")) {
    try {
      const origin = new URL(trimmed, "https://x.invalid").origin.replace(/^wss:/, "https:");
      return allowed.includes(origin) ? "allowed" : "external";
    } catch { return "unknown"; }
  }
  return /^(data|blob|javascript|mailto|tel):/i.test(trimmed) ? "unknown" : "local";
}
