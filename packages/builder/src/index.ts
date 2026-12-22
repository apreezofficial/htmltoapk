import { build } from "./build.js";
import { withProject, type ProjectOptions } from "./project.js";

export * from "./build.js";
export * from "./env.js";
export * from "./generate.js";
export * from "./history.js";
export * from "./project.js";
export * from "./verify.js";

/** Programmatic API. */
export const Builder = { build };
export class Scanner {
  scan(input: string, options: Omit<ProjectOptions, "input"> = {}) {
    return withProject({ ...options, input }, async (p) => p.report);
  }
}
