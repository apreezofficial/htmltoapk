import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { TOOL_VERSION, fileManifest, sha256 } from "@html2apk/core";
import { authorizeBuild, POLICY_VERSION, toHtml, type Decision, type Report } from "@html2apk/scanner";
import { findToolchain, type Toolchain } from "./env.js";
import { generateProject, requestedPermissions } from "./generate.js";
import { dataDir, saveRecord } from "./history.js";
import { withProject, type ProjectOptions } from "./project.js";
import { assertApk, assertAssetsMatch, inspectApk } from "./verify.js";

export interface BuildOptions extends ProjectOptions {
  release?: boolean;
  format?: "apk" | "aab";
  outDir?: string;
  /** Maintainer-signed exception token for a blocked project. */
  exception?: string;
  signal?: AbortSignal;
  /** For servers: no network, no daemon or build cache left behind between builds. */
  hermetic?: boolean;
  onProgress?: (step: string) => void;
  onLog?: (chunk: string) => void;
}

export interface BuildResult { id: string; artifactPath: string; reportPath: string; sha256: string; report: Report; decision: Decision; warnings: string[] }

export class BlockedError extends Error {
  constructor(message: string, readonly report: Report, readonly reportPath: string) { super(message); }
}
export class EnvironmentError extends Error {}
export class CompileError extends Error {}

const PASS_THROUGH = ["PATH", "HOME", "USER", "TMPDIR", "TEMP", "TMP", "LANG", "GRADLE_USER_HOME", "SystemRoot", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "ComSpec", "PATHEXT", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"];

/** Gradle gets an allow-listed environment so unrelated secrets never reach the build. */
export function buildEnv(tools: Toolchain, release: boolean, source = process.env): NodeJS.ProcessEnv {
  const keys = [...PASS_THROUGH, ...(release ? ["HTML2APK_KEYSTORE_PASSWORD", "HTML2APK_KEY_PASSWORD"] : [])];
  const env: NodeJS.ProcessEnv = { JAVA_HOME: tools.javaHome, ANDROID_HOME: tools.sdk };
  for (const key of keys) if (source[key] !== undefined) env[key] = source[key];
  return env;
}

function runGradle(tools: Toolchain, dir: string, task: string, release: boolean, logFile: string, options: BuildOptions): Promise<void> {
  const log = createWriteStream(logFile);
  const win = process.platform === "win32";
  const args = ["-p", win ? `"${dir}"` : dir, `:app:${task}`, "--console=plain", ...(release || options.hermetic ? ["--no-daemon"] : []),
    ...(options.hermetic ? ["--offline", "--no-build-cache", "-Pkotlin.compiler.execution.strategy=in-process"] : [])];
  return new Promise((resolve, reject) => {
    const child = spawn(tools.gradle, args, { env: buildEnv(tools, release), shell: win, ...(options.signal ? { signal: options.signal } : {}) });
    let tail = "";
    const collect = (chunk: Buffer) => {
      log.write(chunk);
      tail = (tail + chunk.toString()).slice(-4000);
      options.onLog?.(chunk.toString());
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.on("error", (e) => log.end(() => reject(e.name === "AbortError" ? new CompileError("Build cancelled") : new EnvironmentError(`Cannot run Gradle: ${e.message}`))));
    child.on("close", (code) => log.end(() =>
      code === 0 ? resolve() : reject(new CompileError(`Gradle failed (exit ${code}). Full log: ${logFile}\n${tail}`))));
  });
}

async function findArtifact(dir: string, format: string): Promise<string> {
  for (const name of await readdir(dir, { recursive: true })) {
    if (name.endsWith(`.${format}`) && !name.includes("unsigned")) return path.join(dir, name);
  }
  throw new CompileError(`Gradle finished but produced no .${format} in ${dir}`);
}

export async function build(options: BuildOptions): Promise<BuildResult> {
  const release = options.release ?? false;
  const format = options.format ?? "apk";
  if (format === "aab" && !release) throw new EnvironmentError("App bundles are release artifacts: add --release.");
  const id = randomUUID();
  const started = Date.now();
  const progress = options.onProgress ?? (() => {});
  const record = { id, project: path.basename(path.resolve(options.input)), date: new Date().toISOString(), toolVersion: TOOL_VERSION, policyVersion: POLICY_VERSION };
  let verdict: string | undefined;

  try {
    progress("Copying and scanning project");
    const result = await withProject(options, async ({ config, configDir, staged, report, slug, warnings, workDir, outputDir: outDir }) => {
      verdict = report.verdict;
      await mkdir(outDir, { recursive: true });
      const reportPath = path.join(outDir, `${slug}.security-report.json`);
      const decision = await authorizeBuild(report, { release, ...(options.exception ? { exception: options.exception } : {}) });
      await writeFile(reportPath, JSON.stringify({ ...report, authorization: { allowed: decision.allowed, message: decision.message } }, null, 2));
      await writeFile(reportPath.replace(/json$/, "html"), toHtml(report));
      if (!decision.allowed) throw new BlockedError(decision.message, report, reportPath);

      if (release && !config.build.signing) throw new EnvironmentError("Release builds need build.signing (your own keystore) in the config.");
      if (release && !process.env.HTML2APK_KEYSTORE_PASSWORD) throw new EnvironmentError("Set HTML2APK_KEYSTORE_PASSWORD for release signing.");
      const tools = await findToolchain();
      if (!tools.sdk || !tools.javaHome) throw new EnvironmentError("Android SDK or JDK not found. Run: html2apk doctor");

      progress("Generating Android project");
      const assets = await fileManifest(staged.webRoot);
      const projectDir = path.join(workDir, "android");
      await generateProject({ dir: projectDir, webRoot: staged.webRoot, config, configDir });

      progress("Compiling (the first build downloads Gradle dependencies)");
      await mkdir(path.join(dataDir(), "logs"), { recursive: true, mode: 0o700 });
      const task = format === "aab" ? "bundleRelease" : release ? "assembleRelease" : "assembleDebug";
      await runGradle(tools, projectDir, task, release, path.join(dataDir(), "logs", `${id}.log`), options);

      progress("Validating artifact");
      const variant = release ? "release" : "debug";
      const built = await findArtifact(path.join(projectDir, "app/build/outputs", format === "aab" ? "bundle" : "apk", variant), format);
      await assertAssetsMatch(built, format === "aab" ? "base/assets/www/" : "assets/www/", assets);
      if (format === "apk") {
        assertApk(await inspectApk(built, tools.sdk, tools.javaHome), { packageId: config.app.packageId, permissions: requestedPermissions(config), release });
      }

      const artifactPath = path.join(outDir, `${slug}.${format}`);
      await copyFile(built, artifactPath);
      const digest = sha256(await readFile(artifactPath));
      await writeFile(`${artifactPath}.sha256`, `${digest}  ${path.basename(artifactPath)}\n`);
      return { id, artifactPath, reportPath, sha256: digest, report, decision, warnings };
    });
    await saveRecord({ ...record, durationMs: Date.now() - started, status: "success", verdict, artifact: result.artifactPath, sha256: result.sha256 });
    return result;
  } catch (e) {
    await saveRecord({
      ...record, durationMs: Date.now() - started, status: e instanceof BlockedError ? "blocked" : "failed",
      ...(verdict ? { verdict } : {}), error: (e as Error).message.slice(0, 500),
    }).catch(() => {});
    throw e;
  }
}
