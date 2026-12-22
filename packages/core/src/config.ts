import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Ajv } from "ajv";

export interface AppConfig {
  schemaVersion: 1;
  app: { name: string; packageId: string; versionName: string; versionCode: number; icon?: string };
  source: { entry: string };
  android: { orientation: "portrait" | "landscape" | "auto"; fullscreen: boolean; minSdk: number };
  appearance: { statusBarColor: string; navigationBarColor: string };
  permissions: {
    internet: boolean; camera: boolean; microphone: boolean;
    location: boolean; notifications: boolean; vibration: boolean;
  };
  security: { allowedOrigins: string[]; externalNavigation: "browser" | "block" };
  build: { output: string; signing?: { keystore: string; alias: string } };
}

export class ConfigError extends Error {}

const schemaPath = fileURLToPath(new URL("../config.schema.json", import.meta.url));

export function defaultPackageId(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "").replace(/^[0-9]+/, "");
  return `com.example.${slug || "app"}`;
}

/** Validates a user config and fills in least-privilege defaults. */
export async function resolveConfig(input: unknown): Promise<AppConfig> {
  const schema = JSON.parse(await readFile(schemaPath, "utf8"));
  const validate = new Ajv({ allErrors: true }).compile(schema);
  if (!validate(input)) {
    const details = (validate.errors ?? []).map((e) => `  ${e.instancePath || "(root)"} ${e.message}`).join("\n");
    throw new ConfigError(`Invalid configuration:\n${details}`);
  }
  const c = input as Partial<AppConfig> & Pick<AppConfig, "app">;
  return {
    schemaVersion: 1,
    app: { ...c.app, versionName: c.app.versionName ?? "1.0.0", versionCode: c.app.versionCode ?? 1 },
    source: { entry: "index.html", ...c.source },
    android: { orientation: "auto", fullscreen: false, minSdk: 24, ...c.android },
    appearance: { statusBarColor: "#ffffff", navigationBarColor: "#ffffff", ...c.appearance },
    permissions: {
      internet: false, camera: false, microphone: false,
      location: false, notifications: false, vibration: false, ...c.permissions,
    },
    security: { allowedOrigins: [], externalNavigation: "browser", ...c.security },
    build: { output: "./output", ...c.build },
  };
}
