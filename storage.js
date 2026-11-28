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
    phone TEXT, hours TEXT, address TEXT, description TEXT, source TEXT NOT NULL DEFAULT 'community'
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
    db.prepare(`INSERT INTO havens (account_id, name, type, place, lat, lon, phone, hours, address, source)
      SELECT 0, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS
      (SELECT 1 FROM havens WHERE source = ? AND name = ?)`)
      .run(...haven, source, source, haven[0]);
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
      for (const table of ["reports", "havens"]) {
        const columns = db.prepare(`PRAGMA table_info(${table})`).all();
        for (const name of ["lat", "lon"]) {
          if (!columns.some(column => column.name === name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} REAL`);
        }
      }
      const havenColumns = db.prepare("PRAGMA table_info(havens)").all();
      for (const [name, type] of [["phone", "TEXT"], ["hours", "TEXT"], ["address", "TEXT"], ["description", "TEXT"], ["source", "TEXT NOT NULL DEFAULT 'community'"]]) {
        if (!havenColumns.some(column => column.name === name)) db.exec(`ALTER TABLE havens ADD COLUMN ${name} ${type}`);
      }
      db.prepare("DELETE FROM havens WHERE source = 'research-2026-11' AND name IN (?, ?)")
        .run("Tata 1mg Pharmacy — Kumaraswamy Layout", "MedPlus Pharmacy — near Dayananda Sagar College");
      db.prepare("UPDATE havens SET description = ? WHERE source = 'community' AND name = ?")
        .run("Tata 1MG pharmacy location. Check the current storefront and services when you arrive.", "Tata 1MG");
      db.prepare("UPDATE havens SET description = ? WHERE source = 'community' AND name = ?")
        .run("MedPlus diagnostics location. Confirm available tests and services directly with the centre.", "Medplus Path Labs");
      seedSqlite(db);
      const walkColumns = db.prepare("PRAGMA table_info(walks)").all();
      for (const [name, type] of [["location_lat", "REAL"], ["location_lon", "REAL"], ["location_updated_at", "INTEGER"]]) {
        if (!walkColumns.some(column => column.name === name)) db.exec(`ALTER TABLE walks ADD COLUMN ${name} ${type}`);
      }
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
    close: () => db.close()
  };
}

function hosted(client) {
  let ready;
  async function initialize() {
    await client.batch(schema, "write");
    const cols = (await client.execute({ sql: "PRAGMA table_info(havens)", args: [] })).rows.map(row => row.name);
    for (const [name, type] of [["phone", "TEXT"], ["hours", "TEXT"], ["address", "TEXT"], ["description", "TEXT"], ["source", "TEXT NOT NULL DEFAULT 'community'"]]) {
      if (!cols.includes(name)) await client.execute(`ALTER TABLE havens ADD COLUMN ${name} ${type}`);
    }
    await client.execute({ sql: "DELETE FROM havens WHERE source = 'research-2026-11' AND name IN (?, ?)", args: ["Tata 1mg Pharmacy — Kumaraswamy Layout", "MedPlus Pharmacy — near Dayananda Sagar College"] });
    await client.execute({ sql: "UPDATE havens SET description = ? WHERE source = 'community' AND name = ?", args: ["Tata 1MG pharmacy location. Check the current storefront and services when you arrive.", "Tata 1MG"] });
    await client.execute({ sql: "UPDATE havens SET description = ? WHERE source = 'community' AND name = ?", args: ["MedPlus diagnostics location. Confirm available tests and services directly with the centre.", "Medplus Path Labs"] });
    await client.execute({ sql: `INSERT OR IGNORE INTO accounts (id, username, display_name, salt, password_hash)
      VALUES (0, 'safestride-community', 'SafeStride Community', ?, ?)`, args: ["0".repeat(32), "0".repeat(128)] });
    for (const haven of [...seedHavens, ...nearbyPharmacies]) {
      const source = seedHavens.includes(haven) ? "friend-repo" : "research-2026-11";
      await client.execute({
      sql: `INSERT INTO havens (account_id, name, type, place, lat, lon, phone, hours, address, source)
        SELECT 0, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS
        (SELECT 1 FROM havens WHERE source = ? AND name = ?)`, args: [...haven, source, source, haven[0]]
      });
    }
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
  return {
    get: async (sql, ...args) => (await execute(sql, args)).rows[0],
    all: async (sql, ...args) => (await execute(sql, args)).rows,
    run: (sql, ...args) => execute(sql, args),
    close: () => client.close()
  };
}

class StorageUnavailable extends Error {}

function unavailable() {
  function fail() { throw new StorageUnavailable(); }
  return { get: fail, all: fail, run: fail, close() {} };
}

module.exports = { sqlite, hosted, unavailable, StorageUnavailable };
