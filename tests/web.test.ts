import { mkdtemp, writeFile } from "node:fs/promises";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { IngestError } from "@html2apk/core";
import { createWebServer } from "@html2apk/web";
import { isolatedBuild } from "../packages/web/src/isolate.js";

const server = createWebServer({ maxUpload: 100, build: (async () => { throw new Error("not reached"); }) as never });
let base: string;
beforeAll(async () => {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); });

const post = (query: string, body: string, headers: Record<string, string> = { "X-Html2apk": "1" }) =>
  fetch(`${base}/api/builds?${query}`, { method: "POST", body, headers });

describe("web converter", () => {
  it("serves the page with a strict content policy", async () => {
    const res = await fetch(base);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toContain("default-src 'self'");
  });
  it("refuses builds started without the custom header", async () => {
    expect((await post("filename=a.html", "<p>", {})).status).toBe(403);
  });
  it("refuses other host names", async () => {
    const status = await new Promise((done) => {
      request(base, { headers: { host: "evil.example" } }, (res) => { res.resume(); done(res.statusCode); }).end();
    });
    expect(status).toBe(403);
  });
  it("refuses unsupported and oversized uploads", async () => {
    expect((await post("filename=a.exe", "x")).status).toBe(400);
    expect((await post("filename=a.html", "x".repeat(200))).status).toBe(413);
  });
  it("does not serve arbitrary files or unknown builds", async () => {
    expect((await fetch(`${base}/..%2Fpackage.json`)).status).toBe(404);
    expect((await fetch(`${base}/api/builds/00000000-0000-0000-0000-000000000000/apk`)).status).toBe(404);
  });
});

async function serve(options: Parameters<typeof createWebServer>[0]) {
  const s = createWebServer(options);
  await new Promise<void>((done) => s.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, close: () => s.close() };
}

describe("hosted limits", () => {
  const failing = (async () => { throw new Error("stub"); }) as never;
  const upload = (url: string, forwarded: string) =>
    fetch(`${url}/api/builds?filename=a.html`, { method: "POST", body: "<p>", headers: { "X-Html2apk": "1", "X-Forwarded-For": forwarded } });
  const settle = () => new Promise((done) => setTimeout(done, 100));

  it("answers a configured public host name", async () => {
    const s = await serve({ hosts: ["apk.example.test"], build: failing });
    const status = await new Promise((done) => {
      request(s.url, { headers: { host: "apk.example.test" } }, (res) => { res.resume(); done(res.statusCode); }).end();
    });
    expect(status).toBe(200);
    s.close();
  });
  it("limits builds per client behind a proxy", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const s = await serve({ trustProxy: true, buildsPerHour: 1, build: failing });
    expect((await upload(s.url, "203.0.113.1")).status).toBe(202);
    await settle();
    expect((await upload(s.url, "203.0.113.1")).status).toBe(429);
    expect((await upload(s.url, "203.0.113.2")).status).toBe(202);
    s.close();
    vi.restoreAllMocks();
  });
  it("forgets finished builds after the expiry time", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const s = await serve({ ttlMs: 200, build: failing });
    const { id } = (await (await upload(s.url, "")).json()) as { id: string };
    expect((await fetch(`${s.url}/api/builds/${id}`)).status).toBe(200);
    await new Promise((done) => setTimeout(done, 500));
    expect((await fetch(`${s.url}/api/builds/${id}`)).status).toBe(404);
    s.close();
    vi.restoreAllMocks();
  });
});

describe("isolated build process", () => {
  const worker = async (body: string) => {
    const file = path.join(await mkdtemp(path.join(tmpdir(), "h2a-worker-")), "worker.mjs");
    await writeFile(file, body);
    return { file, outDir: path.join(path.dirname(file), "job", "output") };
  };
  it("returns typed errors and does not pass secrets on", async () => {
    process.env.H2A_TEST_SECRET = "x";
    const w = await worker(`process.once("message", () => process.send({ type: "error", name: "IngestError", message: String(process.env.H2A_TEST_SECRET) }, () => process.disconnect()));`);
    await expect(isolatedBuild({ worker: w.file })({ input: "a", outDir: w.outDir })).rejects.toSatisfy((e) => e instanceof IngestError && e.message === "undefined");
    delete process.env.H2A_TEST_SECRET;
  });
  it("stops a build that runs too long", async () => {
    const w = await worker("setInterval(() => {}, 1000);");
    await expect(isolatedBuild({ worker: w.file })({ input: "a", outDir: w.outDir, signal: AbortSignal.timeout(300) })).rejects.toThrow("too long");
  });
});
