/** One build, one process. Started by isolate.ts; not meant to be run by hand. */
import { BlockedError, build, type BuildOptions } from "@html2apk/builder";
import type { WorkerMessage } from "./isolate.js";

const post = (message: WorkerMessage) => new Promise<void>((done) => process.send!(message, () => done()));

let finished = false;
// If the server dies mid-build, take Gradle down with us instead of running on unsupervised.
process.on("disconnect", () => {
  if (finished) return;
  if (process.platform !== "win32") process.kill(-process.pid, "SIGKILL");
  process.exit(1);
});

process.once("message", async (options: BuildOptions) => {
  try {
    const result = await build({ ...options, onProgress: (step) => void post({ type: "progress", step }) });
    await post({ type: "done", result });
  } catch (e) {
    const error = e as Error;
    await post({
      type: "error", name: error instanceof BlockedError ? "BlockedError" : error.constructor.name, message: error.message,
      ...(error instanceof BlockedError ? { report: error.report, reportPath: error.reportPath } : {}),
    });
  }
  finished = true;
  process.disconnect?.();
});
