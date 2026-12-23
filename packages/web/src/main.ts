#!/usr/bin/env node
import { DEFAULT_LIMITS } from "@html2apk/core";
import { createWebServer } from "./server.js";

const env = process.env;
const number = (name: string, fallback: number) => {
  const value = Number(env[name] ?? fallback);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`);
  return value;
};
const MB = 1024 * 1024;

const port = number("PORT", 4173);
const host = env.HOST ?? "127.0.0.1";
const hosts = (env.ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean);
if (host !== "127.0.0.1" && host !== "::1" && !hosts.length) {
  console.error("Set ALLOWED_HOSTS to your domain before listening beyond this computer. See docs/hosting.md.");
  process.exit(4);
}
const hosted = hosts.length > 0;

const server = createWebServer({
  hosts,
  trustProxy: env.TRUST_PROXY === "1",
  hermetic: env.HERMETIC === "1",
  maxUpload: number("MAX_UPLOAD_MB", hosted ? 20 : 50) * MB,
  buildsPerHour: number("BUILDS_PER_HOUR", hosted ? 5 : 30),
  ttlMs: number("APK_TTL_MINUTES", 60) * 60 * 1000,
  ...(hosted ? { limits: { ...DEFAULT_LIMITS, maxFiles: 2000, maxFileBytes: 25 * MB, maxTotalBytes: 100 * MB } } : {}),
}).listen(port, host, () => console.log(`Converter running at http://localhost:${port}`));

// Delete uploads and APKs when stopped.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close();
    server.closeAllConnections();
    server.once("close", () => process.exit(0));
  });
}
