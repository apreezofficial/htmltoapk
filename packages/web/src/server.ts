/**
 * Web converter. There are no accounts: by default it answers loopback names only. Public
 * hosting needs the TLS proxy and container limits in deploy/ (see docs/hosting.md).
 */
import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, rmSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { BlockedError, slugify, type build, type BuildResult } from "@html2apk/builder";
import { ConfigError, EXCEPTION_CONTACT_URL, IngestError, type Limits } from "@html2apk/core";
import { isolatedBuild } from "./isolate.js";

export const MAX_UPLOAD = 50 * 1024 * 1024;
const BUILD_TIMEOUT = 15 * 60 * 1000;
const KEPT_APKS = 10;

const PAGES: Record<string, [file: string, type: string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
};

const HEADERS = {
  "Content-Security-Policy": "default-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

export interface ServerOptions {
  build?: typeof build;
  maxUpload?: number;
  limits?: Limits;
  /** Public host names to answer to, besides loopback. */
  hosts?: string[];
  /** Read the client address from the reverse proxy's X-Forwarded-For. */
  trustProxy?: boolean;
  buildsPerHour?: number;
  /** How long a finished APK stays downloadable. */
  ttlMs?: number;
  hermetic?: boolean;
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

interface Job {
  status: "building" | "done" | "blocked" | "failed";
  step: string;
  dir: string;
  artifact?: string;
  body: Record<string, unknown>;
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { ...HEADERS, "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

const findingsOf = (report: BuildResult["report"]) =>
  report.findings.slice(0, 100).map(({ severity, title, file, line, remediation }) => ({ severity, title, file, line, remediation }));

async function receive(req: IncomingMessage, file: string, max: number) {
  let size = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _enc, done) {
      size += chunk.length;
      done(size > max ? new HttpError(413, "That file is larger than the upload limit.") : null, chunk);
    },
  });
  await pipeline(req, meter, createWriteStream(file, { flags: "wx" }));
  if (!size) throw new HttpError(400, "The upload was empty.");
}

export function createWebServer(options: ServerOptions = {}) {
  const run = options.build ?? isolatedBuild();
  const hosts = new Set((options.hosts ?? []).map((h) => h.toLowerCase()));
  const recent = new Map<string, number[]>();
  const ttl = options.ttlMs ?? 60 * 60 * 1000;
  const jobs = new Map<string, Job>();
  let busy = false;

  function rateLimit(req: IncomingMessage) {
    const forwarded = options.trustProxy ? String(req.headers["x-forwarded-for"] ?? "").split(",").at(-1)!.trim() : "";
    const client = forwarded || req.socket.remoteAddress || "unknown";
    const since = Date.now() - 60 * 60 * 1000;
    for (const [key, times] of recent) {
      if (!times.some((t) => t > since)) recent.delete(key);
    }
    const times = (recent.get(client) ?? []).filter((t) => t > since);
    if (times.length >= (options.buildsPerHour ?? 30)) throw new HttpError(429, "Build limit reached. Try again in an hour.");
    recent.set(client, [...times, Date.now()]);
  }

  async function remove(id: string) {
    const job = jobs.get(id);
    jobs.delete(id);
    if (job) await rm(job.dir, { recursive: true, force: true });
  }

  async function start(req: IncomingMessage, res: ServerResponse, url: URL) {
    // A custom header forces a CORS preflight, which we never approve: other sites cannot start builds.
    if (req.headers["x-html2apk"] !== "1") throw new HttpError(403, "Request not allowed.");
    const filename = url.searchParams.get("filename") ?? "";
    const extension = /\.(zip|html?)$/i.exec(filename)?.[0].toLowerCase();
    if (!extension) throw new HttpError(400, "Upload a .zip of your project or a single .html file.");
    if (Number(req.headers["content-length"] ?? 0) > (options.maxUpload ?? MAX_UPLOAD)) {
      throw new HttpError(413, "That file is larger than the upload limit.");
    }
    if (busy) throw new HttpError(429, "Another build is running. Try again when it finishes.");
    rateLimit(req);
    busy = true;

    const id = randomUUID();
    let dir: string | undefined;
    try {
      dir = await mkdtemp(path.join(tmpdir(), "html2apk-web-"));
      const stem = slugify(filename.slice(0, -extension.length)).slice(0, 60);
      const input = path.join(dir, "upload", `${stem}${extension}`);
      await mkdir(path.dirname(input));
      await receive(req, input, options.maxUpload ?? MAX_UPLOAD);

      const job: Job = { status: "building", step: "Starting", dir, body: {} };
      jobs.set(id, job);
      const name = url.searchParams.get("name")?.trim().slice(0, 50);
      const packageId = url.searchParams.get("packageId")?.trim();
      const internet = url.searchParams.get("internet") === "1";
      // Uploaded projects get a config written by us, never one they bring along.
      const configFile = path.join(dir, "config.json");
      await writeFile(configFile, JSON.stringify({
        schemaVersion: 1,
        app: { ...(name ? { name } : {}), ...(packageId ? { packageId } : {}) },
        permissions: { internet },
      }));

      void run({
        input, configFile, outDir: path.join(dir, "output"),
        ...(options.limits ? { limits: options.limits } : {}),
        ...(options.hermetic ? { hermetic: true } : {}),
        signal: AbortSignal.timeout(BUILD_TIMEOUT),
        onProgress: (step) => { job.step = step; },
      }).then((result) => {
        job.status = "done";
        job.artifact = result.artifactPath;
        job.body = {
          filename: path.basename(result.artifactPath), sha256: result.sha256, verdict: result.report.verdict,
          message: result.decision.message, findings: findingsOf(result.report), warnings: result.warnings,
        };
      }, (error: Error) => {
        if (error instanceof BlockedError) {
          job.status = "blocked";
          job.body = {
            message: error.message, projectHash: error.report.projectHash, contact: EXCEPTION_CONTACT_URL,
            verdict: error.report.verdict, findings: findingsOf(error.report),
          };
        } else {
          job.status = "failed";
          const expected = error instanceof IngestError || error instanceof ConfigError;
          job.body = { message: expected ? error.message : "The build failed. See the terminal running the server." };
          if (!expected) console.error(error);
        }
      }).finally(async () => {
        busy = false;
        // The upload is no longer needed; the APK and report expire later.
        await rm(path.dirname(input), { recursive: true, force: true });
        setTimeout(() => void remove(id), ttl).unref();
        await prune();
      });
      send(res, 202, { id });
    } catch (e) {
      busy = false;
      jobs.delete(id);
      if (dir) await rm(dir, { recursive: true, force: true });
      throw e;
    }
  }

  async function prune() {
    const finished = [...jobs].filter(([, j]) => j.status !== "building");
    for (const [id] of finished.slice(0, -KEPT_APKS)) await remove(id);
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    // Refuse other host names so a hostile DNS record cannot point a browser at this server.
    const host = (req.headers.host ?? "").toLowerCase().replace(/:\d+$/, "");
    if (!["127.0.0.1", "localhost", "[::1]"].includes(host) && !hosts.has(host)) throw new HttpError(403, "Request not allowed.");
    const url = new URL(req.url ?? "/", "http://localhost");
    const page = PAGES[url.pathname];
    if (req.method === "GET" && page) {
      const body = await readFile(fileURLToPath(new URL(`../public/${page[0]}`, import.meta.url)));
      res.writeHead(200, { ...HEADERS, "Content-Type": page[1] });
      return void res.end(body);
    }
    if (req.method === "POST" && url.pathname === "/api/builds") return start(req, res, url);

    const match = /^\/api\/builds\/([0-9a-f-]{36})(\/apk)?$/.exec(url.pathname);
    const job = match && jobs.get(match[1]!);
    if (req.method !== "GET" || !job) throw new HttpError(404, "Not found.");
    if (!match[2]) return send(res, 200, { status: job.status, step: job.step, ...job.body });
    if (!job.artifact) throw new HttpError(404, "Not found.");
    res.writeHead(200, {
      ...HEADERS,
      "Content-Type": "application/vnd.android.package-archive",
      "Content-Length": (await stat(job.artifact)).size,
      "Content-Disposition": `attachment; filename="${path.basename(job.artifact)}"`,
    });
    await pipeline(createReadStream(job.artifact), res);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((e: Error) => {
      if (res.headersSent) return void res.destroy();
      if (!(e instanceof HttpError)) console.error(e);
      send(res, e instanceof HttpError ? e.status : 500, { message: e instanceof HttpError ? e.message : "Something went wrong." });
    });
  });
  // Slow uploads must not hold the single build slot.
  server.requestTimeout = 2 * 60 * 1000;
  server.headersTimeout = 30 * 1000;
  server.on("close", () => {
    for (const job of jobs.values()) rmSync(job.dir, { recursive: true, force: true });
  });
  return server;
}
