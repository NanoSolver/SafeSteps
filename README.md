# SafeStride

SafeStride is a college prototype for planning local walks and checking in with a trusted contact. The frontend uses HTML, CSS and JavaScript. Node.js serves the site and JSON API, and SQLite stores accounts, check-ins, reports and havens.

![SafeStride feature overview: walking routes, community pins, and a trusted-contact check-in](docs/safestride-overview.svg)



https://github.com/user-attachments/assets/6a6c1825-4e86-45e6-8569-726bbbfcda66



## Project layout

```text
client/    Browser app, styles, and map UI
server/    Storage, routing, map services, and API helpers
api/       Vercel serverless entry point
tests/     Server and frontend utility tests
docs/      Project overview artwork and documentation
```

## Run it

Use Node.js 24 LTS. From this folder, run:

```powershell
node server.js
```

Open [SafeStride on localhost](http://127.0.0.1:8765/). No package installation is required. The database is created in `.safestride/` and persists across restarts.

## Demo the check-in

1. Create an account. In **Plan a walk**, search for **Cubbon Park Bengaluru** and **MG Road Metro**, or drop two pins. Choose **Find walking routes** and then **Set up a check-in**. You can also go directly to **Check-in**.
2. Choose an ETA and start the check-in. Copy the private link and open it in a second browser window or an incognito tab. The contact does not need an account.
3. With a one-minute ETA, leave the contact view open and let it reach **Check-in overdue**. Then tap **I’m home** in the walker’s window. The contact view updates within one polling interval (about four seconds while active).
4. To share a live location, enable **Share my live location** on the walker’s check-in page and allow location access in the browser. The contact can open the latest position in OpenStreetMap while the check-in link is active. Sharing updates while the walker’s page stays open; turn it off, mark arrival, or end the walk to stop sharing and clear the saved position. Revoke the link to end all access. Links expire 24 hours after the ETA. The link shares the walker’s display name, ETA and status, and coordinates only during explicit live sharing.

For a class demo on two devices, run the server on a trusted local network with `$env:SAFESTRIDE_HOST = '0.0.0.0'` before starting it. Open the site on both devices using the host computer’s LAN IP and port 8765. Create and copy the link from that LAN URL so the second device can reach it. Use demo credentials over local HTTP. For an internet-accessible deployment, use HTTPS end to end from the browser to the public origin and set `SAFESTRIDE_SECURE_COOKIE=1` behind the TLS proxy.

## Password recovery

After creating an account, save a recovery code from **Account → Password recovery**.
Existing users can sign in and open **Account** to generate one. Confirming the current
password is required; generating a new code replaces the old one. Store the code in
a password manager. The database stores only its hash.

Use **Forgot password?** on the sign-in screen with your username, saved code and a new
password. A successful reset consumes the code and signs out every existing session.
Sign in again and generate a replacement code. This flow does not send email; accounts
without a previously saved code cannot recover a forgotten password through this flow.
Authentication and map request limits use the connected SQLite/Turso database when
available, so instances share counters. Without database storage they fall back to
per-instance memory.

## Community data

Signed-in users can pin hazards and havens anywhere and confirm someone else’s report once. Results are available on the same server across browsers. Reports older than 30 days stop appearing in community results. Community reads are capped at 300 records per kind and the map requests records within the visible bounds. Each account can add up to 10 reports and 25 havens per hour. Existing SQLite records pinned to landmarks still appear at their original coordinates. Community listings, route lighting and step-free access are unverified; verify haven details before relying on them.

## Street map

The map needs internet access. Leaflet displays attributed OpenStreetMap tiles. Search requests go to the Photon demo geocoder, and route coordinates go to the FOSSGIS pedestrian router. These public services are for light demo use and do not guarantee availability. Place suggestions appear after two characters and a short typing pause, with requests spaced at least 1.2 seconds apart in the browser. Search text is sent to the provider as you type. Arrow Down moves into suggestions, arrow keys move between them, Enter selects, and Escape dismisses. The server also limits each upstream service to about one request per second, allows at most two requests to wait, and times out upstream calls after 6.5 seconds. The upstream queue remains in memory per server instance; request limits share the connected database when available. Set `SAFESTRIDE_GEOCODER` or `SAFESTRIDE_ROUTER` to replace those endpoints with Photon- and OSRM-compatible services.

The optional **Potential road concerns** layer queries OpenStreetMap's Overpass service for Bengaluru road segments explicitly tagged `lit=no` or `sidewalk=no`. It shows those mapped conditions; it does not predict crime or classify a neighborhood as unsafe. Missing tags mean unknown. While the layer is enabled, the current map bounds are sent to Overpass. Results are cached for two minutes per server instance, and the public Overpass service may be unavailable or rate-limited. [OpenStreetMap documents lighting, sidewalk, and street-lamp tags](https://wiki.openstreetmap.org/wiki/Map_features).

When recent hazard reports are near the fastest route, SafeStride asks the street router for up to two additional paths using mapped waypoints around as many as three reports. A candidate is shown as a detour only if its route geometry stays at least 75 metres from those report points. Detours can fail if the street graph has no bypass, its roads are not mapped, or the public router is unavailable. Nearby hazard coordinates are sent to the routing provider for this calculation. The original path remains available for comparison, and reports can be incomplete or inaccurate.

SafeStride compares route candidates using visible recent hazard reports and nearby community havens. If `OPENROUTER_API_KEY` is configured, the server also asks OpenRouter's `openrouter/free` model to choose among the calculated candidates and give a short explanation. Only route preference, estimated minutes, and counts of hazards, blocked ramps, and havens are sent to OpenRouter; coordinates, account details, and report text are not. AI suggestions use community data and are not a safety guarantee. Neither AI nor the router invents streets when the map has no viable bypass.

## Deploy on Vercel

1. In Turso, create a database and generate a write-capable database token. The app creates its tables on first use.
2. In the Vercel project, add `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` under **Settings → Environment Variables** for the environment being deployed. Keep the token in Vercel.
3. Add `OPENROUTER_API_KEY` in Vercel **Settings → Environment Variables** to enable AI route comparison. Keep it server-side; do not add it to frontend code. The default model is `openrouter/free`; `OPENROUTER_MODEL` can optionally select a different model.
4. Deploy from the repository root. `vercel.json` configures the build output and rewrites `/api/*` to a Node.js function. `package.json` pins Node.js 24.
5. Verify the hosted home page, then create a demo account and open a check-in link in a separate browser session.

The Vercel database starts empty. Local SQLite data remains in `.safestride/`. Deployments missing the database settings can serve the site and map routes. Storage endpoints return HTTP 503 until the database is connected.

The contact page provides status updates while it is open. This project does not send SMS or push notifications; a trusted contact must keep the link open to receive automatic status refreshes.

## Tests

```powershell
npm test
```
