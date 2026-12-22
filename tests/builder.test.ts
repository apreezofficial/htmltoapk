import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveConfig } from "@html2apk/core";
import { androidString, assertApk, buildEnv, loadConfig, manifest, Scanner } from "@html2apk/builder";

const make = (over: object = {}) => resolveConfig({ schemaVersion: 1, app: { name: "T", packageId: "com.example.t" }, ...over });

describe("generated project", () => {
  it("requests no permissions by default and exports only the launcher", async () => {
    const xml = manifest(await make());
    expect(xml).not.toContain("uses-permission");
    expect(xml.match(/android:exported="true"/g)).toHaveLength(1);
    expect(xml).toContain('android:usesCleartextTraffic="false"');
  });
  it("adds only the configured permissions", async () => {
    const xml = manifest(await make({ permissions: { camera: true } }));
    expect(xml.match(/uses-permission/g)).toHaveLength(1);
  });
  it("escapes app names for Android resources", () => {
    expect(androidString(`@Bob's <"app">`)).toBe(`\\@Bob\\'s &lt;\\"app\\"&gt;`);
  });
  it("does not pass unrelated secrets to Gradle", () => {
    const env = buildEnv({ gradle: "gradle" }, false, { PATH: "/bin", AWS_SECRET_ACCESS_KEY: "x", HTML2APK_KEYSTORE_PASSWORD: "p" });
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(env.HTML2APK_KEYSTORE_PASSWORD).toBeUndefined();
  });
  it("rejects an APK with an unexpected permission", () => {
    const info = { packageId: "a.b", versionName: "1", debuggable: false, permissions: ["android.permission.CAMERA"] };
    expect(() => assertApk(info, { packageId: "a.b", permissions: [], release: false })).toThrow("not configured");
  });
});

describe("programmatic API", () => {
  it("scans a folder", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "h2a-api-"));
    await writeFile(path.join(dir, "index.html"), "<h1>hi</h1>");
    expect((await new Scanner().scan(dir)).verdict).toBe("passed");
  });
});

describe("output location", () => {
  it("defaults to ./output where the command runs, never inside the source", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "h2a-out-"));
    expect((await loadConfig({ input: dir })).outputDir).toBe(path.resolve("output"));
    expect((await loadConfig({ input: dir, outDir: path.join(dir, "x") })).outputDir).toBe(path.join(dir, "x"));
  });
});
