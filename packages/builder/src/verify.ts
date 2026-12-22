/** Post-build checks on the artifact itself, independent of what was asked of Gradle. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import yauzl from "yauzl";
import { createHash } from "node:crypto";
import { sha256, type ManifestEntry } from "@html2apk/core";
import { sdkTool } from "./env.js";

const exec = promisify(execFile);

export interface ApkInfo { packageId: string; versionName: string; permissions: string[]; debuggable: boolean; certificateSha256?: string }

export async function inspectApk(apk: string, sdk: string, javaHome: string): Promise<ApkInfo> {
  const { stdout } = await exec(sdkTool(sdk, "aapt2"), ["dump", "badging", apk], { maxBuffer: 10 << 20 });
  const verified = await exec(sdkTool(sdk, "apksigner"), ["verify", "--print-certs", apk], {
    env: { ...process.env, JAVA_HOME: javaHome }, shell: process.platform === "win32",
  });
  const certificate = /certificate SHA-256 digest: ([0-9a-f]+)/.exec(verified.stdout)?.[1];
  return {
    packageId: /^package: name='([^']+)'/m.exec(stdout)?.[1] ?? "",
    versionName: /versionName='([^']*)'/.exec(stdout)?.[1] ?? "",
    permissions: [...stdout.matchAll(/^uses-permission: name='([^']+)'/gm)].map((m) => m[1]!),
    debuggable: /^application-debuggable/m.test(stdout),
    ...(certificate ? { certificateSha256: certificate } : {}),
  };
}

function hashEntries(archive: string, prefix: string): Promise<Map<string, string>> {
  return new Promise((resolve, reject) => {
    yauzl.open(archive, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) return reject(error);
      const out = new Map<string, string>();
      zip.on("error", reject).on("end", () => resolve(out)).on("entry", (entry: yauzl.Entry) => {
        if (!entry.fileName.startsWith(prefix) || entry.fileName.endsWith("/")) return zip.readEntry();
        zip.openReadStream(entry, (e, stream) => {
          if (e || !stream) return reject(e);
          const hash = createHash("sha256");
          stream.on("data", (c) => hash.update(c)).on("error", reject).on("end", () => {
            out.set(entry.fileName.slice(prefix.length), hash.digest("hex"));
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}

/** Confirms the packaged web files are byte-for-byte the files that were scanned. */
export async function assertAssetsMatch(archive: string, prefix: string, expected: ManifestEntry[]): Promise<void> {
  const actual = await hashEntries(archive, prefix);
  const missing = expected.filter((f) => actual.get(f.path) !== f.sha256).map((f) => f.path);
  if (missing.length || actual.size !== expected.length) {
    throw new Error(`Packaged assets differ from the scanned files: ${missing.slice(0, 5).join(", ") || "unexpected extra files"}`);
  }
}

export function assertApk(info: ApkInfo, expected: { packageId: string; permissions: string[]; release: boolean }): void {
  if (info.packageId !== expected.packageId) throw new Error(`APK has package id ${info.packageId}, expected ${expected.packageId}`);
  // androidx.core declares this app-private permission itself.
  const allowed = new Set([...expected.permissions, `${expected.packageId}.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`]);
  const extra = info.permissions.filter((p) => !allowed.has(p));
  if (extra.length) throw new Error(`APK requests permissions that were not configured: ${extra.join(", ")}`);
  if (expected.release && info.debuggable) throw new Error("Release APK is debuggable");
}

export { sha256 };
