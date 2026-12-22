/**
 * Maintainer-signed exceptions: the only way past a blocked build in the official tool.
 * An exception is an Ed25519-signed statement naming one project hash, the exact rules
 * it waives and an expiry date. Only public keys live in this repository.
 */
import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export interface ExceptionGrant {
  type: "html2apk.scan-exception";
  version: 1;
  projectHash: string;
  policyVersion: string;
  ruleIds: string[];
  issuedAt: string;
  expiresAt: string;
  reason: string;
}

export type ExceptionResult = { ok: true; grant: ExceptionGrant } | { ok: false; error: string };

const MAX_LIFETIME_MS = 90 * 24 * 60 * 60 * 1000;

export function signException(grant: ExceptionGrant, privateKeyPem: string): string {
  const body = Buffer.from(JSON.stringify(grant)).toString("base64url");
  const signature = sign(null, Buffer.from(body), createPrivateKey(privateKeyPem));
  return `${body}.${signature.toString("base64url")}`;
}

export function verifyException(
  token: string,
  expected: { projectHash: string; policyVersion: string },
  trustedKeys: string[],
  now = new Date(),
): ExceptionResult {
  const [body, signature, extra] = token.trim().split(".");
  if (!body || !signature || extra !== undefined) return { ok: false, error: "malformed exception token" };
  const signed = trustedKeys.some((pem) => {
    try { return verify(null, Buffer.from(body), createPublicKey(pem), Buffer.from(signature, "base64url")); }
    catch { return false; }
  });
  if (!signed) return { ok: false, error: "signature does not match any trusted maintainer key" };

  let g: ExceptionGrant;
  try { g = JSON.parse(Buffer.from(body, "base64url").toString("utf8")); }
  catch { return { ok: false, error: "malformed exception payload" }; }
  if (g.type !== "html2apk.scan-exception" || g.version !== 1 || !Array.isArray(g.ruleIds)) {
    return { ok: false, error: "unsupported exception format" };
  }
  if (g.projectHash !== expected.projectHash) return { ok: false, error: "exception was issued for different project content" };
  if (g.policyVersion !== expected.policyVersion) return { ok: false, error: "exception was issued for a different security policy version" };
  const issued = Date.parse(g.issuedAt);
  const expires = Date.parse(g.expiresAt);
  if (!(expires > now.getTime())) return { ok: false, error: "exception has expired" };
  if (!(issued <= now.getTime() + 60_000 && expires - issued <= MAX_LIFETIME_MS)) {
    return { ok: false, error: "exception has an invalid validity window" };
  }
  return { ok: true, grant: g };
}

/** Keys shipped with the tool. Deliberately not configurable by projects or environment. */
export async function trustedMaintainerKeys(): Promise<string[]> {
  const file = fileURLToPath(new URL("../trusted-keys.json", import.meta.url));
  return (JSON.parse(await readFile(file, "utf8")) as { keys: string[] }).keys;
}
