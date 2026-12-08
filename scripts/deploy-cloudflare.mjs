#!/usr/bin/env node
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runCloudflareDeploy } from "./deploy-cloudflare-lib.mjs";

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptsDir, "..");

try {
  runCloudflareDeploy({
    repoRoot,
    argv: process.argv.slice(2),
  });
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[deploy:cloudflare] Error: ${message}`);
  process.exitCode = 1;
}
