/** Loads configuration for an input and prepares the scanned snapshot. */
import { lstat, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { CONFIG_FILE, ConfigError, defaultPackageId, resolveConfig, stageProject, type AppConfig, type StagedProject } from "@html2apk/core";
import { scan, type Report } from "@html2apk/scanner";

export interface ProjectOptions {
  input: string;
  name?: string;
  packageId?: string;
  configFile?: string;
  online?: boolean;
}

export interface Prepared { config: AppConfig; configDir: string; staged: StagedProject; report: Report; slug: string; warnings: string[]; workDir: string }

export const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[-.]+|-+$/g, "") || "app";

export async function loadConfig(options: ProjectOptions) {
  const input = path.resolve(options.input);
  const isDir = (await lstat(input).catch(() => undefined))?.isDirectory() ?? false;
  const file = options.configFile ? path.resolve(options.configFile) : isDir ? path.join(input, CONFIG_FILE) : undefined;
  let raw: any;
  if (file) {
    const text = await readFile(file, "utf8").catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT" && !options.configFile) return undefined;
      throw new ConfigError(`Cannot read ${file}: ${e.message}`);
    });
    if (text !== undefined) {
      try { raw = JSON.parse(text); } catch (e) { throw new ConfigError(`${file} is not valid JSON: ${(e as Error).message}`); }
    }
  }
  const slug = slugify(path.basename(input).replace(/\.(zip|html?)$/i, ""));
  const warnings: string[] = [];
  const name: string = options.name ?? raw?.app?.name ?? slug;
  const packageId: string = options.packageId ?? raw?.app?.packageId ?? defaultPackageId(name);
  if (packageId.startsWith("com.example.")) warnings.push(`Using placeholder package id ${packageId}. Set app.packageId before publishing.`);
  const config = await resolveConfig({ ...raw, schemaVersion: raw?.schemaVersion ?? 1, app: { ...raw?.app, name, packageId } });
  return { config, configDir: raw && file ? path.dirname(file) : isDir ? input : path.dirname(input), slug, warnings };
}

/** Stages and scans a project, then removes the snapshot when `use` finishes. */
export async function withProject<T>(options: ProjectOptions, use: (p: Prepared) => Promise<T>): Promise<T> {
  const loaded = await loadConfig(options);
  const workDir = await mkdtemp(path.join(tmpdir(), "html2apk-"));
  try {
    const outputDir = path.resolve(loaded.configDir, loaded.config.build.output);
    const staged = await stageProject(options.input, workDir, { entry: loaded.config.source.entry, outputDir });
    const report = await scan({
      webRoot: staged.webRoot, config: loaded.config, online: options.online ?? false,
      ...(staged.projectRoot ? { projectRoot: staged.projectRoot } : {}),
    });
    return await use({ ...loaded, staged, report, workDir });
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
