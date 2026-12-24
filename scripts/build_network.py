#!/usr/bin/env python3
"""Build compact WMATA network JSON from the public rail GTFS shapes and stations."""

from __future__ import annotations

import csv
import json
import math
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = Path("/tmp/wmata")
GTFS = SRC / "gtfs"
OUT = ROOT / "public" / "data" / "network.json"

LINES = {
    "RD": {
        "code": "RD",
        "gtfs": "RED",
        "name": "Red",
        "color": "#E51636",
        "official": "#C80F2D",
        "text": "#FFFFFF",
        "gis": "red",
        "stations": [
            "A15", "A14", "A13", "A12", "A11", "A10", "A09", "A08", "A07", "A06",
            "A05", "A04", "A03", "A02", "A01", "B01", "B02", "B03", "B35", "B04",
            "B05", "B06", "B07", "B08", "B09", "B10", "B11",
        ],
        "terminals": ["Shady Grove", "Glenmont"],
    },
    "OR": {
        "code": "OR",
        "gtfs": "ORANGE",
        "name": "Orange",
        "color": "#F18A00",
        "official": "#ED8B00",
        "text": "#1A1A1A",
        "gis": "orange",
        "stations": [
            "K08", "K07", "K06", "K05", "K04", "K03", "K02", "K01", "C05", "C04",
            "C03", "C02", "A01", "D01", "D02", "F03", "D04", "D05", "D06", "D07",
            "D08", "D09", "D10", "D11", "D12", "D13",
        ],
        "terminals": ["Vienna", "New Carrollton"],
    },
    "SV": {
        "code": "SV",
        "gtfs": "SILVER",
        "name": "Silver",
        "color": "#A2AAAD",
        "official": "#919D9D",
        "text": "#1A1A1A",
        "gis": "silver",
        "stations": [
            "N12", "N11", "N10", "N09", "N08", "N07", "N06", "N04", "N03", "N02",
            "N01", "K05", "K04", "K03", "K02", "K01", "C05", "C04", "C03", "C02",
            "A01", "D01", "D02", "F03", "D04", "D05", "D06", "D07", "D08", "G01",
            "G02", "G03", "G04", "G05",
        ],
        "terminals": ["Ashburn", "Downtown Largo"],
    },
    "BL": {
        "code": "BL",
        "gtfs": "BLUE",
        "name": "Blue",
        "color": "#0796D6",
        "official": "#009CDE",
        "text": "#FFFFFF",
        "gis": "blue",
        "stations": [
            "J03", "J02", "C13", "C12", "C11", "C10", "C09", "C08", "C07", "C06",
            "C05", "C04", "C03", "C02",             "A01", "D01", "D02", "F03", "D04", "D05",
            "D06", "D07", "D08", "G01", "G02", "G03", "G04", "G05",
        ],
        "terminals": ["Franconia-Springfield", "Downtown Largo"],
    },
    "YL": {
        "code": "YL",
        "gtfs": "YELLOW",
        "name": "Yellow",
        "color": "#F5C400",
        "official": "#FFD100",
        "text": "#1A1A1A",
        "gis": "yellow",
        "stations": [
            "C15", "C14", "C13", "C12", "C11", "C10", "C09", "C08", "C07", "F03",
            "F02", "B01", "E01", "E02", "E03", "E04", "E05", "B06", "E07", "E08",
            "E09", "E10",
        ],
        "terminals": ["Huntington", "Greenbelt"],
    },
    "GR": {
        "code": "GR",
        "gtfs": "GREEN",
        "name": "Green",
        "color": "#00A651",
        "official": "#00B140",
        "text": "#FFFFFF",
        "gis": "green",
        "stations": [
            "F11", "F10", "F09", "F08", "F07", "F06", "F05", "F04", "F03", "F02",
            "B01", "E01", "E02", "E03", "E04", "E05", "B06", "E07", "E08", "E09",
            "E10",
        ],
        "terminals": ["Branch Ave", "Greenbelt"],
    },
}

# Lateral offsets in meters so shared downtown trunks stay readable.
OFFSET_M = {"RD": 0.0, "OR": -7.0, "SV": 7.0, "BL": -14.0, "YL": 5.0, "GR": -5.0}

NEIGHBORHOODS = [
    {"name": "Tysons", "lon": -77.2311, "lat": 38.9200, "station": "N02"},
    {"name": "Reston", "lon": -77.3580, "lat": 38.9586, "station": "N07"},
    {"name": "Reston Town Center", "lon": -77.3580, "lat": 38.9586, "station": "N07"},
    {"name": "Wiehle", "lon": -77.3403, "lat": 38.9478, "station": "N06"},
    {"name": "Herndon", "lon": -77.3860, "lat": 38.9696, "station": "N08"},
    {"name": "Dulles", "lon": -77.4440, "lat": 38.9558, "station": "N10"},
    {"name": "Ashburn", "lon": -77.4915, "lat": 39.0053, "station": "N12"},
    {"name": "Loudoun", "lon": -77.4750, "lat": 38.9920, "station": "N11"},
    {"name": "McLean", "lon": -77.2100, "lat": 38.9244, "station": "N01"},
    {"name": "Vienna", "lon": -77.2710, "lat": 38.8776, "station": "K08"},
    {"name": "Merrifield", "lon": -77.2280, "lat": 38.8820, "station": "K07"},
    {"name": "Falls Church", "lon": -77.1890, "lat": 38.8890, "station": "K05"},
    {"name": "Ballston", "lon": -77.1110, "lat": 38.8820, "station": "K04"},
    {"name": "Clarendon", "lon": -77.0960, "lat": 38.8867, "station": "K02"},
    {"name": "Court House", "lon": -77.0840, "lat": 38.8915, "station": "K01"},
    {"name": "Rosslyn", "lon": -77.0710, "lat": 38.8964, "station": "C05"},
    {"name": "Arlington", "lon": -77.0910, "lat": 38.8816, "station": "K04"},
    {"name": "Pentagon", "lon": -77.0540, "lat": 38.8690, "station": "C07"},
    {"name": "Pentagon City", "lon": -77.0590, "lat": 38.8630, "station": "C08"},
    {"name": "Crystal City", "lon": -77.0500, "lat": 38.8578, "station": "C09"},
    {"name": "National Airport", "lon": -77.0430, "lat": 38.8530, "station": "C10"},
    {"name": "Reagan National", "lon": -77.0430, "lat": 38.8530, "station": "C10"},
    {"name": "Potomac Yard", "lon": -77.0490, "lat": 38.8310, "station": "C11"},
    {"name": "Alexandria", "lon": -77.0580, "lat": 38.8065, "station": "C13"},
    {"name": "Old Town", "lon": -77.0580, "lat": 38.8065, "station": "C13"},
    {"name": "Huntington", "lon": -77.0750, "lat": 38.7938, "station": "C15"},
    {"name": "Franconia", "lon": -77.1680, "lat": 38.7661, "station": "J03"},
    {"name": "Springfield", "lon": -77.1680, "lat": 38.7661, "station": "J03"},
    {"name": "Georgetown", "lon": -77.0500, "lat": 38.9010, "station": "C04"},
    {"name": "Foggy Bottom", "lon": -77.0500, "lat": 38.9007, "station": "C04"},
    {"name": "Dupont Circle", "lon": -77.0434, "lat": 38.9096, "station": "A03"},
    {"name": "Downtown DC", "lon": -77.0280, "lat": 38.8980, "station": "A01"},
    {"name": "Metro Center", "lon": -77.0270, "lat": 38.8983, "station": "A01"},
    {"name": "Gallery Place", "lon": -77.0219, "lat": 38.8983, "station": "B01"},
    {"name": "Chinatown", "lon": -77.0219, "lat": 38.8983, "station": "B01"},
    {"name": "Union Station", "lon": -77.0060, "lat": 38.8977, "station": "B03"},
    {"name": "Capitol Hill", "lon": -77.0050, "lat": 38.8840, "station": "D05"},
    {"name": "Navy Yard", "lon": -77.0050, "lat": 38.8765, "station": "F05"},
    {"name": "L'Enfant Plaza", "lon": -77.0219, "lat": 38.8848, "station": "F03"},
    {"name": "National Mall", "lon": -77.0280, "lat": 38.8848, "station": "D02"},
    {"name": "Smithsonian", "lon": -77.0280, "lat": 38.8810, "station": "D02"},
    {"name": "U Street", "lon": -77.0280, "lat": 38.9165, "station": "E03"},
    {"name": "Columbia Heights", "lon": -77.0320, "lat": 38.9287, "station": "E04"},
    {"name": "Adams Morgan", "lon": -77.0420, "lat": 38.9210, "station": "A04"},
    {"name": "Bethesda", "lon": -77.0940, "lat": 38.9840, "station": "A09"},
    {"name": "Silver Spring", "lon": -77.0310, "lat": 38.9940, "station": "B08"},
    {"name": "College Park", "lon": -76.9280, "lat": 38.9780, "station": "E09"},
    {"name": "Greenbelt", "lon": -76.9110, "lat": 39.0110, "station": "E10"},
    {"name": "New Carrollton", "lon": -76.8720, "lat": 38.9480, "station": "D13"},
    {"name": "Largo", "lon": -76.8450, "lat": 38.9005, "station": "G05"},
    {"name": "Branch Avenue", "lon": -76.9120, "lat": 38.8266, "station": "F11"},
]


def hav(a, b):
    lon1, lat1 = a
    lon2, lat2 = b
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    h = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(h)))


def nearest_index(coords, lon, lat):
    best_i, best_d = 0, 1e18
    for i, pt in enumerate(coords):
        d = hav((lon, lat), (pt[0], pt[1]))
        if d < best_d:
            best_d = d
            best_i = i
    return best_i, best_d


def densify(coords, max_m=28.0):
    if len(coords) < 2:
        return coords
    out = [coords[0]]
    for i in range(1, len(coords)):
        a, b = coords[i - 1], coords[i]
        dist = hav(a, b)
        steps = max(1, int(math.ceil(dist / max_m)))
        for k in range(1, steps + 1):
            t = k / steps
            out.append([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])
    return out


def load_gtfs_shapes():
    shapes = defaultdict(list)
    with open(GTFS / "shapes.txt") as handle:
        for row in csv.DictReader(handle):
            shapes[row["shape_id"]].append(
                (
                    int(float(row["shape_pt_sequence"])),
                    float(row["shape_pt_lon"]),
                    float(row["shape_pt_lat"]),
                )
            )
    for sid in shapes:
        shapes[sid].sort()
    trips = list(csv.DictReader(open(GTFS / "trips.txt")))
    counts = Counter(t["shape_id"] for t in trips)
    route_of = {}
    for trip in trips:
        route_of[trip["shape_id"]] = trip["route_id"]
    chosen = {}
    for route in ["RED", "ORANGE", "SILVER", "BLUE", "YELLOW", "GREEN"]:
        best = None
        lengths = []
        for sid, pts in shapes.items():
            if route_of.get(sid) != route:
                continue
            coords = [[p[1], p[2]] for p in pts]
            length = sum(hav(coords[i - 1], coords[i]) for i in range(1, len(coords)))
            lengths.append((length, counts[sid], sid, coords))
        max_len = max(item[0] for item in lengths)
        full = [item for item in lengths if item[0] >= max_len * 0.97]
        full.sort(key=lambda item: (item[1], item[0]), reverse=True)
        chosen[route] = full[0][3]
        print(f"shape {route} {full[0][2]} km={full[0][0]/1000:.1f} trips={full[0][1]} pts={len(full[0][3])}")
    return chosen


def simplify(coords, tol_m=8.0):
    if len(coords) < 3:
        return coords

    def perp(p, a, b):
        # approximate meters
        mx = 111320.0 * math.cos(math.radians(a[1]))
        my = 110540.0
        ax, ay = a[0] * mx, a[1] * my
        bx, by = b[0] * mx, b[1] * my
        px, py = p[0] * mx, p[1] * my
        dx, dy = bx - ax, by - ay
        if dx == 0 and dy == 0:
            return math.hypot(px - ax, py - ay)
        t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
        return math.hypot(px - (ax + t * dx), py - (ay + t * dy))

    def rec(pts):
        if len(pts) < 3:
            return pts
        a, b = pts[0], pts[-1]
        idx, dist = 0, -1.0
        for i in range(1, len(pts) - 1):
            d = perp(pts[i], a, b)
            if d > dist:
                idx, dist = i, d
        if dist > tol_m:
            left = rec(pts[: idx + 1])
            right = rec(pts[idx:])
            return left[:-1] + right
        return [a, b]

    return rec(coords)


def cumdist(coords):
    out = [0.0]
    for i in range(1, len(coords)):
        out.append(out[-1] + hav(coords[i - 1], coords[i]))
    return out


def offset_coords(coords, meters):
    if abs(meters) < 0.1 or len(coords) < 2:
        return coords
    out = []
    for i, (lon, lat) in enumerate(coords):
        if i == 0:
            lon2, lat2 = coords[1]
            lon1, lat1 = lon, lat
        elif i == len(coords) - 1:
            lon1, lat1 = coords[i - 1]
            lon2, lat2 = lon, lat
        else:
            lon1, lat1 = coords[i - 1]
            lon2, lat2 = coords[i + 1]
        mx = 111320.0 * math.cos(math.radians(lat))
        my = 110540.0
        dx = (lon2 - lon1) * mx
        dy = (lat2 - lat1) * my
        length = math.hypot(dx, dy) or 1.0
        nx, ny = -dy / length, dx / length
        out.append([lon + (nx * meters) / mx, lat + (ny * meters) / my])
    return out


def orient(coords, start_ll, end_ll):
    d_start = hav(coords[0], start_ll) + hav(coords[-1], end_ll)
    d_flip = hav(coords[-1], start_ll) + hav(coords[0], end_ll)
    return list(reversed(coords)) if d_flip < d_start else coords


def slice_between(coords, i0, i1):
    if i0 <= i1:
        return coords[i0 : i1 + 1]
    return list(reversed(coords[i1 : i0 + 1]))


def main():
    stations_fc = json.loads((SRC / "stations.geojson").read_text())
    shapes = load_gtfs_shapes()

    stations = {}
    for feat in stations_fc["features"]:
        p = feat["properties"]
        lon, lat = feat["geometry"]["coordinates"]
        code = p["STATIONCODE"]
        lines = [x.strip() for x in p["LINE"].split(",")]
        stations[code] = {
            "code": code,
            "name": title_station(p["NAME"]),
            "lon": lon,
            "lat": lat,
            "lines": lines,
            "address": p.get("STREET_ADDRESS") or "",
            "ground": p.get("ABOVE_BELOW_GROUND") or "",
        }

    line_out = {}
    for code, meta in LINES.items():
        raw = shapes[meta["gtfs"]]
        first = stations[meta["stations"][0]]
        last = stations[meta["stations"][-1]]
        coords = orient(raw, (first["lon"], first["lat"]), (last["lon"], last["lat"]))
        path = densify([[c[0], c[1]] for c in coords], 28.0)

        rebuilt = []
        last_idx = 0
        search_from = 0
        for i, sc in enumerate(meta["stations"]):
            st = stations[sc]
            window = path[search_from:]
            idx_local, dist = nearest_index(window, st["lon"], st["lat"])
            idx = search_from + idx_local
            if i > 0 and idx < last_idx:
                idx = last_idx
                dist = hav((st["lon"], st["lat"]), path[idx])
            last_idx = idx
            search_from = idx
            rebuilt.append({"code": sc, "pathIndex": idx, "snap_m": round(dist, 1)})

        dist = cumdist(path)
        for mark in rebuilt:
            mark["dist_m"] = round(dist[mark["pathIndex"]], 1)

        display = offset_coords(path, OFFSET_M[code])
        line_out[code] = {
            "code": code,
            "name": meta["name"],
            "color": meta["color"],
            "text": meta["text"],
            "terminals": meta["terminals"],
            "stations": meta["stations"],
            "path": [[round(p[0], 6), round(p[1], 6)] for p in path],
            "display": [[round(p[0], 6), round(p[1], 6)] for p in display],
            "marks": rebuilt,
            "length_m": round(dist[-1], 1),
        }
        worst = max(rebuilt, key=lambda m: m["snap_m"])
        print(
            f"{code} pts={len(path)} km={dist[-1]/1000:.1f} "
            f"worst_snap={worst['snap_m']}m {worst['code']} "
            f"mono={all(rebuilt[i]['pathIndex'] <= rebuilt[i+1]['pathIndex'] for i in range(len(rebuilt)-1))}"
        )

    # Attach line codes used by the UI badges.
    line_name_to_code = {
        "RED": "RD",
        "ORANGE": "OR",
        "SILVER": "SV",
        "BLUE": "BL",
        "YELLOW": "YL",
        "GREEN": "GR",
    }
    station_list = []
    for code, st in stations.items():
        station_list.append(
            {
                **st,
                "lon": round(st["lon"], 6),
                "lat": round(st["lat"], 6),
                "lineCodes": [line_name_to_code[n] for n in st["lines"]],
            }
        )
    station_list.sort(key=lambda s: s["name"])

    payload = {
        "generatedFrom": "WMATA rail GTFS shapes and public station coordinates",
        "lines": line_out,
        "stations": station_list,
        "neighborhoods": NEIGHBORHOODS,
        "center": [-77.0365, 38.9072],
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(payload, separators=(",", ":")))
    print("wrote", OUT, "bytes", OUT.stat().st_size)


def title_station(name: str) -> str:
    special = {
        "U STREET/AFRICAN-AMER CIVIL WAR MEMORIAL/CARDOZO": "U Street",
        "VIENNA/FAIRFAX-GMU": "Vienna",
        "WEST FALLS CHURCH-VT/UVA": "West Falls Church",
        "RONALD REAGAN WASHINGTON NATIONAL AIRPORT": "National Airport",
        "WASHINGTON DULLES INTERNATIONAL AIRPORT": "Dulles Airport",
        "MT VERNON SQ 7TH ST-CONVENTION CENTER": "Mt Vernon Sq",
        "WOODLEY PARK-ZOO/ADAMS MORGAN": "Woodley Park",
        "GALLERY PLACE-CHINATOWN": "Gallery Place",
        "METRO CENTER": "Metro Center",
        "L'ENFANT PLAZA": "L'Enfant Plaza",
        "NOMA-GALLAUDET U": "NoMa-Gallaudet U",
        "BALLSTON-MU": "Ballston",
        "VIRGINIA SQUARE-GMU": "Virginia Square",
        "KING STREET-OLD TOWN": "King St-Old Town",
        "ADDISON ROAD-SEAT PLEASANT": "Addison Road",
        "DOWNTOWN LARGO": "Downtown Largo",
        "NEW CARROLLTON": "New Carrollton",
        "FRANCONIA-SPRINGFIELD": "Franconia-Springfield",
        "WIEHLE-RESTON EAST": "Wiehle-Reston East",
        "RESTON TOWN CENTER": "Reston Town Center",
        "TYSONS": "Tysons",
        "MCLEAN": "McLean",
        "ASHBURN": "Ashburn",
        "BRANCH AVE": "Branch Ave",
        "SHADY GROVE": "Shady Grove",
        "GLENMONT": "Glenmont",
        "HUNTINGTON": "Huntington",
        "GREENBELT": "Greenbelt",
    }
    if name in special:
        return special[name]
    parts = []
    for word in name.replace("/", " / ").split():
        if word in {"/"}:
            parts.append("/")
        elif word.upper() == word and len(word) <= 3 and word not in {"AU", "UDC", "GMU", "GWU", "MU", "DC", "U"}:
            parts.append(word.title() if word not in {"NW", "NE", "SW", "SE"} else word)
        else:
            parts.append(word.title())
    text = " ".join(parts).replace(" / ", "/")
    for raw, pretty in {
        "Gwu": "GWU",
        "Gmu": "GMU",
        "Au": "AU",
        "Udc": "UDC",
        "Cua": "CUA",
        "Mu": "MU",
        "Vt": "VT",
        "Uva": "UVA",
        "Dc": "DC",
    }.items():
        text = text.replace(raw, pretty)
    return text


if __name__ == "__main__":
    main()
