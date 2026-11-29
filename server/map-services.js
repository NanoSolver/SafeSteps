"use strict";

const coordinate = point => Number.isFinite(point?.lat) && Number.isFinite(point.lon) &&
  Math.abs(point.lat) <= 85.05112878 && Math.abs(point.lon) <= 180;

function createMapServices({
  fetcher = fetch,
  geocoder = process.env.SAFESTRIDE_GEOCODER ?? "https://photon.komoot.io/api/",
  router = process.env.SAFESTRIDE_ROUTER ?? "https://routing.openstreetmap.de/routed-foot/route/v1/driving/"
} = {}) {
  const headers = { "User-Agent": "SafeStrideCollegeDemo/1.0", Accept: "application/json" };
  const queues = new Map();
  const queuedCount = new Map();
  const nextRequest = new Map();

  async function request(url, service, { timeoutMs = 6500 } = {}) {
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
      "Walking directions are temporarily unavailable. Try again in a moment.");
    try {
      await previous;
      const wait = Math.max(0, (nextRequest.get(service) ?? 0) - Date.now());
      if (wait) await new Promise(resolve => setTimeout(resolve, wait));
      nextRequest.set(service, Date.now() + 1100);
      const response = await fetcher(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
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

  function routeUrl(points) {
    const coords = points.map(point => `${point.lon.toFixed(6)},${point.lat.toFixed(6)}`);
    const url = new URL(coords.join(";"), router.endsWith("/") ? router : router + "/");
    url.search = new URLSearchParams({
      alternatives: "3", overview: "full", geometries: "geojson", steps: "false",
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
    return [offset(-145, 0), offset(-70, 115), offset(70, 115), offset(145, 0)];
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
      const baseRoutes = [mainRoute];
      const signatures = new Set(baseRoutes.map(routeKey));
      try {
        const shaping = nearby.flatMap(({ point, projection }) => detourWaypoints(point, projection, 1));
        const detourResponse = await request(routeUrl([from, ...shaping, to]), "route", { timeoutMs: 2200 });
        for (const candidate of routeChoices(detourResponse).slice(0, 2)) {
          candidate.detour = true;
          const avoidsReports = nearby.every(({ point }) => closestOnRoute(point, candidate.shape)?.distance >= 75);
          const signature = routeKey(candidate);
          if (avoidsReports && !signatures.has(signature)) {
            baseRoutes.push(candidate);
            signatures.add(signature);
          }
        }
      } catch {
        // A failed detour request must not prevent the original route from being shown.
      }
      routes.splice(0, routes.length, ...baseRoutes.slice(0, 3).sort((a, b) => a.seconds - b.seconds));
    }
    return routes.map(({ seconds, ...route }) => route);
  }

  return { search, walking };
}

class MapError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

module.exports = { createMapServices, coordinate, MapError };
