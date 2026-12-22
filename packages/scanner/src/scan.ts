import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileManifest, projectHash, sha256, type AppConfig, type ManifestEntry } from "@html2apk/core";
import { queryOsv, readLockfile } from "./dependencies.js";
import { scanHtml } from "./html.js";
import { scanJs } from "./javascript.js";
import { RULES } from "./rules.js";
import { POLICY_VERSION, type Finding, type Report, type Sink, type Verdict } from "./types.js";

const MAX_ANALYSED_BYTES = 10 * 1024 * 1024;
const EXECUTABLE = /\.(apk|aab|dex|jar|so|exe|dll|dylib|sh|bat|wasm)$/i;

export interface ScanOptions { webRoot: string; config: AppConfig; projectRoot?: string; online?: boolean }

export function verdictFor(findings: Finding[], gaps: string[]): Verdict {
  const severe = findings.filter((f) => f.severity === "critical" || f.severity === "high");
  if (severe.some((f) => f.confidence === "high")) return "rejected";
  if (gaps.length) return "incomplete";
  if (severe.length) return "manual_review";
  return findings.some((f) => f.severity === "medium") ? "passed_with_warnings" : "passed";
}

export async function scan(options: ScanOptions): Promise<Report> {
  const { webRoot, config } = options;
  const allowed = config.security.allowedOrigins;
  const findings: Finding[] = [];
  const gaps: string[] = [];
  const seen = new Set<string>();
  const sink: Sink = {
    add(ruleId, file, line, evidence, over) {
      const id = `${ruleId}-${sha256(`${ruleId}\0${file}\0${line}\0${evidence}`).slice(0, 10)}`;
      if (seen.has(id)) return;
      seen.add(id);
      findings.push({ ...RULES[ruleId]!, ...over, id, ruleId, file, ...(line ? { line } : {}), evidence, source: "static-analysis" });
    },
    gap: (message) => void gaps.push(message),
  };

  const files: ManifestEntry[] = await fileManifest(webRoot);
  for (const { path: file, size } of files) {
    if (EXECUTABLE.test(file)) sink.add("CONTENT-EXECUTABLE", file, undefined, `${size} bytes`);
    const isHtml = /\.(x?html?|svg)$/i.test(file);
    const isJs = /\.[cm]?js$/i.test(file);
    if (!isHtml && !isJs) continue;
    if (size > MAX_ANALYSED_BYTES) { sink.gap(`${file}: too large to analyse`); continue; }
    try {
      const text = await readFile(path.join(webRoot, file), "utf8");
      if (isHtml) scanHtml(text, file, allowed, sink);
      else scanJs(text, file, 0, allowed, sink);
    } catch (e) {
      // A crash in the analyser must never read as a clean file.
      sink.gap(`${file}: analysis failed (${(e as Error).message})`);
    }
  }

  if (options.projectRoot) {
    const deps = await readLockfile(options.projectRoot, { add: sink.add, gap: (m) => sink.gap(m) });
    if (options.online && deps.length) await queryOsv(deps, sink);
  }

  return {
    project: config.app.name,
    projectHash: projectHash(files, config),
    policyVersion: POLICY_VERSION,
    scannedAt: new Date().toISOString(),
    filesScanned: files.length,
    findings,
    gaps,
    verdict: verdictFor(findings, gaps),
  };
}
