import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

function stampServiceWorkerVersionPlugin(): Plugin {
  return {
    name: "ab-stamp-sw-version",
    closeBundle() {
      const distSwPath = fileURLToPath(new URL("./dist/sw.js", import.meta.url));
      if (!existsSync(distSwPath)) {
        return;
      }
      const source = readFileSync(distSwPath, "utf8");
      if (!source.includes("__BUILD_CACHE_VERSION__")) {
        return;
      }
      const version = Date.now().toString(36);
      writeFileSync(distSwPath, source.replaceAll("__BUILD_CACHE_VERSION__", version), "utf8");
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
