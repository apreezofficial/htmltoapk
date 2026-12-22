import { trustedMaintainerKeys, verifyException, EXCEPTION_CONTACT_URL } from "@html2apk/core";
import type { Finding, Report } from "./types.js";

export interface Decision {
  allowed: boolean;
  message: string;
  /** Findings waived by a signed exception. */
  waived: Finding[];
}

const blocks = (f: Finding) => f.severity === "critical" || f.severity === "high";

/**
 * Rejected and incomplete scans never build. Manual review blocks release builds.
 * A signed exception can waive named rules; it cannot waive an incomplete scan.
 */
export async function authorizeBuild(
  report: Report,
  options: { release: boolean; exception?: string; trustedKeys?: string[] },
): Promise<Decision> {
  const contact = `To request an exception, contact ${EXCEPTION_CONTACT_URL}\nand include this project hash: ${report.projectHash}`;
  const deny = (why: string): Decision => ({ allowed: false, waived: [], message: `Build blocked: ${why}\n${contact}` });

  if (report.gaps.length) return deny("the security scan is incomplete.");
  const needsException = report.verdict === "rejected" || (report.verdict === "manual_review" && options.release);
  if (!needsException) {
    const message = report.verdict === "manual_review"
      ? "Debug build allowed, but findings need manual review. A release build would be blocked."
      : "Security scan passed.";
    return { allowed: true, waived: [], message };
  }
  const why = report.verdict === "rejected" ? "the security scan rejected this project." : "findings require manual review.";
  if (!options.exception) return deny(why);

  const result = verifyException(options.exception,
    { projectHash: report.projectHash, policyVersion: report.policyVersion },
    options.trustedKeys ?? (await trustedMaintainerKeys()));
  if (!result.ok) return deny(`${why} Exception refused: ${result.error}.`);
  const blocking = report.findings.filter(blocks);
  const remaining = blocking.filter((f) => !result.grant.ruleIds.includes(f.ruleId));
  if (remaining.length) return deny(`${why} The exception does not cover: ${[...new Set(remaining.map((f) => f.ruleId))].join(", ")}.`);
  return { allowed: true, waived: blocking, message: `Allowed by signed exception until ${result.grant.expiresAt}: ${result.grant.reason}` };
}
