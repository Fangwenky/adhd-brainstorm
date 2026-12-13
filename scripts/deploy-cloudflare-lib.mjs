import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";

const WORKER_NAME_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const D1_NAME_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DB_ID_KV_REGEX =
  /(?:database_id|uuid)\s*[:=]\s*["']?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})["']?/i;
const STANDALONE_UUID_REGEX = /\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i;
const ALREADY_EXISTS_REGEX = /already\s+exists|code:\s*7502|duplicate\s+database/i;
const OWNER_USERNAME_REGEX = /^[a-zA-Z0-9_.\-@]{2,64}$/;
const MAX_OWNER_PASSWORD_LENGTH = 256;
const WORKERS_DEV_URL_REGEX = /https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.workers\.dev\b/i;
const DEPLOYED_HTTPS_URL_REGEX =
  /(?:https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?(?:\/[^\s"']*)?)/i;

export const POST_DEPLOY_SYNC_GUIDANCE =
  "首次打开网址填写账号密码，之后任意浏览器登录即可自动实时全量同步";

export const USAGE_TEXT = [
  "Usage: node scripts/deploy-cloudflare.mjs [options]",
  "",
  "Options:",
  "  --dry-run           Validate config & bundle via `wrangler deploy --dry-run` (no remote D1 calls)",
  "  --no-create         Fail instead of auto-creating the D1 database if it does not exist",
  "  --skip-migrations   Skip applying remote D1 SQL migrations",
  "  --skip-build        Skip building apps/web even if apps/web/dist/index.html is missing",
  "  --username <value>  Optional owner username pushed ONLY via `wrangler secret put OWNER_USERNAME`",
  "  --password <value>  Optional owner password pushed ONLY via `wrangler secret put OWNER_PASSWORD` (prefer OWNER_PASSWORD env var to avoid shell history leakage)",
  "  -h, --help          Show this usage message",
  "",
  "Optional environment variables (recommended for secrets to avoid shell history leakage):",
  "  ADHD_WORKER_NAME       Override Worker name from wrangler.toml",
  "  ADHD_D1_DATABASE_NAME  Override D1 database name from wrangler.toml",
  "  ADHD_D1_DATABASE_ID    Use an explicit D1 database UUID (skips d1 list/create)",
  "  ADHD_ALLOWED_ORIGINS   Override [vars] ALLOWED_ORIGINS in the temporary deploy config",
  "  OWNER_USERNAME         Recommended: owner username pushed via `wrangler secret put` (stdin)",
  "  OWNER_PASSWORD         Recommended: owner password pushed via `wrangler secret put` (stdin; avoids shell history)",
].join("\n");

/**
 * @typedef {{
 *   dryRun: boolean;
 *   noCreate: boolean;
 *   skipMigrations: boolean;
 *   skipBuild: boolean;
 *   help: boolean;
 *   username?: string;
 *   password?: string;
 * }} CliFlags
 */

/**
 * @typedef {{
 *   workerName: string;
 *   dbName: string;
 *   dbId: string;
 * }} WranglerDefaults
 */

/**
 * @typedef {{
 *   workerName: string;
 *   dbName: string;
 *   explicitDbId?: string;
 *   allowedOrigins?: string;
 * }} DeployOptions
 */

/**
 * @typedef {{
 *   name?: unknown;
 *   uuid?: unknown;
 *   database_id?: unknown;
 * }} D1ListEntry
 */

/**
 * @typedef {{
 *   cwd?: string;
 *   env?: Record<string, string | undefined>;
 *   encoding?: "utf8";
 *   input?: string;
 *   shell: false;
 *   stdio?: "inherit" | "pipe" | Array<"inherit" | "pipe" | "ignore">;
 * }} CommandRunOptions
 */

/**
 * @typedef {{
 *   status: number | null;
 *   signal: string | null;
 *   stdout: string | null;
 *   stderr: string | null;
 *   error?: Error;
 * }} CommandRunResult
 */

/**
 * @typedef {(cmd: string, args: readonly string[], options: CommandRunOptions) => CommandRunResult} CommandRunner
 */

/**
 * @typedef {{
 *   repoRoot: string;
 *   argv: readonly string[];
 *   env?: Record<string, string | undefined>;
 *   wranglerBin?: string;
 *   execPath?: string;
 *   runCommand?: CommandRunner;
 *   log?: (message: string) => void;
 * }} RunCloudflareDeployParams
 */

/**
 * @typedef {{
 *   dryRun: boolean;
 *   workerName: string;
 *   dbName: string;
 *   dbId: string;
 *   tempConfigName: string;
 *   deployedUrl?: string;
 *   secretsPushed?: string[];
 * }} DeployResult
 */

export class CliUsageError extends Error {
  /**
   * @param {string} message
   */
  constructor(message) {
    super(message);
    this.name = "CliUsageError";
  }
}

/**
 * @param {string} value
 * @returns {boolean}
 */
export function hasControlCharacters(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * @param {readonly string[]} argv
 * @returns {CliFlags}
 */
export function parseCliArgs(argv) {
  /** @type {CliFlags} */
  const flags = {
    dryRun: false,
    noCreate: false,
    skipMigrations: false,
    skipBuild: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg.startsWith("--username=")) {
      const val = arg.slice("--username=".length);
      if (val.length === 0) {
        throw new CliUsageError(`Missing value for --username\n\n${USAGE_TEXT}`);
      }
      flags.username = val;
      continue;
    }
    if (arg.startsWith("--password=")) {
      const val = arg.slice("--password=".length);
      if (val.length === 0) {
        throw new CliUsageError(`Missing value for --password\n\n${USAGE_TEXT}`);
      }
      flags.password = val;
      continue;
    }
    switch (arg) {
      case "--dry-run":
        flags.dryRun = true;
        break;
      case "--no-create":
        flags.noCreate = true;
        break;
      case "--skip-migrations":
        flags.skipMigrations = true;
        break;
      case "--skip-build":
        flags.skipBuild = true;
        break;
      case "--username": {
        const nextVal = argv[i + 1];
        if (nextVal === undefined || nextVal.length === 0 || nextVal.startsWith("-")) {
          throw new CliUsageError(`Missing value for --username\n\n${USAGE_TEXT}`);
        }
        flags.username = nextVal;
        i += 1;
        break;
      }
      case "--password": {
        const nextVal = argv[i + 1];
        if (nextVal === undefined || nextVal.length === 0 || nextVal.startsWith("-")) {
          throw new CliUsageError(`Missing value for --password\n\n${USAGE_TEXT}`);
        }
        flags.password = nextVal;
        i += 1;
        break;
      }
      case "-h":
      case "--help":
        flags.help = true;
        break;
      default:
        throw new CliUsageError(`Unknown argument: ${arg}\n\n${USAGE_TEXT}`);
    }
  }

  return flags;
}

/**
 * Extract the live deployed HTTPS Worker URL from `wrangler deploy` output.
 * @param {string} output
 * @returns {string | undefined}
 */
export function extractDeployedUrlFromOutput(output) {
  const workersMatch = WORKERS_DEV_URL_REGEX.exec(output);
  if (workersMatch?.[0]) {
    return workersMatch[0];
  }
  const lines = output.split(/\r?\n/);
  for (const line of lines) {
    if (/workers\.dev|deployed|published|https:\/\//i.test(line)) {
      const match = DEPLOYED_HTTPS_URL_REGEX.exec(line);
      if (match?.[0]) {
        return match[0].replace(/[),.;]+$/, "");
      }
    }
  }
  return undefined;
}

/**
 * Validate optional owner credentials resolved from CLI flags or environment variables
 * without ever echoing plaintext values in error messages.
 * @param {CliFlags} flags
 * @param {Record<string, string | undefined>} env
 * @returns {{ username?: string; password?: string }}
 */
function resolveOwnerSecrets(flags, env) {
  const rawUsername = flags.username !== undefined ? flags.username : env.OWNER_USERNAME;
  const rawPassword = flags.password !== undefined ? flags.password : env.OWNER_PASSWORD;

  /** @type {{ username?: string; password?: string }} */
  const resolved = {};

  if (rawUsername !== undefined && rawUsername.length > 0) {
    const trimmed = rawUsername.trim();
    if (hasControlCharacters(trimmed) || !OWNER_USERNAME_REGEX.test(trimmed)) {
      throw new Error(
        "Invalid OWNER_USERNAME / --username: must be 2–64 characters matching [a-zA-Z0-9_.-@] with no whitespace or control characters.",
      );
    }
    resolved.username = trimmed;
  }

  if (rawPassword !== undefined && rawPassword.length > 0) {
    if (rawPassword !== rawPassword.trim()) {
      throw new Error(
        "Invalid OWNER_PASSWORD / --password: leading or trailing whitespace is not allowed.",
      );
    }
    if (
      hasControlCharacters(rawPassword) ||
      rawPassword.length < 8 ||
      rawPassword.length > MAX_OWNER_PASSWORD_LENGTH
    ) {
      throw new Error(
        `Invalid OWNER_PASSWORD / --password: must be at least 8 and at most ${MAX_OWNER_PASSWORD_LENGTH} characters with no control characters.`,
      );
    }
    resolved.password = rawPassword;
  }

  return resolved;
}

/**
 * Push a Worker secret via `wrangler secret put <NAME>` over stdin ONLY (never CLI args, never echoed).
 * @param {CommandRunner} runCommand
 * @param {string} execPath
 * @param {string} wranglerBin
 * @param {string} repoRoot
 * @param {Record<string, string | undefined>} ciEnv
 * @param {string} tempConfigPath
 * @param {"OWNER_USERNAME" | "OWNER_PASSWORD"} secretName
 * @param {string} secretValue
 */
function pushWranglerSecret(
  runCommand,
  execPath,
  wranglerBin,
  repoRoot,
  ciEnv,
  tempConfigPath,
  secretName,
  secretValue,
) {
  const result = runCommand(
    execPath,
    [wranglerBin, "secret", "put", secretName, "--config", tempConfigPath],
    {
      cwd: repoRoot,
      env: ciEnv,
      encoding: "utf8",
      input: `${secretValue}\n`,
      shell: false,
      stdio: "pipe",
    },
  );
  if (result.error || result.status !== 0) {
    throw new Error(
      `\`wrangler secret put ${secretName}\` failed (exit code ${result.status ?? "unknown"}). Secret value redacted.`,
    );
  }
}

/**
 * Parse a basic double-quoted TOML string value from a `key = "..."` line.
 * @param {string} line
 * @returns {{ key: string; value: string } | null}
 */
function parseTomlStringAssignment(line) {
  const match = /^\s*([A-Za-z0-9_]+)\s*=\s*("(?:[^"\\]|\\.)*")\s*(?:#.*)?$/.exec(line);
  if (!match) {
    return null;
  }
  const key = match[1];
  const rawLiteral = match[2];
  if (!key || !rawLiteral) {
    return null;
  }
  try {
    const parsed = JSON.parse(rawLiteral);
    if (typeof parsed === "string") {
      return { key, value: parsed };
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * @param {string} line
 * @returns {{ kind: "array" | "table"; name: string } | null}
 */
function parseTomlSectionHeader(line) {
  const arrayMatch = /^\s*\[\[\s*([^\]]+?)\s*\]\]\s*(?:#.*)?$/.exec(line);
  if (arrayMatch?.[1]) {
    return { kind: "array", name: arrayMatch[1].trim() };
  }
  const tableMatch = /^\s*\[\s*([^\]]+?)\s*\]\s*(?:#.*)?$/.exec(line);
  if (tableMatch?.[1]) {
    return { kind: "table", name: tableMatch[1].trim() };
  }
  return null;
}

/**
 * Identify line index ranges for every `[[d1_databases]]` block and find the one with `binding = "DB"`.
 * @param {readonly string[]} lines
 * @returns {{ start: number; end: number } | null}
 */
function findTargetD1BlockRange(lines) {
  /** @type {Array<{ start: number; end: number; binding: string | null }>} */
  const blocks = [];
  /** @type {{ start: number; end: number; binding: string | null } | null} */
  let activeBlock = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const header = parseTomlSectionHeader(line);
    if (header) {
      if (activeBlock) {
        activeBlock.end = i;
        blocks.push(activeBlock);
        activeBlock = null;
      }
      if (header.kind === "array" && header.name === "d1_databases") {
        activeBlock = { start: i, end: lines.length, binding: null };
      }
      continue;
    }

    if (activeBlock) {
      const kv = parseTomlStringAssignment(line);
      if (kv?.key === "binding") {
        activeBlock.binding = kv.value;
      }
    }
  }

  if (activeBlock) {
    blocks.push(activeBlock);
  }

  const dbBindingBlock = blocks.find((block) => block.binding === "DB");
  const selected = dbBindingBlock ?? blocks[0] ?? null;
  return selected ? { start: selected.start, end: selected.end } : null;
}

/**
 * Extract default Worker name, D1 database name, and placeholder D1 database ID from root `wrangler.toml`.
 * @param {string} tomlText
 * @returns {WranglerDefaults}
 */
export function parseWranglerDefaults(tomlText) {
  const lines = tomlText.split(/\r?\n/);
  let inTopLevel = true;
  /** @type {string | null} */
  let workerName = null;

  for (const line of lines) {
    if (parseTomlSectionHeader(line)) {
      inTopLevel = false;
      break;
    }
    if (inTopLevel) {
      const kv = parseTomlStringAssignment(line);
      if (kv?.key === "name") {
        workerName = kv.value;
      }
    }
  }

  const d1Range = findTargetD1BlockRange(lines);
  if (!d1Range) {
    throw new Error('Root wrangler.toml is missing a [[d1_databases]] block for binding = "DB".');
  }

  /** @type {string | null} */
  let dbName = null;
  /** @type {string | null} */
  let dbId = null;

  for (let i = d1Range.start + 1; i < d1Range.end; i += 1) {
    const kv = parseTomlStringAssignment(lines[i] ?? "");
    if (kv?.key === "database_name") {
      dbName = kv.value;
    } else if (kv?.key === "database_id") {
      dbId = kv.value;
    }
  }

  if (!workerName) {
    throw new Error('Root wrangler.toml is missing a top-level `name = "..."` entry.');
  }
  if (!dbName) {
    throw new Error('Root wrangler.toml is missing `database_name = "..."` in [[d1_databases]].');
  }
  if (!dbId) {
    throw new Error('Root wrangler.toml is missing `database_id = "..."` in [[d1_databases]].');
  }

  return { workerName, dbName, dbId };
}

/**
 * Validate and resolve optional environment variable overrides against `wrangler.toml` defaults.
 * @param {WranglerDefaults} defaults
 * @param {Record<string, string | undefined>} env
 * @returns {DeployOptions}
 */
export function resolveDeployOptions(defaults, env) {
  const rawWorkerName = env.ADHD_WORKER_NAME;
  const workerName =
    rawWorkerName !== undefined && rawWorkerName !== "" ? rawWorkerName : defaults.workerName;
  if (!WORKER_NAME_REGEX.test(workerName)) {
    throw new Error(
      `Invalid ADHD_WORKER_NAME: must be 1-63 lowercase letters, digits, or hyphens, starting and ending with a letter or digit.`,
    );
  }

  const rawDbName = env.ADHD_D1_DATABASE_NAME;
  const dbName = rawDbName !== undefined && rawDbName !== "" ? rawDbName : defaults.dbName;
  if (!D1_NAME_REGEX.test(dbName)) {
    throw new Error(
      `Invalid ADHD_D1_DATABASE_NAME: must match /^[a-zA-Z0-9_-]{1,64}$/ (1-64 letters, digits, underscores, or hyphens).`,
    );
  }

  const rawExplicitDbId = env.ADHD_D1_DATABASE_ID;
  /** @type {string | undefined} */
  let explicitDbId;
  if (rawExplicitDbId !== undefined && rawExplicitDbId !== "") {
    if (!UUID_REGEX.test(rawExplicitDbId)) {
      throw new Error("Invalid ADHD_D1_DATABASE_ID: must be a valid RFC 4122 UUID.");
    }
    explicitDbId = rawExplicitDbId;
  }

  const rawAllowedOrigins = env.ADHD_ALLOWED_ORIGINS;
  /** @type {string | undefined} */
  let allowedOrigins;
  if (rawAllowedOrigins !== undefined && rawAllowedOrigins !== "") {
    if (hasControlCharacters(rawAllowedOrigins)) {
      throw new Error("Invalid ADHD_ALLOWED_ORIGINS: control characters are not allowed.");
    }
    allowedOrigins = rawAllowedOrigins;
  }

  return {
    workerName,
    dbName,
    explicitDbId,
    allowedOrigins,
  };
}

/**
 * Render an isolated temporary Wrangler TOML config from root `wrangler.toml` without mutating it.
 * @param {string} baseToml
 * @param {{ workerName: string; dbName: string; dbId: string; allowedOrigins?: string }} values
 * @returns {string}
 */
export function renderDeployWranglerConfig(baseToml, values) {
  if (!WORKER_NAME_REGEX.test(values.workerName)) {
    throw new Error("Invalid workerName provided to renderDeployWranglerConfig.");
  }
  if (!D1_NAME_REGEX.test(values.dbName)) {
    throw new Error("Invalid dbName provided to renderDeployWranglerConfig.");
  }
  if (!UUID_REGEX.test(values.dbId)) {
    throw new Error("Invalid dbId provided to renderDeployWranglerConfig.");
  }
  if (values.allowedOrigins !== undefined && hasControlCharacters(values.allowedOrigins)) {
    throw new Error("Invalid allowedOrigins provided to renderDeployWranglerConfig.");
  }

  const eol = baseToml.includes("\r\n") ? "\r\n" : "\n";
  const lines = baseToml.split(/\r?\n/);
  const d1Range = findTargetD1BlockRange(lines);
  if (!d1Range) {
    throw new Error('Root wrangler.toml is missing a [[d1_databases]] block for binding = "DB".');
  }

  let replacedWorkerName = false;
  let replacedDbName = false;
  let replacedDbId = false;
  let replacedAllowedOrigins = false;
  let varsHeaderIndex = -1;
  let varsSectionEndIndex = lines.length;
  let currentSection = "";
  let inTopLevel = true;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const header = parseTomlSectionHeader(line);
    if (header) {
      if (currentSection === "vars" && varsSectionEndIndex === lines.length) {
        varsSectionEndIndex = i;
      }
      inTopLevel = false;
      currentSection = header.kind === "table" ? header.name : `[[${header.name}]]`;
      if (header.kind === "table" && header.name === "vars") {
        varsHeaderIndex = i;
      }
      continue;
    }

    if (inTopLevel && /^\s*name\s*=/.test(line)) {
      lines[i] = `name = ${JSON.stringify(values.workerName)}`;
      replacedWorkerName = true;
      continue;
    }

    if (i > d1Range.start && i < d1Range.end) {
      if (/^\s*database_name\s*=/.test(line)) {
        lines[i] = `database_name = ${JSON.stringify(values.dbName)}`;
        replacedDbName = true;
        continue;
      }
      if (/^\s*database_id\s*=/.test(line)) {
        lines[i] = `database_id = ${JSON.stringify(values.dbId)}`;
        replacedDbId = true;
        continue;
      }
    }

    if (
      values.allowedOrigins !== undefined &&
      currentSection === "vars" &&
      /^\s*ALLOWED_ORIGINS\s*=/.test(line)
    ) {
      lines[i] = `ALLOWED_ORIGINS = ${JSON.stringify(values.allowedOrigins)}`;
      replacedAllowedOrigins = true;
    }
  }

  if (!replacedWorkerName || !replacedDbName || !replacedDbId) {
    throw new Error(
      "Root wrangler.toml did not contain expected top-level name and [[d1_databases]] database_name/database_id fields.",
    );
  }

  if (values.allowedOrigins !== undefined && !replacedAllowedOrigins) {
    const originsLine = `ALLOWED_ORIGINS = ${JSON.stringify(values.allowedOrigins)}`;
    if (varsHeaderIndex >= 0) {
      lines.splice(varsSectionEndIndex, 0, originsLine);
    } else {
      if ((lines[lines.length - 1] ?? "") !== "") {
        lines.push("");
      }
      lines.push("[vars]", originsLine);
    }
  }

  return lines.join(eol);
}

/**
 * Parse `wrangler d1 list --json` output, tolerating non-JSON preamble/postamble notices.
 * @param {string} stdout
 * @returns {D1ListEntry[]}
 */
export function parseD1ListJson(stdout) {
  const trimmed = stdout.trim();
  if (!trimmed) {
    throw new Error("`wrangler d1 list --json` returned empty output.");
  }

  try {
    const direct = JSON.parse(trimmed);
    if (Array.isArray(direct)) {
      return direct;
    }
  } catch {
    // Fall through to bracket scanning when Wrangler emits non-JSON notices.
  }

  const startPositions = [];
  const endPositions = [];
  for (let i = 0; i < stdout.length; i += 1) {
    const ch = stdout[i];
    if (ch === "[") {
      startPositions.push(i);
    } else if (ch === "]") {
      endPositions.push(i);
    }
  }

  for (const start of startPositions) {
    for (let j = endPositions.length - 1; j >= 0; j -= 1) {
      const end = endPositions[j];
      if (end === undefined || end <= start) {
        break;
      }
      try {
        const candidate = JSON.parse(stdout.slice(start, end + 1));
        if (Array.isArray(candidate)) {
          return candidate;
        }
      } catch {
        // Keep searching candidate spans.
      }
    }
  }

  throw new Error("Could not parse a JSON array from `wrangler d1 list --json` output.");
}

/**
 * Extract a validated D1 UUID from an object returned by Wrangler JSON output.
 * @param {unknown} value
 * @returns {string | null}
 */
function extractUuidFromJsonValue(value) {
  if (!value || typeof value !== "object") {
    return null;
  }
  const record = /** @type {Record<string, unknown>} */ (value);
  for (const key of ["uuid", "database_id"]) {
    const candidate = record[key];
    if (typeof candidate === "string" && UUID_REGEX.test(candidate)) {
      return candidate;
    }
  }
  if (record.result && typeof record.result === "object") {
    return extractUuidFromJsonValue(record.result);
  }
  return null;
}

/**
 * Extract the D1 UUID from `wrangler d1 create` output (supports JSON and human-readable formats).
 * @param {string} output
 * @returns {string | null}
 */
export function extractDatabaseIdFromCreateOutput(output) {
  const trimmed = output.trim();
  if (!trimmed) {
    return null;
  }

  try {
    const parsed = JSON.parse(trimmed);
    const fromDirectJson = extractUuidFromJsonValue(parsed);
    if (fromDirectJson) {
      return fromDirectJson;
    }
  } catch {
    // Fall through to embedded JSON / text patterns.
  }

  const firstBrace = output.indexOf("{");
  const lastBrace = output.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      const parsed = JSON.parse(output.slice(firstBrace, lastBrace + 1));
      const fromSlice = extractUuidFromJsonValue(parsed);
      if (fromSlice) {
        return fromSlice;
      }
    } catch {
      // Fall through to text patterns.
    }
  }

  const kvMatch = DB_ID_KV_REGEX.exec(output);
  if (kvMatch?.[1] && UUID_REGEX.test(kvMatch[1])) {
    return kvMatch[1];
  }

  const standaloneMatch = STANDALONE_UUID_REGEX.exec(output);
  if (standaloneMatch?.[1] && UUID_REGEX.test(standaloneMatch[1])) {
    return standaloneMatch[1];
  }

  return null;
}

/**
 * @param {string} repoRoot
 * @returns {string}
 */
export function resolveWranglerEntrypoint(repoRoot) {
  const require = createRequire(join(repoRoot, "package.json"));
  const wranglerPkgPath = require.resolve("wrangler/package.json");
  const wranglerDir = dirname(wranglerPkgPath);
  const wranglerPkg = /** @type {{ bin?: string | { wrangler?: string } }} */ (
    JSON.parse(readFileSync(wranglerPkgPath, "utf8"))
  );
  const binRel =
    typeof wranglerPkg.bin === "string"
      ? wranglerPkg.bin
      : typeof wranglerPkg.bin?.wrangler === "string"
        ? wranglerPkg.bin.wrangler
        : "./bin/wrangler.js";
  return resolve(wranglerDir, binRel);
}

/**
 * @param {CommandRunResult} result
 * @param {string} label
 * @returns {string}
 */
function formatCommandFailure(result, label) {
  if (result.error) {
    return `${label} failed to launch: ${result.error.message}`;
  }
  const detail = [result.stderr, result.stdout]
    .filter((part) => typeof part === "string" && part.trim() !== "")
    .join("\n")
    .trim();
  const statusPart =
    result.status !== null ? `exit code ${result.status}` : `signal ${result.signal ?? "unknown"}`;
  return detail
    ? `${label} failed (${statusPart}):\n${detail}`
    : `${label} failed (${statusPart}).`;
}

/**
 * @param {CommandRunner} runCommand
 * @param {string} execPath
 * @param {string} wranglerBin
 * @param {string} repoRoot
 * @param {Record<string, string | undefined>} ciEnv
 * @param {string} dbName
 * @returns {string | null}
 */
function lookupExistingD1DatabaseId(runCommand, execPath, wranglerBin, repoRoot, ciEnv, dbName) {
  const listResult = runCommand(execPath, [wranglerBin, "d1", "list", "--json"], {
    cwd: repoRoot,
    env: ciEnv,
    encoding: "utf8",
    shell: false,
    stdio: "pipe",
  });

  if (listResult.error || listResult.status !== 0) {
    throw new Error(formatCommandFailure(listResult, "`wrangler d1 list --json`"));
  }

  const databases = parseD1ListJson(listResult.stdout ?? "");
  for (const entry of databases) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    if (entry.name !== dbName) {
      continue;
    }
    const candidate =
      typeof entry.uuid === "string"
        ? entry.uuid
        : typeof entry.database_id === "string"
          ? entry.database_id
          : null;
    if (candidate && UUID_REGEX.test(candidate)) {
      return candidate;
    }
    throw new Error(`Found D1 database "${dbName}", but its UUID is malformed.`);
  }

  return null;
}

/**
 * @param {CommandRunner} runCommand
 * @param {string} execPath
 * @param {string} repoRoot
 * @param {Record<string, string | undefined>} env
 * @returns {void}
 */
function runFrontendBuild(runCommand, execPath, repoRoot, env) {
  const npmExecPath = env.npm_execpath;
  const useNodePnpm =
    typeof npmExecPath === "string" && npmExecPath !== "" && /\.(?:cjs|mjs|js)$/i.test(npmExecPath);

  const cmd = useNodePnpm ? execPath : "pnpm";
  const args = useNodePnpm ? [npmExecPath, "build"] : ["build"];

  const buildResult = runCommand(cmd, args, {
    cwd: repoRoot,
    env,
    encoding: "utf8",
    shell: false,
    stdio: "inherit",
  });

  if (buildResult.error || buildResult.status !== 0) {
    throw new Error(formatCommandFailure(buildResult, "`pnpm build`"));
  }
}

/**
 * Default synchronous process runner enforcing `shell: false`.
 * @type {CommandRunner}
 */
function defaultRunCommand(cmd, args, options) {
  return spawnSync(cmd, args, {
    cwd: options.cwd,
    env: options.env,
    encoding: options.encoding,
    input: options.input,
    stdio: options.stdio,
    shell: false,
  });
}

/**
 * Execute the full zero-edit Cloudflare deployment pipeline.
 * @param {RunCloudflareDeployParams} params
 * @returns {DeployResult}
 */
export function runCloudflareDeploy(params) {
  const {
    repoRoot,
    argv,
    env = process.env,
    execPath = process.execPath,
    runCommand = defaultRunCommand,
    log = (message) => console.log(message),
  } = params;

  const flags = parseCliArgs(argv);
  if (flags.help) {
    log(USAGE_TEXT);
    return {
      dryRun: flags.dryRun,
      workerName: "",
      dbName: "",
      dbId: "",
      tempConfigName: "",
    };
  }

  const baseWranglerPath = join(repoRoot, "wrangler.toml");
  const baseToml = readFileSync(baseWranglerPath, "utf8");
  const defaults = parseWranglerDefaults(baseToml);
  const options = resolveDeployOptions(defaults, env);
  const ownerSecrets = resolveOwnerSecrets(flags, env);
  const wranglerBin = params.wranglerBin ?? resolveWranglerEntrypoint(repoRoot);
  const ciEnv = { ...env, CI: "true" };

  /** @type {string} */
  let resolvedDbId;

  if (flags.dryRun) {
    resolvedDbId = options.explicitDbId ?? defaults.dbId;
    log(
      `[deploy:cloudflare] Dry-run mode: skipping remote D1 lookup/create (worker="${options.workerName}", db="${options.dbName}").`,
    );
  } else if (options.explicitDbId) {
    resolvedDbId = options.explicitDbId;
    log(
      `[deploy:cloudflare] Using explicit ADHD_D1_DATABASE_ID for "${options.dbName}" (${resolvedDbId}).`,
    );
  } else {
    log(`[deploy:cloudflare] Looking up Cloudflare D1 database "${options.dbName}"...`);
    const existingId = lookupExistingD1DatabaseId(
      runCommand,
      execPath,
      wranglerBin,
      repoRoot,
      ciEnv,
      options.dbName,
    );

    if (existingId) {
      resolvedDbId = existingId;
      log(
        `[deploy:cloudflare] Reusing existing D1 database "${options.dbName}" (${resolvedDbId}).`,
      );
    } else if (flags.noCreate) {
      throw new Error(
        `D1 database "${options.dbName}" was not found and --no-create was specified. Create the database first or set ADHD_D1_DATABASE_ID.`,
      );
    } else {
      log(`[deploy:cloudflare] D1 database "${options.dbName}" not found; creating it...`);
      const createResult = runCommand(execPath, [wranglerBin, "d1", "create", options.dbName], {
        cwd: repoRoot,
        env: ciEnv,
        encoding: "utf8",
        shell: false,
        stdio: "pipe",
      });

      if (!createResult.error && createResult.status === 0) {
        const createdId = extractDatabaseIdFromCreateOutput(
          `${createResult.stdout ?? ""}\n${createResult.stderr ?? ""}`,
        );
        if (!createdId) {
          throw new Error(
            `Created D1 database "${options.dbName}", but could not extract a valid UUID from Wrangler output.`,
          );
        }
        resolvedDbId = createdId;
        log(`[deploy:cloudflare] Created D1 database "${options.dbName}" (${resolvedDbId}).`);
      } else {
        const combinedError = `${createResult.stderr ?? ""}\n${createResult.stdout ?? ""}`;
        if (ALREADY_EXISTS_REGEX.test(combinedError)) {
          log(
            `[deploy:cloudflare] D1 database "${options.dbName}" already exists; re-querying \`wrangler d1 list --json\`...`,
          );
          const recoveredId = lookupExistingD1DatabaseId(
            runCommand,
            execPath,
            wranglerBin,
            repoRoot,
            ciEnv,
            options.dbName,
          );
          if (!recoveredId) {
            throw new Error(
              `D1 database "${options.dbName}" reported already exists, but could not be found in \`wrangler d1 list --json\`.`,
            );
          }
          resolvedDbId = recoveredId;
          log(`[deploy:cloudflare] Recovered D1 database "${options.dbName}" (${resolvedDbId}).`);
        } else {
          throw new Error(
            formatCommandFailure(createResult, `\`wrangler d1 create ${options.dbName}\``),
          );
        }
      }
    }
  }

  const distIndexPath = join(repoRoot, "apps", "web", "dist", "index.html");
  if (!flags.skipBuild && !existsSync(distIndexPath)) {
    log("[deploy:cloudflare] apps/web/dist/index.html not found; running `pnpm build`...");
    runFrontendBuild(runCommand, execPath, repoRoot, env);
    if (!existsSync(distIndexPath)) {
      throw new Error("`pnpm build` completed, but apps/web/dist/index.html is still missing.");
    }
  }

  const renderedToml = renderDeployWranglerConfig(baseToml, {
    workerName: options.workerName,
    dbName: options.dbName,
    dbId: resolvedDbId,
    allowedOrigins: options.allowedOrigins,
  });

  const tempConfigName = `wrangler.deploy.${process.pid}.${randomBytes(6).toString("hex")}.toml`;
  const tempConfigPath = join(repoRoot, tempConfigName);

  const cleanupTempConfig = () => {
    rmSync(tempConfigPath, { force: true });
  };
  const handleSigInt = () => {
    cleanupTempConfig();
    process.exit(130);
  };
  const handleSigTerm = () => {
    cleanupTempConfig();
    process.exit(143);
  };

  writeFileSync(tempConfigPath, renderedToml, { encoding: "utf8", mode: 0o600 });
  process.on("SIGINT", handleSigInt);
  process.on("SIGTERM", handleSigTerm);

  try {
    if (!flags.dryRun && !flags.skipMigrations) {
      log(`[deploy:cloudflare] Applying remote D1 migrations using ${basename(tempConfigPath)}...`);
      const migrateResult = runCommand(
        execPath,
        [wranglerBin, "d1", "migrations", "apply", "DB", "--remote", "--config", tempConfigPath],
        {
          cwd: repoRoot,
          env: ciEnv,
          encoding: "utf8",
          shell: false,
          stdio: "inherit",
        },
      );
      if (migrateResult.error || migrateResult.status !== 0) {
        throw new Error(
          formatCommandFailure(migrateResult, "`wrangler d1 migrations apply DB --remote`"),
        );
      }
    }

    const deployArgs = flags.dryRun
      ? [wranglerBin, "deploy", "--dry-run", "--config", tempConfigPath]
      : [wranglerBin, "deploy", "--config", tempConfigPath];

    log(
      flags.dryRun
        ? `[deploy:cloudflare] Running Wrangler deploy dry-run (${basename(tempConfigPath)})...`
        : `[deploy:cloudflare] Deploying Worker "${options.workerName}" (${basename(tempConfigPath)})...`,
    );

    const deployResult = runCommand(execPath, deployArgs, {
      cwd: repoRoot,
      env: ciEnv,
      encoding: "utf8",
      shell: false,
      stdio: flags.dryRun ? "inherit" : "pipe",
    });

    if (deployResult.error || deployResult.status !== 0) {
      throw new Error(
        formatCommandFailure(
          deployResult,
          flags.dryRun ? "`wrangler deploy --dry-run`" : "`wrangler deploy`",
        ),
      );
    }

    /** @type {string[]} */
    const secretsPushed = [];
    if (flags.dryRun) {
      if (ownerSecrets.username !== undefined || ownerSecrets.password !== undefined) {
        log("[deploy:cloudflare] Dry-run mode: skipping `wrangler secret put` for owner secrets.");
      }
    } else {
      if (ownerSecrets.username !== undefined) {
        log("[deploy:cloudflare] Pushing OWNER_USERNAME via `wrangler secret put` (stdin)...");
        pushWranglerSecret(
          runCommand,
          execPath,
          wranglerBin,
          repoRoot,
          ciEnv,
          tempConfigPath,
          "OWNER_USERNAME",
          ownerSecrets.username,
        );
        secretsPushed.push("OWNER_USERNAME");
      }
      if (ownerSecrets.password !== undefined) {
        log("[deploy:cloudflare] Pushing OWNER_PASSWORD via `wrangler secret put` (stdin)...");
        pushWranglerSecret(
          runCommand,
          execPath,
          wranglerBin,
          repoRoot,
          ciEnv,
          tempConfigPath,
          "OWNER_PASSWORD",
          ownerSecrets.password,
        );
        secretsPushed.push("OWNER_PASSWORD");
      }
    }

    const deployOutput = `${deployResult.stdout ?? ""}\n${deployResult.stderr ?? ""}`;
    if (!flags.dryRun && deployOutput.trim().length > 0) {
      log(deployOutput.trim());
    }
    const deployedUrl = flags.dryRun ? undefined : extractDeployedUrlFromOutput(deployOutput);

    if (!flags.dryRun) {
      if (deployedUrl) {
        log(`[deploy:cloudflare] Live URL: ${deployedUrl}`);
      }
      log(`[deploy:cloudflare] ${POST_DEPLOY_SYNC_GUIDANCE}`);
    }

    return {
      dryRun: flags.dryRun,
      workerName: options.workerName,
      dbName: options.dbName,
      dbId: resolvedDbId,
      tempConfigName,
      ...(deployedUrl ? { deployedUrl } : {}),
      ...(secretsPushed.length > 0 ? { secretsPushed } : {}),
    };
  } finally {
    process.off("SIGINT", handleSigInt);
    process.off("SIGTERM", handleSigTerm);
    cleanupTempConfig();
  }
}
