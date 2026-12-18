import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const SW_VERSION_PLACEHOLDER = "__BUILD_CACHE_VERSION__";

export function stampServiceWorkerVersionPlugin(): Plugin {
  let resolvedOutDir = resolve(process.cwd(), "dist");
  return {
    name: "ab-stamp-sw-version",
    apply: "build",
    configResolved(config) {
      resolvedOutDir = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const distSwPath = resolve(resolvedOutDir, "sw.js");
      if (!existsSync(distSwPath)) {
        throw new Error(
          `[ab-stamp-sw-version] Expected built Service Worker at ${distSwPath}, but file is missing.`,
        );
      }
      const source = readFileSync(distSwPath, "utf8");
      if (!source.includes(SW_VERSION_PLACEHOLDER)) {
        throw new Error(
          `[ab-stamp-sw-version] Expected ${SW_VERSION_PLACEHOLDER} placeholder in ${distSwPath}, but none was found.`,
        );
      }
      const version = Date.now().toString(36);
      writeFileSync(distSwPath, source.replaceAll(SW_VERSION_PLACEHOLDER, version), "utf8");
    },
  };
}

export default defineConfig({
  plugins: [react(), stampServiceWorkerVersionPlugin()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
