import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWebServer } from "@html2apk/web";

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
