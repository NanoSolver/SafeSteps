"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { mkdtempSync, unlinkSync, rmdirSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { Readable } = require("node:stream");
const { createApp } = require("../server");
const { createMapServices } = require("../server/map-services");
const { sqlite, hosted, unavailable } = require("../server/storage");
const { createHandler } = require("../api/backend");

function client(app, session = "") {
  return async (url, { method = "GET", data, token, origin, requestHeaders = {} } = {}) => {
    const request = Object.assign(Readable.from(data === undefined ? [] : [Buffer.from(JSON.stringify(data))]), {
      url, method, socket: { remoteAddress: "127.0.0.1" },
      headers: {
        host: "localhost", origin, cookie: session,
        authorization: token ? "Bearer " + token : undefined,
        "content-type": data === undefined ? undefined : "application/json",
        ...requestHeaders
      }
    });
    const headers = {};
    let status;
    let body;
    const response = {
      setHeader(name, value) { headers[name.toLowerCase()] = value; },
      writeHead(code, extra) {
        status = code;
        Object.assign(headers, Object.fromEntries(Object.entries(extra).map(([key, value]) => [key.toLowerCase(), value])));
      },
      end(value) { body = value?.toString(); }
    };
    await app.handle(request, response);
    if (headers["set-cookie"]) session = headers["set-cookie"].split(";")[0];
    return { status, headers, body: headers["content-type"].startsWith("application/json") ? JSON.parse(body) : body };
  };
}

const post = data => ({ method: "POST", data });
const credentials = { username: "walker", displayName: "Test Walker", password: "demo-password-only" };

test("recovery requires proof, rotates codes, consumes them once and revokes sessions", async () => {
  const app = createApp();
  try {
    const owner = client(app), otherSession = client(app), reset = client(app);
    await owner("/api/register", post(credentials));
    await otherSession("/api/login", post(credentials));
    assert.equal((await reset("/api/recovery-code", post({ password: credentials.password }))).status, 401);
    assert.equal((await owner("/api/recovery-code", post({ password: "incorrect" }))).status, 400);
    const first = (await owner("/api/recovery-code", post({ password: credentials.password }))).body.code;
    const code = (await owner("/api/recovery-code", post({ password: credentials.password }))).body.code;
    assert.match(code, /^[a-f0-9]{48}$/);
    const body = { username: credentials.username, password: "a-new-password-123", code };
    assert.equal((await reset("/api/password/reset", post({ ...body, code: first }))).status, 400);
    assert.equal((await reset("/api/password/reset", post(body))).status, 200);
    assert.equal((await otherSession("/api/session")).body.account, null);
    assert.equal((await owner("/api/session")).body.account, null);
    assert.equal((await reset("/api/password/reset", post(body))).status, 400);
    assert.equal((await reset("/api/login", post(credentials))).status, 401);
    assert.equal((await reset("/api/login", post({ ...credentials, password: body.password }))).status, 200);
  } finally { app.close(); }
});

test("Vercel authentication limits use each request's forwarded client IP", async () => {
  const previous = process.env.VERCEL;
  process.env.VERCEL = "1";
  const app = createApp();
  try {
    const fromFirstIp = client(app);
    const fromSecondIp = client(app);
    const send = (request, ip) => request("/api/login", {
      ...post({}), requestHeaders: { "x-vercel-forwarded-for": `${ip}, 10.0.0.1` }
    });
    for (let i = 0; i < 20; i++) assert.equal((await send(fromFirstIp, "203.0.113.10")).status, 400);
    assert.equal((await send(fromSecondIp, "203.0.113.11")).status, 400);
    assert.equal((await send(fromFirstIp, "203.0.113.10")).status, 429);
  } finally {
    app.close();
    if (previous === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previous;
  }
});

test("private check-ins progress, survive restart, and can be revoked by the owner", async () => {
  const dir = mkdtempSync(join(tmpdir(), "safestride-test-"));
  const database = join(dir, "test.sqlite");
  let time = Date.UTC(2026, 0, 1);
  const options = { database, now: () => time, secureCookie: true };
  let app = createApp(options);
  try {
    const walker = client(app);
    const contact = client(app);
    assert.equal((await contact("/api/walk", post({ minutes: 1 }))).status, 401);
    const registered = await walker("/api/register", post(credentials));
    assert.equal(registered.status, 201);
    assert.match(registered.headers["set-cookie"], /HttpOnly; SameSite=Strict; Secure/);
    assert.equal((await walker("/api/walk", post({ minutes: 0 }))).status, 400);
    const started = await walker("/api/walk", post({ minutes: 1, address: "ignored" }));
    assert.equal(started.status, 201);
    const { id, token, dueAt } = started.body.walk;
    assert.equal((await walker("/api/walk", post({ minutes: 2 }))).status, 409);
    assert.equal((await contact("/api/contact")).status, 404);
    assert.deepEqual((await contact("/api/contact", { token })).body, {
      status: "walking", displayName: "Test Walker", dueAt, arrivedAt: null, location: null
    });
    assert.equal(started.body.walk.locationSharing, false);
    assert.equal((await walker("/api/walk/location", post({ id, lat: 99, lon: 77 }))).status, 400);
    assert.equal((await walker("/api/walk/location", post({ id, lat: 12.9716, lon: 77.5946 }))).status, 200);
    const live = (await contact("/api/contact", { token })).body.location;
    assert.deepEqual({ lat: live.lat, lon: live.lon }, { lat: 12.9716, lon: 77.5946 });
    assert.equal((await walker("/api/walk", { method: "GET" })).body.walk.locationSharing, true);
    assert.equal((await walker("/api/walk/location", post({ id, share: false }))).status, 200);
    assert.equal((await contact("/api/contact", { token })).body.location, null);
    assert.equal((await contact("/api/register", post({ ...credentials, username: "other" }))).status, 201);
    assert.equal((await contact(`/api/walk/${id}/arrive`, post())).status, 404);
    assert.equal((await contact(`/api/walk/${id}/close`, post())).status, 404);
    time = dueAt + 1000;
    assert.equal((await contact("/api/contact", { token })).body.status, "overdue");
    app.close();
    app = createApp(options);
    const previousSession = registered.headers["set-cookie"].split(";")[0];
    const returningWalker = client(app, previousSession);
    assert.equal((await returningWalker("/api/walk")).body.walk.status, "overdue");
    assert.equal((await returningWalker("/api/walk/location", post({ id, lat: 12.9716, lon: 77.5946 }))).status, 200);
    const arrived = await returningWalker(`/api/walk/${id}/arrive`, post());
    assert.equal(arrived.body.walk.status, "arrived");
    assert.equal((await returningWalker("/api/walk")).body.walk.status, "arrived");
    assert.equal((await client(app)("/api/contact", { token })).body.location, null);
    time += 1000;
    const retried = await returningWalker(`/api/walk/${id}/arrive`, post());
    assert.equal(retried.body.walk.arrivedAt, arrived.body.walk.arrivedAt);
    assert.equal((await client(app)("/api/contact", { token })).body.status, "arrived");
    assert.equal((await returningWalker(`/api/walk/${id}/close`, post())).status, 200);
    assert.equal((await client(app)("/api/contact", { token })).status, 404);
    assert.equal((await returningWalker(`/api/walk/${id}/arrive`, post())).status, 409);
    const next = (await returningWalker("/api/walk", post({ minutes: 1 }))).body.walk;
    time = next.expiresAt;
    assert.equal((await client(app)("/api/contact", { token: next.token })).status, 404);
    assert.equal((await returningWalker("/api/walk", post({ minutes: 1 }))).status, 201);
  } finally {
    app.close();
    unlinkSync(database);
    rmdirSync(dir);
  }
});

test("accounts and shared community records work across independent sessions", async () => {
  const app = createApp();
  try {
    const first = client(app);
    const second = client(app);
    const guest = client(app);
    assert.equal((await guest("/")).status, 200);
    assert.equal((await guest("/check-in.js")).status, 200);
    assert.equal((await guest("/server.js")).status, 404);
    assert.equal((await first("/api/register", post(credentials))).status, 201);
    assert.equal((await second("/api/register", post(credentials))).status, 409);
    assert.equal((await second("/api/login", post({ ...credentials, password: "incorrect-password" }))).status, 401);
    assert.equal((await second("/api/register", post({ ...credentials, username: "second" }))).status, 201);
    const report = { type: "Broken streetlight", place: "museum" };
    assert.equal((await first("/api/reports", { ...post(report), origin: "https://elsewhere.test" })).status, 403);
    assert.equal((await guest("/api/reports", post(report))).status, 401);
    assert.equal((await first("/api/reports", post({ ...report, place: "invalid" }))).status, 400);
    assert.equal((await first("/api/reports", post(report))).status, 201);
    const legacyReport = (await second("/api/community")).body.reports[0];
    const { id } = legacyReport;
    assert.equal(legacyReport.landmark, "Government Museum");
    assert(Number.isFinite(legacyReport.lat));
    assert.equal((await first(`/api/reports/${id}/confirm`, post())).status, 409);
    assert.equal((await second(`/api/reports/${id}/confirm`, post())).status, 200);
    assert.equal((await second(`/api/reports/${id}/confirm`, post())).status, 200);
    assert.equal((await first("/api/havens", post({ name: "Help Desk", type: "Security desk", lat: 13.01, lon: 77.52 }))).status, 201);
    const { reports, havens } = (await guest("/api/community")).body;
    assert.equal(reports[0].confirmations, 1);
    assert.equal(havens[0].name, "Help Desk");
    assert.equal(havens[0].lat, 13.01);
    assert.equal(havens[0].lon, 77.52);
    const imported = havens.filter(haven => haven.source === "friend-repo");
    assert.equal(imported.length, 5);
    assert.equal(imported.find(haven => haven.name === "Metro Station Security Desk").phone, "+91 80 2296 9200");
    assert.equal(imported.find(haven => haven.name === "Church Street Night Cafe").hours, "6pm-4am");
    const nearby = havens.filter(haven => haven.source === "research-2026-11");
    assert.equal(nearby.length, 2);
    assert.equal(nearby.find(haven => haven.name === "Apollo Pharmacy — College Main Road").hours, "9:00 AM–11:00 PM daily");
    assert.equal((await first("/api/logout", post())).status, 200);
    assert.equal((await first("/api/session")).body.account, null);
    assert.equal((await first("/api/login", post(credentials))).status, 200);
  } finally {
    app.close();
  }
});

test("community reads are bounded, map-filtered, and expire old reports", async () => {
  let time = Date.UTC(2026, 0, 1);
  const app = createApp({ now: () => time });
  try {
    const owner = client(app);
    await owner("/api/register", post(credentials));
    const location = { lat: 12.9754, lon: 77.6062 };
    assert.equal((await owner("/api/reports", post({ type: "Broken streetlight", ...location }))).status, 201);
    assert.equal((await owner("/api/reports", post({ type: "Damaged pavement", lat: 12.91, lon: 77.56 }))).status, 201);
    assert.equal((await owner("/api/havens", post({ name: "Nearby Desk", type: "Security desk", ...location }))).status, 201);
    const nearby = await owner("/api/community?south=12.97&west=77.60&north=12.98&east=77.62");
    assert.equal(nearby.status, 200);
    assert.equal(nearby.body.reports.length, 1);
    assert.equal(nearby.body.reports[0].type, "Broken streetlight");
    const reportId = nearby.body.reports[0].id;
    assert(nearby.body.havens.some(haven => haven.name === "Nearby Desk"));
    assert.equal((await owner("/api/community?south=12.97")).status, 400);
    time += 31 * 24 * 60 * 60 * 1000;
    assert.equal((await owner("/api/community")).body.reports.length, 0);
    const other = client(app);
    await other("/api/register", post({ ...credentials, username: "expiry-checker" }));
    assert.equal((await other(`/api/reports/${reportId}/confirm`, post())).status, 404);
  } finally { app.close(); }
});

test("community owners can remove their own reports and havens", async () => {
  const app = createApp();
  try {
    const owner = client(app), other = client(app);
    await owner("/api/register", post(credentials));
    await other("/api/register", post({ ...credentials, username: "another" }));
    await owner("/api/reports", post({ type: "Other hazard", lat: 12.97, lon: 77.60 }));
    await owner("/api/havens", post({ name: "My Shop", type: "Shop", lat: 12.97, lon: 77.60 }));
    const data = (await owner("/api/community")).body;
    const report = data.reports.find(item => item.own);
    const haven = data.havens.find(item => item.name === "My Shop");
    assert.equal((await owner(`/api/reports/${report.id}`, { method: "DELETE", origin: "https://elsewhere.test" })).status, 403);
    assert.equal((await other(`/api/reports/${report.id}`, { method: "DELETE" })).status, 404);
    assert.equal((await owner(`/api/reports/${report.id}`, { method: "DELETE" })).status, 200);
    assert.equal((await owner(`/api/havens/${haven.id}`, { method: "DELETE" })).status, 200);
    assert.equal((await other(`/api/reports/${report.id}/confirm`, post())).status, 404);
    const remaining = (await other("/api/community")).body;
    assert(!remaining.reports.some(item => item.id === report.id));
    assert(!remaining.havens.some(item => item.id === haven.id));
  } finally { app.close(); }
});

test("community reports accept harassment and unwanted-attention concerns", async () => {
  const app = createApp();
  try {
    const owner = client(app);
    await owner("/api/register", post(credentials));
    assert.equal((await owner("/api/reports", post({
      type: "Women's safety: harassment or unwanted attention", lat: 12.97, lon: 77.60
    }))).status, 201);
    const community = await owner("/api/community");
    assert.equal(community.body.reports[0].type, "Women's safety: harassment or unwanted attention");
  } finally { app.close(); }
});

test("account deletion removes sessions, check-ins, reports, and havens atomically", async () => {
  const app = createApp();
  try {
    const owner = client(app);
    await owner("/api/register", post(credentials));
    await owner("/api/walk", post({ minutes: 30 }));
    await owner("/api/reports", post({ type: "Other hazard", lat: 12.97, lon: 77.60 }));
    await owner("/api/havens", post({ name: "Temporary Desk", type: "Shop", lat: 12.97, lon: 77.60 }));
    const removed = await owner("/api/account", { method: "DELETE" });
    assert.equal(removed.status, 200);
    assert.match(removed.headers["set-cookie"], /Max-Age=0/);
    assert.equal((await owner("/api/session")).body.account, null);
    const successor = client(app);
    assert.equal((await successor("/api/register", post(credentials))).status, 201);
    const community = (await successor("/api/community")).body;
    assert(!community.reports.some(report => report.type === "Other hazard"));
    assert(!community.havens.some(haven => haven.name === "Temporary Desk"));
  } finally { app.close(); }
});

test("report and haven hourly caps hold under concurrent submissions", async () => {
  const app = createApp();
  try {
    const registration = client(app);
    const result = await registration("/api/register", post(credentials));
    const session = result.headers["set-cookie"].split(";")[0];
    const submitters = Array.from({ length: 30 }, () => client(app, session));
    const reportResults = await Promise.all(submitters.slice(0, 12).map((submitter, i) =>
      submitter("/api/reports", post({ type: "Other hazard", lat: 12.97 + i / 10000, lon: 77.60 }))));
    assert.equal(reportResults.filter(response => response.status === 201).length, 10);
    assert.equal(reportResults.filter(response => response.status === 429).length, 2);
    const havenResults = await Promise.all(submitters.slice(0, 26).map((submitter, i) =>
      submitter("/api/havens", post({ name: `Haven ${i}`, type: "Shop", lat: 12.97, lon: 77.60 }))));
    assert.equal(havenResults.filter(response => response.status === 201).length, 25);
    assert.equal(havenResults.filter(response => response.status === 429).length, 1);
  } finally { app.close(); }
});

test("SQLite migrations and seed records remain idempotent across restarts", () => {
  const dir = mkdtempSync(join(tmpdir(), "safestride-migration-test-"));
  const database = join(dir, "test.sqlite");
  try {
    for (let run = 0; run < 2; run++) {
      const store = sqlite(database);
      assert.equal(store.get("SELECT COUNT(*) AS count FROM schema_migrations").count, 6);
      assert.equal(store.get("SELECT COUNT(*) AS count FROM havens WHERE source = 'friend-repo'").count, 5);
      assert.equal(store.get("SELECT COUNT(*) AS count FROM havens WHERE source = 'research-2026-11'").count, 2);
      store.close();
    }
  } finally {
    for (const suffix of ["", "-wal", "-shm"]) {
      try { unlinkSync(database + suffix); } catch {}
    }
    rmdirSync(dir);
  }
});

test("hosted migrations run through the local libsql transaction API", async () => {
  const { createClient } = require("@libsql/client");
  const store = hosted(createClient({ url: "file::memory:" }));
  try {
    assert.equal((await store.get("SELECT COUNT(*) AS count FROM schema_migrations")).count, 6);
    assert.equal((await store.get("SELECT COUNT(*) AS count FROM havens WHERE source = 'friend-repo'")).count, 5);
    assert.equal((await store.get("PRAGMA table_info(havens)")).name, "id");
  } finally { await store.close(); }
});

test("street map searches and routes accept geographic points beyond demo landmarks", async () => {
  const seen = [];
  const maps = createMapServices({
    geocoder: "https://maps.example.test/api/",
    router: "https://routes.example.test/routed-foot/route/v1/driving/",
    fetcher: async (url, { headers }) => {
      assert.match(headers["User-Agent"], /SafeStride/);
      seen.push(url);
      if (url.hostname === "maps.example.test") return {
        ok: true, json: async () => ({
          features: [{ geometry: { coordinates: [-0.14, 51.5] }, properties: { name: "Station", city: "London" } }]
        })
      };
      const geometry = { type: "LineString", coordinates: [[-0.14, 51.5], [-0.13, 51.51]] };
      return { ok: true, json: async () => ({ routes: [
        { duration: 780, distance: 1100, geometry },
        { duration: 600, distance: 900, geometry }
      ] }) };
    }
  });
  const app = createApp({ maps });
  try {
    const guest = client(app);
    const search = await guest("/api/map/search", post({ query: "London Station" }));
    const from = { lat: 51.5, lon: -0.14 };
    const to = { lat: 51.51, lon: -0.13 };
    assert.deepEqual(search.body.results, [{ ...from, label: "Station", detail: "London" }]);
    assert.equal(seen[0].searchParams.get("q"), "London Station");
    assert.equal((await guest("/api/map/walk", post({ from, to: { lat: 99, lon: 0 } }))).status, 400);
    const route = await guest("/api/map/walk", post({ from, to }));
    assert.equal(route.status, 200);
    assert.deepEqual(route.body.routes[0], { metres: 900, minutes: 10, shape: [[51.5, -0.14], [51.51, -0.13]] });
    assert.match(seen[1].pathname, /routed-foot.*-0\.140000,51\.500000;-0\.130000,51\.510000/);
    assert.equal((await guest("/api/map/walk", post({ from, to }))).status, 200);
  } finally {
    app.close();
  }
});

test("walking routes retain router alternatives and add hazard detours when mapped", async () => {
  const from = { lat: 12.9, lon: 77.5 };
  const to = { lat: 12.91, lon: 77.51 };
  let calls = 0;
  const maps = createMapServices({
    router: "https://routes.example.test/routed-foot/route/v1/driving/",
    fetcher: async url => {
      calls++;
      const waypoints = new URL(url).pathname.split("/").at(-1).split(";");
      const coords = waypoints.map(value => value.split(",").map(Number));
      const shape = coords.map(([lon, lat]) => [lon, lat]);
      const alternative = calls === 1 ? [[from.lon, from.lat], [77.506, 12.905], [to.lon, to.lat]] : shape;
      const makeRoute = (geometry, distance, duration) => ({
        geometry: { type: "LineString", coordinates: geometry }, distance, duration
      });
      return { ok: true, json: async () => ({ routes: calls === 1 ? [
        makeRoute(shape, 1500, 600), makeRoute(alternative, 1700, 700)
      ] : [makeRoute(shape, 1800, 750)] }) };
    }
  });
  const routes = await maps.walking({ from, to, avoid: [{ lat: 12.905, lon: 77.505 }] });
  assert.ok(routes.some(route => route.detour));
  assert.ok(routes.length >= 2);
  assert.equal(routes[0].detour, undefined);
});

test("Vercel rewrites reach the same APIs and check-ins share hosted storage across instances", async () => {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(":memory:");
  const remote = {
    async batch(statements, mode) {
      assert.equal(mode, "write");
      db.exec(statements.join(";"));
    },
    async execute({ sql, args }) {
      return { rows: db.prepare(sql).all(...args) };
    },
    async transaction(mode) {
      assert.equal(mode, "write");
      return {
        execute: async ({ sql, args }) => ({ rows: db.prepare(sql).all(...args) }),
        commit: async () => {},
        rollback: async () => {}
      };
    }
  };
  function rewrite(path, query = "") {
    return "/api/backend?vercelPath=" + encodeURIComponent(path) + (query ? "&" + query : "");
  }
  try {
    const walker = client({ handle: createHandler(hosted(remote)) });
    const contact = client({ handle: createHandler(hosted(remote)) });
    const account = await walker(rewrite("register"), post(credentials));
    assert.equal(account.status, 201);
    assert.match(account.headers["set-cookie"], /; Secure$/);
    const bounded = await walker(rewrite("community", "south=12.90&west=77.55&north=12.92&east=77.58"));
    assert.equal(bounded.body.havens.length, 2);
    const started = await walker(rewrite("walk"), post({ minutes: 15 }));
    assert.equal(started.status, 201);
    const { id, token } = started.body.walk;
    assert.equal((await contact(rewrite("contact"), { token })).body.status, "walking");
    assert.equal((await walker(rewrite(`walk/${id}/arrive`), post())).status, 200);
    assert.equal((await contact(rewrite("contact"), { token })).body.status, "arrived");
    const noDatabase = client({ handle: createHandler(unavailable()) });
    assert.equal((await noDatabase(rewrite("session"))).status, 200);
    assert.equal((await noDatabase(rewrite("community"))).status, 503);
  } finally {
    db.close();
  }
});
