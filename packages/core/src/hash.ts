import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import type { AppConfig } from "./config.js";

export interface ManifestEntry { path: string; size: number; sha256: string }

export const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

/** JSON with recursively sorted keys, so equal values always hash equally. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export async function fileManifest(root: string): Promise<ManifestEntry[]> {
  const out: ManifestEntry[] = [];
  async function walk(rel: string): Promise<void> {
    for (const d of await readdir(path.join(root, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) await walk(child);
      else {
        const data = await readFile(path.join(root, child));
        out.push({ path: child, size: data.length, sha256: sha256(data) });
      }
    }
  }
  await walk("");
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** Identifies the content plus every setting that changes what the app may do. */
export function projectHash(files: ManifestEntry[], config: AppConfig): string {
  return sha256(canonicalJson({
    files,
    packageId: config.app.packageId,
    entry: config.source.entry,
    permissions: config.permissions,
    security: config.security,
  }));
}
