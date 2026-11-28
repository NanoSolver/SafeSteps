"use strict";

const { mkdirSync } = require("node:fs");
const { dirname } = require("node:path");

const schema = [
  `CREATE TABLE IF NOT EXISTS accounts (
    id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL,
    salt TEXT NOT NULL, password_hash TEXT NOT NULL
  ) STRICT`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id),
    expires_at INTEGER NOT NULL
  ) STRICT`,
  `CREATE TABLE IF NOT EXISTS recovery_codes (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id), token_hash TEXT NOT NULL
  ) STRICT`,
  `CREATE TRIGGER IF NOT EXISTS reset_password_security AFTER UPDATE OF password_hash ON accounts
  BEGIN
    DELETE FROM sessions WHERE account_id = NEW.id;
    DELETE FROM recovery_codes WHERE account_id = NEW.id;
  END`,
  `CREATE TABLE IF NOT EXISTS walks (
    id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id),
    share_token TEXT NOT NULL UNIQUE, started_at INTEGER NOT NULL, due_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL, arrived_at INTEGER, revoked_at INTEGER,
    location_lat REAL, location_lon REAL, location_updated_at INTEGER
  ) STRICT`,
  `CREATE UNIQUE INDEX IF NOT EXISTS one_active_walk
    ON walks(account_id) WHERE arrived_at IS NULL AND revoked_at IS NULL`,
  `CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id),
    type TEXT NOT NULL, place TEXT NOT NULL, created_at INTEGER NOT NULL, lat REAL, lon REAL
  ) STRICT`,
  `CREATE TABLE IF NOT EXISTS confirmations (
    report_id INTEGER NOT NULL REFERENCES reports(id), account_id INTEGER NOT NULL REFERENCES accounts(id),
    PRIMARY KEY (report_id, account_id)
  ) STRICT`,
  `CREATE TABLE IF NOT EXISTS havens (
    id INTEGER PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES accounts(id),
    name TEXT NOT NULL, type TEXT NOT NULL, place TEXT NOT NULL, lat REAL, lon REAL,
    phone TEXT, hours TEXT, address TEXT, description TEXT, source TEXT NOT NULL DEFAULT 'community',
    created_at INTEGER NOT NULL DEFAULT 0
  ) STRICT`,
  `CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL
  ) STRICT`,
  `CREATE TABLE IF NOT EXISTS rate_limits (
    bucket TEXT NOT NULL, client_key TEXT NOT NULL, window_start INTEGER NOT NULL, count INTEGER NOT NULL,
    PRIMARY KEY (bucket, client_key, window_start)
  ) STRICT`
];

const seedHavens = [
  ["Apollo Pharmacy 24/7", "Pharmacy", "MG Road", 12.9754, 77.6062, "+91 80 4112 2407", "24/7", "MG Road, beside Metro Exit Gate B"],
  ["Metro Station Security Desk", "Security desk", "MG Road Metro", 12.9758, 77.6073, "+91 80 2296 9200", "5am-11pm", "MG Road Metro Concourse Level"],
  ["Brigade Road Police Booth", "Other", "Brigade Road", 12.9712, 77.6072, "+91 80 2294 2515", "24/7", "Brigade Road & Opera Circle Junction"],
  ["Church Street Night Cafe", "Shop", "Church Street", 12.9746, 77.6024, "+91 80 4092 1188", "6pm-4am", "48 Church Street, near St. Marks Circle"],
  ["Trinity Wellness Pharmacy 24/7", "Pharmacy", "Trinity Circle", 12.9730, 77.6170, "+91 80 4155 7711", "24/7", "Trinity Circle, MG Road East"]
];

const nearbyPharmacies = [
  ["Apollo Pharmacy — College Main Road", "Pharmacy", "Dayananda Sagar College Main Road", 12.909578, 77.5641601, "+91 80 2295 7420", "9:00 AM–11:00 PM daily", "Shop 1707, College Main Road, Kumaraswamy Layout"],
  ["Sri Gururaj Pharma", "Pharmacy", "14th Main Road, Kumaraswamy Layout", 12.90293, 77.56170, "+91 99 8013 7190", "5:00 AM–10:30 PM (listing; confirm by phone)", "No. 1527, 14th Main Road, 1st Stage, near HDFC Bank ATM"]
];

function seedSqlite(db) {
  db.prepare(`INSERT OR IGNORE INTO accounts (id, username, display_name, salt, password_hash)
    VALUES (0, 'safestride-community', 'SafeStride Community', ?, ?)`)
    .run("0".repeat(32), "0".repeat(128));
  for (const haven of [...seedHavens, ...nearbyPharmacies]) {
    const source = seedHavens.includes(haven) ? "friend-repo" : "research-2026-11";
    db.prepare(`INSERT OR IGNORE INTO havens (account_id, name, type, place, lat, lon, phone, hours, address, source)
      SELECT 0, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS
      (SELECT 1 FROM havens WHERE source = ? AND name = ?)`)
      .run(...haven, source, source, haven[0]);
  }
}

const pharmacyCleanup = [
  { sql: "DELETE FROM havens WHERE source = 'research-2026-11' AND name IN (?, ?)", args: ["Tata 1mg Pharmacy — Kumaraswamy Layout", "MedPlus Pharmacy — near Dayananda Sagar College"] },
  { sql: "UPDATE havens SET description = ? WHERE source = 'community' AND name = ?", args: ["Tata 1MG pharmacy location. Check the current storefront and services when you arrive.", "Tata 1MG"] },
  { sql: "UPDATE havens SET description = ? WHERE source = 'community' AND name = ?", args: ["MedPlus diagnostics location. Confirm available tests and services directly with the centre.", "Medplus Path Labs"] }
];

function sqliteColumns(db, table) {
  return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name));
}

function ensureSqliteColumn(db, table, columns, name, type) {
  if (!columns.has(name)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    columns.add(name);
  }
}

function migrateSqlite(db) {
  const applied = version => Boolean(db.prepare("SELECT 1 FROM schema_migrations WHERE version = ?").get(version));
  const mark = version => db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(version, Date.now());
  if (!applied(1)) {
    for (const table of ["reports", "havens"]) {
      const columns = sqliteColumns(db, table);
      for (const name of ["lat", "lon"]) ensureSqliteColumn(db, table, columns, name, "REAL");
    }
    const havenColumns = sqliteColumns(db, "havens");
    for (const [name, type] of [["phone", "TEXT"], ["hours", "TEXT"], ["address", "TEXT"], ["description", "TEXT"], ["source", "TEXT NOT NULL DEFAULT 'community'"]]) ensureSqliteColumn(db, "havens", havenColumns, name, type);
    const walkColumns = sqliteColumns(db, "walks");
    for (const [name, type] of [["location_lat", "REAL"], ["location_lon", "REAL"], ["location_updated_at", "INTEGER"]]) ensureSqliteColumn(db, "walks", walkColumns, name, type);
    mark(1);
  }
  if (!applied(2)) {
    for (const statement of pharmacyCleanup) db.prepare(statement.sql).run(...statement.args);
    mark(2);
  }
  if (!applied(3)) {
    seedSqlite(db);
    mark(3);
  }
  if (!applied(4)) {
    ensureSqliteColumn(db, "havens", sqliteColumns(db, "havens"), "created_at", "INTEGER NOT NULL DEFAULT 0");
    db.prepare("UPDATE havens SET created_at = ? WHERE created_at = 0").run(Date.now());
    db.exec("CREATE INDEX IF NOT EXISTS reports_created_at ON reports(created_at)");
    db.exec("CREATE INDEX IF NOT EXISTS havens_created_at ON havens(created_at)");
    mark(4);
  }
  if (!applied(5)) {
    for (const table of ["reports", "havens"]) {
      ensureSqliteColumn(db, table, sqliteColumns(db, table), "hidden_at", "INTEGER");
    }
    mark(5);
  }
  if (!applied(6)) {
    db.exec(`DELETE FROM havens WHERE source IN ('friend-repo', 'research-2026-11')
      AND id NOT IN (SELECT MIN(id) FROM havens WHERE source IN ('friend-repo', 'research-2026-11') GROUP BY source, name)`);
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS unique_imported_havens ON havens(source, name)
      WHERE source IN ('friend-repo', 'research-2026-11')`);
    mark(6);
  }
}

async function hostedColumns(client, table) {
  const result = await client.execute({ sql: `PRAGMA table_info(${table})`, args: [] });
  return new Set(result.rows.map(column => column.name));
}

async function ensureHostedColumn(client, table, columns, name, type) {
  if (!columns.has(name)) {
    await client.execute({ sql: `ALTER TABLE ${table} ADD COLUMN ${name} ${type}`, args: [] });
    columns.add(name);
  }
}

async function migrateHosted(client) {
  const transaction = await client.transaction("write");
  try {
    await migrateHostedTransaction(transaction);
    await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

async function migrateHostedTransaction(client) {
  const rows = await client.execute({ sql: "SELECT version FROM schema_migrations", args: [] });
  const applied = new Set(rows.rows.map(row => row.version));
  async function mark(version) {
    await client.execute({ sql: "INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)", args: [version, Date.now()] });
    applied.add(version);
  }
  if (!applied.has(1)) {
    for (const table of ["reports", "havens"]) {
      const columns = await hostedColumns(client, table);
      for (const name of ["lat", "lon"]) await ensureHostedColumn(client, table, columns, name, "REAL");
    }
    const havenColumns = await hostedColumns(client, "havens");
    for (const [name, type] of [["phone", "TEXT"], ["hours", "TEXT"], ["address", "TEXT"], ["description", "TEXT"], ["source", "TEXT NOT NULL DEFAULT 'community'"]]) await ensureHostedColumn(client, "havens", havenColumns, name, type);
    const walkColumns = await hostedColumns(client, "walks");
    for (const [name, type] of [["location_lat", "REAL"], ["location_lon", "REAL"], ["location_updated_at", "INTEGER"]]) await ensureHostedColumn(client, "walks", walkColumns, name, type);
    await mark(1);
  }
  if (!applied.has(2)) {
    for (const statement of pharmacyCleanup) await client.execute(statement);
    await mark(2);
  }
  if (!applied.has(3)) {
    await client.execute({ sql: `INSERT OR IGNORE INTO accounts (id, username, display_name, salt, password_hash)
      VALUES (0, 'safestride-community', 'SafeStride Community', ?, ?)`, args: ["0".repeat(32), "0".repeat(128)] });
    for (const haven of [...seedHavens, ...nearbyPharmacies]) {
      const source = seedHavens.includes(haven) ? "friend-repo" : "research-2026-11";
      await client.execute({
        sql: `INSERT OR IGNORE INTO havens (account_id, name, type, place, lat, lon, phone, hours, address, source)
          SELECT 0, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS
          (SELECT 1 FROM havens WHERE source = ? AND name = ?)`,
        args: [...haven, source, source, haven[0]]
      });
    }
    await mark(3);
  }
  if (!applied.has(4)) {
    const havenColumns = await hostedColumns(client, "havens");
    await ensureHostedColumn(client, "havens", havenColumns, "created_at", "INTEGER NOT NULL DEFAULT 0");
    await client.execute({ sql: "UPDATE havens SET created_at = ? WHERE created_at = 0", args: [Date.now()] });
    await client.execute({ sql: "CREATE INDEX IF NOT EXISTS reports_created_at ON reports(created_at)", args: [] });
    await client.execute({ sql: "CREATE INDEX IF NOT EXISTS havens_created_at ON havens(created_at)", args: [] });
    await mark(4);
  }
  if (!applied.has(5)) {
    for (const table of ["reports", "havens"]) {
      await ensureHostedColumn(client, table, await hostedColumns(client, table), "hidden_at", "INTEGER");
    }
    await mark(5);
  }
  if (!applied.has(6)) {
    await client.execute({ sql: `DELETE FROM havens WHERE source IN ('friend-repo', 'research-2026-11')
      AND id NOT IN (SELECT MIN(id) FROM havens WHERE source IN ('friend-repo', 'research-2026-11') GROUP BY source, name)`, args: [] });
    await client.execute({ sql: `CREATE UNIQUE INDEX IF NOT EXISTS unique_imported_havens ON havens(source, name)
      WHERE source IN ('friend-repo', 'research-2026-11')`, args: [] });
    await mark(6);
  }
}

function sqlite(database) {
  const { DatabaseSync } = require("node:sqlite");
  if (database !== ":memory:") mkdirSync(dirname(database), { recursive: true });
  const db = new DatabaseSync(database);
  try {
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON");
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const sql of schema) db.exec(sql);
      migrateSqlite(db);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } catch (error) {
    db.close();
    throw error;
  }
  return {
    get: (sql, ...args) => db.prepare(sql).get(...args),
    all: (sql, ...args) => db.prepare(sql).all(...args),
    run: (sql, ...args) => db.prepare(sql).run(...args),
    batch: statements => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const results = statements.map(({ sql, args }) => db.prepare(sql).run(...args));
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    close: () => db.close()
  };
}

function hosted(client) {
  let ready;
  async function initialize() {
    await client.batch(schema, "write");
    await migrateHosted(client);
  }
  async function execute(sql, args) {
    ready ??= initialize().catch(error => {
      ready = undefined;
      throw error;
    });
    try {
      await ready;
      return await client.execute({ sql, args });
    } catch (error) {
      // Log only the provider error code, which omits connection credentials and SQL values.
      console.error("Hosted database request failed.", error.code ?? error.name);
      throw new StorageUnavailable();
    }
  }
  async function batch(statements) {
    ready ??= initialize().catch(error => { ready = undefined; throw error; });
    try {
      await ready;
      return await client.batch(statements, "write");
    } catch (error) {
      console.error("Hosted database request failed.", error.code ?? error.name);
      throw new StorageUnavailable();
    }
  }
  return {
    get: async (sql, ...args) => (await execute(sql, args)).rows[0],
    all: async (sql, ...args) => (await execute(sql, args)).rows,
    run: (sql, ...args) => execute(sql, args),
    batch,
    close: () => client.close()
  };
}

class StorageUnavailable extends Error {}

function unavailable() {
  function fail() { throw new StorageUnavailable(); }
  return { get: fail, all: fail, run: fail, close() {} };
}

module.exports = { sqlite, hosted, unavailable, StorageUnavailable };
