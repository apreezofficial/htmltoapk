import { generateKeyPairSync } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { describe, expect, it } from "vitest";
import yazl from "yazl";
import {
  DEFAULT_LIMITS, extractZip, fileManifest, projectHash, resolveConfig, signException,
  stageProject, verifyException, type ExceptionGrant,
} from "@html2apk/core";

const tmp = () => mkdtemp(path.join(tmpdir(), "h2a-test-"));
async function tree(files: Record<string, string>) {
  const dir = await tmp();
  for (const [name, body] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await writeFile(path.join(dir, name), body);
  }
  return dir;
}
const config = () => resolveConfig({ schemaVersion: 1, app: { name: "T", packageId: "com.example.t" } });

describe("config", () => {
  it("applies least-privilege defaults", async () => {
    expect(Object.values((await config()).permissions).every((v) => v === false)).toBe(true);
  });
  it.each(["com", "Com.Example.App", "com.example.app;rm", "com.1x.app"])("rejects package id %s", async (id) => {
    await expect(resolveConfig({ schemaVersion: 1, app: { name: "T", packageId: id } })).rejects.toThrow("Invalid configuration");
  });
});

describe("staging", () => {
  it("leaves out secrets and dependency folders", async () => {
    const dir = await tree({ "index.html": "<p>", ".env": "X=1", "release.jks": "k", "node_modules/a/i.js": "1" });
    const staged = await stageProject(dir, await tmp());
    expect((await fileManifest(staged.webRoot)).map((f) => f.path)).toEqual(["index.html"]);
  });
  it("rejects symlinks", async () => {
    const dir = await tree({ "index.html": "<p>" });
    await symlink("/etc/hosts", path.join(dir, "hosts.txt"));
    await expect(stageProject(dir, await tmp())).rejects.toThrow("Symbolic links");
  });
  it("uses a framework's build output, never its source index.html", async () => {
    const pkg = JSON.stringify({ devDependencies: { vite: "1" } });
    const dir = await tree({ "package.json": pkg, "index.html": "source" });
    await expect(stageProject(dir, await tmp())).rejects.toThrow("Run your project's build first");
    await mkdir(path.join(dir, "dist"));
    await writeFile(path.join(dir, "dist/index.html"), "built");
    expect((await stageProject(dir, await tmp())).framework).toBe("vite");
  });
  it("rejects an entry outside the project", async () => {
    const dir = await tree({ "index.html": "<p>" });
    await expect(stageProject(dir, await tmp(), { entry: "../x.html" })).rejects.toThrow("Entry file not found");
  });
});

describe("zip extraction", () => {
  async function zipOf(entries: [string, Buffer | string][]) {
    const file = path.join(await tmp(), "a.zip");
    const zip = new yazl.ZipFile();
    for (const [name, body] of entries) zip.addBuffer(Buffer.from(body), name);
    zip.end();
    await pipeline(zip.outputStream, createWriteStream(file));
    return file;
  }
  it("extracts a normal archive", async () => {
    const staged = await stageProject(await zipOf([["site/index.html", "<p>"]]), await tmp());
    expect(staged.entry).toBe("index.html");
  });
  it("stops zip bombs", async () => {
    const file = await zipOf([["big.txt", Buffer.alloc(5 * 1024 * 1024)]]);
    await expect(extractZip(file, await tmp())).rejects.toThrow("compression ratio");
  });
  it("enforces the total size limit", async () => {
    const file = await zipOf([["a.txt", "x".repeat(100)]]);
    await expect(extractZip(file, await tmp(), { ...DEFAULT_LIMITS, maxTotalBytes: 10 })).rejects.toThrow("size limit");
  });
});

describe("signed exceptions", () => {
  const pair = () => generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const maintainer = pair();
  const grant = (over: Partial<ExceptionGrant> = {}): ExceptionGrant => ({
    type: "html2apk.scan-exception", version: 1, projectHash: "abc", policyVersion: "1", ruleIds: ["JS-EVAL"],
    issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), reason: "reviewed", ...over,
  });
  const check = (token: string, keys = [maintainer.publicKey]) =>
    verifyException(token, { projectHash: "abc", policyVersion: "1" }, keys);

  it("accepts a valid grant", () => expect(check(signException(grant(), maintainer.privateKey)).ok).toBe(true));
  it("rejects a self-signed grant", () => expect(check(signException(grant(), pair().privateKey)).ok).toBe(false));
  it("rejects everything when no key is trusted", () => expect(check(signException(grant(), maintainer.privateKey), []).ok).toBe(false));
  it("rejects another project", () => expect(check(signException(grant({ projectHash: "zzz" }), maintainer.privateKey)).ok).toBe(false));
  it("rejects an expired grant", () => {
    const old = grant({ issuedAt: "2020-01-01T00:00:00Z", expiresAt: "2020-01-02T00:00:00Z" });
    expect(check(signException(old, maintainer.privateKey))).toMatchObject({ ok: false, error: "exception has expired" });
  });
  it("rejects a tampered payload", () => {
    const [, sig] = signException(grant(), maintainer.privateKey).split(".");
    const forged = Buffer.from(JSON.stringify(grant({ ruleIds: ["ALL"] }))).toString("base64url");
    expect(check(`${forged}.${sig}`).ok).toBe(false);
  });
  it("changes the project hash when content or permissions change", async () => {
    const c = await config();
    const files = [{ path: "index.html", size: 1, sha256: "a" }];
    const base = projectHash(files, c);
    expect(projectHash([{ ...files[0]!, sha256: "b" }], c)).not.toBe(base);
    expect(projectHash(files, { ...c, permissions: { ...c.permissions, camera: true } })).not.toBe(base);
  });
});
