import { readdirSync, readFileSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { JafError } from "../errors.js";
import { jobFingerprint, normalizeCompany } from "./identity.js";

const migrations = new URL("../../migrations/", import.meta.url);
const busyTimeout = 5000;
const retrySignal = new Int32Array(new SharedArrayBuffer(4));
const SQLITE_BUSY = 5;

function migrationFiles(): string[] {
  const files = readdirSync(migrations)
    .filter((name) => /^\d{3}_[a-z0-9_]+\.sql$/.test(name))
    .sort();
  if (
    files.length === 0 ||
    files.some((name, index) => Number(name.slice(0, 3)) !== index + 1)
  ) {
    throw new JafError(
      "DATABASE",
      "Expected consecutive SQLite migrations starting at 001.",
    );
  }
  return files;
}

export function transaction<T>(
  db: DatabaseSync,
  work: () => T,
  mode: "IMMEDIATE" | "DEFERRED" = "IMMEDIATE",
): T {
  db.exec(`BEGIN ${mode}`);
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

function schemaVersion(db: DatabaseSync): number {
  return Number(db.prepare("PRAGMA user_version").get()?.user_version);
}

function requireDatabase(path: string): void {
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) {
    throw new JafError(
      "DATABASE",
      "Workspace database is missing. Run jaf init.",
    );
  }
}

function enableWal(db: DatabaseSync): void {
  const deadline = performance.now() + busyTimeout;
  for (;;) {
    try {
      if (db.prepare("PRAGMA journal_mode = WAL").get()?.journal_mode === "wal")
        return;
      throw new JafError("DATABASE", "Unable to enable SQLite WAL mode.");
    } catch (error) {
      const code = (error as { errcode?: number }).errcode ?? 0;
      const remaining = deadline - performance.now();
      if ((code & 0xff) !== SQLITE_BUSY || remaining <= 0) throw error;
      // SQLite can return BUSY immediately while another process enables WAL.
      Atomics.wait(retrySignal, 0, 0, Math.min(25, remaining));
    }
  }
}

export function openDatabase(path: string, create: boolean): DatabaseSync {
  if (!create) requireDatabase(path);
  const db = new DatabaseSync(path, {
    timeout: busyTimeout,
    enableForeignKeyConstraints: true,
  });
  try {
    enableWal(db);
    const files = migrationFiles();
    if (schemaVersion(db) !== files.length) {
      transaction(db, () => {
        const version = schemaVersion(db);
        if (version > files.length) {
          throw new JafError(
            "DATABASE",
            "Workspace schema is newer than this jaf build. Update jaf and try again.",
          );
        }
        db.function("normalize_company", { deterministic: true }, (value) =>
          normalizeCompany(String(value)),
        );
        db.function(
          "job_fingerprint",
          { deterministic: true },
          (company, title) => jobFingerprint(String(company), String(title)),
        );
        for (const [index, file] of files.slice(version).entries()) {
          db.exec(readFileSync(new URL(file, migrations), "utf8"));
          db.exec(`PRAGMA user_version = ${version + index + 1}`);
        }
      });
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function openReadOnlyDatabase(path: string): DatabaseSync {
  requireDatabase(path);
  return new DatabaseSync(path, { timeout: busyTimeout, readOnly: true });
}

export function checkDatabase(path: string): { schema_version: number } {
  const db = openReadOnlyDatabase(path);
  try {
    const version = schemaVersion(db);
    const expected = migrationFiles().length;
    if (version < expected) {
      throw new JafError(
        "DATABASE",
        "Workspace database has pending migrations. Run `jaf init` to apply them.",
      );
    }
    if (version > expected) {
      throw new JafError(
        "DATABASE",
        "Workspace schema is newer than this jaf build. Update jaf and try again.",
      );
    }
    const integrity = db.prepare("PRAGMA quick_check").all();
    if (integrity.length !== 1 || integrity[0]?.quick_check !== "ok") {
      throw new JafError(
        "DATABASE",
        "Workspace database failed SQLite quick_check.",
      );
    }
    return { schema_version: version };
  } finally {
    db.close();
  }
}
