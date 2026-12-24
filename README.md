# Metro Live

Live 3D map of Washington DC and Northern Virginia Metrorail.

## Run

```bash
npm install
npm run dev
```

Open http://localhost:3000.

## Live WMATA data

Set `WMATA_API_KEY` in the server environment. The key stays on the server and is never sent to the browser. Without a key, or if WMATA is unavailable, the map runs a real-time simulation on official track geometry.

Get a key at https://developer.wmata.com/.

## Data

- Track shapes and stations from WMATA rail GTFS and public station coordinates
- Basemap from OpenFreeMap and OpenStreetMap

Not affiliated with WMATA.
