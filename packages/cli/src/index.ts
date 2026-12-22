#!/usr/bin/env node
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { promisify } from "node:util";
import { Command, CommanderError } from "commander";
import { CONFIG_FILE, ConfigError, IngestError, TOOL_NAME, TOOL_VERSION, defaultPackageId, resolveConfig } from "@html2apk/core";
import { authorizeBuild, toHtml, toSarif, toSbom, toText, readLockfile } from "@html2apk/scanner";
import {
  ANDROID_PERMISSIONS, BlockedError, CompileError, EnvironmentError, build, clearRecords, dataDir, doctor,
  findToolchain, inspectApk, listRecords, sdkTool, slugify, withProject,
} from "@html2apk/builder";

const exec = promisify(execFile);
export const EXIT = { ok: 0, usage: 1, blocked: 2, buildFailed: 3, environment: 4 } as const;

const program = new Command()
  .name(TOOL_NAME).version(TOOL_VERSION)
  .description("Build Android apps from web projects, with a mandatory security scan.")
  .option("--json", "machine-readable output")
  .option("--verbose", "show compiler output")
  .exitOverride();

const json = () => !!program.opts().json;
const print = (value: unknown, text: string) => console.log(json() ? JSON.stringify(value, null, 2) : text);
const projectOptions = (input: string, o: { config?: string; name?: string; id?: string; online?: boolean }) => ({
  input,
  ...(o.config ? { configFile: o.config } : {}),
  ...(o.name ? { name: o.name } : {}),
  ...(o.id ? { packageId: o.id } : {}),
  online: !!o.online,
});

program.command("init [dir]")
  .description(`create ${CONFIG_FILE}`)
  .option("--name <name>").option("--id <packageId>")
  .action(async (dir = ".", o) => {
    let name: string = o.name ?? slugify(path.basename(path.resolve(dir)));
    let packageId: string = o.id ?? defaultPackageId(name);
    if (process.stdin.isTTY && !json() && !process.env.CI) {
      const rl = createInterface({ input: process.stdin, output: process.stderr });
      name = (await rl.question(`App name (${name}): `)) || name;
      packageId = (await rl.question(`Package id (${packageId}): `)) || packageId;
      rl.close();
    }
    const config = { schemaVersion: 1, app: { name, packageId, versionName: "1.0.0", versionCode: 1 } };
    await resolveConfig(config);
    const file = path.join(dir, CONFIG_FILE);
    await writeFile(file, `${JSON.stringify(config, null, 2)}\n`, { flag: "wx" }).catch((e: NodeJS.ErrnoException) => {
      throw e.code === "EEXIST" ? new ConfigError(`${file} already exists`) : e;
    });
    print({ file, config }, `Created ${file}`);
  });

program.command("doctor")
  .description("check the Android toolchain")
  .action(async () => {
    const checks = await doctor();
    print(checks, checks.map((c) => `[${c.ok ? "OK" : c.required ? "MISSING" : "NOTE"}] ${c.name}: ${c.detail}${c.fix ? `\n     ${c.fix}` : ""}`).join("\n"));
    if (checks.some((c) => !c.ok && c.required)) process.exitCode = EXIT.environment;
  });

program.command("scan <input>")
  .description("run the security scan without building")
  .option("-c, --config <file>")
  .option("--online", "also query osv.dev (sends dependency names and versions)")
  .option("--format <format>", "text, json, sarif, html or sbom", "text")
  .option("-o, --output <file>")
  .action(async (input, o) => {
    await withProject(projectOptions(input, o), async ({ report, staged }) => {
      const format: string = json() ? "json" : o.format;
      const render: Record<string, () => Promise<string>> = {
        text: async () => toText(report),
        json: async () => JSON.stringify(report, null, 2),
        sarif: async () => JSON.stringify(toSarif(report), null, 2),
        html: async () => toHtml(report),
        sbom: async () => JSON.stringify(toSbom(staged.projectRoot ? await readLockfile(staged.projectRoot, { add() {}, gap() {} }) : []), null, 2),
      };
      if (!render[format]) throw new ConfigError(`Unknown report format: ${format}`);
      const out = await render[format]();
      if (o.output) await writeFile(o.output, out);
      else console.log(out);
      if (["rejected", "manual_review", "incomplete"].includes(report.verdict)) process.exitCode = EXIT.blocked;
    });
  });

program.command("build <input>")
  .description("scan, then build an APK or app bundle")
  .option("-c, --config <file>").option("--name <name>").option("--id <packageId>")
  .option("--release", "sign with your keystore and optimise")
  .option("--format <format>", "apk or aab", "apk")
  .option("-o, --out <dir>")
  .option("--exception <file>", "maintainer-signed exception for a blocked project")
  .option("--online", "also query osv.dev (sends dependency names and versions)")
  .action(async (input, o) => {
    if (!["apk", "aab"].includes(o.format)) throw new ConfigError("--format must be apk or aab");
    const controller = new AbortController();
    process.once("SIGINT", () => controller.abort());
    const result = await build({
      ...projectOptions(input, o),
      release: !!o.release, format: o.format, signal: controller.signal,
      ...(o.out ? { outDir: o.out } : {}),
      ...(o.exception ? { exception: await readFile(o.exception, "utf8") } : {}),
      onProgress: (step) => console.error(`> ${step}`),
      ...(program.opts().verbose ? { onLog: (chunk: string) => process.stderr.write(chunk) } : {}),
    });
    print(
      { id: result.id, artifact: result.artifactPath, sha256: result.sha256, verdict: result.report.verdict, report: result.reportPath, officiallyVerified: false, warnings: result.warnings },
      [
        ...result.warnings.map((w) => `Warning: ${w}`),
        result.decision.message,
        `Built ${result.artifactPath}`,
        `SHA-256 ${result.sha256}`,
        `Report  ${result.reportPath}`,
        "This is a local build. It carries no official verification attestation.",
      ].join("\n"),
    );
  });

program.command("check <input>")
  .description("report whether a build would be allowed")
  .option("-c, --config <file>").option("--release").option("--exception <file>")
  .action(async (input, o) => {
    await withProject(projectOptions(input, o), async ({ report }) => {
      const decision = await authorizeBuild(report, {
        release: !!o.release, ...(o.exception ? { exception: await readFile(o.exception, "utf8") } : {}),
      });
      print({ allowed: decision.allowed, message: decision.message, projectHash: report.projectHash }, decision.message);
      if (!decision.allowed) process.exitCode = EXIT.blocked;
    });
  });

program.command("permissions <input>")
  .description("list the Android permissions a build would request")
  .option("-c, --config <file>")
  .action(async (input, o) => {
    await withProject(projectOptions(input, o), async ({ config }) => {
      const rows = (Object.keys(ANDROID_PERMISSIONS) as (keyof typeof ANDROID_PERMISSIONS)[])
        .filter((k) => config.permissions[k]).map((k) => ({ permission: k, ...ANDROID_PERMISSIONS[k] }));
      print(rows, rows.length ? rows.map((r) => `${r.permission}: ${r.names.join(", ")}\n  ${r.why}`).join("\n") : "No Android permissions requested.");
    });
  });

async function toolchain() {
  const tools = await findToolchain();
  if (!tools.sdk || !tools.javaHome) throw new EnvironmentError("Android SDK or JDK not found. Run: html2apk doctor");
  return { sdk: tools.sdk, javaHome: tools.javaHome };
}

for (const [name, description] of [["inspect", "show package id, permissions and signer of an APK"], ["verify", "check an APK's signature and checksum"]] as const) {
  program.command(`${name} <apk>`).description(description).action(async (apk) => {
    const { sdk, javaHome } = await toolchain();
    const info = await inspectApk(path.resolve(apk), sdk, javaHome);
    let checksum: string | undefined;
    if (name === "verify") {
      const recorded = (await readFile(`${apk}.sha256`, "utf8").catch(() => "")).split(/\s+/)[0];
      if (recorded) {
        const { createHash } = await import("node:crypto");
        if (createHash("sha256").update(await readFile(apk)).digest("hex") !== recorded) throw new CompileError("Checksum mismatch: the APK differs from its .sha256 file");
        checksum = "matches";
      } else checksum = "no .sha256 file";
    }
    print({ ...info, ...(checksum ? { checksum, officiallyVerified: false } : {}) }, [
      `Package     ${info.packageId} ${info.versionName}`,
      `Signature   valid, certificate ${info.certificateSha256 ?? "unknown"}`,
      `Debuggable  ${info.debuggable}`,
      `Permissions ${info.permissions.join(", ") || "none"}`,
      ...(checksum ? [`Checksum    ${checksum}`, "Official attestation: none"] : []),
    ].join("\n"));
  });
}

async function adb(args: string[]) {
  const { sdk } = await toolchain();
  return (await exec(sdkTool(sdk, "adb"), args).catch((e) => { throw new EnvironmentError(`adb failed: ${e.stderr || e.message}`); })).stdout;
}
const device = (serial?: string) => (serial ? ["-s", serial] : []);

program.command("install <apk>")
  .option("-s, --serial <device>")
  .action(async (apk, o) => {
    await adb([...device(o.serial), "install", "-r", path.resolve(apk)]);
    print({ installed: apk }, `Installed ${apk}`);
  });

program.command("run <apk>")
  .description("install and launch")
  .option("-s, --serial <device>")
  .action(async (apk, o) => {
    const { sdk, javaHome } = await toolchain();
    const { packageId } = await inspectApk(path.resolve(apk), sdk, javaHome);
    await adb([...device(o.serial), "install", "-r", path.resolve(apk)]);
    await adb([...device(o.serial), "shell", "am", "start", "-n", `${packageId}/io.html2apk.runtime.MainActivity`]);
    print({ launched: packageId }, `Launched ${packageId}`);
  });

program.command("history")
  .description("local build history")
  .option("--clear", "delete it")
  .action(async (o) => {
    if (o.clear) { await clearRecords(); return print({ cleared: true }, "History cleared."); }
    const records = await listRecords();
    print(records, records.map((r) => `${r.date}  ${r.status.padEnd(7)}  ${r.project}  ${r.verdict ?? "-"}  ${r.id}`).join("\n") || "No builds yet.");
  });

program.command("logs <buildId>")
  .description("show the compiler log of a build")
  .action(async (id) => {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new ConfigError("Not a build id");
    console.log(await readFile(path.join(dataDir(), "logs", `${id}.log`), "utf8").catch(() => { throw new ConfigError("No log for that build"); }));
  });

try {
  await program.parseAsync();
} catch (e) {
  if (e instanceof CommanderError) process.exitCode = e.exitCode === 0 ? EXIT.ok : EXIT.usage;
  else {
    const error = e as Error;
    const code = error instanceof BlockedError ? EXIT.blocked : error instanceof CompileError ? EXIT.buildFailed
      : error instanceof EnvironmentError ? EXIT.environment : EXIT.usage;
    const expected = [BlockedError, CompileError, EnvironmentError, ConfigError, IngestError].some((t) => error instanceof t);
    if (error instanceof BlockedError && !json()) console.error(`${toText(error.report)}\n`);
    if (json()) console.log(JSON.stringify({ ok: false, error: error.message, ...(error instanceof BlockedError ? { report: error.report } : {}) }));
    else console.error(program.opts().verbose || !expected ? error.stack : error.message);
    process.exitCode = code;
  }
}
