"use strict";

function createCommunityRoutes({ db, now, places, HttpError, json, text, readJson, hour }) {
  function communityLocation(row) {
    const { place, ...entry } = row;
    const landmark = places[place];
    return { ...entry, lat: entry.lat ?? landmark?.lat, lon: entry.lon ?? landmark?.lon, landmark: landmark?.name };
  }

  return async function routeCommunity({ req, res, path, get, post, user }) {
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
      const reportFilters = ["r.created_at >= ?", "r.hidden_at IS NULL"];
      const reportArgs = [now() - 30 * 24 * hour];
      const havenFilters = ["hidden_at IS NULL"];
      const havenArgs = [];
      if (bounds) {
        const [south, west, north, east] = bounds;
        reportFilters.push("(r.lat IS NULL OR (r.lat BETWEEN ? AND ? AND r.lon BETWEEN ? AND ?))");
        reportArgs.push(south, north, west, east);
        havenFilters.push("(lat IS NULL OR (lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?))");
        havenArgs.push(south, north, west, east);
      }
      const reports = await db.all(`SELECT r.id, r.type, r.place, r.lat, r.lon, r.created_at AS createdAt,
          (r.account_id = ?) AS own, COUNT(c.account_id) AS confirmations,
          COALESCE(MAX(c.account_id = ?), 0) AS confirmed
        FROM reports r LEFT JOIN confirmations c ON r.id = c.report_id
        WHERE ${reportFilters.join(" AND ")} GROUP BY r.id ORDER BY r.id DESC LIMIT 301`,
      user?.id ?? 0, user?.id ?? 0, ...reportArgs);
      const havens = await db.all(`SELECT id, name, type, place, lat, lon, phone, hours, address, description, source,
          (account_id = ?) AS own FROM havens WHERE ${havenFilters.join(" AND ")} ORDER BY id DESC LIMIT 301`,
      user?.id ?? 0, ...havenArgs);
      json(res, 200, {
        reports: reports.slice(0, 300).map(communityLocation),
        havens: havens.slice(0, 300).map(communityLocation),
        reportsTruncated: reports.length > 300,
        havensTruncated: havens.length > 300
      });
      return true;
    }

    const removal = /^\/api\/(reports|havens)\/(\d+)$/.exec(path);
    if (req.method === "DELETE" && removal) {
      if (!user) throw new HttpError(401, "Sign in to continue.");
      const table = removal[1];
      const scrub = table === "reports" ? "place = ''" : "place = '', phone = NULL, hours = NULL, address = NULL, description = NULL";
      const result = await db.run(`UPDATE ${table} SET hidden_at = ?, lat = NULL, lon = NULL, ${scrub}
        WHERE id = ? AND account_id = ? AND hidden_at IS NULL`, now(), Number(removal[2]), user.id);
      if (!result.changes) throw new HttpError(404, "Community record not found.");
      json(res, 200, {});
      return true;
    }

    if (post && (path === "/api/reports" || path === "/api/havens")) {
      if (!user) throw new HttpError(401, "Sign in to continue.");
      const report = path === "/api/reports";
      const { type, place, lat, lon, name: rawName, phone: rawPhone, hours: rawHours } = await readJson(req);
      const legacy = typeof place === "string" && Object.hasOwn(places, place);
      const pinned = Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 85.05112878 && Math.abs(lon) <= 180;
      if ((!pinned && !legacy) || !(report ? ["Broken streetlight", "Blocked ramp", "Damaged pavement", "Women's safety: harassment or unwanted attention", "Other hazard"] : ["Security desk", "Pharmacy", "Shop", "Other"]).includes(type)) {
        throw new HttpError(400, "Choose a category and a valid map point.");
      }
      const position = pinned ? ["", lat, lon] : [place, null, null];
      const time = now();
      let inserted;
      if (report) {
        inserted = await db.get(`INSERT INTO reports (account_id, type, created_at, place, lat, lon)
          SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM reports WHERE account_id = ? AND created_at > ?) < 10
          RETURNING id`, user.id, type, time, ...position, user.id, time - hour);
      } else {
        const name = text(rawName, 70);
        if (!name) throw new HttpError(400, "Enter a haven name.");
        const phone = text(rawPhone, 32) || null;
        const hours = text(rawHours, 120) || null;
        inserted = await db.get(`INSERT INTO havens (account_id, name, type, place, lat, lon, phone, hours, created_at)
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM havens WHERE account_id = ? AND created_at > ?) < 25
          RETURNING id`, user.id, name, type, ...position, phone, hours, time, user.id, time - hour);
      }
      if (!inserted) throw new HttpError(429, "You’ve reached the submission limit. Try again later.");
      json(res, 201, {});
      return true;
    }

    const confirmation = /^\/api\/reports\/(\d+)\/confirm$/.exec(path);
    if (post && confirmation) {
      if (!user) throw new HttpError(401, "Sign in to continue.");
      const id = Number(confirmation[1]);
      const report = await db.get("SELECT account_id FROM reports WHERE id = ? AND hidden_at IS NULL AND created_at > ?", id, now() - 30 * 24 * hour);
      if (!report) throw new HttpError(404, "Report not found.");
      if (report.account_id === user.id) throw new HttpError(409, "Another account must confirm your report.");
      await db.run("INSERT INTO confirmations VALUES (?, ?) ON CONFLICT DO NOTHING", id, user.id);
      json(res, 200, {});
      return true;
    }
    return false;
  };
}

module.exports = { createCommunityRoutes };
