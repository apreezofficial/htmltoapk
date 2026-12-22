import { EXCEPTION_CONTACT_URL, TOOL_NAME, TOOL_VERSION } from "@html2apk/core";
import type { Finding, Report } from "./types.js";

const LABEL = {
  passed: "PASSED", passed_with_warnings: "PASSED WITH WARNINGS", manual_review: "MANUAL REVIEW REQUIRED",
  rejected: "REJECTED", incomplete: "SCAN INCOMPLETE",
} as const;
const DISCLAIMER = "Automated scanning cannot guarantee that an application is safe or lawful.";
/** Terminal output must not execute escape sequences taken from scanned files. */
const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ");

export function toText(report: Report): string {
  const lines = [`Security scan: ${clean(report.project)}`, `Policy ${report.policyVersion}, ${report.filesScanned} files`, ""];
  for (const f of report.findings) {
    const tag = f.severity === "critical" || f.severity === "high" ? "FAIL" : f.severity === "medium" ? "WARN" : "INFO";
    lines.push(`[${tag}] ${f.ruleId} ${f.title} (${f.severity}, ${f.confidence} confidence)`,
      `       ${clean(f.file)}${f.line ? `:${f.line}` : ""}  ${clean(f.evidence)}`, `       Fix: ${f.remediation}`);
  }
  for (const gap of report.gaps) lines.push(`[GAP]  ${clean(gap)}`);
  if (!report.findings.length && !report.gaps.length) lines.push("[PASS] No findings");
  lines.push("", `VERDICT: ${LABEL[report.verdict]}`);
  if (report.verdict === "rejected" || report.verdict === "manual_review") {
    lines.push(`Think this is a false positive? Request a review: ${EXCEPTION_CONTACT_URL}`);
  }
  lines.push(DISCLAIMER);
  return lines.join("\n");
}

const LEVEL = { critical: "error", high: "error", medium: "warning", low: "note", info: "note" } as const;

export function toSarif(report: Report) {
  const rules = [...new Map(report.findings.map((f) => [f.ruleId, f])).values()];
  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [{
      tool: { driver: { name: TOOL_NAME, version: TOOL_VERSION, rules: rules.map((f) => ({ id: f.ruleId, shortDescription: { text: f.title }, help: { text: f.remediation } })) } },
      invocations: [{ executionSuccessful: report.gaps.length === 0 }],
      results: report.findings.map((f) => ({
        ruleId: f.ruleId,
        level: LEVEL[f.severity],
        message: { text: `${f.title}: ${f.evidence}` },
        partialFingerprints: { findingId: f.id },
        locations: [{ physicalLocation: { artifactLocation: { uri: encodeURI(f.file) }, ...(f.line ? { region: { startLine: f.line } } : {}) } }],
      })),
    }],
  };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const row = (f: Finding) =>
  `<tr><td>${esc(f.severity)}</td><td>${esc(f.ruleId)}<br><small>${esc(f.title)}</small></td><td>${esc(f.file)}${f.line ? `:${f.line}` : ""}<br><code>${esc(f.evidence)}</code></td><td>${esc(f.impact)}<br>${esc(f.remediation)}</td></tr>`;

export function toHtml(report: Report): string {
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Security report</title><style>body{font:14px system-ui;margin:2rem}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:6px;text-align:left;vertical-align:top}code{word-break:break-all}</style>
<h1>${esc(report.project)}: ${LABEL[report.verdict]}</h1>
<p>Policy ${esc(report.policyVersion)} · ${report.filesScanned} files · ${esc(report.scannedAt)}<br>Project hash <code>${report.projectHash}</code></p>
${report.gaps.map((g) => `<p><b>Gap:</b> ${esc(g)}</p>`).join("")}
<table><tr><th>Severity</th><th>Rule</th><th>Where</th><th>Impact and fix</th></tr>${report.findings.map(row).join("")}</table>
<p>${DISCLAIMER}</p>`;
}
