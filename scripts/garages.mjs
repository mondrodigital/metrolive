// Saves the DC area's garages and paid lots into the app before each build, so finding
// parking never depends on a busy public server. A failed download keeps the last list.
import { readFile, writeFile } from "node:fs/promises";

const FILE = new URL("../src/data/garages.json", import.meta.url);
const SERVERS = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter"];
// Gainesville to Bowie, Woodbridge to Gaithersburg
const BOX = "(38.6,-77.65,39.15,-76.75)";
const QUERY = `[out:json][timeout:50];(
nwr${BOX}[amenity=parking][parking~"^(multi-storey|underground)$"];
nwr${BOX}[amenity=parking][fee=yes];
nwr${BOX}[amenity=parking][name][access!~"^(private|no|permit)$"];
node${BOX}[amenity=parking_entrance];
);out center tags;`;
const KEEP = ["name", "operator", "access", "parking", "fee", "capacity", "addr:street", "addr:housenumber"];

if (process.env.SKIP_GARAGES) process.exit(0);

for (const url of [...SERVERS, ...SERVERS]) {
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "Bestlane/1.0 (build)" },
      body: "data=" + encodeURIComponent(QUERY),
      signal: AbortSignal.timeout(55_000),
    });
    if (!r.ok) throw new Error(`status ${r.status}`);
    const { elements = [] } = await r.json();
    const list = elements.map((e) => ({
      type: e.type,
      id: e.id,
      lat: Number((e.lat ?? e.center?.lat).toFixed(5)),
      lon: Number((e.lon ?? e.center?.lon).toFixed(5)),
      tags: Object.fromEntries(KEEP.filter((k) => e.tags?.[k]).map((k) => [k, e.tags[k]])),
    }));
    // A partial answer would hide most garages
    if (list.length < 300) throw new Error(`only ${list.length} places`);
    await writeFile(FILE, JSON.stringify(list));
    console.log(`Garages: saved ${list.length} places`);
    process.exit(0);
  } catch (e) {
    console.warn(`Garages: ${new URL(url).host} ${e.message}`);
  }
}
const kept = JSON.parse(await readFile(FILE, "utf8")).length;
console.warn(`Garages: download failed, keeping ${kept} places`);
