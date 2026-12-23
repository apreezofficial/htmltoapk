/**
 * Runs each build in its own process group with its own temporary and state directories,
 * so a crash, memory blow-up or hang ends with that build and leaves nothing behind.
 * This is process isolation, not a security sandbox: the container provides the boundary.
 */
import { fork } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BlockedError, CompileError, EnvironmentError, type BuildOptions, type BuildResult, type build } from "@html2apk/builder";
import { ConfigError, IngestError } from "@html2apk/core";

export type WorkerMessage =
  | { type: "progress"; step: string }
  | { type: "done"; result: BuildResult }
  | { type: "error"; name: string; message: string; report?: BuildResult["report"]; reportPath?: string };

const PASS = ["PATH", "HOME", "USER", "LANG", "JAVA_HOME", "ANDROID_HOME", "ANDROID_SDK_ROOT", "ANDROID_USER_HOME", "GRADLE_USER_HOME", "SystemRoot", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "ComSpec", "PATHEXT"];
const ERRORS: Record<string, new (message: string) => Error> = { IngestError, ConfigError, CompileError, EnvironmentError };

export function isolatedBuild(settings: { worker?: string; memoryMb?: number } = {}): typeof build {
  const worker = settings.worker ?? fileURLToPath(new URL("./worker.js", import.meta.url));
  return (options: BuildOptions) => new Promise<BuildResult>((resolve, reject) => {
    const { signal, onProgress, onLog: _onLog, ...plain } = options;
    const jobDir = path.dirname(path.resolve(options.outDir ?? "output"));
    const tmp = path.join(jobDir, "tmp");
    mkdirSync(tmp, { recursive: true });
    const env: NodeJS.ProcessEnv = { TMPDIR: tmp, TEMP: tmp, TMP: tmp, HTML2APK_HOME: path.join(jobDir, "state") };
    for (const key of PASS) if (process.env[key] !== undefined) env[key] = process.env[key];

    const child = fork(worker, [], {
      env, detached: process.platform !== "win32",
      execArgv: [`--max-old-space-size=${settings.memoryMb ?? 1024}`],
      stdio: ["ignore", "inherit", "inherit", "ipc"],
    });
    let outcome: WorkerMessage | undefined;
    let timedOut = false;
    // Negative pid: the whole group, including Gradle and anything it started.
    const killGroup = () => {
      try {
        if (process.platform === "win32") child.kill("SIGKILL");
        else process.kill(-child.pid!, "SIGKILL");
      } catch { /* already gone */ }
    };
    const abort = () => { timedOut = true; killGroup(); };
    signal?.addEventListener("abort", abort, { once: true });
    child.on("message", (message: WorkerMessage) => {
      if (message.type === "progress") onProgress?.(message.step);
      else outcome = message;
    });
    child.on("error", (e) => { killGroup(); reject(new EnvironmentError(`Cannot start the build worker: ${e.message}`)); });
    child.on("exit", () => {
      signal?.removeEventListener("abort", abort);
      killGroup();
    });
    // "close" fires after the IPC channel drains, so the result message has arrived.
    child.on("close", () => {
      if (outcome?.type === "done") return resolve(outcome.result);
      if (outcome?.type === "error") {
        if (outcome.name === "BlockedError") return reject(new BlockedError(outcome.message, outcome.report!, outcome.reportPath!));
        return reject(new (ERRORS[outcome.name] ?? Error)(outcome.message));
      }
      reject(new CompileError(timedOut ? "The build took too long and was stopped." : "The build process stopped unexpectedly."));
    });
    child.send(plain);
  });
}
