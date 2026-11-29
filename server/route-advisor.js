"use strict";

const endpoint = "https://openrouter.ai/api/v1/chat/completions";
const preferences = new Set(["balanced", "night", "step-free"]);

function createRouteAdvisor({
  apiKey = process.env.OPENROUTER_API_KEY,
  model = process.env.OPENROUTER_MODEL ?? "openrouter/free",
  fetcher = fetch
} = {}) {
  return async function advise(input = {}) {
    const preference = input?.preference;
    const routes = input?.routes;
    if (!apiKey) return { available: false, reasonCode: "not-configured" };
    if (!preferences.has(preference) || !Array.isArray(routes) || routes.length < 2 || routes.length > 3) {
      return { available: false, reasonCode: "no-alternatives" };
    }
    const candidates = routes.map(route => ({
      minutes: bounded(route?.minutes, 1, 180),
      hazards: bounded(route?.hazards, 0, 100),
      blockedRamps: bounded(route?.blockedRamps, 0, 100),
      havens: bounded(route?.havens, 0, 100),
      hazardDetour: route?.hazardDetour === true
    }));
    if (candidates.some(route => Object.values(route).some(value => value === null))) {
      return { available: false, reasonCode: "invalid-routes" };
    }

    const response = await fetcher(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: 140,
        messages: [
          {
            role: "system",
            content: "You compare already-computed walking route candidates for a safety app. Select only a candidate by its zero-based index. If hazards are reported on the original route and a hazardDetour candidate is available, prefer the detour. Otherwise prefer fewer reported hazards, then fewer blocked ramps for step-free preference, then more nearby havens; consider travel time as a trade-off. Reports are incomplete and do not prove a road is safe or unsafe. Never claim a route is safe. Return only a JSON object with routeIndex (integer) and reason (one short sentence, at most 160 characters)."
          },
          { role: "user", content: JSON.stringify({ preference, routes: candidates }) }
        ]
      }),
      signal: AbortSignal.timeout(5500)
    });
    if (!response.ok) throw new Error("Route advisor unavailable");
    const data = await response.json();
    const content = data?.choices?.[0]?.message?.content;
    const result = parseResult(content, candidates.length);
    if (!result) throw new Error("Route advisor returned an invalid choice");
    return { available: true, ...result };
  };
}

function bounded(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max ? value : null;
}

function parseResult(content, count) {
  if (typeof content !== "string" || content.length > 1000) return null;
  try {
    const normalized = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    const result = JSON.parse(normalized);
    if (!Number.isInteger(result.routeIndex) || result.routeIndex < 0 || result.routeIndex >= count ||
        typeof result.reason !== "string") return null;
    const reason = result.reason.replace(/[<>\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 160);
    if (!reason) return null;
    return { routeIndex: result.routeIndex, reason };
  } catch {
    return null;
  }
}

module.exports = { createRouteAdvisor };
