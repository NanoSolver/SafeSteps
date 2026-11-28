"use strict";

const { createServer } = require("node:http");
const { randomBytes, scrypt, timingSafeEqual } = require("node:crypto");
const { promisify } = require("node:util");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { sqlite, StorageUnavailable } = require("./storage");
const { headers: publicHeaders } = require("./vercel.json");
const { places } = require("./landmarks");
const { createMapServices, coordinate, MapError } = require("./map-services");
const { HttpError, hash, text, json, readJson } = require("./http-utils");

const derive = promisify(scrypt);
const hour = 60 * 60 * 1000;
const sessionDuration = 7 * 24 * hour;
const cookie = "safestride_session";
const tokenPattern = /^[a-f0-9]{64}$/;
const files = new Map([
  ["/", ["index.html", "text/html"]],
  ["/index.html", ["index.html", "text/html"]],
  ["/styles.css", ["styles.css", "text/css"]],
  ["/html-utils.js", ["html-utils.js", "text/javascript"]],
  ["/app.js", ["app.js", "text/javascript"]],
  ["/street-map.js", ["street-map.js", "text/javascript"]],
  ["/check-in.js", ["check-in.js", "text/javascript"]]
]);
const reportTypes = ["Broken streetlight", "Blocked ramp", "Damaged pavement", "Other hazard"];
const havenTypes = ["Security desk", "Pharmacy", "Shop", "Other"];

function createApp({ database = ":memory:", store, now = Date.now, secureCookie = false, maps = createMapServices() } = {}) {
  const db = store ?? sqlite(database);
  const attempts = new Map();
  const mapAttempts = new Map();

  function clientAddress(req) {
    const forwarded = process.env.VERCEL ? req.headers["x-vercel-forwarded-for"] ?? req.headers["x-forwarded-for"] : null;
    const address = typeof forwarded === "string" ? forwarded.split(",")[0].trim() : req.socket.remoteAddress;
    return address?.slice(0, 80) || "unknown";
  }

  async function limit(bucket, key, maximum, duration, message) {
    const time = now();
    const windowStart = Math.floor(time / duration) * duration;
    const name = bucket === attempts ? "auth" : "map";
    try {
      await db.run("DELETE FROM rate_limits WHERE bucket = ? AND client_key = ? AND window_start < ?", name, key, windowStart);
      const entry = await db.get(`INSERT INTO rate_limits (bucket, client_key, window_start, count)
        VALUES (?, ?, ?, 1) ON CONFLICT(bucket, client_key, window_start) DO UPDATE
        SET count = count + 1 WHERE count < ? RETURNING count`, name, key, windowStart, maximum);
      if (!entry) throw new HttpError(429, message);
    } catch (error) {
      if (!(error instanceof StorageUnavailable)) throw error;
      const composite = `${key}:${Math.floor(time / duration)}`;
      for (const [entryKey, entry] of bucket) if (entry.until <= time) bucket.delete(entryKey);
      if (!bucket.has(composite) && bucket.size >= 4096) throw new HttpError(429, "Try again later.");
      const entry = bucket.get(composite) ?? { count: 0, until: windowStart + duration };
      if (++entry.count > maximum) throw new HttpError(429, message);
      bucket.set(composite, entry);
    }
  }

  function setSessionCookie(res, token, maxAge) {
    res.setHeader("Set-Cookie", `${cookie}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${secureCookie ? "; Secure" : ""}`);
  }

  function sessionToken(req) {
    const part = req.headers.cookie?.split(";").map(value => value.trim()).find(value => value.startsWith(cookie + "="));
    return part?.slice(cookie.length + 1) ?? "";
  }

  async function account(req) {
    const token = sessionToken(req);
    if (!tokenPattern.test(token)) return null;
    return await db.get(`
      SELECT accounts.id, accounts.display_name AS displayName FROM sessions
      JOIN accounts ON accounts.id = sessions.account_id WHERE token_hash = ? AND expires_at > ?
    `, hash(token), now()) ?? null;
  }

  async function limitAuth(req) {
    await limit(attempts, clientAddress(req), 20, 15 * 60 * 1000, "Too many sign-in attempts. Try again later.");
  }

  async function recover(req, res) {
    await limitAuth(req);
    const body = await readJson(req);
    const username = text(body.username, 32).toLowerCase();
    const code = text(body.code, 64).toLowerCase();
    const password = typeof body.password === "string" ? body.password : "";
    if (password.length < 10 || password.length > 128) throw new HttpError(400, "Use a 10–128 character password.");
    const salt = randomBytes(16).toString("hex");
    const passwordHash = (await derive(password, salt, 64)).toString("hex");
    // One conditional write consumes the code and revokes sessions via the trigger.
    const updated = await db.get(`UPDATE accounts SET salt = ?, password_hash = ?
      WHERE username = ? AND id IN (SELECT account_id FROM recovery_codes WHERE token_hash = ?)
      RETURNING id`, salt, passwordHash, username, hash(code));
    if (!updated) throw new HttpError(400, "Username or recovery code is incorrect, or the code was already used.");
    setSessionCookie(res, "", 0);
    json(res, 200, { ok: true });
  }

  async function authenticate(req, res, register) {
    await limitAuth(req);

    const body = await readJson(req);
    const username = text(body.username, 32).toLowerCase();
    const password = typeof body.password === "string" ? body.password : "";
    const displayName = text(body.displayName, 40);
    if (!/^[a-z0-9_.-]{3,32}$/.test(username) || password.length < 10 || password.length > 128) {
      throw new HttpError(400, "Use a 3–32 character username and a 10–128 character password.");
    }
    let user = await db.get("SELECT * FROM accounts WHERE username = ?", username);
    if (register) {
      if (!displayName) throw new HttpError(400, "Enter a display name.");
      const salt = randomBytes(16).toString("hex");
      const passwordHash = (await derive(password, salt, 64)).toString("hex");
      user = await db.get(`
        INSERT INTO accounts (username, display_name, salt, password_hash) VALUES (?, ?, ?, ?)
        ON CONFLICT(username) DO NOTHING RETURNING *
      `, username, displayName, salt, passwordHash);
      if (!user) throw new HttpError(409, "That username is already in use.");
    } else {
      const expected = Buffer.from(user?.password_hash ?? "0".repeat(128), "hex");
      const candidate = await derive(password, user?.salt ?? "0".repeat(32), 64);
      if (!timingSafeEqual(candidate, expected) || !user) throw new HttpError(401, "Username or password is incorrect.");
    }
    if (tokenPattern.test(sessionToken(req))) {
      await db.run("DELETE FROM sessions WHERE token_hash = ?", hash(sessionToken(req)));
    }
    await db.run("DELETE FROM sessions WHERE expires_at <= ?", now());
    const token = randomBytes(32).toString("hex");
    await db.run("INSERT INTO sessions (token_hash, account_id, expires_at) VALUES (?, ?, ?)", hash(token), user.id, now() + sessionDuration);
    setSessionCookie(res, token, sessionDuration / 1000);
    json(res, register ? 201 : 200, { account: { id: user.id, displayName: user.display_name } });
  }

  function publicWalk(row) {
    return {
      status: row.arrived_at !== null ? "arrived" : now() >= row.due_at ? "overdue" : "walking",
      dueAt: row.due_at,
      arrivedAt: row.arrived_at
    };
  }

  async function latestWalk(id) {
    const row = await db.get("SELECT * FROM walks WHERE account_id = ? ORDER BY id DESC LIMIT 1", id);
    return row && row.revoked_at === null && row.expires_at > now() ? row : null;
  }

  function ownerWalk(row) {
    const locationSharing = Boolean(row?.location_updated_at && now() - row.location_updated_at <= 60000 && row.arrived_at === null);
    return row ? { ...publicWalk(row), id: row.id, token: row.share_token, expiresAt: row.expires_at, locationSharing } : null;
  }

  function communityLocation(row) {
    const { place, ...entry } = row;
    const landmark = places[place];
    return { ...entry, lat: entry.lat ?? landmark?.lat, lon: entry.lon ?? landmark?.lon, landmark: landmark?.name };
  }

  async function handle(req, res) {
    for (const { key, value } of publicHeaders[0].headers) res.setHeader(key, value);
    try {
      const path = new URL(req.url, "http://localhost").pathname;
      const get = req.method === "GET";
      const post = req.method === "POST";
      if (get && files.has(path)) {
        const [file, contentType] = files.get(path);
        res.writeHead(200, { "Content-Type": contentType + "; charset=utf-8", "Cache-Control": "no-cache" });
        res.end(readFileSync(join(__dirname, file)));
        return;
      }
      if (!path.startsWith("/api/")) throw new HttpError(404, "Page not found.");
      if (!get) {
        const origin = req.headers.origin;
        if (req.headers["sec-fetch-site"] === "cross-site" ||
            (origin && ![`http://${req.headers.host}`, `https://${req.headers.host}`].includes(origin))) {
          throw new HttpError(403, "Request denied.");
        }
      }
      if (post && path === "/api/register") return await authenticate(req, res, true);
      if (post && path === "/api/login") return await authenticate(req, res, false);
      if (post && path === "/api/password/reset") return await recover(req, res);
      if (post && (path === "/api/map/search" || path === "/api/map/walk")) {
        await limit(mapAttempts, clientAddress(req), 30, 60 * 1000, "Too many map requests. Wait a minute and try again.");
        if (path === "/api/map/search") return json(res, 200, { results: await maps.search(await readJson(req)) });
        return json(res, 200, { routes: await maps.walking(await readJson(req)) });
      }
      const user = await account(req);
      if (post && path === "/api/recovery-code") {
        if (!user) throw new HttpError(401, "Sign in first.");
        await limitAuth(req);
        const body = await readJson(req);
        const row = await db.get("SELECT * FROM accounts WHERE id = ?", user.id);
        const password = typeof body.password === "string" ? body.password : "";
        if (password.length > 128) throw new HttpError(400, "Password is incorrect.");
        const candidate = await derive(password, row.salt, 64);
        if (!timingSafeEqual(candidate, Buffer.from(row.password_hash, "hex"))) throw new HttpError(400, "Password is incorrect.");
        const code = randomBytes(24).toString("hex");
        await db.run(`INSERT INTO recovery_codes (account_id, token_hash) VALUES (?, ?)
          ON CONFLICT(account_id) DO UPDATE SET token_hash = excluded.token_hash`, user.id, hash(code));
        return json(res, 200, { code });
      }
      if (get && path === "/api/session") return json(res, 200, { account: user });
      if (get && path === "/api/community") {
        const params = new URL(req.url, "http://localhost").searchParams;
        const keys = ["south", "west", "north", "east"];
        const provided = keys.map(key => params.has(key));
        if (provided.some(Boolean) && !provided.every(Boolean)) throw new HttpError(400, "Provide all four map bounds.");
        let bounds;
        if (provided.some(Boolean)) {
          bounds = keys.map(key => Number(params.get(key)));
          const [south, west, north, east] = bounds;
          if (!bounds.every(Number.isFinite) || south < -85.0511 || north > 85.0511 || south >= north ||
              west < -180 || east > 180 || west >= east) throw new HttpError(400, "Choose valid map bounds.");
        }
        const reportFilters = ["r.created_at >= ?"];
        const reportArgs = [now() - 30 * 24 * hour];
        const havenFilters = [];
        const havenArgs = [];
        if (bounds) {
          const [south, west, north, east] = bounds;
          reportFilters.push("(r.lat IS NULL OR (r.lat BETWEEN ? AND ? AND r.lon BETWEEN ? AND ?))");
          reportArgs.push(south, north, west, east);
          havenFilters.push("(lat IS NULL OR (lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?))");
          havenArgs.push(south, north, west, east);
        }
        reportFilters.push("r.hidden_at IS NULL");
        havenFilters.push("hidden_at IS NULL");
        const reports = await db.all(`
          SELECT r.id, r.type, r.place, r.lat, r.lon, r.created_at AS createdAt,
            (r.account_id = ?) AS own, COUNT(c.account_id) AS confirmations,
            COALESCE(MAX(c.account_id = ?), 0) AS confirmed
          FROM reports r LEFT JOIN confirmations c ON r.id = c.report_id
          WHERE ${reportFilters.join(" AND ")} GROUP BY r.id ORDER BY r.id DESC LIMIT 301
        `, user?.id ?? 0, user?.id ?? 0, ...reportArgs);
        const havens = await db.all(`SELECT id, name, type, place, lat, lon, phone, hours, address, description, source,
            (account_id = ?) AS own FROM havens ${havenFilters.length ? `WHERE ${havenFilters.join(" AND ")}` : ""} ORDER BY id DESC LIMIT 301`, user?.id ?? 0, ...havenArgs);
        return json(res, 200, {
          reports: reports.slice(0, 300).map(communityLocation),
          havens: havens.slice(0, 300).map(communityLocation),
          reportsTruncated: reports.length > 300,
          havensTruncated: havens.length > 300
        });
      }
      if (get && path === "/api/contact") {
        const token = req.headers.authorization?.replace(/^Bearer /, "") ?? "";
        const row = tokenPattern.test(token) && await db.get(`
          SELECT walks.*, accounts.display_name FROM walks JOIN accounts ON accounts.id = walks.account_id
          WHERE share_token = ? AND revoked_at IS NULL AND walks.expires_at > ?
        `, token, now());
        if (!row) throw new HttpError(404, "This check-in link has expired or was closed.");
        const fresh = row.arrived_at === null && row.location_updated_at && now() - row.location_updated_at <= 60000;
        return json(res, 200, { ...publicWalk(row), displayName: row.display_name,
          location: fresh ? { lat: row.location_lat, lon: row.location_lon, updatedAt: row.location_updated_at } : null });
      }
      if (!user) throw new HttpError(401, "Sign in to continue.");
      if (req.method === "DELETE" && path === "/api/account") {
        await db.batch([
          { sql: "DELETE FROM confirmations WHERE account_id = ? OR report_id IN (SELECT id FROM reports WHERE account_id = ?)", args: [user.id, user.id] },
          { sql: "DELETE FROM reports WHERE account_id = ?", args: [user.id] },
          { sql: "DELETE FROM havens WHERE account_id = ?", args: [user.id] },
          { sql: "DELETE FROM walks WHERE account_id = ?", args: [user.id] },
          { sql: "DELETE FROM recovery_codes WHERE account_id = ?", args: [user.id] },
          { sql: "DELETE FROM sessions WHERE account_id = ?", args: [user.id] },
          { sql: "DELETE FROM accounts WHERE id = ?", args: [user.id] }
        ]);
        setSessionCookie(res, "", 0);
        return json(res, 200, {});
      }
      const removal = /^\/api\/(reports|havens)\/(\d+)$/.exec(path);
      if (req.method === "DELETE" && removal) {
        const table = removal[1];
        const scrub = table === "reports" ? "place = ''" : "place = '', phone = NULL, hours = NULL, address = NULL, description = NULL";
        const result = await db.run(`UPDATE ${table} SET hidden_at = ?, lat = NULL, lon = NULL, ${scrub}
          WHERE id = ? AND account_id = ? AND hidden_at IS NULL`, now(), Number(removal[2]), user.id);
        if (!result.changes) throw new HttpError(404, "Community record not found.");
        return json(res, 200, {});
      }
      if (post && path === "/api/logout") {
        await db.run("DELETE FROM sessions WHERE token_hash = ?", hash(sessionToken(req)));
        setSessionCookie(res, "", 0);
        return json(res, 200, {});
      }
      if (get && path === "/api/walk") return json(res, 200, { walk: ownerWalk(await latestWalk(user.id)) });
      if (post && path === "/api/walk") {
        const { minutes } = await readJson(req);
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > 180) {
          throw new HttpError(400, "Choose an ETA from 1 to 180 minutes.");
        }
        const time = now();
        await db.run("DELETE FROM walks WHERE expires_at <= ?", time);
        const due = time + minutes * 60 * 1000;
        const row = await db.get(`
          INSERT INTO walks (account_id, share_token, started_at, due_at, expires_at)
          VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING *
        `, user.id, randomBytes(32).toString("hex"), time, due, due + 24 * hour);
        if (!row) throw new HttpError(409, "Finish or close your current walk before starting another.");
        return json(res, 201, { walk: ownerWalk(row) });
      }
      if (post && path === "/api/walk/location") {
        const { id, lat, lon, share = true } = await readJson(req);
        if (!Number.isSafeInteger(id) || typeof share !== "boolean" || (share && !coordinate({ lat, lon }))) throw new HttpError(400, "Choose a valid location.");
        if (!share) {
          const result = await db.run(`UPDATE walks SET location_lat = NULL, location_lon = NULL, location_updated_at = NULL
            WHERE id = ? AND account_id = ? AND revoked_at IS NULL AND arrived_at IS NULL AND expires_at > ?`, id, user.id, now());
          if (!result.changes) throw new HttpError(409, "Location sharing has ended.");
          return json(res, 200, {});
        }
        const result = await db.run(`UPDATE walks SET location_lat = ?, location_lon = ?, location_updated_at = ?
          WHERE id = ? AND account_id = ? AND revoked_at IS NULL AND arrived_at IS NULL AND expires_at > ?`,
        lat, lon, now(), id, user.id, now());
        if (!result.changes) throw new HttpError(409, "Location sharing has ended.");
        return json(res, 200, {});
      }
      const walkAction = /^\/api\/walk\/(\d+)\/(arrive|close)$/.exec(path);
      if (post && walkAction) {
        const id = Number(walkAction[1]);
        const time = now();
        const row = await db.get("SELECT * FROM walks WHERE id = ? AND account_id = ? AND expires_at > ?", id, user.id, time);
        if (!row) throw new HttpError(404, "Walk not found.");
        if (walkAction[2] === "close") {
          await db.run(`UPDATE walks SET revoked_at = COALESCE(revoked_at, ?), location_lat = NULL, location_lon = NULL,
            location_updated_at = NULL WHERE id = ?`, time, id);
          return json(res, 200, { walk: null });
        }
        if (row.revoked_at !== null) throw new HttpError(409, "This walk is closed.");
        const arrived = await db.get(
          `UPDATE walks SET arrived_at = COALESCE(arrived_at, ?), location_lat = NULL, location_lon = NULL,
            location_updated_at = NULL WHERE id = ? AND revoked_at IS NULL RETURNING *`,
          time, id
        );
        if (!arrived) throw new HttpError(409, "This walk is closed.");
        return json(res, 200, { walk: ownerWalk(arrived) });
      }
      if (post && (path === "/api/reports" || path === "/api/havens")) {
        const report = path === "/api/reports";
        const { type, place, lat, lon, name: rawName } = await readJson(req);
        const legacy = typeof place === "string" && Object.hasOwn(places, place);
        const pinned = coordinate({ lat, lon });
        if ((!pinned && !legacy) || !(report ? reportTypes : havenTypes).includes(type)) throw new HttpError(400, "Choose a category and a valid map point.");
        const position = pinned ? ["", lat, lon] : [place, null, null];
        let inserted;
        if (report) {
          const time = now();
          inserted = await db.get(`INSERT INTO reports (account_id, type, created_at, place, lat, lon)
            SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM reports WHERE account_id = ? AND created_at > ?) < 10
            RETURNING id`, user.id, type, time, ...position, user.id, time - hour);
        } else {
          const name = text(rawName, 70);
          if (!name) throw new HttpError(400, "Enter a haven name.");
          const time = now();
          inserted = await db.get(`INSERT INTO havens (account_id, name, type, place, lat, lon, created_at)
            SELECT ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM havens WHERE account_id = ? AND created_at > ?) < 25
            RETURNING id`, user.id, name, type, ...position, time, user.id, time - hour);
        }
        if (!inserted) throw new HttpError(429, "You’ve reached the submission limit. Try again later.");
        return json(res, 201, {});
      }
      const confirmation = /^\/api\/reports\/(\d+)\/confirm$/.exec(path);
      if (post && confirmation) {
        const id = Number(confirmation[1]);
        const report = await db.get("SELECT account_id FROM reports WHERE id = ? AND hidden_at IS NULL AND created_at > ?", id, now() - 30 * 24 * hour);
        if (!report) throw new HttpError(404, "Report not found.");
        if (report.account_id === user.id) throw new HttpError(409, "Another account must confirm your report.");
        await db.run("INSERT INTO confirmations VALUES (?, ?) ON CONFLICT DO NOTHING", id, user.id);
        return json(res, 200, {});
      }
      throw new HttpError(404, "Page not found.");
    } catch (error) {
      if (error instanceof StorageUnavailable) {
        return json(res, 503, { error: "Account and community storage is temporarily unavailable." });
      }
      if (!(error instanceof HttpError || error instanceof MapError)) console.error(error);
      if (res.headersSent) return res.end();
      json(res, error.status ?? 500, { error: error.status ? error.message : "SafeStride couldn't complete the request." });
    }
  }

  return { handle, close: () => db.close() };
}

if (require.main === module) {
  const host = process.env.SAFESTRIDE_HOST ?? "127.0.0.1";
  const port = Number(process.env.SAFESTRIDE_PORT ?? 8765);
  const app = createApp({
    database: join(__dirname, ".safestride", "safestride.sqlite"),
    secureCookie: process.env.SAFESTRIDE_SECURE_COOKIE === "1"
  });
  const server = createServer(app.handle);
  server.listen(port, host, () => console.log(`SafeStride listening on http://${host}:${server.address().port}`));
}

module.exports = { createApp, staticFiles: [...new Set([...files.values()].map(([file]) => file))] };
