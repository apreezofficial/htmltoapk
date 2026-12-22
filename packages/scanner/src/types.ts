export type Severity = "info" | "low" | "medium" | "high" | "critical";
export type Confidence = "low" | "medium" | "high";
export type Verdict = "passed" | "passed_with_warnings" | "manual_review" | "rejected" | "incomplete";

/** Bump whenever rules or verdict logic change: exceptions are bound to this. */
export const POLICY_VERSION = "2026.12.1";

export interface Rule {
  title: string;
  category: "html" | "javascript" | "network" | "dependency" | "content" | "permissions";
  severity: Severity;
  confidence: Confidence;
  impact: string;
  remediation: string;
}

export interface Finding extends Rule {
  id: string;
  ruleId: string;
  file: string;
  line?: number;
  evidence: string;
  source: string;
}

export interface Report {
  project: string;
  projectHash: string;
  policyVersion: string;
  scannedAt: string;
  filesScanned: number;
  findings: Finding[];
  /** Reasons the scan could not cover everything. Any entry forbids a passing verdict. */
  gaps: string[];
  verdict: Verdict;
}

export interface Sink {
  /** Records a finding; `over` adjusts the rule's default severity or confidence. */
  add(ruleId: string, file: string, line: number | undefined, evidence: string, over?: Partial<Rule>): void;
  gap(message: string): void;
}
