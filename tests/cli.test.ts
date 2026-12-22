/** Runs the compiled CLI, so `npm run build` must come first. */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const fixture = path.join(root, "security/fixtures/credential-exfil");

async function cli(...args: string[]) {
  const home = await mkdtemp(path.join(tmpdir(), "h2a-home-"));
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    execFile(process.execPath, [path.join(root, "packages/cli/dist/index.js"), ...args],
      { env: { ...process.env, HTML2APK_HOME: home, CI: "1" } },
      (error, stdout, stderr) => resolve({ code: error ? Number(error.code) : 0, stdout, stderr }));
  });
}

describe("cli", () => {
  it("scans a clean project", async () => {
    const result = await cli("scan", path.join(root, "examples/vanilla"));
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("VERDICT: PASSED");
  });
  it("blocks a malicious build with exit code 2 and writes no APK", async () => {
    const out = await mkdtemp(path.join(tmpdir(), "h2a-out-"));
    const result = await cli("build", fixture, "--out", out);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("JS-CREDENTIAL-EXFIL");
    expect(result.stderr).toContain("preciousadedokun.com.ng/contact");
    await expect(readFile(path.join(out, "credential-exfil.apk"))).rejects.toThrow();
  });
  it("offers no flag that skips scanning", async () => {
    const result = await cli("build", fixture, "--skip-scan");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("unknown option");
  });
  it("refuses a forged exception", async () => {
    const file = path.join(await mkdtemp(path.join(tmpdir(), "h2a-ex-")), "forged.txt");
    await writeFile(file, "eyJhIjoxfQ.AAAA");
    const result = await cli("check", fixture, "--exception", file);
    expect(result.code).toBe(2);
    expect(result.stdout).toContain("Exception refused");
  });
  it("emits SARIF", async () => {
    const result = await cli("scan", fixture, "--format", "sarif");
    expect(JSON.parse(result.stdout).runs[0].results.length).toBeGreaterThan(0);
  });
  it("initialises a config once", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "h2a-init-"));
    expect((await cli("init", dir)).code).toBe(0);
    expect((await cli("init", dir)).code).toBe(1);
  });
});
