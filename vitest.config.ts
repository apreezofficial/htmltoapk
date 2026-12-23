import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const src = (name: string) => fileURLToPath(new URL(`./packages/${name}/src/index.ts`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@html2apk/core": src("core"),
      "@html2apk/scanner": src("scanner"),
      "@html2apk/builder": src("builder"),
      "@html2apk/web": fileURLToPath(new URL("./packages/web/src/server.ts", import.meta.url)),
    },
  },
  test: { include: ["tests/**/*.test.ts"], testTimeout: 20000 },
});
