"use strict";

const main = document.querySelector("#main");
const header = document.querySelector("#site-header");
const escapeHtml = window.SafeStrideHtml.escapeHtml;
const icon = window.SafeStrideUI.icon;
const distance = window.SafeStrideUI.formatDistance;
const pages = { home: "Community safe walking routes", map: "Plan a walk", havens: "Safe Havens", about: "How SafeStride works", auth: "Sign in", walk: "Walk check-in" };
let profile = null;
let community = { reports: [], havens: [] };
let communityError = "";
let leavePage;
let navigation = 0;

async function api(path, { method = "GET", body, headers, signal } = {}) {
  let response;
  try {
    response = await fetch(path, {
      method, signal, credentials: "same-origin",
      headers: body === undefined ? headers : { ...headers, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error("Couldn’t reach the SafeStride server. Check your connection and try again.");
  }
  const content = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(content.error ?? "Couldn’t reach the SafeStride server."), { status: response.status });
  return content;
}

async function refreshCommunity(bounds) {
  const query = bounds ? new URLSearchParams({
    south: bounds.getSouth().toFixed(5), west: bounds.getWest().toFixed(5),
    north: bounds.getNorth().toFixed(5), east: bounds.getEast().toFixed(5)
  }) : null;
  const data = await api("/api/community" + (query ? `?${query}` : ""));
  community = data;
  communityError = "";
  return data;
}

function footer() {
  return '<footer class="footer">SafeStride · Made for everyday walks <span aria-hidden="true">·</span> <a class="text-link" href="#about">About the prototype</a></footer>';
}

function nav(page, profile) {
  const current = id => id === page ? ' aria-current="page"' : "";
  header.innerHTML = `<div class="site-bar">
    <a href="#home" class="brand"><span class="mark">${icon("route")}</span>SafeStride</a>
    <nav aria-label="Main navigation">${page === "home" ? "" : `
      <a href="#map"${current("map")}>${icon("map")} Plan a walk</a>
      <a href="#havens"${current("havens")}>${icon("haven")} Safe Havens</a>
      <a href="#walk"${current("walk")}>Check-in</a>`}</nav>
    ${profile ? '<div class="account"><a class="text-link" href="#auth">Account</a> &nbsp; <button class="button" id="sign-out">Sign out</button></div>' : `<a class="button account" href="#auth">${icon("people")} Sign in</a>`}
  </div>`;
  header.querySelector("#sign-out")?.addEventListener("click", async event => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await api("/api/logout", { method: "POST" });
      setSignedOut();
    } catch (error) {
      if (error.status === 401) setSignedOut();
      else button.textContent = "Retry sign out";
    } finally {
      button.disabled = false;
    }
  });
  function setSignedOut() {
    setProfile(null);
    render();
  }
}

function setProfile(account) {
  profile = account;
  community = { reports: [], havens: [] };
}

function home() {
  main.innerHTML = `
    <section class="home-hero">
      <div class="hero-grid">
        <div>
          <p class="eyebrow">${icon("sun")} A little more confidence, every day</p>
          <h1>Plan a walk <span>with more context.</span></h1>
          <p class="lead">Choose a walking route with lighting, access and your neighbourhood in mind.</p>
          <div class="hero-actions"><a class="button" href="#map">Plan a walk <span aria-hidden="true">→</span></a><a class="text-link" href="#walk">Check in with a contact</a></div>
        </div>
        <div class="walk-card">
          <div class="card-header"><div><small>Example walk</small><strong>Choose a route with context</strong></div><span class="mark">${icon("route")}</span></div>
          <div class="sample-route" aria-label="Sample walking route with a reported hazard and a nearby haven">
            <svg class="route-art" viewBox="0 0 660 150" role="img" aria-labelledby="sample-route-title">
              <title id="sample-route-title">A walking route with a nearby report and haven</title>
              <path class="sample-street" d="M24 122 118 87 202 97 296 45 397 73 487 37 634 62"/>
              <path class="sample-street" d="m74 149 72-93 112 27 87-65M241 150l83-83 91 12 89-62M407 150l79-80 102 4"/>
              <path class="sample-route-line" d="M24 122 118 87 202 97 296 45 397 73 487 37 634 62"/>
              <circle class="sample-start" cx="24" cy="122" r="9"/><circle class="sample-hazard" cx="397" cy="73" r="8"/><circle class="sample-haven" cx="634" cy="62" r="9"/>
              <text x="24" y="108">A</text><text x="634" y="46">B</text>
            </svg>
            <div class="sample-route-summary"><span>Example route</span><strong>Mapped walking path</strong><p>Compare route time, reports and nearby havens.</p></div>
          </div>
        </div>
      </div>
    </section>
    <div class="benefits"><span>${icon("people")} Real community reports</span><span>${icon("accessibility")} Step-free choices</span><span>${icon("moon")} Night safety</span></div>
    <section class="home-details">
      <p class="eyebrow">A safer walk starts here</p>
      <h2>Look out for one another.</h2>
      <p>Small neighbourhood updates can make a big difference to the way home feels.</p>
      <section>
        <a class="feature-card" href="#havens"><h3>A helping hand, nearby</h3><p>Find trusted local places to turn to whenever you need a moment of support.</p><strong>Explore Safe Havens →</strong></a>
        <a class="feature-card" href="#map"><h3>Make the next walk better</h3><p>Share a broken light, blocked ramp or other change with your neighbours.</p><strong>Report a street issue →</strong></a>
        <a class="feature-card" href="#about"><h3>Know what shapes a route</h3><p>Get to know the choices behind route scores and walking preferences.</p><strong>How SafeStride works →</strong></a>
      </section>
    </section>${footer()}`;

}

function about() {
  main.innerHTML = `<div class="content about">
    <h1>How SafeStride works</h1>
    <p class="muted">SafeStride is a college prototype for exploring how walking preferences and neighbourhood reports can shape a route.</p>
    <section><h2>Plan a walk</h2><p>Search for an address or pick two points on the map. Compare mapped walking directions by time and distance, and look for community reports along the way.</p></section>
    <section><h2>Neighbourhood support</h2><p>Sign in to register a haven or report an issue. People using the same SafeStride server can see these records. Community-listed havens are unverified.</p></section>
    <section><h2>Trusted-contact check-in</h2><p>A private link shows your display name, expected arrival time and check-in status. Share it with someone you trust and tap I’m home on arrival.</p></section>
    <section><h2>Map data</h2><p>Walking routes use OpenStreetMap data. Lighting and accessibility are unverified. Search terms and route points are sent to the map service providers when you request a search or route.</p></section>
    <a class="button" href="#map">Plan a walk →</a>
  </div>${footer()}`;
}

function auth(account) {
  if (account) {
    main.innerHTML = `<section class="auth"><h1>Your account</h1><p>Signed in as ${escapeHtml(account.displayName)}.</p>
      <h2 style="margin-top:24px">Password recovery</h2><p>Save a recovery code now so you can reset a forgotten password. Generating a code replaces your previous code.</p>
      <form class="stack" id="recovery-setup"><label>Current password<input name="password" type="password" autocomplete="current-password" maxlength="128" required></label>
      <button class="button">Generate recovery code</button><p role="status"></p></form>
      <div id="saved-code" hidden><p>Save this code in your password manager. It is shown only here and can be used once.</p><input aria-label="Recovery code" readonly spellcheck="false"><p>After resetting your password, sign in and generate a new code.</p></div>
      <div class="stack"><a class="button" href="#walk">Walk check-in</a>
        <button class="button secondary" id="delete-account" type="button">Delete account and my data</button>
        <p class="status" id="account-delete-status" role="status"></p></div></section>`;
    const form = main.querySelector("#recovery-setup");
    main.querySelector("#delete-account").addEventListener("click", async event => {
      if (!window.confirm("Permanently delete your account, walks, reports, havens, and recovery code?")) return;
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await api("/api/account", { method: "DELETE" });
        profile = null;
        location.hash = "home";
        await render();
      } catch (error) {
        main.querySelector("#account-delete-status").textContent = error.message;
        button.disabled = false;
      }
    });
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const button = form.querySelector("button");
      button.disabled = true;
      form.querySelector('[role="status"]').textContent = "";
      main.querySelector("#saved-code").hidden = true;
      try {
        const { code } = await api("/api/recovery-code", { method: "POST", body: { password: form.elements.password.value } });
        if (!form.isConnected) return;
        form.reset();
        const panel = main.querySelector("#saved-code");
        panel.hidden = false;
        panel.querySelector("input").value = code;
        panel.querySelector("input").focus();
        panel.querySelector("input").select();
      } catch (error) { form.querySelector('[role="status"]').textContent = error.message; }
      finally { button.disabled = false; }
    });
    return;
  }
  let register = false;
  function show() {
    main.innerHTML = `<section class="auth"><h1>${register ? "Create account" : "Welcome back"}</h1>
      <p class="muted">Use your SafeStride account to share check-ins and contribute to the map.</p>
      <form class="stack">
        ${register ? '<label>Display name<input name="displayName" autocomplete="nickname" maxlength="40" required></label>' : ""}
        <label>Username<input name="username" autocomplete="username" pattern="[A-Za-z0-9_.\\-]{3,32}" minlength="3" maxlength="32" required></label>
        <label>Password<input name="password" type="password" autocomplete="${register ? "new-password" : "current-password"}" minlength="10" maxlength="128" required></label>
        ${register ? '<p class="muted status">Use at least 10 characters for your password.</p>' : ""}
        <button class="button" type="submit">${register ? "Create account" : "Sign in"}</button>
        <button class="quiet-button" type="button" id="auth-toggle">${register ? "Already have an account? Sign in" : "New here? Create an account"}</button>
        ${register ? "" : '<button class="quiet-button" type="button" id="forgot-password">Forgot password?</button>'}
        <p class="status" role="status"></p>
      </form></section>`;
    const form = main.querySelector("form");
    form.querySelector("#forgot-password")?.addEventListener("click", forgotPassword);
    form.querySelector("#auth-toggle").addEventListener("click", () => {
      register = !register;
      show();
      main.querySelector("input").focus();
    });
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const submit = form.querySelector('[type="submit"]');
      const toggle = form.querySelector("#auth-toggle");
      submit.disabled = toggle.disabled = true;
      try {
        const { account: signedIn } = await api(register ? "/api/register" : "/api/login", {
          method: "POST", body: Object.fromEntries(new FormData(form))
        });
        setProfile(signedIn);
        if (register && form.isConnected) { nav("auth", signedIn); auth(signedIn); return; }
        if (form.isConnected) {
          const next = history.state?.returnTo;
          location.hash = ["map", "havens", "walk"].includes(next) ? next : "map";
        } else {
          render();
        }
      } catch (error) {
        form.querySelector('[role="status"]').textContent = error.message;
      } finally {
        submit.disabled = toggle.disabled = false;
      }
    });
  }
  show();
}

function forgotPassword() {
  main.innerHTML = `<section class="auth"><h1>Reset your password</h1>
    <p>Enter your username and the recovery code you saved from Account settings.</p>
    <form class="stack"><label>Username<input name="username" autocomplete="username" maxlength="32" required></label>
      <label>Recovery code<input name="code" autocomplete="off" spellcheck="false" maxlength="64" required></label>
      <label>New password<input name="password" type="password" autocomplete="new-password" minlength="10" maxlength="128" required></label>
      <label>Confirm new password<input name="confirm" type="password" autocomplete="new-password" minlength="10" maxlength="128" required></label>
      <button class="button">Reset password</button><p role="status"></p></form>
    <p class="muted" style="margin-top:18px">No saved code? If you still know your password, sign in and generate one in Account. Without a saved code, this app cannot recover access.</p>
    <button class="quiet-button" id="back-to-login">Back to sign in</button></section>`;
  main.querySelector("#back-to-login").addEventListener("click", () => auth(null));
  const form = main.querySelector("form");
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const status = form.querySelector('[role="status"]');
    if (form.elements.password.value !== form.elements.confirm.value) { status.textContent = "Passwords do not match."; return; }
    const button = form.querySelector("button");
    button.disabled = true;
    try {
      await api("/api/password/reset", { method: "POST", body: { username: form.elements.username.value, code: form.elements.code.value, password: form.elements.password.value } });
      if (!form.isConnected) return;
      setProfile(null);
      form.reset();
      status.textContent = "Password reset. Sign in with your new password, then save a new recovery code.";
    } catch (error) { status.textContent = error.message; }
    finally { button.disabled = false; }
  });
}

function havens(profile) {
  let active = true;
  let locationAttempt = 0;
  let locationTimer;
  const entries = community.havens;
  let filter = "all";
  let nearMe = false;
  let origin = null;
  let listStatus = "";
  const haversine = (a, b) => {
    const rad = value => value * Math.PI / 180;
    const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  };
  const iconFor = type => icon(type === "Pharmacy" ? "medical" : type === "Security desk" ? "shield" : type === "Shop" ? "shop" : "haven");
  function visibleEntries() {
    let results = entries.filter(haven => {
      if (filter === "24/7") return /24\s*\/\s*7|24\s*hours|open\s*24/i.test(haven.hours ?? "");
      return filter === "all" || haven.type === filter;
    });
    if (nearMe && origin) results = [...results].sort((a, b) => {
      const aHasLocation = Number.isFinite(a.lat) && Number.isFinite(a.lon);
      const bHasLocation = Number.isFinite(b.lat) && Number.isFinite(b.lon);
      if (aHasLocation !== bHasLocation) return aHasLocation ? -1 : 1;
      return aHasLocation ? haversine(origin, a) - haversine(origin, b) : 0;
    });
    return results;
  }
  function draw() {
    const shown = visibleEntries();
    main.innerHTML = `<div class="content split haven-page">
      <section class="haven-listing">
        <h1>Safe Havens</h1><p class="muted">Find pharmacies, shops and staffed desks nearby. Check current hours before relying on a listing.</p>
        <div class="haven-toolbar">
          <div class="filter-chips" role="group" aria-label="Filter Safe Havens">
            ${[["all", "All"], ["24/7", "24/7"], ["Pharmacy", "Pharmacy"], ["Security desk", "Security desk"]].map(([value, label]) => `<button type="button" class="filter-chip" data-haven-filter="${value}" aria-pressed="${filter === value}">${label}</button>`).join("")}
          </div>
          <button type="button" id="sort-nearest" class="plain-control haven-sort" aria-pressed="${nearMe}" aria-busy="false">${icon("pin")}${nearMe ? "Nearest first" : "Sort by distance"}</button>
        </div>
        <p class="haven-status" role="status">${escapeHtml(listStatus || (nearMe ? "Sorted by distance from your location." : ""))}</p>
        <div class="list haven-cards">${shown.length ? shown.map(haven => {
          const phone = String(haven.phone ?? "");
          const dial = phone.replace(/[^+\d]/g, "");
          const listing = haven.source === "research-2026-11" ? "Online listing" : "Community listed";
          const range = nearMe && origin && Number.isFinite(haven.lat) && Number.isFinite(haven.lon) ? `<span class="haven-distance">${distance(haversine(origin, haven))} away</span>` : "";
          return `<article class="entry haven-card">
            <span class="haven-icon">${iconFor(haven.type)}</span>
            <div class="haven-card-content"><div class="haven-card-heading"><h2>${escapeHtml(haven.name)}</h2><span class="source-badge ${listing === "Online listing" ? "online" : "community"}">${listing}</span></div>
              <p class="haven-type">${escapeHtml(haven.type)}${haven.landmark ? ` · Near ${escapeHtml(haven.landmark)}` : ""} ${range}</p>
              ${haven.description ? `<p>${escapeHtml(haven.description)}</p>` : ""}${haven.address ? `<p>${escapeHtml(haven.address)}</p>` : ""}${haven.hours ? `<p class="haven-hours">Hours: ${escapeHtml(haven.hours)}</p>` : ""}
              <div class="haven-actions">${dial ? `<a class="button secondary call-button" href="tel:${escapeHtml(dial)}">${icon("phone")}Call</a>` : ""}<button class="button" type="button" data-haven="${haven.id}">Walk here</button></div>
            </div>
          </article>`;
        }).join("") : `<p class="haven-empty">${communityError ? escapeHtml(communityError) : entries.length ? "No Safe Havens match this filter." : "No Safe Havens are listed here yet."}</p>`}</div>
      </section>
      <aside class="haven-aside">
        ${profile ? `<section class="haven-aside-card"><h2>Register a haven</h2><p class="muted">Help neighbours find a pharmacy, shop or staffed desk. Check details before relying on a listing.</p><button class="button" id="pin-haven">${icon("haven")}Pin a Safe Haven</button></section>` :
          `<section class="haven-aside-card haven-explainer"><span class="haven-aside-icon">${icon("shield")}</span><h2>How Safe Havens work</h2><p class="muted">These are nearby places that may offer support. Listings come from online sources or the community; hours and services can change, so call ahead when possible.</p><a class="button secondary" href="#auth" data-return="havens">Sign in to add a place</a></section>`}
      </aside>
    </div>`;
  }
  draw();
  main.onclick = event => {
    const chip = event.target.closest("[data-haven-filter]");
    if (chip) {
      locationAttempt++;
      clearTimeout(locationTimer);
      filter = chip.dataset.havenFilter;
      listStatus = "";
      draw();
      return;
    }
    const sort = event.target.closest("#sort-nearest");
    if (sort) {
      if (nearMe) {
        locationAttempt++;
        clearTimeout(locationTimer);
        nearMe = false;
        origin = null;
        listStatus = "";
        draw();
        return;
      }
      if (!navigator.geolocation) { listStatus = "Location is unavailable in this browser."; draw(); return; }
      const attempt = ++locationAttempt;
      sort.disabled = true;
      sort.setAttribute("aria-busy", "true");
      sort.textContent = "Finding your location…";
      // Some browsers wait indefinitely for the user to answer the location
      // permission prompt, so give the UI its own deadline as a fallback.
      locationTimer = setTimeout(() => {
        if (!active || attempt !== locationAttempt) return;
        locationAttempt++;
        listStatus = "Location is still waiting for browser permission. Allow access in the address bar, then try again.";
        draw();
      }, 12_000);
      try {
        navigator.geolocation.getCurrentPosition(({ coords }) => {
          if (!active || attempt !== locationAttempt) return;
          clearTimeout(locationTimer);
          origin = { lat: coords.latitude, lon: coords.longitude };
          if (!Number.isFinite(origin.lat) || !Number.isFinite(origin.lon)) {
            origin = null;
            listStatus = "Your browser returned an invalid location. Try again.";
            draw();
            return;
          }
          nearMe = true;
          listStatus = "Sorted by distance from your location.";
          draw();
        }, () => {
          if (!active || attempt !== locationAttempt) return;
          clearTimeout(locationTimer);
          listStatus = "Couldn’t get your location. Allow location access, then try again.";
          draw();
        }, { enableHighAccuracy: false, maximumAge: 60_000, timeout: 10_000 });
      } catch {
        clearTimeout(locationTimer);
        if (active && attempt === locationAttempt) {
          locationAttempt++;
          listStatus = "Couldn’t start location lookup. Check browser permissions, then try again.";
          draw();
        }
      }
      return;
    }
    if (event.target.closest("#pin-haven")) { streetMap.pickHaven(); location.hash = "map"; return; }
    const walk = event.target.closest("[data-haven]");
    if (walk) {
      const haven = visibleEntries().find(entry => entry.id === Number(walk.dataset.haven));
      if (haven) { streetMap.setDestination(haven); location.hash = "map"; }
    }
  };
  return () => {
    active = false;
    locationAttempt++;
    clearTimeout(locationTimer);
    main.onclick = null;
  };
}

async function render(moveFocus = false) {
  const currentNavigation = ++navigation;
  leavePage?.();
  leavePage = null;
  main.onclick = null;
  const hash = location.hash.slice(1);
  const contact = hash.startsWith("check-in/");
  const page = contact ? "walk" : Object.hasOwn(pages, hash) ? hash : "home";
  window.dispatchEvent(new Event("safesteps:navigate"));
  document.title = page === "home" ? "SafeStride — " + pages.home : pages[page] + " — SafeStride";
  if (contact) {
    header.innerHTML = "";
    leavePage = checkIn.contact(main, hash.slice("check-in/".length), { api });
  } else {
    nav(page, profile);
    if (page === "map") {
      community = { reports: [], havens: [] };
      communityError = "";
    } else if (page === "havens") {
      main.innerHTML = '<p class="content" role="status">Loading community updates…</p>';
      try {
        const data = await api("/api/community");
        if (currentNavigation !== navigation) return;
        community = data;
        communityError = "";
      } catch {
        if (currentNavigation !== navigation) return;
        communityError = "Community updates are unavailable. Reload to try again.";
      }
    }
    if (page === "walk") {
      leavePage = checkIn.owner(main, profile, { api, suggestedMinutes: streetMap.minutes(), escapeHtml });
    } else if (page === "map") {
      leavePage = streetMap.mount(main, { api, profile, community, communityError, refreshCommunity });
    } else {
      leavePage = ({ home, about, havens, auth })[page](profile);
    }
  }
  if (moveFocus) {
    window.scrollTo(0, 0);
    main.focus({ preventScroll: true });
  }
}

document.addEventListener("click", event => {
  const returnTo = event.target.closest("[data-return]")?.dataset.return;
  if (returnTo) {
    event.preventDefault();
    history.pushState({ returnTo }, "", "#auth");
    render(true);
  }
  if (event.target.closest(".skip")) {
    event.preventDefault();
    main.focus();
  }
});
window.addEventListener("hashchange", () => render(true));
if (location.hash.startsWith("#check-in/")) {
  render();
} else {
  api("/api/session").then(session => setProfile(session.account ?? null)).catch(() => {}).finally(() => render());
}
