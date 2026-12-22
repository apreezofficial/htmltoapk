#!/usr/bin/env node
// Maintainer-only tool for signing scan exceptions. The private key never enters the repository.
//   node scripts/maintainer.mjs keygen
//   node scripts/maintainer.mjs sign --hash <projectHash> --rules A,B --days 7 --reason "..." > exception.txt
import { generateKeyPairSync } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { signException } from "../packages/core/dist/index.js";
import { POLICY_VERSION, RULES } from "../packages/scanner/dist/index.js";

const keyFile = process.env.HTML2APK_MAINTAINER_KEY ?? path.join(homedir(), ".html2apk-maintainer", "ed25519.pem");
const trustedFile = new URL("../packages/core/trusted-keys.json", import.meta.url);
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { hash: { type: "string" }, rules: { type: "string" }, days: { type: "string", default: "7" }, reason: { type: "string" } },
});

if (positionals[0] === "keygen") {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  await mkdir(path.dirname(keyFile), { recursive: true, mode: 0o700 });
  await writeFile(keyFile, privateKey, { mode: 0o600, flag: "wx" });
  const trusted = JSON.parse(await readFile(trustedFile, "utf8"));
  trusted.keys.push(publicKey);
  await writeFile(trustedFile, `${JSON.stringify(trusted, null, 2)}\n`);
  console.log(`Private key: ${keyFile} (back it up, never share it)\nPublic key added to packages/core/trusted-keys.json. Commit that file.`);
} else if (positionals[0] === "sign") {
  const ruleIds = (values.rules ?? "").split(",").filter(Boolean);
  const days = Number(values.days);
  const unknown = ruleIds.filter((r) => !RULES[r]);
  if (!/^[0-9a-f]{64}$/.test(values.hash ?? "") || !ruleIds.length || unknown.length || !values.reason || !(days > 0 && days <= 90)) {
    console.error(`sign needs --hash, --rules, --reason and --days (1-90).${unknown.length ? ` Unknown rules: ${unknown}` : ""}`);
    process.exit(1);
  }
  const now = Date.now();
  console.log(signException({
    type: "html2apk.scan-exception", version: 1, projectHash: values.hash, policyVersion: POLICY_VERSION, ruleIds,
    issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + days * 86_400_000).toISOString(), reason: values.reason,
  }, await readFile(keyFile, "utf8")));
} else {
  console.error("Usage: maintainer.mjs keygen | sign");
  process.exit(1);
}
