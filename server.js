"use strict";

const { createServer } = require("node:http");
const { randomBytes, scrypt, timingSafeEqual } = require("node:crypto");
const { promisify } = require("node:util");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { sqlite, StorageUnavailable } = require("./server/storage");
const { headers: publicHeaders } = require("./vercel.json");
const { places } = require("./server/landmarks");
const { createMapServices, coordinate, MapError } = require("./server/map-services");
const { createRouteAdvisor } = require("./server/route-advisor");
const { HttpError, hash, text, json, readJson } = require("./server/http-utils");
const { createCommunityRoutes } = require("./server/community-routes");

const derive = promisify(scrypt);
const hour = 60 * 60 * 1000;
const sessionDuration = 7 * 24 * hour;
const cookie = "safestride_session";
const tokenPattern = /^[a-f0-9]{64}$/;
const files = new Map([
  ["/", ["client/index.html", "text/html"]],
  ["/index.html", ["client/index.html", "text/html"]],
  ["/styles.css", ["client/styles.css", "text/css"]],
  ["/html-utils.js", ["client/html-utils.js", "text/javascript"]],
  ["/ui-utils.js", ["client/ui-utils.js", "text/javascript"]],
  ["/app.js", ["client/app.js", "text/javascript"]],
  ["/street-map.js", ["client/street-map.js", "text/javascript"]],
  ["/check-in.js", ["client/check-in.js", "text/javascript"]]
]);
function createApp({ database = ":memory:", store, now = Date.now, secureCookie = false, maps = createMapServices(), advisor = createRouteAdvisor() } = {}) {
  const db = store ?? sqlite(database);
  const communityRoutes = createCommunityRoutes({ db, now, places, HttpError, json, text, readJson, hour });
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
      if (post && ["/api/map/search", "/api/map/walk", "/api/map/road-signals"].includes(path)) {
        await limit(mapAttempts, clientAddress(req), 30, 60 * 1000, "Too many map requests. Wait a minute and try again.");
        if (path === "/api/map/search") return json(res, 200, { results: await maps.search(await readJson(req)) });
        if (path === "/api/map/road-signals") return json(res, 200, await maps.roadSignals(await readJson(req)));
        return json(res, 200, { routes: await maps.walking(await readJson(req)) });
      }
      if (post && path === "/api/map/advice") {
        await limit(mapAttempts, clientAddress(req), 5, 60 * 1000, "Too many route comparisons. Wait a minute and try again.");
        const result = await advisor(await readJson(req));
        return json(res, 200, result);
      }
      const user = await account(req);
      if (await communityRoutes({ req, res, path, get, post, user })) return;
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
