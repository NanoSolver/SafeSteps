"use strict";

const streetMap = (() => {
  const centre = [12.9766, 77.6034];
  const endpoints = { from: null, to: null };
  let routes = [];
  let routeReports = null;
  let hazardComparison = null;
  let hazardReportCount = 0;
  let selected = 0;
  let mapView;
  let pendingPicker;
  let loadingLeaflet;
  const position = point => [point.lat, point.lon];
  const { formatCoordinates: coordinates, formatDistance: distance } = window.SafeStrideUI;
  const icon = window.SafeStrideUI.icon;
  const escapeHtml = window.SafeStrideHtml.escapeHtml;
  const labels = { from: "Starting point", to: "Destination", report: "Hazard location", haven: "Haven location" };

  function setDestination(point) {
    endpoints.to = { ...point, label: point.name };
    routes = [];
    hazardComparison = null;
    hazardReportCount = 0;
    mapView = { centre: position(point), zoom: 17 };
  }

  function leaflet() {
    if (loadingLeaflet) return loadingLeaflet;
    const prefix = "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/";
    const script = document.createElement("script");
    script.src = prefix + "leaflet.js";
    script.integrity = "sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=";
    script.crossOrigin = "anonymous";
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = prefix + "leaflet.css";
    css.integrity = "sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=";
    css.crossOrigin = "anonymous";
    loadingLeaflet = Promise.all([css, script].map(element => new Promise((resolve, reject) => {
      element.addEventListener("load", resolve, { once: true });
      element.addEventListener("error", reject, { once: true });
      document.head.append(element);
    }))).then(() => window.L).catch(() => {
      script.remove();
      css.remove();
      loadingLeaflet = null;
      throw new Error("The street map couldn’t load. Check your connection and reopen this page.");
    });
    return loadingLeaflet;
  }

  function mount(root, { api, profile, community, communityError, refreshCommunity }) {
    const page = new AbortController();
    let map;
    let L;
    let lines;
    let pins;
    let reports;
    let havens;
    let roadSignals;
    let picker;
    let draft;
    let routeRequest;
    let searchRequest;
    let searchKey;
    let searchTimer;
    let communityTimer;
    let roadSignalTimer;
    let roadSignalRequest;
    let roadSignalPending;
    let roadSignalBusy = false;
    let roadSignalVersion = 0;
    let communityVersion = 0;
    let adviceVersion = 0;
    let adviceRequest;
    let aiAdvice = null;
    let aiRouteIndex = null;
    let detourNotice = "";
    let lastSearchAt = 0;
    let locateVersion = 0;
    const inputs = {};
    const tools = {};
    let preference = "night";
    let communityLoaded = false;

    root.innerHTML = `<section class="walk-layout">
      <div class="map-stage">
        <div id="street-map" class="street-map" aria-label="Interactive street map"></div>
        <div id="map-loading" class="map-feedback" role="status">Loading street map…</div>
        <div id="pin-instruction" class="map-instruction" hidden><span></span><button type="button" class="plain-control" id="cancel-pin">Cancel</button></div>
      </div>
      <aside class="directions${window.matchMedia("(max-width: 760px)").matches ? " is-collapsed" : ""}">
        <button type="button" class="sheet-toggle" id="sheet-toggle" aria-expanded="false" aria-controls="route-panel"><span class="sheet-grabber" aria-hidden="true"></span><span id="sheet-toggle-label">Expand route controls</span>${icon("expand")}</button>
        <div class="location-panel">
        <div class="directions-head"><span class="walk-icon">${icon("route")}</span><div><h1>Plan a walk</h1><p>Walking directions</p></div></div>
        <div class="map-form">
          ${["from", "to"].map((key, i) => `<form class="address-row" data-address="${key}">
            <label class="address-label" for="address-${key}">${key === "from" ? "FROM" : "TO"}</label>
            <div class="address-input-shell"><span class="waypoint-icon ${key}" aria-hidden="true">${i ? "B" : "A"}</span>
            <input id="address-${key}" name="query" placeholder="${key === "from" ? "My location" : "Where are you walking to?"}" maxlength="160" autocomplete="off" aria-controls="search-results" aria-expanded="false">
            <button class="plain-control search-control" type="submit" aria-label="Search for ${labels[key].toLowerCase()}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.8"></circle><path d="m16 16 5 5"></path></svg></button></div>
          </form>`).join("")}
          <div id="search-results"></div>
        </div>
        <div class="map-actions location-actions">
          <button type="button" class="plain-control quick-action" id="locate">${icon("pin")} My location</button>
          <button type="button" class="plain-control quick-action" id="nearest-haven">${icon("haven")} Nearest haven</button>
          <button type="button" class="plain-control quick-action" id="swap" aria-label="Swap start and destination">⇅ Swap</button>
        </div>
        <button type="button" class="button directions-button" id="find-walk">${icon("route")}Find a route</button>
        <p id="map-status" class="status" role="status"></p>
        <p class="sheet-summary" id="sheet-summary"></p>
        </div>
        <div class="route-panel" id="route-panel">
          <div class="route-preferences" role="group" aria-label="Route preference">
            <button type="button" data-preference="balanced" aria-pressed="false">${icon("walking")}<span>Balanced</span></button>
            <button type="button" data-preference="night" aria-pressed="true">${icon("moon")}<span>Night safety</span></button>
            <button type="button" data-preference="step-free" aria-pressed="false">${icon("accessibility")}<span>Step-free</span></button>
          </div>
          <div id="walking-results" class="walking-results" aria-live="polite"></div>
        <section class="map-layers" aria-labelledby="map-layers-title">
          <h2 id="map-layers-title">Map layers</h2>
          <div class="map-actions">
            <label class="map-toggle"><input type="checkbox" id="show-reports" checked>Hazards</label>
            <label class="map-toggle"><input type="checkbox" id="show-havens" checked>Community havens</label>
            <label class="map-toggle"><input type="checkbox" id="show-road-signals" checked>Potential road concerns</label>
          </div>
          <p class="map-layer-note">Road sections explicitly tagged as unlit or without a sidewalk in OpenStreetMap. Missing tags are unknown.</p>
          <p id="road-signal-status" class="map-layer-status" role="status" aria-live="polite">Loading mapped road conditions…</p>
        </section>
        <section class="report-card" aria-labelledby="report-card-title">
          <h2 id="report-card-title">Report a hazard</h2>
          <p class="muted">Mark a street issue so it can be considered when someone plans a walk.</p>
          ${profile ? `<div class="map-actions"><button type="button" class="plain-control" data-pin="report" aria-pressed="false">${icon("warning")}Report at pin</button>
            <button type="button" class="plain-control" data-pin="haven" aria-pressed="false">${icon("haven")}Add a Safe Haven</button></div>` :
            '<p><a class="text-link" href="#auth" data-return="map">Sign in</a> to report a hazard or add a Safe Haven.</p>'}
          <div id="pin-form"></div>
          <p id="community-status" class="status" role="status"></p>
        </section>
        <details class="map-privacy"><summary>${icon("info")}Privacy and map data</summary><p>Search text is sent to the map provider while you search. Route points and nearby hazard locations may be sent to the routing provider when you request directions. When this layer is on, the visible map bounds are sent to the OpenStreetMap Overpass service.</p></details>
        <p class="map-footnote"><a href="https://routing.openstreetmap.de/about.html" target="_blank" rel="noopener">Walking data</a><a href="https://www.openstreetmap.org/fixthemap" target="_blank" rel="noopener">Report a map issue</a></p>
        </div>
      </aside>
    </section>`;

    const get = selector => root.querySelector(selector);
    const directions = get(".directions");
    const sheetToggle = get("#sheet-toggle");
    const sheetSummary = get("#sheet-summary");
    function setSheetExpanded(expanded) {
      directions.classList.toggle("is-collapsed", !expanded);
      sheetToggle.setAttribute("aria-expanded", String(expanded));
      const label = expanded ? "Collapse route controls" : routes.length ? "Change route" : "Expand route controls";
      sheetToggle.setAttribute("aria-label", label);
      get("#sheet-toggle-label").textContent = label;
    }
    setSheetExpanded(!directions.classList.contains("is-collapsed"));
    sheetToggle.addEventListener("click", () => setSheetExpanded(directions.classList.contains("is-collapsed")));
    const status = get("#map-status");
    const searchResults = get("#search-results");
    const walkingResults = get("#walking-results");
    const walkingButton = get("#find-walk");
    const preferenceButtons = [...root.querySelectorAll("[data-preference]")];
    const mapLoading = get("#map-loading");
    const instruction = get("#pin-instruction");
    const communityStatus = get("#community-status");
    const roadSignalStatus = get("#road-signal-status");
    const pinForm = get("#pin-form");
    communityStatus.textContent = communityError;
    for (const key of ["from", "to"]) {
      inputs[key] = get("#address-" + key);
      tools[key] = get(`[data-address="${key}"] button`);
      inputs[key].value = endpoints[key]?.label ?? "";
    }

    function stopSearch() {
      clearTimeout(searchTimer);
      searchRequest?.abort();
      searchRequest = null;
      if (searchKey) tools[searchKey].disabled = false;
      searchResults.replaceChildren();
      for (const input of Object.values(inputs)) input.setAttribute("aria-expanded", "false");
    }

    function clearRoute() {
      routeRequest?.abort();
      routeRequest = null;
      adviceRequest?.abort();
      adviceRequest = null;
      adviceVersion++;
      aiAdvice = null;
      aiRouteIndex = null;
      detourNotice = "";
      walkingButton.disabled = false;
      routes = [];
      routeReports = null;
      hazardComparison = null;
      hazardReportCount = 0;
      selected = 0;
      showRoutes();
    }

    function setPoint(key, point, moveMap = false) {
      if (key === "from") locateVersion++;
      endpoints[key] = point;
      inputs[key].value = point.label;
      clearRoute();
      paintPins();
      if (moveMap) focusPoints(point);
      status.textContent = "";
    }

    function focusPoints(point) {
      if (!map) {
        mapView = { centre: position(point), zoom: 17 };
        return;
      }
      if (endpoints.from && endpoints.to) {
        map.fitBounds([position(endpoints.from), position(endpoints.to)], { padding: [48, 48], maxZoom: 17 });
      } else {
        map.setView(position(point), 17);
      }
    }

    function togglePicker(key) {
      picker = key;
      if (key) stopSearch();
      instruction.hidden = !key;
      instruction.querySelector("span").textContent = key ? "Tap the map to choose " + (key === "from" ? "a starting point" : key === "to" ? "a destination" : "the " + labels[key].toLowerCase()) + "." : "";
      root.querySelectorAll("[data-pin]").forEach(button => button.setAttribute("aria-pressed", String(button.dataset.pin === key)));
      get(".map-stage").classList.toggle("is-picking", Boolean(key));
      if (key && window.matchMedia("(max-width: 760px)").matches) get(".map-stage").scrollIntoView({ block: "start" });
    }

    function pinIcon(type, letter) {
      return L.divIcon({
        className: "street-marker " + type,
        html: `<span aria-hidden="true"><b>${letter}</b></span>`, iconSize: [30, 34], iconAnchor: [15, 31], popupAnchor: [0, -29]
      });
    }

    function metersBetween(a, b) {
      const rad = value => value * Math.PI / 180;
      const dLat = rad(b.lat - a.lat);
      const dLon = rad(b.lon - a.lon);
      const lat1 = rad(a.lat);
      const lat2 = rad(b.lat);
      const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
      return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
    }

    function metersFromRoute(point, shape) {
      const northScale = 110574;
      const eastScale = 111320 * Math.cos(point.lat * Math.PI / 180);
      let closest = Infinity;
      for (let i = 1; i < shape.length; i++) {
        const [latA, lonA] = shape[i - 1];
        const [latB, lonB] = shape[i];
        const ax = (lonA - point.lon) * eastScale;
        const ay = (latA - point.lat) * northScale;
        const bx = (lonB - point.lon) * eastScale;
        const by = (latB - point.lat) * northScale;
        const dx = bx - ax;
        const dy = by - ay;
        const length = dx * dx + dy * dy;
        const t = length ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length)) : 0;
        closest = Math.min(closest, Math.hypot(ax + t * dx, ay + t * dy));
      }
      return closest;
    }

    function routeInsights(route) {
      const alongRoute = (point, threshold) => metersFromRoute(point, route.shape) <= threshold;
      const nearbyReports = (routeReports ?? community.reports ?? []).filter(report =>
        Number.isFinite(report.lat) && Number.isFinite(report.lon) && alongRoute(report, 50));
      return {
        hazards: nearbyReports.length,
        blockedRamps: nearbyReports.filter(report => report.type === "Blocked ramp").length,
        havens: (community.havens ?? []).filter(haven =>
          Number.isFinite(haven.lat) && Number.isFinite(haven.lon) && alongRoute(haven, 250)).length,
        score: Math.max(0, 100 - nearbyReports.length * 25)
      };
    }

    function rankRoutes() {
      routes = routes.map(route => ({ ...route, insights: communityLoaded && !communityError ? routeInsights(route) : null }));
      routes.sort((a, b) => {
        if (preference === "night" && a.insights && b.insights) {
          return a.insights.hazards - b.insights.hazards || b.insights.havens - a.insights.havens || a.minutes - b.minutes;
        }
        if (preference === "step-free" && a.insights && b.insights) {
          return a.insights.blockedRamps - b.insights.blockedRamps || a.minutes - b.minutes;
        }
        return a.minutes - b.minutes || a.metres - b.metres;
      });
    }

    function acceptCommunity(data, { refreshRoutes = true, refreshAdvice = true } = {}) {
      community = data;
      communityLoaded = true;
      communityError = "";
      if (routes.length && refreshRoutes) {
        rankRoutes();
        selected = 0;
        showRoutes();
        if (refreshAdvice) requestAiAdvice();
      }
    }

    function paintPins() {
      if (!map) return;
      pins.clearLayers();
      for (const [index, key] of ["from", "to"].entries()) {
        const point = endpoints[key];
        if (!point) continue;
        const marker = L.marker(position(point), { icon: pinIcon(key, index ? "B" : "A"), title: labels[key], draggable: true }).addTo(pins);
        marker.on("dragend", () => {
          const { lat, lng: lon } = marker.getLatLng().wrap();
          status.textContent = "";
          setPoint(key, { lat, lon, label: coordinates({ lat, lon }) });
        });
      }
      if (draft) L.marker(position(draft), { icon: pinIcon(draft.type, draft.type === "report" ? "!" : "+"), title: labels[draft.type] }).addTo(pins);
    }

    function showRoutes() {
      directions.classList.toggle("has-routes", routes.length > 0);
      const currentRoute = routes[selected];
      sheetSummary.textContent = currentRoute ? `Route ${selected + 1}: ${distance(currentRoute.metres)}, ${currentRoute.minutes} min` : "";
      if (!directions.classList.contains("is-collapsed")) setSheetExpanded(true);
      else setSheetExpanded(false);
      if (lines) {
        lines.clearLayers();
        routes.forEach((route, i) => {
          if (i === selected) return;
          L.polyline(route.shape, { color: "#a6b8ae", opacity: .9, weight: 5 }).addTo(lines).on("click", () => selectRoute(i));
        });
        if (hazardComparison) {
          L.polyline(hazardComparison, {
            color: "#a34c22", opacity: .95, weight: 5, dashArray: "9 8", interactive: false
          }).addTo(lines);
        }
        if (routes[selected]) {
          L.polyline(routes[selected].shape, { color: "white", weight: 10, interactive: false }).addTo(lines);
          L.polyline(routes[selected].shape, { color: "#368362", weight: 6, interactive: false }).addTo(lines);
        }
      }
      const advice = aiAdvice ? `<p class="ai-route-advice" role="status">${escapeHtml(aiAdvice)}</p>` : "";
      const routeHazardNotice = hazardComparison && hazardReportCount
        ? `The original route passed within 50 m of ${hazardReportCount} reported hazard${hazardReportCount === 1 ? "" : "s"}. ${currentRoute?.insights?.hazards === 0
          ? "This selected route has no reports within 50 m."
          : `This selected route has ${currentRoute?.insights?.hazards ?? "some"} reports within 50 m.`} The dashed line marks the original path.`
        : "";
      const detour = [detourNotice, routeHazardNotice].filter(Boolean)
        .map(message => `<p class="ai-route-advice" role="status">${escapeHtml(message)}</p>`).join("");
      const comparisonKey = hazardComparison ? `<p class="route-comparison-key"><span class="route-key-detour"></span>${currentRoute?.detour ? "Suggested detour" : "Selected route"} <span class="route-key-original"></span>Original path near reports <span class="route-key-pin">!</span>User-reported hazard</p>` : "";
      walkingResults.innerHTML = routes.length ? `<h2>Routes (${routes.length})</h2>${detour}${advice}${comparisonKey}
        <div class="walking-cards">${routes.map((route, i) => {
          const stats = route.insights;
          const metric = stats ? preference === "step-free" ? `${stats.blockedRamps} blocked-ramp reports nearby` :
            `${stats.hazards ? `${stats.hazards} reported hazard${stats.hazards === 1 ? "" : "s"} within 50 m` : "No reported hazards within 50 m"}; ${stats.havens} Safe Haven${stats.havens === 1 ? "" : "s"} nearby` :
            communityError ? "Community reports are unavailable" : "Checking nearby community reports…";
          const badge = preference === "step-free" ? "FEWEST RAMP REPORTS" : preference === "night" ? "FEWEST REPORTS" : "BALANCED";
          const badges = [
            route.detour ? "HAZARD DETOUR" : "",
            aiRouteIndex === i ? "AI SUGGESTED" : aiRouteIndex === null && i === 0 ? badge : ""
          ].filter(Boolean);
          return `<button type="button" class="walking-card" data-route="${i}" aria-pressed="${selected === i}">
            <span class="route-card-top"><strong>${stats ? stats.score : "—"}</strong><span>${distance(route.metres)}, ${route.minutes} min</span></span>
            <span>${metric}</span>${badges.map(label => `<b class="route-badge">${label}</b>`).join("")}
          </button>`;
        }).join("")}</div>
        <p class="muted">Route signals use recent community reports and listed havens only. They can be incomplete and are not a safety guarantee.${preference === "step-free" ? " Step-free access data is limited to community-reported blocked ramps." : ""}</p>
        <a class="button secondary" href="#walk">Set up a check-in</a>` : "";
    }

    preferenceButtons.forEach(button => button.addEventListener("click", () => {
      preference = button.dataset.preference;
      preferenceButtons.forEach(option => option.setAttribute("aria-pressed", String(option === button)));
      rankRoutes();
      selected = 0;
      aiAdvice = null;
      aiRouteIndex = null;
      showRoutes();
      requestAiAdvice();
    }));

    async function requestAiAdvice() {
      adviceRequest?.abort();
      const version = ++adviceVersion;
      aiAdvice = null;
      aiRouteIndex = null;
      if (!routes.length || !communityLoaded || communityError) {
        showRoutes();
        return;
      }
      if (routes.length < 2) {
        aiAdvice = "The map provider returned one route, so there is no alternate path for AI to compare.";
        showRoutes();
        return;
      }
      const controller = new AbortController();
      adviceRequest = controller;
      aiAdvice = "Comparing routes with AI…";
      showRoutes();
      try {
        const result = await api("/api/map/advice", {
          method: "POST",
          body: {
            preference,
            routes: routes.slice(0, 3).map(route => ({
              minutes: route.minutes,
              hazards: route.insights.hazards,
              blockedRamps: route.insights.blockedRamps,
              havens: route.insights.havens,
              hazardDetour: route.detour === true
            }))
          },
          signal: controller.signal
        });
        if (controller.signal.aborted || version !== adviceVersion) return;
        if (!result.available) {
          aiAdvice = result.reasonCode === "no-alternatives" ?
            "The map provider returned one route, so there is no alternate path for AI to compare." :
            "AI comparison is not configured on this deployment. Routes are ranked by recent community reports.";
        } else {
          const choice = routes[result.routeIndex];
          if (!choice) throw new Error("Invalid route choice");
          selected = result.routeIndex;
          aiRouteIndex = result.routeIndex;
          aiAdvice = `AI suggests Route ${result.routeIndex + 1}: ${result.reason} This is based on community reports, not a safety guarantee.`;
        }
        showRoutes();
      } catch {
        if (!controller.signal.aborted && version === adviceVersion) {
          aiAdvice = "AI comparison is unavailable right now. Routes are ranked by recent community reports.";
          showRoutes();
        }
      } finally {
        if (adviceRequest === controller) adviceRequest = null;
      }
    }

    function selectRoute(index, focus = false) {
      if (!routes[index]) return;
      adviceRequest?.abort();
      adviceRequest = null;
      adviceVersion++;
      aiAdvice = null;
      aiRouteIndex = null;
      selected = index;
      showRoutes();
      if (focus) get(`[data-route="${index}"]`)?.focus();
    }

    function fitRoute() {
      if (!map || !routes.length) return;
      const bounds = L.latLngBounds(routes.flatMap(route => route.shape));
      for (const point of Object.values(endpoints)) if (point) bounds.extend(position(point));
      map.fitBounds(bounds, { padding: [42, 42], maxZoom: 18 });
    }

    function showSearch(key, results) {
      searchResults.replaceChildren();
      if (!results.length) {
        status.textContent = "No matches. Add a city to your search or drop a pin.";
        return;
      }
      const list = document.createElement("ul");
      list.className = "search-list";
      list.setAttribute("aria-label", labels[key] + " search results");
      for (const point of results) {
        const item = document.createElement("li");
        const button = document.createElement("button");
        button.type = "button";
        const label = document.createElement("strong");
        label.textContent = point.label;
        button.append(label);
        if (point.detail) {
          const detail = document.createElement("span");
          detail.textContent = point.detail;
          button.append(detail);
        }
        button.addEventListener("click", () => {
          setPoint(key, point, true);
          stopSearch();
          (key === "from" && !endpoints.to ? inputs.to : walkingButton).focus();
        });
        item.append(button);
        list.append(item);
      }
      searchResults.append(list);
      get(`[data-address="${key}"]`).after(searchResults);
      inputs[key].setAttribute("aria-expanded", "true");
      list.addEventListener("keydown", event => {
        const buttons = [...list.querySelectorAll("button")];
        const index = buttons.indexOf(document.activeElement);
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          buttons[(index + (event.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length].focus();
        } else if (event.key === "Escape") {
          event.preventDefault();
          stopSearch();
          inputs[key].focus();
        }
      });
      status.textContent = `${results.length} ${results.length === 1 ? "match" : "matches"}. Choose a result.`;
    }

    for (const key of ["from", "to"]) {
      inputs[key].addEventListener("input", () => {
        if (key === "from") locateVersion++;
        stopSearch();
        if (endpoints[key]) {
          endpoints[key] = null;
          clearRoute();
          paintPins();
        }
        status.textContent = "";
        if (inputs[key].value.trim().length >= 2) {
          searchTimer = setTimeout(() => get(`[data-address="${key}"]`).requestSubmit(), 650);
        }
      });
      inputs[key].addEventListener("focus", () => {
        if (searchKey && searchKey !== key) stopSearch();
        searchKey = key;
      });
      inputs[key].addEventListener("keydown", event => {
        if (event.key === "Escape") { stopSearch(); status.textContent = ""; }
        if (event.key === "ArrowDown" && searchResults.querySelector("button")) {
          event.preventDefault();
          searchResults.querySelector("button").focus();
        }
      });
      get(`[data-address="${key}"]`).addEventListener("submit", async event => {
        event.preventDefault();
        togglePicker(null);
        stopSearch();
        const query = inputs[key].value.trim();
        const pair = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(query);
        if (pair) {
          const [, lat, lon] = pair.map(Number);
          if (Math.abs(lat) > 85.05112878 || Math.abs(lon) > 180) {
            status.textContent = "Those coordinates are outside the map.";
          } else {
            setPoint(key, { lat, lon, label: query }, true);
          }
          return;
        }
        if (query.length < 2) {
          status.textContent = "Enter an address or place name.";
          return;
        }
        // Preserve the public geocoder's existing request spacing across both inputs.
        const wait = 1200 - (Date.now() - lastSearchAt);
        if (wait > 0) {
          searchTimer = setTimeout(() => get(`[data-address="${key}"]`).requestSubmit(), wait);
          return;
        }
        lastSearchAt = Date.now();
        const view = map?.getCenter().wrap();
        const near = view ? { lat: view.lat, lon: view.lng } : { lat: centre[0], lon: centre[1] };
        const controller = new AbortController();
        searchRequest = controller;
        searchKey = key;
        tools[key].disabled = true;
        status.textContent = "Searching…";
        try {
          const { results } = await api("/api/map/search", { method: "POST", body: { query, near }, signal: controller.signal });
          if (!controller.signal.aborted) showSearch(key, results);
        } catch (error) {
          if (!controller.signal.aborted) status.textContent = error.message;
        } finally {
          if (searchRequest === controller) tools[key].disabled = false;
        }
      });
    }

    document.addEventListener("pointerdown", event => {
      if (!searchResults.contains(event.target) && !Object.values(inputs).includes(event.target) &&
          !event.target.closest?.("[data-address]")) stopSearch();
    }, { signal: page.signal });

    walkingButton.addEventListener("click", async () => {
      if (!endpoints.from || !endpoints.to) {
        status.textContent = "Select a starting point and destination from search results or drop pins.";
        inputs[endpoints.from ? "to" : "from"].focus();
        return;
      }
      stopSearch();
      clearRoute();
      const controller = new AbortController();
      routeRequest = controller;
      walkingButton.disabled = true;
      status.textContent = "Finding walking routes…";
      try {
        detourNotice = "";
        status.textContent = "Finding walking routes…";
        const requestRoutes = avoid => api("/api/map/walk", {
          method: "POST", body: { ...endpoints, avoid }, signal: controller.signal
        });
        let { routes: found } = await requestRoutes([]);
        if (controller.signal.aborted) return;
        const mainShape = found[0]?.shape ?? [];
        let avoid = [];
        routeReports = null;
        if (mainShape.length > 1) {
          const latitudes = mainShape.map(point => point[0]);
          const longitudes = mainShape.map(point => point[1]);
          const padLat = 0.004;
          const padLon = 0.005;
          const bounds = {
            south: Math.max(-85, Math.min(...latitudes) - padLat),
            west: Math.max(-180, Math.min(...longitudes) - padLon),
            north: Math.min(85, Math.max(...latitudes) + padLat),
            east: Math.min(180, Math.max(...longitudes) + padLon)
          };
          try {
            status.textContent = "Checking recent reports along the route…";
            const query = new URLSearchParams(Object.fromEntries(Object.entries(bounds).map(([key, value]) => [key, value.toFixed(5)])));
            const corridor = await api(`/api/community?${query}`, { signal: controller.signal });
            routeReports = corridor.reports ?? [];
            avoid = (corridor.reports ?? [])
              .filter(report => Number.isFinite(report.lat) && Number.isFinite(report.lon))
              .map(report => ({ point: { lat: report.lat, lon: report.lon }, distance: metersFromRoute(report, mainShape) }))
              .filter(report => report.distance <= 50)
              .sort((a, b) => a.distance - b.distance)
              .slice(0, 3).map(report => report.point);
            hazardReportCount = avoid.length;
            if (avoid.length) {
              status.textContent = "A reported hazard is within 50 m of this route. Looking for a mapped detour…";
              const rerouted = await requestRoutes(avoid);
              if (rerouted.routes.some(route => route.detour)) {
                found = rerouted.routes;
                hazardComparison = mainShape;
              }
            }
            if (corridor.reportsTruncated) {
              detourNotice = "Many recent reports are near this route. Some may not be included, so review the map pins.";
            }
          } catch (error) {
            if (controller.signal.aborted) return;
            detourNotice = "Could not check reports along the full route. Showing available walking routes.";
          }
        }
        routes = found;
        rankRoutes();
        selected = 0;
        if (avoid.length && !found.some(route => route.detour)) {
          detourNotice = "No mapped bypass was found around the reports on the original path. The routes shown may still pass near them; use your judgment.";
        }
        showRoutes();
        fitRoute();
        status.textContent = "";
        if (window.matchMedia("(max-width: 760px)").matches) setSheetExpanded(false);
        if (communityLoaded && !communityError) requestAiAdvice();
      } catch (error) {
        if (!controller.signal.aborted) status.textContent = error.message;
      } finally {
        if (routeRequest === controller) walkingButton.disabled = false;
      }
    });
    walkingResults.addEventListener("click", event => {
      const button = event.target.closest("[data-route]");
      if (button) selectRoute(Number(button.dataset.route), true);
    });

    get("#locate").addEventListener("click", () => {
      if (!navigator.geolocation) {
        status.textContent = "Location is unavailable. Search for your start or drop a pin.";
        return;
      }
      stopSearch();
      togglePicker(null);
      const version = ++locateVersion;
      status.textContent = "Finding your location…";
      navigator.geolocation.getCurrentPosition(({ coords }) => {
        if (page.signal.aborted || version !== locateVersion) return;
        setPoint("from", { lat: coords.latitude, lon: coords.longitude, label: "My location" }, true);
      }, () => {
        if (!page.signal.aborted && version === locateVersion) status.textContent = "Couldn’t get your location. Check permissions, search for your start or drop a pin.";
      }, { timeout: 8000 });
    });

    get("#nearest-haven").addEventListener("click", () => {
      const origin = endpoints.from ?? (map ? { lat: map.getCenter().lat, lon: map.getCenter().lng } : { lat: centre[0], lon: centre[1] });
      const nearest = (community.havens ?? []).filter(haven => Number.isFinite(haven.lat) && Number.isFinite(haven.lon))
        .sort((a, b) => metersBetween(origin, a) - metersBetween(origin, b))[0];
      if (!nearest) {
        status.textContent = communityLoaded ? "No Safe Havens are listed in this map area yet." : "Loading nearby Safe Havens… try again in a moment.";
        return;
      }
      const label = nearest.name || nearest.landmark || nearest.type || "Safe Haven";
      setPoint("to", { ...nearest, label }, true);
      status.textContent = `Destination set to ${label}.`;
    });
    get("#swap").addEventListener("click", () => {
      locateVersion++;
      stopSearch();
      [endpoints.from, endpoints.to] = [endpoints.to, endpoints.from];
      for (const key of ["from", "to"]) inputs[key].value = endpoints[key]?.label ?? "";
      clearRoute();
      paintPins();
      status.textContent = "";
    });

    root.querySelectorAll("[data-pin]").forEach(button => button.addEventListener("click", () => {
      togglePicker(picker === button.dataset.pin ? null : button.dataset.pin);
    }));
    get("#cancel-pin").addEventListener("click", () => togglePicker(null));

    function showDraft() {
      pinForm.replaceChildren();
      if (!draft) return;
      const form = document.createElement("form");
      form.className = "stack map-pin-form";
      const report = draft.type === "report";
      const categories = report ? ["Broken streetlight", "Blocked ramp", "Damaged pavement", "Harassment or unwanted attention", "Other hazard"] :
        ["Security desk", "Pharmacy", "Shop", "Other"];
      form.innerHTML = `<h3>${report ? "Report this location" : "Register this haven"}</h3>
        <p class="muted">${coordinates(draft)}. This pin will be public.</p>
        ${report ? "" : `<label>Place name<input name="name" maxlength="70" required></label>
        <label>Phone number (optional)<input name="phone" type="tel" maxlength="32" autocomplete="tel" inputmode="tel" placeholder="For example, +91 80 1234 5678"></label>
        <label>Opening hours (optional)<input name="hours" maxlength="120" placeholder="For example, Open 24/7"></label>`}
        ${report ? `<p class="muted">Use “Harassment or unwanted attention” for a women’s safety concern or behaviour that made you feel unsafe.</p>` : ""}
        <label>Category<select name="type">${categories.map(category => `<option>${category}</option>`).join("")}</select></label>
        <button class="button" type="submit">${report ? "Post hazard report" : "Register haven"}</button>
        <button type="button" class="quiet-button">Cancel</button>`;
      form.querySelector(".quiet-button").addEventListener("click", () => {
        draft = null;
        showDraft();
        paintPins();
      });
      const { lat, lon } = draft;
      form.addEventListener("submit", async event => {
        event.preventDefault();
        const submit = form.querySelector('[type="submit"]');
        submit.disabled = true;
        try {
          await api(report ? "/api/reports" : "/api/havens", { method: "POST",
            body: { ...Object.fromEntries(new FormData(form)), lat, lon }, signal: page.signal });
          if (page.signal.aborted) return;
          draft = null;
          showDraft();
          paintPins();
          acceptCommunity(await refreshCommunity(map?.getBounds()));
          if (page.signal.aborted) return;
          paintCommunity();
          communityStatus.textContent = report ? "Hazard added to the map." : "Haven added to the map.";
        } catch (error) {
          if (!page.signal.aborted) communityStatus.textContent = error.message;
        } finally {
          submit.disabled = false;
        }
      });
      pinForm.append(form);
      form.scrollIntoView({ block: "nearest" });
      form.querySelector("input, select").focus({ preventScroll: true });
    }

    function paintCommunity() {
      if (!map) return;
      reports.clearLayers();
      havens.clearLayers();
      for (const [items, layer, kind] of [[community.reports, reports, "report"], [community.havens, havens, "haven"]]) {
        for (const entry of items) {
          if (!Number.isFinite(entry.lat) || !Number.isFinite(entry.lon)) continue;
          const title = entry.name ?? entry.type;
          const popup = document.createElement("div");
          popup.className = "street-popup";
          const name = document.createElement("strong");
          name.textContent = title;
          const detail = document.createElement("p");
          detail.textContent = kind === "report" ?
            `Reported ${new Date(entry.createdAt).toLocaleDateString()}, ${entry.confirmations} confirmations` :
            `${entry.type}, community listed`;
          popup.append(name, detail);
          if (entry.own || kind === "haven" || (profile && !entry.confirmed && !entry.own)) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "plain-control";
            button.textContent = entry.own ? "Remove my listing" : kind === "haven" ? "Set as destination" : "Confirm report";
            button.addEventListener("click", async () => {
              if (entry.own) {
                if (!window.confirm("Remove this community listing?")) return;
                button.disabled = true;
                try {
                  await api(`/api/${kind === "report" ? "reports" : "havens"}/${entry.id}`, { method: "DELETE", signal: page.signal });
                  acceptCommunity(await refreshCommunity(map.getBounds()));
                  paintCommunity();
                  communityStatus.textContent = "Your listing was removed.";
                } catch (error) {
                  if (!page.signal.aborted) communityStatus.textContent = error.message;
                } finally { button.disabled = false; }
                return;
              }
              if (kind === "haven") {
                setPoint("to", { ...entry, label: title }, true);
                map.closePopup();
                return;
              }
              button.disabled = true;
              try {
                await api(`/api/reports/${entry.id}/confirm`, { method: "POST", signal: page.signal });
                acceptCommunity(await refreshCommunity(map.getBounds()));
                if (!page.signal.aborted) {
                  paintCommunity();
                  communityStatus.textContent = "Report confirmed.";
                }
              } catch (error) {
                if (!page.signal.aborted) communityStatus.textContent = error.message;
              } finally {
                button.disabled = false;
              }
            });
            popup.append(button);
          }
          L.marker(position(entry), { title, icon: pinIcon(kind, kind === "report" ? "!" : "+") }).bindPopup(popup).addTo(layer);
        }
      }
    }

    function loadVisibleCommunity() {
      clearTimeout(communityTimer);
      const version = ++communityVersion;
      const hadCommunity = communityLoaded;
      communityTimer = setTimeout(async () => {
        try {
          const latest = await refreshCommunity(map.getBounds());
          if (version !== communityVersion || page.signal.aborted) return;
          // Moving the map refreshes visible pins, but it must not rebuild route
          // cards or re-run AI for the same route. The first load still hydrates
          // route scores if the route request finished before community data.
          acceptCommunity(latest, { refreshRoutes: !hadCommunity, refreshAdvice: !hadCommunity });
          communityStatus.textContent = latest.reportsTruncated || latest.havensTruncated ?
            "Showing the first 300 pins. Zoom in to see more in this area." : "";
          paintCommunity();
        } catch (error) {
          if (!page.signal.aborted && version === communityVersion) {
            communityError = error.message;
            communityLoaded = hadCommunity;
            if (!hadCommunity && routes.length) { rankRoutes(); showRoutes(); }
            communityStatus.textContent = error.message;
          }
        }
      }, 180);
    }

    function paintRoadSignals(data) {
      roadSignals.clearLayers();
      for (const road of data.roads ?? []) {
        const reasons = [
          road.litNo && "This road is tagged as unlit (lit=no).",
          road.sidewalkNo && "This road is tagged as having no sidewalk (sidewalk=no)."
        ].filter(Boolean);
        const popup = document.createElement("div");
        popup.className = "street-popup";
        const heading = document.createElement("strong");
        heading.textContent = "Mapped road condition";
        const detail = document.createElement("p");
        detail.textContent = reasons.join(" ");
        const source = document.createElement("p");
        source.textContent = `OpenStreetMap: ${road.roadType}`;
        const sourceLink = document.createElement("a");
        sourceLink.href = `https://www.openstreetmap.org/way/${road.id}`;
        sourceLink.target = "_blank";
        sourceLink.rel = "noopener";
        sourceLink.textContent = "View this mapped road";
        popup.append(heading, detail, source, sourceLink);
        L.polyline(road.geometry, {
          color: road.litNo && road.sidewalkNo ? "#a64c30" : "#a36a20",
          weight: 6, opacity: 0.88, dashArray: "5 7", lineCap: "round", lineJoin: "round"
        }).bindPopup(popup).addTo(roadSignals);
      }
    }

    function loadRoadSignals() {
      clearTimeout(roadSignalTimer);
      const version = ++roadSignalVersion;
      if (!map || !get("#show-road-signals").checked) {
        roadSignalPending = null;
        roadSignalRequest?.abort();
        roadSignalStatus.textContent = "Layer hidden.";
        return;
      }
      if (map.getZoom() < 13) {
        roadSignalPending = null;
        roadSignalRequest?.abort();
        roadSignals.clearLayers();
        roadSignalStatus.textContent = "Zoom in to inspect mapped road conditions.";
        return;
      }
      const bounds = map.getBounds();
      const area = {
        south: bounds.getSouth(), west: bounds.getWest(),
        north: bounds.getNorth(), east: bounds.getEast()
      };
      roadSignalPending = { version, area };
      roadSignalStatus.textContent = "Checking mapped road conditions…";
      if (!roadSignalBusy) roadSignalTimer = setTimeout(fetchRoadSignals, 800);
    }

    async function fetchRoadSignals() {
      if (roadSignalBusy || !roadSignalPending || page.signal.aborted) return;
      const pending = roadSignalPending;
      roadSignalPending = null;
      roadSignalBusy = true;
      const controller = new AbortController();
      roadSignalRequest = controller;
      try {
        const data = await api("/api/map/road-signals", { method: "POST", body: pending.area, signal: controller.signal });
        if (pending.version !== roadSignalVersion || page.signal.aborted) return;
        paintRoadSignals(data);
        if (data.reason === "outside-pilot-area") {
          roadSignalStatus.textContent = "Mapped road concerns are available in the Bengaluru pilot area.";
        } else if (data.reason === "zoom-in") {
          roadSignalStatus.textContent = "Zoom in to inspect a smaller area.";
        } else if (data.roads.length) {
          roadSignalStatus.textContent = `${data.roads.length} mapped road section${data.roads.length === 1 ? "" : "s"} shown from OpenStreetMap`;
        } else {
          roadSignalStatus.textContent = "No explicit lighting or sidewalk concern tags found here. This does not mean the roads are safe.";
        }
      } catch (error) {
        if (!page.signal.aborted && pending.version === roadSignalVersion && error.name !== "AbortError") {
          roadSignalStatus.textContent = error.message;
        }
      } finally {
        if (roadSignalRequest === controller) roadSignalRequest = null;
        roadSignalBusy = false;
        if (roadSignalPending && !page.signal.aborted && get("#show-road-signals").checked) {
          roadSignalTimer = setTimeout(fetchRoadSignals, 800);
        }
      }
    }

    for (const [selector, layer] of [["#show-reports", () => reports], ["#show-havens", () => havens]]) {
      const checkbox = get(selector);
      checkbox.addEventListener("change", () => {
        if (!map) return;
        if (checkbox.checked) layer().addTo(map);
        else layer().remove();
      });
    }
    get("#show-road-signals").addEventListener("change", event => {
      if (event.currentTarget.checked) {
        roadSignals?.addTo(map);
        loadRoadSignals();
      } else {
        clearTimeout(roadSignalTimer);
        roadSignalVersion++;
        roadSignalPending = null;
        roadSignalRequest?.abort();
        roadSignals?.clearLayers();
        roadSignals?.remove();
        roadSignalStatus.textContent = "Layer hidden.";
      }
    });

    showRoutes();
    if (pendingPicker && profile) togglePicker(pendingPicker);
    pendingPicker = null;
    leaflet().then(library => {
      if (page.signal.aborted) return;
      L = library;
      map = L.map(get("#street-map"), { zoomControl: false, minZoom: 2, maxZoom: 19 }).setView(mapView?.centre ?? centre, mapView?.zoom ?? 14);
      L.control.zoom({ position: "topright" }).addTo(map);
      const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
        referrerPolicy: "strict-origin-when-cross-origin"
      });
      tiles.on("tileload", () => { mapLoading.hidden = true; });
      tiles.on("tileerror", () => {
        if (!mapLoading.hidden) mapLoading.textContent = "Map tiles are unavailable. You can still search for directions.";
      });
      tiles.addTo(map);
      lines = L.layerGroup().addTo(map);
      reports = L.layerGroup();
      havens = L.layerGroup();
      roadSignals = L.layerGroup();
      if (get("#show-reports").checked) reports.addTo(map);
      if (get("#show-havens").checked) havens.addTo(map);
      if (get("#show-road-signals").checked) roadSignals.addTo(map);
      pins = L.layerGroup().addTo(map);
      map.on("moveend", loadVisibleCommunity);
      map.on("moveend", loadRoadSignals);
      loadVisibleCommunity();
      loadRoadSignals();
      map.on("click", ({ latlng }) => {
        const mode = picker || (!endpoints.from ? "from" : !endpoints.to ? "to" : null);
        if (!mode) return;
        const { lat, lng: lon } = latlng.wrap();
        const point = { lat, lon };
        togglePicker(null);
        if (mode === "from" || mode === "to") {
          setPoint(mode, { ...point, label: coordinates(point) });
        } else {
          draft = { ...point, type: mode };
          paintPins();
          showDraft();
        }
      });
      paintPins();
      paintCommunity();
      showRoutes();
      if (routes.length) fitRoute();
    }).catch(error => {
      if (!page.signal.aborted) mapLoading.textContent = error.message;
    });
    const resize = new ResizeObserver(() => map?.invalidateSize({ pan: false }));
    resize.observe(get(".map-stage"));
    return () => {
      page.abort();
      clearTimeout(searchTimer);
      clearTimeout(roadSignalTimer);
      roadSignalPending = null;
      routeRequest?.abort();
      searchRequest?.abort();
      roadSignalRequest?.abort();
      resize.disconnect();
      if (map) {
        mapView = { centre: map.getCenter(), zoom: map.getZoom() };
        map.remove();
      }
    };
  }

  return { mount, setDestination, pickHaven: () => { pendingPicker = "haven"; }, minutes: () => routes[selected]?.minutes };
})();
