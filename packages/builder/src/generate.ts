/** Turns the template plus a validated config into a Gradle project. */
import { cp, mkdir, rm, writeFile, copyFile, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigError, type AppConfig } from "@html2apk/core";

export const templateDir = fileURLToPath(new URL("../../../android/template", import.meta.url));

const xml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** Android string resources have their own escaping on top of XML's. */
export const androidString = (s: string) =>
  s.replace(/\\/g, "\\\\").replace(/["']/g, "\\$&").replace(/^[@?]/, "\\$&")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const property = (s: string) => s.replace(/\\/g, "\\\\").replace(/\r|\n/g, "");

export const ANDROID_PERMISSIONS: Record<keyof AppConfig["permissions"], { names: string[]; why: string }> = {
  internet: { names: ["android.permission.INTERNET"], why: "Load remote content and call web APIs." },
  camera: { names: ["android.permission.CAMERA"], why: "Camera capture through getUserMedia." },
  microphone: { names: ["android.permission.RECORD_AUDIO", "android.permission.MODIFY_AUDIO_SETTINGS"], why: "Audio capture through getUserMedia." },
  location: { names: ["android.permission.ACCESS_FINE_LOCATION", "android.permission.ACCESS_COARSE_LOCATION"], why: "The web Geolocation API." },
  notifications: { names: ["android.permission.POST_NOTIFICATIONS"], why: "Reserved for the native bridge, which is not implemented yet." },
  vibration: { names: ["android.permission.VIBRATE"], why: "The web Vibration API." },
};

export const requestedPermissions = (config: AppConfig): string[] =>
  (Object.keys(ANDROID_PERMISSIONS) as (keyof AppConfig["permissions"])[])
    .filter((k) => config.permissions[k]).flatMap((k) => ANDROID_PERMISSIONS[k].names);

export function manifest(config: AppConfig): string {
  const orientation = config.android.orientation === "auto" ? "unspecified" : config.android.orientation;
  return `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
${requestedPermissions(config).map((p) => `    <uses-permission android:name="${xml(p)}" />`).join("\n")}
${config.permissions.camera ? '    <uses-feature android:name="android.hardware.camera" android:required="false" />' : ""}
    <application
        android:allowBackup="false"
        android:icon="@mipmap/ic_launcher"
        android:label="@string/app_name"
        android:networkSecurityConfig="@xml/network_security_config"
        android:supportsRtl="true"
        android:theme="@style/AppTheme"
        android:usesCleartextTraffic="false">
        <activity
            android:name="io.html2apk.runtime.MainActivity"
            android:configChanges="orientation|screenSize|screenLayout|smallestScreenSize|keyboard|keyboardHidden|uiMode|density"
            android:exported="true"
            android:screenOrientation="${orientation}"
            android:windowSoftInputMode="adjustResize">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
`;
}

export interface GenerateOptions { dir: string; webRoot: string; config: AppConfig; configDir: string }

export async function generateProject({ dir, webRoot, config, configDir }: GenerateOptions): Promise<void> {
  await cp(templateDir, dir, { recursive: true });
  const main = path.join(dir, "app/src/main");
  await cp(webRoot, path.join(main, "assets/www"), { recursive: true });
  await writeFile(path.join(main, "assets/runtime.json"), JSON.stringify({
    entry: config.source.entry,
    fullscreen: config.android.fullscreen,
    ...config.appearance,
    ...config.security,
    permissions: config.permissions,
  }));
  await writeFile(path.join(main, "AndroidManifest.xml"), manifest(config));
  await writeFile(path.join(main, "res/values/strings.xml"),
    `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <string name="app_name" formatted="false">${androidString(config.app.name)}</string>\n</resources>\n`);

  if (config.app.icon) {
    const icon = path.resolve(configDir, config.app.icon);
    const head = await readFile(icon).catch(() => { throw new ConfigError(`Icon not found: ${config.app.icon}`); });
    if (head.subarray(1, 4).toString() !== "PNG") throw new ConfigError("app.icon must be a PNG file");
    await rm(path.join(main, "res/mipmap-anydpi-v26"), { recursive: true });
    await rm(path.join(main, "res/mipmap"), { recursive: true });
    await mkdir(path.join(main, "res/mipmap-xxxhdpi"), { recursive: true });
    await copyFile(icon, path.join(main, "res/mipmap-xxxhdpi/ic_launcher.png"));
  }

  const signing = config.build.signing;
  await writeFile(path.join(dir, "app.properties"), [
    `packageId=${config.app.packageId}`,
    `versionName=${config.app.versionName}`,
    `versionCode=${config.app.versionCode}`,
    `minSdk=${config.android.minSdk}`,
    ...(signing ? [`keystore=${property(path.resolve(configDir, signing.keystore))}`, `keyAlias=${property(signing.alias)}`] : []),
    "",
  ].join("\n"));
}
