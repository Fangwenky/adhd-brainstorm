import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { fileURLToPath } from "node:url";

const CURRENT_DIR = dirname(fileURLToPath(import.meta.url));
const INIT_MIGRATION_PATH = resolve(CURRENT_DIR, "../../../../migrations/0001_init.sql");
const V02_MIGRATION_PATH = resolve(CURRENT_DIR, "../../../../migrations/0002_v02_schema.sql");
const V03_MIGRATION_PATH = resolve(
  CURRENT_DIR,
  "../../../../migrations/0003_v03_sync_settings.sql",
);
const V04_MIGRATION_PATH = resolve(
  CURRENT_DIR,
  "../../../../migrations/0004_v06_brainstorm_chat.sql",
);
export const INIT_MIGRATION_SQL = readFileSync(INIT_MIGRATION_PATH, "utf8");
export const V02_MIGRATION_SQL = readFileSync(V02_MIGRATION_PATH, "utf8");
export const V03_MIGRATION_SQL = readFileSync(V03_MIGRATION_PATH, "utf8");
export const V04_MIGRATION_SQL = readFileSync(V04_MIGRATION_PATH, "utf8");

function toPlainRow<T>(row: Record<string, unknown>): T {
  return { ...row } as T;
}

function normalizeParam(value: unknown): SQLInputValue {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value === "boolean") {
    return value ? 1 : 0;
  }
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    value instanceof Uint8Array
  ) {
    return value;
  }
  throw new TypeError(`Unsupported SQLite bind parameter type: ${typeof value}`);
}

function isQueryStatement(sql: string): boolean {
  const trimmed = sql.trimStart().toUpperCase();
  return (
    trimmed.startsWith("SELECT") ||
    trimmed.startsWith("PRAGMA") ||
    trimmed.startsWith("WITH") ||
    trimmed.includes("RETURNING")
  );
}

class SqliteD1PreparedStatement implements D1PreparedStatement {
  readonly #sqlite: DatabaseSync;
  readonly #sql: string;
  readonly #params: SQLInputValue[];

  constructor(sqlite: DatabaseSync, sql: string, params: SQLInputValue[] = []) {
    this.#sqlite = sqlite;
    this.#sql = sql;
    this.#params = params;
  }

  bind(...values: unknown[]): D1PreparedStatement {
    return new SqliteD1PreparedStatement(
      this.#sqlite,
      this.#sql,
      values.map((v) => normalizeParam(v)),
    );
  }

  async first<T = unknown>(colName?: string): Promise<T | null> {
    const stmt = this.#sqlite.prepare(this.#sql);
    const row = stmt.get(...this.#params);
    if (!row) {
      return null;
    }
    const plain = toPlainRow<Record<string, unknown>>(row);
    if (colName !== undefined) {
      return (plain[colName] as T | undefined) ?? null;
    }
    return plain as T;
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return this.executeSync<T>();
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return this.executeSync<T>();
  }

  raw<T = unknown[]>(options: { columnNames: true }): Promise<[string[], ...T[]]>;
  raw<T = unknown[]>(options?: { columnNames?: false }): Promise<T[]>;
  async raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[] | [string[], ...T[]]> {
    const stmt = this.#sqlite.prepare(this.#sql);
    const rows = stmt.all(...this.#params).map((r) => toPlainRow<Record<string, unknown>>(r));
    const keys = Object.keys(rows[0] ?? {});
    const matrix = rows.map((row) => keys.map((k) => row[k])) as unknown as T[];
    if (options?.columnNames) {
      return [keys, ...matrix];
    }
    return matrix;
  }

  executeSync<T = Record<string, unknown>>(): D1Result<T> {
    const stmt = this.#sqlite.prepare(this.#sql);
    if (isQueryStatement(this.#sql)) {
      const rows = stmt.all(...this.#params).map((r) => toPlainRow<T>(r));
      return {
        results: rows,
        success: true,
        meta: {
          duration: 0,
          size_after: 0,
          rows_read: rows.length,
          rows_written: 0,
          last_row_id: 0,
          changed_db: false,
          changes: 0,
        },
      };
    }

    const info = stmt.run(...this.#params);
    const changes = Number(info.changes);
    return {
      results: [],
      success: true,
      meta: {
        duration: 0,
        size_after: 0,
        rows_read: 0,
        rows_written: changes,
        last_row_id: Number(info.lastInsertRowid),
        changed_db: changes > 0,
        changes,
      },
    };
  }
}

export interface TestD1Handle {
  readonly db: D1Database;
  readonly sqlite: DatabaseSync;
  close(): void;
}

export interface CreateTestD1Options {
  /** Schema version to apply on creation (defaults to `"v0.4"` applying 0001 + 0002 + 0003 + 0004). */
  readonly schemaVersion?: "v0.1" | "v0.2" | "v0.3" | "v0.4";
}

/**
 * Creates a fresh in-memory SQLite database backed by Node 22 `node:sqlite`, executes
 * `migrations/0001_init.sql` (plus 0002/0003/0004 per `schemaVersion`, defaulting to `"v0.4"`)
 * verbatim, and exposes a `D1Database`-compatible handle.
 */
export function createTestD1Database(options: CreateTestD1Options = {}): TestD1Handle {
  const sqlite = new DatabaseSync(":memory:");
  const version = options.schemaVersion ?? "v0.4";
  sqlite.exec(INIT_MIGRATION_SQL);
  if (version === "v0.2" || version === "v0.3" || version === "v0.4") {
    sqlite.exec(V02_MIGRATION_SQL);
  }
  if (version === "v0.3" || version === "v0.4") {
    sqlite.exec(V03_MIGRATION_SQL);
  }
  if (version === "v0.4") {
    sqlite.exec(V04_MIGRATION_SQL);
  }

  const db = {
    prepare(query: string): D1PreparedStatement {
      return new SqliteD1PreparedStatement(sqlite, query);
    },

    async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        const results: D1Result<T>[] = [];
        for (const statement of statements) {
          if (!(statement instanceof SqliteD1PreparedStatement)) {
            throw new TypeError("Unsupported statement passed to SqliteD1 batch()");
          }
          results.push(statement.executeSync<T>());
        }
        sqlite.exec("COMMIT");
        return results;
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
    },

    async exec(query: string): Promise<D1ExecResult> {
      sqlite.exec(query);
      return { count: 1, duration: 0 };
    },

    withSession(): D1DatabaseSession {
      throw new Error("withSession is not implemented in SqliteD1 test adapter");
    },

    async dump(): Promise<ArrayBuffer> {
      throw new Error("dump is not implemented in SqliteD1 test adapter");
    },
  } as unknown as D1Database;

  return {
    db,
    sqlite,
    close: () => sqlite.close(),
  };
}
