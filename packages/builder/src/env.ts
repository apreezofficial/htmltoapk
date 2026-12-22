/** Locates the Android toolchain. Nothing is installed or globally modified. */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
export const BUILD_TOOLS = "36.0.0";
export const PLATFORM = "android-36";
const MIN_GRADLE = [9, 6] as const;
const win = process.platform === "win32";

export interface Toolchain { sdk?: string; javaHome?: string; gradle: string }

export function findSdk(env = process.env): string | undefined {
  const home = homedir();
  return [
    env.ANDROID_HOME, env.ANDROID_SDK_ROOT,
    path.join(home, "Library/Android/sdk"), path.join(home, "Android/Sdk"),
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Android", "Sdk"),
    "/opt/homebrew/share/android-commandlinetools", "/usr/local/share/android-commandlinetools",
  ].find((p): p is string => !!p && existsSync(path.join(p, "platforms")));
}

export async function javaVersion(javaHome: string): Promise<number | undefined> {
  try {
    const { stderr, stdout } = await exec(path.join(javaHome, "bin", win ? "java.exe" : "java"), ["-version"]);
    const found = /version "(\d+)/.exec(stderr + stdout);
    return found ? Number(found[1]) : undefined;
  } catch { return undefined; }
}

/** AGP needs JDK 17 or newer; 17 and 21 are preferred because they are the best tested. */
export async function findJavaHome(env = process.env): Promise<string | undefined> {
  const candidates = [
    env.JAVA_HOME,
    ...[17, 21].flatMap((v) => [
      `/opt/homebrew/opt/openjdk@${v}/libexec/openjdk.jdk/Contents/Home`,
      `/usr/local/opt/openjdk@${v}/libexec/openjdk.jdk/Contents/Home`,
      `/usr/lib/jvm/java-${v}-openjdk-amd64`, `/usr/lib/jvm/java-${v}-openjdk-arm64`,
    ]),
    "/Applications/Android Studio.app/Contents/jbr/Contents/Home",
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const version = await javaVersion(candidate);
    if (version && version >= 17 && version <= 25) return candidate;
  }
  return undefined;
}

export async function findToolchain(): Promise<Toolchain> {
  const sdk = findSdk();
  const javaHome = await findJavaHome();
  return { ...(sdk ? { sdk } : {}), ...(javaHome ? { javaHome } : {}), gradle: process.env.HTML2APK_GRADLE ?? (win ? "gradle.bat" : "gradle") };
}

export const sdkTool = (sdk: string, name: "aapt2" | "apksigner" | "adb") =>
  name === "adb"
    ? path.join(sdk, "platform-tools", win ? "adb.exe" : "adb")
    : path.join(sdk, "build-tools", BUILD_TOOLS, win ? (name === "apksigner" ? "apksigner.bat" : "aapt2.exe") : name);

export interface Check { name: string; ok: boolean; required: boolean; detail: string; fix?: string }

export async function doctor(): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string, fix?: string, required = true) =>
    checks.push({ name, ok, required, detail, ...(ok || !fix ? {} : { fix }) });
  const tools = await findToolchain();
  const [major, minor] = process.versions.node.split(".").map(Number) as [number, number];
  add("Node.js", major > 22 || (major === 22 && minor >= 13), process.versions.node, "Install Node.js 22.13 or newer.");
  add("Operating system", ["darwin", "linux", "win32"].includes(process.platform), `${process.platform} ${process.arch}`);
  add("Java (JDK 17-25)", !!tools.javaHome, tools.javaHome ?? "not found", "Install JDK 17 (macOS: brew install openjdk@17) or set JAVA_HOME.");
  add("Android SDK", !!tools.sdk, tools.sdk ?? "not found", "Install Android command line tools and set ANDROID_HOME.");
  const has = (p: string) => !!tools.sdk && existsSync(p);
  add(`SDK platform ${PLATFORM}`, has(path.join(tools.sdk ?? "", "platforms", PLATFORM)), PLATFORM, `sdkmanager "platforms;${PLATFORM}"`);
  add(`Build tools ${BUILD_TOOLS}`, has(path.join(tools.sdk ?? "", "build-tools", BUILD_TOOLS)), BUILD_TOOLS, `sdkmanager "build-tools;${BUILD_TOOLS}"`);
  add("Platform tools (adb)", !!tools.sdk && existsSync(sdkTool(tools.sdk, "adb")), "needed to install and run", `sdkmanager "platform-tools"`, false);

  let gradle = "not found";
  try {
    const { stdout } = await exec(tools.gradle, ["--version"], { shell: win, env: { ...process.env, ...(tools.javaHome ? { JAVA_HOME: tools.javaHome } : {}) } });
    gradle = /Gradle (\d+\.\d+(\.\d+)?)/.exec(stdout)?.[1] ?? "unknown";
  } catch { /* reported below */ }
  const [gMajor = 0, gMinor = 0] = gradle.split(".").map(Number);
  add(`Gradle ${MIN_GRADLE.join(".")}+`, gMajor > MIN_GRADLE[0] || (gMajor === MIN_GRADLE[0] && gMinor >= MIN_GRADLE[1]), gradle, "Install Gradle (macOS: brew install gradle) or set HTML2APK_GRADLE.");

  const { bavail, bsize } = await statfs(homedir());
  const free = (bavail * bsize) / 1024 ** 3;
  add("Free disk space", free > 5, `${free.toFixed(1)} GiB`, "Free at least 5 GiB.", false);

  if (tools.sdk) {
    try {
      const { stdout } = await exec(sdkTool(tools.sdk, "adb"), ["devices"]);
      const n = stdout.split("\n").filter((l) => /\tdevice$/.test(l)).length;
      add("Connected devices", n > 0, `${n}`, "Start an emulator or connect a device to install apps.", false);
    } catch { /* adb already reported */ }
    const emulator = path.join(tools.sdk, "emulator", win ? "emulator.exe" : "emulator");
    const avds = existsSync(emulator) ? (await exec(emulator, ["-list-avds"]).catch(() => ({ stdout: "" }))).stdout.trim() : "";
    add("Emulator images", !!avds, avds.replaceAll("\n", ", ") || "none", "Create a virtual device with avdmanager.", false);
  }
  return checks;
}
