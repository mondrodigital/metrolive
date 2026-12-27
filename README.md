# Bestlane

Live 3D transit, traffic, and Express Lanes toll map starting in Washington DC / Northern Virginia / Maryland (target domain: [bestlane.live](https://bestlane.live)).

## Run

```bash
npm install
npm run dev
```

Open http://localhost:3000.

## Live WMATA data

Set `WMATA_API_KEY` in the server environment. The key stays on the server and is never sent to the browser. Without a key, or if WMATA is unavailable, the map runs a real-time simulation on official track geometry.

Get a key at https://developer.wmata.com/.

Set `TOMTOM_API_KEY` for drive times in live traffic. It also stays on the server. Without it, drive times are estimates. Branch previews need their own copy of each key.

## Data

- Track shapes, live trains, and station predictions from WMATA rail GTFS & API
- Express Lanes toll pricing, traffic incidents, and live highway cameras from VDOT
- Basemap from OpenFreeMap and OpenStreetMap

Not affiliated with WMATA or VDOT.
