import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CliUsageError,
  extractDatabaseIdFromCreateOutput,
  extractDeployedUrlFromOutput,
  POST_DEPLOY_SYNC_GUIDANCE,
  parseCliArgs,
  parseD1ListJson,
  parseWranglerDefaults,
  renderDeployWranglerConfig,
  resolveDeployOptions,
  runCloudflareDeploy,
  USAGE_TEXT,
} from "./deploy-cloudflare-lib.mjs";

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPTS_DIR, "..");
const REAL_WRANGLER_TOML_PATH = join(REPO_ROOT, "wrangler.toml");

const SAMPLE_WRANGLER_TOML = [
  'name = "adhd-brainstorm"',
  'main = "apps/api/src/index.ts"',
  'compatibility_date = "2026-12-01"',
  "",
  "[assets]",
  'directory = "apps/web/dist"',
  'not_found_handling = "single-page-application"',
  'run_worker_first = ["/api/*"]',
  "",
  "[[d1_databases]]",
  'binding = "DB"',
  'database_name = "adhd-brainstorm-db"',
  'database_id = "00000000-0000-0000-0000-000000000000"',
  'migrations_dir = "migrations"',
  "",
  "[vars]",
  'ALLOWED_ORIGINS = "tauri://localhost,http://tauri.localhost"',
  "",
].join("\n");

interface RecordedCall {
  cmd: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string | undefined>;
  shell?: boolean;
  stdio?: "inherit" | "pipe" | Array<"inherit" | "pipe" | "ignore">;
  tempConfigSnapshot?: string;
}

function createTempRepoFixture(options?: { withBuildOutput?: boolean; wranglerToml?: string }): {
  dir: string;
  cleanup: () => void;
} {
  const dir = mkdtempSync(join(tmpdir(), "adhd-deploy-test-"));
  writeFileSync(join(dir, "wrangler.toml"), options?.wranglerToml ?? SAMPLE_WRANGLER_TOML, "utf8");
  if (options?.withBuildOutput !== false) {
    const distDir = join(dir, "apps", "web", "dist");
    mkdirSync(distDir, { recursive: true });
    writeFileSync(join(distDir, "index.html"), "<!doctype html><html></html>", "utf8");
  }
  return {
    dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

describe("deploy-cloudflare TOML parsing & rendering", () => {
  it("parses defaults from root wrangler.toml and preserves relative paths and bindings", () => {
    const originalToml = readFileSync(REAL_WRANGLER_TOML_PATH, "utf8");
    const defaults = parseWranglerDefaults(originalToml);

    expect(defaults).toEqual({
      workerName: "adhd-brainstorm",
      dbName: "adhd-brainstorm-db",
      dbId: "00000000-0000-0000-0000-000000000000",
    });

    const rendered = renderDeployWranglerConfig(originalToml, {
      workerName: "my-brainstorm-app",
      dbName: "my_custom_db",
      dbId: "11111111-2222-3333-4444-555555555555",
      allowedOrigins: 'https://brain.example.com,"quoted"\\path',
    });

    expect(rendered).toContain('name = "my-brainstorm-app"');
    expect(rendered).toContain('main = "apps/api/src/index.ts"');
    expect(rendered).toContain('directory = "apps/web/dist"');
    expect(rendered).toContain('migrations_dir = "migrations"');
    expect(rendered).toContain('database_name = "my_custom_db"');
    expect(rendered).toContain('database_id = "11111111-2222-3333-4444-555555555555"');
    expect(rendered).toContain(
      `ALLOWED_ORIGINS = ${JSON.stringify('https://brain.example.com,"quoted"\\path')}`,
    );
    expect(rendered).not.toContain("r2_buckets");

    // Tracked wrangler.toml remains byte-for-byte untouched
    expect(readFileSync(REAL_WRANGLER_TOML_PATH, "utf8")).toBe(originalToml);
  });

  it("leaves ALLOWED_ORIGINS unchanged when override is omitted and targets only binding = DB", () => {
    const multiD1Toml = [
      'name = "adhd-brainstorm"',
      'main = "apps/api/src/index.ts"',
      "",
      "[[d1_databases]]",
      'binding = "OTHER_DB"',
      'database_name = "other-db"',
      'database_id = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"',
      "",
      "[[d1_databases]]",
      'binding = "DB"',
      'database_name = "adhd-brainstorm-db"',
      'database_id = "00000000-0000-0000-0000-000000000000"',
      'migrations_dir = "migrations"',
      "",
      "[vars]",
      'ALLOWED_ORIGINS = "tauri://localhost,http://tauri.localhost"',
      "",
    ].join("\n");

    const rendered = renderDeployWranglerConfig(multiD1Toml, {
      workerName: "adhd-brainstorm",
      dbName: "custom-db",
      dbId: "12345678-1234-1234-1234-123456789abc",
    });

    expect(rendered).toContain('database_name = "other-db"');
    expect(rendered).toContain('database_id = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"');
    expect(rendered).toContain('database_name = "custom-db"');
    expect(rendered).toContain('database_id = "12345678-1234-1234-1234-123456789abc"');
    expect(rendered).toContain('ALLOWED_ORIGINS = "tauri://localhost,http://tauri.localhost"');
  });
});

describe("deploy-cloudflare strict validation & injection defense", () => {
  const defaults = parseWranglerDefaults(SAMPLE_WRANGLER_TOML);

  it("rejects invalid Worker names", () => {
    const badNames = [
      "MyWorker",
      "-leading-dash",
      "trailing-dash-",
      "has space",
      "bad;rm -rf /",
      "a".repeat(64),
      "under_score",
      "   ",
    ];
    for (const workerName of badNames) {
      expect(
        () => resolveDeployOptions(defaults, { ADHD_WORKER_NAME: workerName }),
        `expected rejection for workerName=${JSON.stringify(workerName)}`,
      ).toThrow(/ADHD_WORKER_NAME/i);
    }
  });

  it("accepts valid edge-case Worker names", () => {
    expect(resolveDeployOptions(defaults, { ADHD_WORKER_NAME: "a" }).workerName).toBe("a");
    expect(
      resolveDeployOptions(defaults, { ADHD_WORKER_NAME: `a${"b".repeat(61)}9` }).workerName,
    ).toBe(`a${"b".repeat(61)}9`);
  });

  it("rejects invalid D1 database names", () => {
    const badDbNames = ["db name", "db;drop", "db.name", 'db"quote', "a".repeat(65), "db\nname"];
    for (const dbName of badDbNames) {
      expect(
        () => resolveDeployOptions(defaults, { ADHD_D1_DATABASE_NAME: dbName }),
        `expected rejection for dbName=${JSON.stringify(dbName)}`,
      ).toThrow(/ADHD_D1_DATABASE_NAME/i);
    }
  });

  it("rejects malformed UUIDs for ADHD_D1_DATABASE_ID", () => {
    const badIds = [
      "not-a-uuid",
      "00000000-0000-0000-0000-00000000000",
      "00000000-0000-0000-0000-00000000000g",
      "12345678-1234-1234-1234-123456789abc\n",
      "12345678-1234-1234-1234-123456789abc;echo hi",
    ];
    for (const dbId of badIds) {
      expect(
        () => resolveDeployOptions(defaults, { ADHD_D1_DATABASE_ID: dbId }),
        `expected rejection for dbId=${JSON.stringify(dbId)}`,
      ).toThrow(/ADHD_D1_DATABASE_ID/i);
    }
  });

  it("rejects control characters and newlines in ADHD_ALLOWED_ORIGINS", () => {
    const badOrigins = [
      "https://ok.example.com\n[d1_databases]",
      "https://ok.example.com\rhttps://evil.example.com",
      "https://ok.example.com\t",
      "https://ok.example.com\u0000",
      "https://ok.example.com\u007f",
    ];
    for (const origins of badOrigins) {
      expect(
        () => resolveDeployOptions(defaults, { ADHD_ALLOWED_ORIGINS: origins }),
        `expected rejection for origins=${JSON.stringify(origins)}`,
      ).toThrow(/ADHD_ALLOWED_ORIGINS/i);
    }
  });

  it("parses supported CLI flags and rejects unknown flags or positional arguments", () => {
    expect(parseCliArgs(["--dry-run", "--no-create", "--skip-migrations", "--skip-build"])).toEqual(
      {
        dryRun: true,
        noCreate: true,
        skipMigrations: true,
        skipBuild: true,
        help: false,
      },
    );

    expect(() => parseCliArgs(["--unknown-flag"])).toThrow(/Unknown argument.*--unknown-flag/i);
    expect(() => parseCliArgs(["deploy"])).toThrow(/Unknown argument.*deploy/i);
  });
});

describe("deploy-cloudflare Wrangler output parsers", () => {
  it("parses d1 list --json even with non-JSON preamble notices", () => {
    const stdout = [
      " ⛅️ wrangler 4.171.0",
      "Notice: Checking for updates...",
      JSON.stringify([
        { name: "other-db", uuid: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" },
        { name: "adhd-brainstorm-db", uuid: "11111111-2222-3333-4444-555555555555" },
      ]),
    ].join("\n");

    const list = parseD1ListJson(stdout);
    expect(list).toHaveLength(2);
    expect(list[1]).toEqual({
      name: "adhd-brainstorm-db",
      uuid: "11111111-2222-3333-4444-555555555555",
    });
  });

  it("extracts UUID from both JSON and human-readable d1 create outputs", () => {
    expect(
      extractDatabaseIdFromCreateOutput(
        '{"uuid":"11111111-2222-3333-4444-555555555555","name":"adhd-brainstorm-db"}',
      ),
    ).toBe("11111111-2222-3333-4444-555555555555");

    const humanOutput = [
      "✅ Successfully created DB 'adhd-brainstorm-db' in region WNAM",
      "Created your new D1 database.",
      "",
      "[[d1_databases]]",
      'binding = "DB"',
      'database_name = "adhd-brainstorm-db"',
      'database_id = "99999999-8888-7777-6666-555555555555"',
    ].join("\n");
    expect(extractDatabaseIdFromCreateOutput(humanOutput)).toBe(
      "99999999-8888-7777-6666-555555555555",
    );
  });
});

describe("deploy-cloudflare orchestration behavior", () => {
  it("reuses existing database UUID from d1 list --json without calling d1 create", () => {
    const fixture = createTempRepoFixture();
    const calls: RecordedCall[] = [];
    const logs: string[] = [];

    try {
      const result = runCloudflareDeploy({
        repoRoot: fixture.dir,
        argv: [],
        env: {
          CLOUDFLARE_API_TOKEN: "super-secret-cf-token",
          OWNER_PASSWORD: "super-secret-owner-pw",
          SESSION_SECRET: "super-secret-session-key",
        },
        wranglerBin: "/fake/wrangler.js",
        execPath: "/fake/node",
        log: (line) => logs.push(line),
        runCommand: (cmd, args, opts) => {
          const configFlagIdx = args.indexOf("--config");
          const tempConfigPath = configFlagIdx >= 0 ? args[configFlagIdx + 1] : undefined;
          calls.push({
            cmd,
            args: [...args],
            cwd: opts.cwd,
            env: opts.env,
            shell: opts.shell,
            stdio: opts.stdio,
            tempConfigSnapshot:
              tempConfigPath && existsSync(tempConfigPath)
                ? readFileSync(tempConfigPath, "utf8")
                : undefined,
          });

          if (args.includes("list")) {
            return {
              status: 0,
              signal: null,
              stdout: JSON.stringify([
                { name: "adhd-brainstorm-db", uuid: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" },
              ]),
              stderr: "",
            };
          }
          return { status: 0, signal: null, stdout: "", stderr: "" };
        },
      });

      expect(result.dbId).toBe("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
      expect(calls).toHaveLength(4);

      // Every subprocess call uses shell: false and CI: "true"
      for (const call of calls) {
        expect(call.shell).toBe(false);
        expect(call.env?.CI).toBe("true");
        expect(call.cmd).toBe("/fake/node");
      }

      // 1. d1 list --json (no d1 create!)
      expect(calls[0]?.args).toEqual(["/fake/wrangler.js", "d1", "list", "--json"]);
      expect(calls.some((call) => call.args.includes("create"))).toBe(false);

      // 2. remote migrations with temp config in repo root
      expect(calls[1]?.args.slice(0, 6)).toEqual([
        "/fake/wrangler.js",
        "d1",
        "migrations",
        "apply",
        "DB",
        "--remote",
      ]);
      expect(calls[1]?.args[6]).toBe("--config");
      const tempConfigPath = calls[1]?.args[7] ?? "";
      expect(dirname(tempConfigPath)).toBe(fixture.dir);
      expect(basename(tempConfigPath)).toMatch(/^wrangler\.deploy\.\d+\.[0-9a-f]+\.toml$/);
      expect(calls[1]?.tempConfigSnapshot).toContain(
        'database_id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"',
      );

      // 3. wrangler deploy with same temp config
      expect(calls[2]?.args).toEqual(["/fake/wrangler.js", "deploy", "--config", tempConfigPath]);

      // 4. OWNER_PASSWORD from env pushed strictly via `wrangler secret put` stdin (never in args)
      expect(calls[3]?.args).toEqual([
        "/fake/wrangler.js",
        "secret",
        "put",
        "OWNER_PASSWORD",
        "--config",
        tempConfigPath,
      ]);

      // Cleanup verified
      expect(existsSync(tempConfigPath)).toBe(false);
      expect(readdirSync(fixture.dir).filter((f) => f.startsWith("wrangler.deploy."))).toEqual([]);
      expect(readFileSync(join(fixture.dir, "wrangler.toml"), "utf8")).toBe(SAMPLE_WRANGLER_TOML);

      // Secret hygiene: never echo sensitive env values
      const combinedLogs = logs.join("\n");
      expect(combinedLogs).not.toContain("super-secret-cf-token");
      expect(combinedLogs).not.toContain("super-secret-owner-pw");
      expect(combinedLogs).not.toContain("super-secret-session-key");
    } finally {
      fixture.cleanup();
    }
  });

  it("auto-creates D1 database on list miss and handles both JSON and text stdout formats", () => {
    const outputs = [
      '{"uuid":"11111111-2222-3333-4444-555555555555"}',
      'Created DB!\n[[d1_databases]]\ndatabase_id = "22222222-3333-4444-5555-666666666666"\n',
    ];
    const expectedIds = [
      "11111111-2222-3333-4444-555555555555",
      "22222222-3333-4444-5555-666666666666",
    ];

    for (const [idx, createStdout] of outputs.entries()) {
      const fixture = createTempRepoFixture();
      const calls: RecordedCall[] = [];
      try {
        const result = runCloudflareDeploy({
          repoRoot: fixture.dir,
          argv: [],
          env: {},
          wranglerBin: "/fake/wrangler.js",
          execPath: "/fake/node",
          log: () => {},
          runCommand: (cmd, args, opts) => {
            calls.push({ cmd, args: [...args], env: opts.env, shell: opts.shell });
            if (args.includes("list")) {
              return { status: 0, signal: null, stdout: "[]", stderr: "" };
            }
            if (args.includes("create")) {
              return { status: 0, signal: null, stdout: createStdout, stderr: "" };
            }
            return { status: 0, signal: null, stdout: "", stderr: "" };
          },
        });

        expect(result.dbId).toBe(expectedIds[idx]);
        expect(calls[0]?.args).toEqual(["/fake/wrangler.js", "d1", "list", "--json"]);
        expect(calls[1]?.args).toEqual(["/fake/wrangler.js", "d1", "create", "adhd-brainstorm-db"]);
        expect(calls[1]?.shell).toBe(false);
        expect(calls[1]?.env?.CI).toBe("true");
      } finally {
        fixture.cleanup();
      }
    }
  });

  it("fails cleanly on list miss when --no-create is set", () => {
    const fixture = createTempRepoFixture();
    const calls: RecordedCall[] = [];
    try {
      expect(() =>
        runCloudflareDeploy({
          repoRoot: fixture.dir,
          argv: ["--no-create"],
          env: {},
          wranglerBin: "/fake/wrangler.js",
          execPath: "/fake/node",
          log: () => {},
          runCommand: (cmd, args, opts) => {
            calls.push({ cmd, args: [...args], env: opts.env, shell: opts.shell });
            return { status: 0, signal: null, stdout: "[]", stderr: "" };
          },
        }),
      ).toThrow(/--no-create/i);

      expect(calls).toHaveLength(1);
      expect(calls[0]?.args).toEqual(["/fake/wrangler.js", "d1", "list", "--json"]);
    } finally {
      fixture.cleanup();
    }
  });

  it("falls back to re-querying d1 list --json once when d1 create reports already exists", () => {
    const fixture = createTempRepoFixture();
    const calls: RecordedCall[] = [];
    let listCount = 0;

    try {
      const result = runCloudflareDeploy({
        repoRoot: fixture.dir,
        argv: ["--skip-migrations"],
        env: {},
        wranglerBin: "/fake/wrangler.js",
        execPath: "/fake/node",
        log: () => {},
        runCommand: (cmd, args, opts) => {
          calls.push({ cmd, args: [...args], env: opts.env, shell: opts.shell });
          if (args.includes("list")) {
            listCount += 1;
            if (listCount === 1) {
              return { status: 0, signal: null, stdout: "[]", stderr: "" };
            }
            return {
              status: 0,
              signal: null,
              stdout: JSON.stringify([
                { name: "adhd-brainstorm-db", uuid: "33333333-4444-5555-6666-777777777777" },
              ]),
              stderr: "",
            };
          }
          if (args.includes("create")) {
            return {
              status: 1,
              signal: null,
              stdout: "",
              stderr: "✘ [ERROR] A database with that name already exists [code: 7502]",
            };
          }
          return { status: 0, signal: null, stdout: "", stderr: "" };
        },
      });

      expect(result.dbId).toBe("33333333-4444-5555-6666-777777777777");
      expect(listCount).toBe(2);
      expect(calls.map((c) => c.args.slice(1, 3))).toEqual([
        ["d1", "list"],
        ["d1", "create"],
        ["d1", "list"],
        ["deploy", "--config"],
      ]);
    } finally {
      fixture.cleanup();
    }
  });

  it("skips remote D1 calls and migrations on --dry-run, and respects --skip-migrations", () => {
    const fixture = createTempRepoFixture();
    const dryRunCalls: RecordedCall[] = [];

    try {
      runCloudflareDeploy({
        repoRoot: fixture.dir,
        argv: ["--dry-run"],
        env: {},
        wranglerBin: "/fake/wrangler.js",
        execPath: "/fake/node",
        log: () => {},
        runCommand: (cmd, args, opts) => {
          dryRunCalls.push({ cmd, args: [...args], env: opts.env, shell: opts.shell });
          return { status: 0, signal: null, stdout: "", stderr: "" };
        },
      });

      expect(dryRunCalls).toHaveLength(1);
      expect(dryRunCalls[0]?.args.slice(0, 4)).toEqual([
        "/fake/wrangler.js",
        "deploy",
        "--dry-run",
        "--config",
      ]);

      // With explicit ID + --skip-migrations: skips d1 list, d1 create, and migrations apply
      const skipMigrationCalls: RecordedCall[] = [];
      runCloudflareDeploy({
        repoRoot: fixture.dir,
        argv: ["--skip-migrations"],
        env: { ADHD_D1_DATABASE_ID: "44444444-5555-6666-7777-888888888888" },
        wranglerBin: "/fake/wrangler.js",
        execPath: "/fake/node",
        log: () => {},
        runCommand: (cmd, args, opts) => {
          skipMigrationCalls.push({ cmd, args: [...args], env: opts.env, shell: opts.shell });
          return { status: 0, signal: null, stdout: "", stderr: "" };
        },
      });

      expect(skipMigrationCalls).toHaveLength(1);
      expect(skipMigrationCalls[0]?.args.slice(0, 3)).toEqual([
        "/fake/wrangler.js",
        "deploy",
        "--config",
      ]);
    } finally {
      fixture.cleanup();
    }
  });

  it("runs pnpm build when apps/web/dist/index.html is missing unless --skip-build is set", () => {
    const fixture = createTempRepoFixture({ withBuildOutput: false });
    const calls: RecordedCall[] = [];

    try {
      runCloudflareDeploy({
        repoRoot: fixture.dir,
        argv: ["--dry-run"],
        env: { npm_execpath: "/fake/pnpm.cjs" },
        wranglerBin: "/fake/wrangler.js",
        execPath: "/fake/node",
        log: () => {},
        runCommand: (cmd, args, opts) => {
          calls.push({ cmd, args: [...args], env: opts.env, shell: opts.shell });
          if (args.includes("build")) {
            const distDir = join(fixture.dir, "apps", "web", "dist");
            mkdirSync(distDir, { recursive: true });
            writeFileSync(join(distDir, "index.html"), "<html>built</html>", "utf8");
          }
          return { status: 0, signal: null, stdout: "", stderr: "" };
        },
      });

      expect(calls).toHaveLength(2);
      expect(calls[0]?.cmd).toBe("/fake/node");
      expect(calls[0]?.args).toEqual(["/fake/pnpm.cjs", "build"]);
      expect(calls[0]?.shell).toBe(false);
      expect(calls[1]?.args.slice(1, 3)).toEqual(["deploy", "--dry-run"]);

      // Remove build output and test --skip-build skips pnpm build
      rmSync(join(fixture.dir, "apps"), { recursive: true, force: true });
      const skipBuildCalls: RecordedCall[] = [];
      runCloudflareDeploy({
        repoRoot: fixture.dir,
        argv: ["--dry-run", "--skip-build"],
        env: {},
        wranglerBin: "/fake/wrangler.js",
        execPath: "/fake/node",
        log: () => {},
        runCommand: (cmd, args, opts) => {
          skipBuildCalls.push({ cmd, args: [...args], env: opts.env, shell: opts.shell });
          return { status: 0, signal: null, stdout: "", stderr: "" };
        },
      });
      expect(skipBuildCalls).toHaveLength(1);
      expect(skipBuildCalls[0]?.args.slice(1, 3)).toEqual(["deploy", "--dry-run"]);
    } finally {
      fixture.cleanup();
    }
  });

  it("unconditionally deletes temporary config when migration or deploy fails", () => {
    for (const failStep of ["migrations", "deploy"] as const) {
      const fixture = createTempRepoFixture();
      let observedTempPath = "";

      try {
        expect(() =>
          runCloudflareDeploy({
            repoRoot: fixture.dir,
            argv: [],
            env: { ADHD_D1_DATABASE_ID: "55555555-6666-7777-8888-999999999999" },
            wranglerBin: "/fake/wrangler.js",
            execPath: "/fake/node",
            log: () => {},
            runCommand: (_cmd, args) => {
              const idx = args.indexOf("--config");
              if (idx >= 0) {
                observedTempPath = args[idx + 1] ?? "";
                expect(existsSync(observedTempPath)).toBe(true);
              }
              if (failStep === "migrations" && args.includes("migrations")) {
                return { status: 1, signal: null, stdout: "", stderr: "migration boom" };
              }
              if (failStep === "deploy" && args[1] === "deploy") {
                return { status: 1, signal: null, stdout: "", stderr: "deploy boom" };
              }
              return { status: 0, signal: null, stdout: "", stderr: "" };
            },
          }),
        ).toThrow(new RegExp(failStep, "i"));

        expect(observedTempPath).not.toBe("");
        expect(existsSync(observedTempPath)).toBe(false);
        expect(readdirSync(fixture.dir).filter((f) => f.startsWith("wrangler.deploy."))).toEqual(
          [],
        );
        expect(readFileSync(join(fixture.dir, "wrangler.toml"), "utf8")).toBe(SAMPLE_WRANGLER_TOML);
      } finally {
        fixture.cleanup();
      }
    }
  });
});

describe("deploy-cloudflare real end-to-end --dry-run", () => {
  it("bundles Worker & apps/web/dist with DB and ALLOWED_ORIGINS, zero R2, and zero leftover files", () => {
    const beforeToml = readFileSync(REAL_WRANGLER_TOML_PATH, "utf8");
    const result = spawnSync(
      process.execPath,
      [join(SCRIPTS_DIR, "deploy-cloudflare.mjs"), "--dry-run"],
      {
        cwd: REPO_ROOT,
        encoding: "utf8",
        shell: false,
      },
    );

    const combinedOutput = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
    expect(result.status, combinedOutput).toBe(0);
    expect(combinedOutput).toContain("apps/web/dist");
    expect(combinedOutput).toContain("env.DB");
    expect(combinedOutput).toContain("env.ALLOWED_ORIGINS");
    expect(combinedOutput).not.toMatch(/R2 Bucket/i);

    const leftoverConfigs = readdirSync(REPO_ROOT).filter((name) =>
      name.startsWith("wrangler.deploy."),
    );
    expect(leftoverConfigs).toEqual([]);
    expect(readFileSync(REAL_WRANGLER_TOML_PATH, "utf8")).toBe(beforeToml);
  }, 30_000);

  it("exits non-zero with usage help on unknown CLI flags", () => {
    const result = spawnSync(
      process.execPath,
      [join(SCRIPTS_DIR, "deploy-cloudflare.mjs"), "--bogus-flag"],
      {
        cwd: REPO_ROOT,
        encoding: "utf8",
        shell: false,
      },
    );

    expect(result.status).not.toBe(0);
    expect(`${result.stdout ?? ""}\n${result.stderr ?? ""}`).toMatch(/Usage:/i);
  });
});

describe("deploy-cloudflare v0.3 owner secret stdin piping & live URL guidance", () => {
  it("pushes --username and --password ONLY via wrangler secret put stdin with zero plaintext leakage and prints live URL + sync guidance", () => {
    const fixture = createTempRepoFixture();
    try {
      const secretUser = "owner_fang_2026";
      const secretPass = "UltraSecretPass!9876";
      const logs: string[] = [];
      const calls: Array<{ args: string[]; input?: string; tempToml?: string }> = [];

      const result = runCloudflareDeploy({
        repoRoot: fixture.dir,
        argv: ["--username", secretUser, "--password", secretPass],
        env: { ADHD_D1_DATABASE_ID: "11111111-2222-3333-4444-555555555555" },
        wranglerBin: "/fake/wrangler.js",
        execPath: "/fake/node",
        log: (msg) => logs.push(msg),
        runCommand: (_cmd, args, opts) => {
          const cfgIdx = args.indexOf("--config");
          const cfgPath = cfgIdx >= 0 ? args[cfgIdx + 1] : undefined;
          calls.push({
            args: [...args],
            ...(opts.input !== undefined ? { input: opts.input } : {}),
            ...(cfgPath && existsSync(cfgPath) ? { tempToml: readFileSync(cfgPath, "utf8") } : {}),
          });
          if (args[1] === "deploy") {
            return {
              status: 0,
              signal: null,
              stdout: "Published adhd-brainstorm\n  https://adhd-brainstorm.my-acct.workers.dev\n",
              stderr: "",
            };
          }
          return { status: 0, signal: null, stdout: "", stderr: "" };
        },
      });

      expect(result.deployedUrl).toBe("https://adhd-brainstorm.my-acct.workers.dev");
      expect(result.secretsPushed).toEqual(["OWNER_USERNAME", "OWNER_PASSWORD"]);

      // Verify wrangler secret put was called with secret piped strictly via stdin, NEVER in argv!
      const userCall = calls.find((c) => c.args[1] === "secret" && c.args[3] === "OWNER_USERNAME");
      const passCall = calls.find((c) => c.args[1] === "secret" && c.args[3] === "OWNER_PASSWORD");
      expect(userCall).toBeTruthy();
      expect(passCall).toBeTruthy();
      expect(userCall?.input).toBe(`${secretUser}\n`);
      expect(passCall?.input).toBe(`${secretPass}\n`);

      // Zero plaintext secrets in ANY argv, temp wrangler.toml, or stdout/stderr logs!
      for (const c of calls) {
        expect(c.args.join(" ")).not.toContain(secretUser);
        expect(c.args.join(" ")).not.toContain(secretPass);
        expect(c.tempToml ?? "").not.toContain(secretUser);
        expect(c.tempToml ?? "").not.toContain(secretPass);
        expect(c.tempToml ?? "").not.toContain("r2_buckets");
      }
      const allLogs = logs.join("\n");
      expect(allLogs).not.toContain(secretUser);
      expect(allLogs).not.toContain(secretPass);
      expect(allLogs).toContain("https://adhd-brainstorm.my-acct.workers.dev");
      expect(allLogs).toContain(POST_DEPLOY_SYNC_GUIDANCE);

      // Tracked wrangler.toml untouched
      expect(readFileSync(join(fixture.dir, "wrangler.toml"), "utf8")).toBe(SAMPLE_WRANGLER_TOML);
    } finally {
      fixture.cleanup();
    }
  });

  it("reads OWNER_USERNAME and OWNER_PASSWORD from env vars, skips secret put in --dry-run, and redacts secret values on errors", () => {
    const fixture = createTempRepoFixture();
    try {
      const secretPass = "EnvSecretPassword!2026";
      const logs: string[] = [];
      const calls: string[][] = [];

      const dryResult = runCloudflareDeploy({
        repoRoot: fixture.dir,
        argv: ["--dry-run"],
        env: { OWNER_USERNAME: "fang_env", OWNER_PASSWORD: secretPass },
        wranglerBin: "/fake/wrangler.js",
        execPath: "/fake/node",
        log: (msg) => logs.push(msg),
        runCommand: (_cmd, args) => {
          calls.push([...args]);
          return { status: 0, signal: null, stdout: "", stderr: "" };
        },
      });

      expect(dryResult.dryRun).toBe(true);
      expect(calls.some((a) => a[1] === "secret")).toBe(false);
      expect(logs.join("\n")).not.toContain(secretPass);
      expect(logs.join("\n")).not.toContain("fang_env");
      expect(extractDeployedUrlFromOutput("Deployed to https://brain.example.workers.dev")).toBe(
        "https://brain.example.workers.dev",
      );

      // Invalid short password fails cleanly without echoing password
      expect(() =>
        runCloudflareDeploy({
          repoRoot: fixture.dir,
          argv: ["--password", "short"],
          env: {},
          wranglerBin: "/fake/wrangler.js",
          execPath: "/fake/node",
          runCommand: () => ({ status: 0, signal: null, stdout: "", stderr: "" }),
        }),
      ).toThrow(/at least 8/);
    } finally {
      fixture.cleanup();
    }
  });

  it("[P1-11] hardens CLI flag parsing against flag swallowing (--password --dry-run) and empty strings while supporting --flag=value", () => {
    // --flag=value syntax works cleanly
    expect(
      parseCliArgs(["--username=alice_01", "--password=MyStrongPassword!9", "--dry-run"]),
    ).toEqual({
      dryRun: true,
      noCreate: false,
      skipMigrations: false,
      skipBuild: false,
      help: false,
      username: "alice_01",
      password: "MyStrongPassword!9",
    });

    // Missing, empty, or flag-like next values MUST throw CliUsageError (NEVER swallow --dry-run!)
    const badInvocations: string[][] = [
      ["--password", "--dry-run"],
      ["--password", "--help"],
      ["--password", "-h"],
      ["--password", ""],
      ["--password="],
      ["--username", "--dry-run"],
      ["--username", ""],
      ["--username="],
    ];
    for (const args of badInvocations) {
      expect(
        () => parseCliArgs(args),
        `expected CliUsageError for ${JSON.stringify(args)}`,
      ).toThrow(CliUsageError);
    }
  });

  it("[P1-12] rejects leading/trailing whitespace passwords and passwords > 256 chars without echoing them", () => {
    const fixture = createTempRepoFixture();
    try {
      const whitespaceCases = ["  LeadingSpacePass!", "TrailingSpacePass! ", " BothSidesPass! "];
      for (const pw of whitespaceCases) {
        let caught: unknown;
        try {
          runCloudflareDeploy({
            repoRoot: fixture.dir,
            argv: ["--dry-run"],
            env: { OWNER_PASSWORD: pw },
            wranglerBin: "/fake/wrangler.js",
            execPath: "/fake/node",
            runCommand: () => ({ status: 0, signal: null, stdout: "", stderr: "" }),
          });
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(Error);
        const msg = (caught as Error).message;
        expect(msg).toMatch(/leading or trailing whitespace/i);
        expect(msg).not.toContain(pw.trim());
      }

      const tooLong = `Secret_${"x".repeat(260)}`;
      let caughtLong: unknown;
      try {
        runCloudflareDeploy({
          repoRoot: fixture.dir,
          argv: ["--dry-run"],
          env: { OWNER_PASSWORD: tooLong },
          wranglerBin: "/fake/wrangler.js",
          execPath: "/fake/node",
          runCommand: () => ({ status: 0, signal: null, stdout: "", stderr: "" }),
        });
      } catch (err) {
        caughtLong = err;
      }
      expect(caughtLong).toBeInstanceOf(Error);
      const longMsg = (caughtLong as Error).message;
      expect(longMsg).toMatch(/256/);
      expect(longMsg).not.toContain("Secret_");
    } finally {
      fixture.cleanup();
    }
  });

  it("[P2-7] redacts secret values when wrangler secret put fails and recommends OWNER_PASSWORD env var in help text", () => {
    expect(USAGE_TEXT).toContain("OWNER_PASSWORD");
    expect(USAGE_TEXT).toMatch(/shell history/i);

    const fixture = createTempRepoFixture();
    try {
      const secretUser = "secret_owner_name_99";
      const secretPass = "UltraSensitive!Pass#999";

      for (const failTarget of ["OWNER_USERNAME", "OWNER_PASSWORD"] as const) {
        let caught: unknown;
        try {
          runCloudflareDeploy({
            repoRoot: fixture.dir,
            argv: [],
            env: {
              ADHD_D1_DATABASE_ID: "11111111-2222-3333-4444-555555555555",
              OWNER_USERNAME: secretUser,
              OWNER_PASSWORD: secretPass,
            },
            wranglerBin: "/fake/wrangler.js",
            execPath: "/fake/node",
            log: () => {},
            runCommand: (_cmd, args) => {
              if (args[1] === "secret" && args[3] === failTarget) {
                return {
                  status: 1,
                  signal: null,
                  stdout: `echoed ${secretUser} ${secretPass}`,
                  stderr: `wrangler failed with ${secretUser} and ${secretPass}`,
                };
              }
              return { status: 0, signal: null, stdout: "", stderr: "" };
            },
          });
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeInstanceOf(Error);
        const msg = (caught as Error).message;
        expect(msg).toContain(`wrangler secret put ${failTarget}`);
        expect(msg).toMatch(/redacted/i);
        expect(msg).not.toContain(secretUser);
        expect(msg).not.toContain(secretPass);
      }
    } finally {
      fixture.cleanup();
    }
  });
});
