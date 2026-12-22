/**
 * Copies an untrusted project into a private staging directory. Scanning, hashing and
 * building all read that snapshot, so the files that were scanned are the files that ship.
 * No project code or build script is ever executed.
 */
import { createWriteStream } from "node:fs";
import { copyFile, lstat, mkdir, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import yauzl from "yauzl";

export interface Limits { maxFiles: number; maxFileBytes: number; maxTotalBytes: number; maxRatio: number }
export const DEFAULT_LIMITS: Limits = {
  maxFiles: 20_000, maxFileBytes: 100 * 1024 * 1024, maxTotalBytes: 500 * 1024 * 1024, maxRatio: 200,
};

export class IngestError extends Error {}

export interface StagedProject {
  /** Directory holding exactly the files that will be packaged. */
  webRoot: string;
  entry: string;
  framework: string;
  /** Project root containing package.json / lockfile, when there is one. */
  projectRoot?: string;
  excluded: string[];
}

const SKIP_DIRS = new Set(["node_modules", ".git"]);
const SKIP_FILES = /^(\.(?!well-known$).*|.*\.(jks|keystore|p12|pem|key)|package(-lock)?\.json|yarn\.lock|pnpm-lock\.yaml|html2apk\.config\.json)$/i;

const exists = (p: string) => lstat(p).then(() => true, () => false);

async function copyTree(from: string, to: string, limits: Limits, excluded: string[], skipDir: string) {
  let files = 0;
  let total = 0;
  async function walk(rel: string): Promise<void> {
    for (const dirent of await readdir(path.join(from, rel), { withFileTypes: true })) {
      const childRel = path.join(rel, dirent.name);
      const source = path.join(from, childRel);
      if (dirent.isSymbolicLink()) throw new IngestError(`Symbolic links are not allowed: ${childRel}`);
      if (dirent.isDirectory()) {
        if (SKIP_DIRS.has(dirent.name) || path.resolve(source) === skipDir) continue;
        if (SKIP_FILES.test(dirent.name)) { excluded.push(childRel); continue; }
        await walk(childRel);
      } else if (dirent.isFile()) {
        if (SKIP_FILES.test(dirent.name)) { excluded.push(childRel); continue; }
        const { size } = await lstat(source);
        total += size;
        if (++files > limits.maxFiles) throw new IngestError("Project has too many files");
        if (size > limits.maxFileBytes || total > limits.maxTotalBytes) throw new IngestError(`Project is too large at ${childRel}`);
        await mkdir(path.dirname(path.join(to, childRel)), { recursive: true });
        await copyFile(source, path.join(to, childRel));
      }
    }
  }
  await mkdir(to, { recursive: true });
  await walk("");
}

/** Extracts a ZIP while enforcing path, symlink, count, size and compression-ratio limits. */
export function extractZip(zipPath: string, dest: string, limits: Limits = DEFAULT_LIMITS): Promise<void> {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, strictFileNames: true }, (openError, zip) => {
      if (openError || !zip) return reject(new IngestError(`Cannot open ZIP: ${openError?.message}`));
      let count = 0;
      let total = 0;
      const fail = (message: string) => { zip.close(); reject(new IngestError(message)); };
      zip.on("error", (e: Error) => fail(`Unsafe or corrupt ZIP: ${e.message}`));
      zip.on("end", () => resolve());
      zip.on("entry", (entry: yauzl.Entry) => {
        const name = entry.fileName;
        const target = path.resolve(dest, name);
        if (!target.startsWith(path.resolve(dest) + path.sep)) return fail(`Path traversal in ZIP: ${name}`);
        if (((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000) return fail(`Symbolic link in ZIP: ${name}`);
        if (++count > limits.maxFiles) return fail("ZIP has too many entries");
        if (name.endsWith("/")) return zip.readEntry();
        if (entry.uncompressedSize > limits.maxFileBytes) return fail(`ZIP entry too large: ${name}`);
        if (entry.uncompressedSize > 1024 * 1024 && entry.uncompressedSize > entry.compressedSize * limits.maxRatio) {
          return fail(`Suspicious compression ratio (ZIP bomb?): ${name}`);
        }
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) return fail(`Cannot read ${name}: ${streamError?.message}`);
          // Count real bytes: header sizes in a hostile archive cannot be trusted.
          const meter = new Transform({
            transform(chunk: Buffer, _enc, done) {
              total += chunk.length;
              done(total > limits.maxTotalBytes ? new IngestError("ZIP expands beyond the size limit") : null, chunk);
            },
          });
          mkdir(path.dirname(target), { recursive: true })
            .then(() => pipeline(stream, meter, createWriteStream(target, { flags: "wx" })))
            .then(() => zip.readEntry(), (e: Error) => fail(e.message));
        });
      });
      zip.readEntry();
    });
  });
}

const FRAMEWORKS: [dependency: string, name: string][] = [
  ["next", "nextjs"], ["@angular/core", "angular"], ["astro", "astro"], ["svelte", "svelte"],
  ["vue", "vue"], ["react-scripts", "react"], ["vite", "vite"], ["react", "react"],
];

async function detectFramework(root: string): Promise<string> {
  const file = path.join(root, "package.json");
  if (!(await exists(file))) return "vanilla";
  let pkg: { dependencies?: object; devDependencies?: object };
  try { pkg = JSON.parse(await readFile(file, "utf8")); }
  catch { throw new IngestError("package.json is not valid JSON"); }
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  return FRAMEWORKS.find(([d]) => d in deps)?.[1] ?? "vanilla";
}

async function findBuildOutput(root: string, framework: string): Promise<string | undefined> {
  const candidates = framework === "nextjs" ? ["out"] : ["dist", "build", "out"];
  if (framework === "angular" && (await exists(path.join(root, "dist")))) {
    for (const d of await readdir(path.join(root, "dist"), { withFileTypes: true })) {
      if (d.isDirectory()) candidates.unshift(`dist/${d.name}/browser`, `dist/${d.name}`);
    }
  }
  for (const c of candidates) {
    if (await exists(path.join(root, c, "index.html"))) return path.join(root, c);
  }
  // A framework's root index.html is source code, not a runnable site.
  return framework === "vanilla" && (await exists(path.join(root, "index.html"))) ? root : undefined;
}

export interface StageOptions { entry?: string; outputDir?: string; limits?: Limits }

export async function stageProject(input: string, workDir: string, options: StageOptions = {}): Promise<StagedProject> {
  const limits = options.limits ?? DEFAULT_LIMITS;
  const source = path.resolve(input);
  const stat = await lstat(source).catch(() => undefined);
  if (!stat) throw new IngestError(`Input not found: ${input}`);
  if (stat.isSymbolicLink()) throw new IngestError("The input path must not be a symbolic link");

  const webRoot = path.join(workDir, "www");
  const excluded: string[] = [];

  if (stat.isFile() && /\.html?$/i.test(source)) {
    if (stat.size > limits.maxFileBytes) throw new IngestError("HTML file is too large");
    await mkdir(webRoot, { recursive: true });
    await copyFile(source, path.join(webRoot, "index.html"));
    return { webRoot, entry: "index.html", framework: "vanilla", excluded };
  }

  let root = source;
  if (stat.isFile()) {
    if (!/\.zip$/i.test(source)) throw new IngestError("Input must be a directory, an .html file or a .zip archive");
    root = path.join(workDir, "unzipped");
    await mkdir(root, { recursive: true });
    await extractZip(source, root, limits);
    const top = await readdir(root, { withFileTypes: true });
    if (top.length === 1 && top[0]!.isDirectory()) root = path.join(root, top[0]!.name);
  }

  const framework = await detectFramework(root);
  const output = await findBuildOutput(root, framework);
  if (!output) {
    const hint = framework === "nextjs"
      ? "Set output: 'export' in next.config and run your build. Server features (SSR, API routes) cannot run inside a WebView."
      : framework === "vanilla"
        ? "Add an index.html at the project root."
        : "Run your project's build first. html2apk never runs project build scripts itself.";
    throw new IngestError(`No web output found for this ${framework} project. ${hint}`);
  }

  await copyTree(output, webRoot, limits, excluded, path.resolve(options.outputDir ?? path.join(source, "output")));

  const entry = path.posix.normalize((options.entry ?? "index.html").replaceAll("\\", "/"));
  if (entry.startsWith("..") || path.isAbsolute(entry) || !(await exists(path.join(webRoot, entry)))) {
    throw new IngestError(`Entry file not found in project: ${entry}`);
  }
  const hasPackage = await exists(path.join(root, "package.json"));
  return { webRoot, entry, framework, excluded, ...(hasPackage ? { projectRoot: root } : {}) };
}
