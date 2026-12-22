/** npm lockfile inventory, CycloneDX SBOM and an opt-in OSV.dev advisory lookup. */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Sink } from "./types.js";

export interface Dependency { name: string; version: string; license?: string; integrity?: string; installScript: boolean }

export async function readLockfile(projectRoot: string, sink: Sink): Promise<Dependency[]> {
  let raw: string;
  try { raw = await readFile(path.join(projectRoot, "package-lock.json"), "utf8"); }
  catch {
    sink.gap("Dependencies not analysed: only package-lock.json is supported and none was found");
    return [];
  }
  let packages: Record<string, any>;
  try { packages = JSON.parse(raw).packages; } catch { packages = undefined as never; }
  if (!packages) {
    sink.gap("package-lock.json is unreadable or older than lockfileVersion 2");
    return [];
  }
  const deps: Dependency[] = [];
  for (const [key, p] of Object.entries(packages)) {
    if (!key.includes("node_modules/") || p.link) continue;
    const name: string = p.name ?? key.slice(key.lastIndexOf("node_modules/") + 13);
    deps.push({ name, version: p.version, license: p.license, integrity: p.integrity, installScript: !!p.hasInstallScript });
    const at = `${name}@${p.version}`;
    if (p.hasInstallScript) sink.add("DEP-INSTALL-SCRIPT", "package-lock.json", undefined, at);
    if (!p.integrity && !p.inBundle) sink.add("DEP-NO-INTEGRITY", "package-lock.json", undefined, at);
  }
  return deps;
}

/** Sends package names and versions to api.osv.dev, so it only runs when asked for. */
export async function queryOsv(deps: Dependency[], sink: Sink, fetcher: typeof fetch = fetch): Promise<void> {
  try {
    for (let i = 0; i < deps.length; i += 500) {
      const batch = deps.slice(i, i + 500);
      const response = await fetcher("https://api.osv.dev/v1/querybatch", {
        method: "POST",
        signal: AbortSignal.timeout(30_000),
        body: JSON.stringify({ queries: batch.map((d) => ({ package: { ecosystem: "npm", name: d.name }, version: d.version })) }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const { results } = (await response.json()) as { results: { vulns?: { id: string }[] }[] };
      results.forEach((result, j) => {
        for (const v of result.vulns ?? []) {
          sink.add(v.id.startsWith("MAL-") ? "DEP-MALICIOUS" : "DEP-VULNERABLE", "package-lock.json", undefined,
            `${batch[j]!.name}@${batch[j]!.version}: https://osv.dev/${v.id}`);
        }
      });
    }
  } catch (e) {
    sink.gap(`OSV advisory lookup failed: ${(e as Error).message}`);
  }
}

export function toSbom(deps: Dependency[]) {
  return {
    bomFormat: "CycloneDX",
    specVersion: "1.5",
    version: 1,
    components: deps.map((d) => ({
      type: "library", name: d.name, version: d.version,
      purl: `pkg:npm/${d.name.replace(/^@/, "%40")}@${d.version}`,
      ...(d.license ? { licenses: [{ expression: d.license }] } : {}),
    })),
  };
}
