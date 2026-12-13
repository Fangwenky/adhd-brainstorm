declare module "node:child_process" {
  export interface SpawnSyncOptions {
    cwd?: string;
    env?: Record<string, string | undefined>;
    encoding?: "utf8";
    input?: string;
    shell?: boolean;
    stdio?: "inherit" | "pipe" | Array<"inherit" | "pipe" | "ignore">;
  }

  export interface SpawnSyncResult {
    status: number | null;
    signal: string | null;
    stdout: string | null;
    stderr: string | null;
    error?: Error;
  }

  export function spawnSync(
    command: string,
    args: readonly string[],
    options?: SpawnSyncOptions,
  ): SpawnSyncResult;
}

declare module "node:crypto" {
  export function randomBytes(size: number): { toString(encoding: "hex"): string };
}

declare module "node:fs" {
  export function existsSync(path: string): boolean;
  export function mkdtempSync(prefix: string): string;
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void;
  export function readdirSync(path: string): string[];
  export function readFileSync(path: string, encoding: "utf8"): string;
  export function rmSync(path: string, options?: { force?: boolean; recursive?: boolean }): void;
  export function writeFileSync(
    path: string,
    data: string,
    options?: "utf8" | { encoding?: "utf8"; mode?: number },
  ): void;
}

declare module "node:module" {
  export interface NodeRequireLike {
    resolve(id: string): string;
  }
  export function createRequire(filename: string | URL): NodeRequireLike;
}

declare module "node:os" {
  export function tmpdir(): string;
}

declare module "node:path" {
  export function basename(path: string): string;
  export function dirname(path: string): string;
  export function join(...paths: string[]): string;
  export function resolve(...paths: string[]): string;
}

declare module "node:url" {
  export function fileURLToPath(url: string | URL): string;
  export function pathToFileURL(path: string): URL;
}

declare const process: {
  readonly argv: string[];
  readonly env: Record<string, string | undefined>;
  readonly execPath: string;
  readonly pid: number;
  exitCode?: number;
  exit(code?: number): never;
  on(event: "SIGINT" | "SIGTERM", listener: () => void): void;
  off(event: "SIGINT" | "SIGTERM", listener: () => void): void;
};
