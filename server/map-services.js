"use strict";

const coordinate = point => Number.isFinite(point?.lat) && Number.isFinite(point.lon) &&
  Math.abs(point.lat) <= 85.05112878 && Math.abs(point.lon) <= 180;

function createMapServices({
  fetcher = fetch,
  geocoder = process.env.SAFESTRIDE_GEOCODER ?? "https://photon.komoot.io/api/",
  router = process.env.SAFESTRIDE_ROUTER ?? "https://routing.openstreetmap.de/routed-foot/route/v1/driving/",
  overpass = process.env.SAFESTRIDE_OVERPASS ?? "https://overpass-api.de/api/interpreter"
} = {}) {
  const headers = { "User-Agent": "SafeStrideCollegeDemo/1.0", Accept: "application/json" };
  const queues = new Map();
  const queuedCount = new Map();
  const nextRequest = new Map();
  const roadCache = new Map();

  async function request(url, service, { timeoutMs = 6500, method = "GET", body } = {}) {
    const count = queuedCount.get(service) ?? 0;
    // At most two requests wait behind an in-flight request. Together with the
    // bounded upstream timeout this keeps a serverless invocation under the
    // common 10 second default instead of building an unbounded queue.
    if (count >= 3) throw new MapError(503, "Map services are busy. Please retry shortly.");
    queuedCount.set(service, count + 1);
    const previous = queues.get(service) ?? Promise.resolve();
    let release;
    const turn = new Promise(resolve => { release = resolve; });
    queues.set(service, previous.then(() => turn));
    const error = new MapError(503, service === "search" ?
      "Place search is temporarily unavailable. You can still choose a point on the map." :
      service === "osm" ? "OpenStreetMap road details are temporarily unavailable." :
      "Walking directions are temporarily unavailable. Try again in a moment.");
    try {
      await previous;
      const wait = Math.max(0, (nextRequest.get(service) ?? 0) - Date.now());
      if (wait) await new Promise(resolve => setTimeout(resolve, wait));
      nextRequest.set(service, Date.now() + 1100);
      const response = await fetcher(url, {
        headers: body ? { ...headers, "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" } : headers,
        method, body, signal: AbortSignal.timeout(timeoutMs)
      });
      const data = await response.json();
      if (response.ok || (service === "route" && ["NoSegment", "NoRoute"].includes(data?.code))) return data;
    } catch {
      throw error;
    } finally {
      release();
      queuedCount.set(service, Math.max(0, (queuedCount.get(service) ?? 1) - 1));
    }
    throw error;
  }

  async function search({ query, near }) {
    const term = typeof query === "string" ? query.trim() : "";
    if (term.length < 2 || term.length > 160) throw new MapError(400, "Enter between 2 and 160 characters.");
    const url = new URL(geocoder);
    url.searchParams.set("q", term);
    url.searchParams.set("limit", "6");
    if (coordinate(near)) {
      url.searchParams.set("lat", near.lat.toFixed(4));
      url.searchParams.set("lon", near.lon.toFixed(4));
    }
    const data = await request(url, "search");
    const features = Array.isArray(data?.features) ? data.features : [];
    return features.flatMap(feature => {
      const properties = feature.properties ?? {};
      const [lon, lat] = feature.geometry?.coordinates ?? [];
      if (!coordinate({ lat, lon })) return [];
      const street = [properties.housenumber, properties.street].filter(Boolean).join(" ");
      const parts = [...new Set([properties.name, street, properties.district, properties.city, properties.state, properties.country].filter(Boolean))];
      return [{
        lat, lon,
        label: String(parts[0] ?? properties.type ?? "Map location"),
        detail: parts.slice(1).join(", ")
      }];
    }).slice(0, 6);
  }

  async function roadSignals({ south, west, north, east } = {}) {
    const [s, w, n, e] = [south, west, north, east].map(Number);
    if (![s, w, n, e].every(Number.isFinite) || s >= n || w >= e ||
        s < -85 || n > 85 || w < -180 || e > 180) {
      throw new MapError(400, "Choose a valid map area.");
    }

    // This prototype covers the Bengaluru pilot area, using explicit OSM tags only.
    const pilot = { south: 12.75, west: 77.35, north: 13.20, east: 77.80 };
    const clipped = {
      south: Math.max(s, pilot.south), west: Math.max(w, pilot.west),
      north: Math.min(n, pilot.north), east: Math.min(e, pilot.east)
    };
    if (clipped.south >= clipped.north || clipped.west >= clipped.east) {
      return { roads: [], reason: "outside-pilot-area" };
    }
    if (clipped.north - clipped.south > 0.12 || clipped.east - clipped.west > 0.12) {
      return { roads: [], reason: "zoom-in" };
    }

    const rounded = Object.fromEntries(Object.entries(clipped).map(([key, value]) => [key, Number(value.toFixed(4))]));
    const cacheKey = Object.values(rounded).map(value => value.toFixed(4)).join(",");
    const cached = roadCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.result;

    const box = [rounded.south, rounded.west, rounded.north, rounded.east].join(",");
    const query = `[out:json][timeout:5];(way["highway"]["lit"="no"](${box});way["highway"]["sidewalk"="no"](${box}););out geom;`;
    const data = await request(overpass, "osm", {
      method: "POST", body: new URLSearchParams({ data: query }).toString(), timeoutMs: 5500
    });
    const roads = (Array.isArray(data?.elements) ? data.elements : []).flatMap(way => {
      const tags = way?.tags ?? {};
      const geometry = Array.isArray(way?.geometry) ? way.geometry : [];
      const litNo = tags.lit === "no";
      const sidewalkNo = tags.sidewalk === "no";
      if (way?.type !== "way" || !Number.isSafeInteger(way.id) || (!litNo && !sidewalkNo) ||
          geometry.length < 2 || geometry.length > 1000 ||
          !geometry.every(point => coordinate({ lat: point.lat, lon: point.lon }))) return [];
      return [{
        id: way.id,
        roadType: String(tags.highway ?? "road").slice(0, 40),
        litNo, sidewalkNo,
        geometry: geometry.map(point => [point.lat, point.lon])
      }];
    }).slice(0, 200);
    const result = { roads, reason: roads.length ? "mapped-tags" : "no-mapped-tags" };
    roadCache.set(cacheKey, { result, expiresAt: Date.now() + 120_000 });
    if (roadCache.size > 80) roadCache.delete(roadCache.keys().next().value);
    return result;
  }

  function routeUrl(points, alternatives = 3) {
    const coords = points.map(point => `${point.lon.toFixed(6)},${point.lat.toFixed(6)}`);
    const url = new URL(coords.join(";"), router.endsWith("/") ? router : router + "/");
    url.search = new URLSearchParams({
      alternatives: String(alternatives), overview: "full", geometries: "geojson", steps: "false",
      radiuses: points.map(() => "150").join(";"), generate_hints: "false"
    });
    return url;
  }

  function closestOnRoute(point, shape) {
    const northScale = 110574;
    const eastScale = 111320 * Math.cos(point.lat * Math.PI / 180);
    let travelled = 0;
    let best = null;
    for (let index = 1; index < shape.length; index++) {
      const [latA, lonA] = shape[index - 1];
      const [latB, lonB] = shape[index];
      const ax = (lonA - point.lon) * eastScale;
      const ay = (latA - point.lat) * northScale;
      const bx = (lonB - point.lon) * eastScale;
      const by = (latB - point.lat) * northScale;
      const dx = bx - ax;
      const dy = by - ay;
      const segment = Math.hypot(dx, dy);
      const t = segment ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (segment * segment))) : 0;
      const x = ax + t * dx;
      const y = ay + t * dy;
      const distance = Math.hypot(x, y);
      if (!best || distance < best.distance) {
        best = {
          distance,
          along: travelled + segment * t,
          x, y,
          tangentX: segment ? dx / segment : 1,
          tangentY: segment ? dy / segment : 0,
          eastScale, northScale
        };
      }
      travelled += segment;
    }
    return best;
  }

  function detourWaypoints(point, projection, side) {
    const { tangentX: tx, tangentY: ty, eastScale, northScale, x, y } = projection;
    const nx = -ty * side;
    const ny = tx * side;
    const offset = (along, across) => ({
      lat: point.lat + (y + ty * along + ny * across) / northScale,
      lon: point.lon + (x + tx * along + nx * across) / eastScale
    });
    // Two shaping points give the router room to follow the street grid around
    // the report. Extra points force long, boxy loops when several hazards are close.
    return [offset(-70, 115), offset(70, 115)];
  }

  function routeChoices(data) {
    const choices = Array.isArray(data?.routes) ? data.routes : [];
    return choices.flatMap(route => {
      const shape = route.geometry?.coordinates;
      if (route.geometry?.type !== "LineString" || !Array.isArray(shape) || shape.length < 2 ||
          !shape.every(pair => Array.isArray(pair) && coordinate({ lon: pair[0], lat: pair[1] })) ||
          !Number.isFinite(route.duration) || route.duration < 0 ||
          !Number.isFinite(route.distance) || route.distance < 0) return [];
      return [{
        shape: shape.map(([lon, lat]) => [lat, lon]),
        minutes: Math.max(1, Math.round(route.duration / 60)),
        metres: Math.round(route.distance),
        seconds: route.duration
      }];
    }).sort((a, b) => a.seconds - b.seconds);
  }

  function routeKey(route) {
    return route.shape.map(point => point.map(value => value.toFixed(5)).join(",")).join(";");
  }

  async function walking({ from, to, avoid = [] } = {}) {
    if (!coordinate(from) || !coordinate(to)) throw new MapError(400, "Choose a valid start and destination.");
    if (from.lat === to.lat && from.lon === to.lon) throw new MapError(400, "Choose two different points.");
    const data = await request(routeUrl([from, to]), "route");
    if (["NoRoute", "NoSegment"].includes(data?.code)) {
      throw new MapError(422, "No walking route was found. Try pins closer to a mapped path.");
    }
    const routes = routeChoices(data).slice(0, 3);
    if (!routes.length) throw new MapError(503, "Walking directions are temporarily unavailable.");
    const hazards = Array.isArray(avoid) ? avoid.filter(coordinate).slice(0, 3) : [];
    const mainRoute = routes[0];
    const nearby = hazards.map(point => ({ point, projection: closestOnRoute(point, mainRoute.shape) }))
      .filter(item => item.projection && item.projection.distance <= 100)
      .sort((a, b) => a.projection.along - b.projection.along);
    if (nearby.length) {
      const signatures = new Set(routes.map(routeKey));
      const detours = [];
      for (const side of [1, -1]) {
        try {
          const shaping = nearby.flatMap(({ point, projection }) => detourWaypoints(point, projection, side));
          const detourResponse = await request(routeUrl([from, ...shaping, to], 1), "route", { timeoutMs: 2200 });
          for (const candidate of routeChoices(detourResponse)) {
            const avoidsReports = nearby.every(({ point }) => closestOnRoute(point, candidate.shape)?.distance >= 75);
            const signature = routeKey(candidate);
            if (avoidsReports && !signatures.has(signature)) {
              candidate.detour = true;
              detours.push(candidate);
              signatures.add(signature);
            }
          }
        } catch {
          // Keep the router's ordinary alternatives if a detour request fails.
        }
      }
      if (detours.length) {
        const alternatives = routes.filter(route => route !== mainRoute).slice(0, 1);
        routes.splice(0, routes.length, mainRoute, ...alternatives, ...detours.slice(0, 2));
        routes.sort((a, b) => a.seconds - b.seconds);
        routes.splice(3);
        if (!routes.some(route => route.detour)) routes[routes.length - 1] = detours[0];
      }
    }
    return routes.map(({ seconds, ...route }) => route);
  }

  return { search, walking, roadSignals };
}

class MapError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

module.exports = { createMapServices, coordinate, MapError };
