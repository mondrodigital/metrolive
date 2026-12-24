import { cumulative, samplePath } from "./geo";
import type { LineCode, LineNetwork, Network, TrainStatus } from "./types";
import { LINE_ORDER } from "./types";

export interface SimTrain {
  id: string;
  trainNumber?: string;
  serviceType?: string;
  line: LineCode;
  direction: 1 | -1;
  dist: number;
  speed: number;
  dwell: number;
  status: TrainStatus;
  destination: string;
  cars: number;
  nextCode: string;
  nextName: string;
  nextDistM: number;
  lon: number;
  lat: number;
  bearing: number;
}

interface LineRuntime {
  line: LineNetwork;
  cum: number[];
  displayCum: number[];
}

const CRUISE = 18; // m/s, about 40 mph between stations
const DWELL_S = 24;
const TURN_S = 40;

function easternParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || "";
  return {
    weekday: get("weekday"),
    hour: Number(get("hour")),
    minute: Number(get("minute")),
  };
}

export function headwayMinutes(line: LineCode, now = new Date()): number {
  const { weekday, hour } = easternParts(now);
  const weekend = weekday === "Sat" || weekday === "Sun";
  const peak = !weekend && ((hour >= 6 && hour < 10) || (hour >= 15 && hour < 19));
  const late = hour >= 22 || hour < 6;
  if (late) return line === "RD" ? 12 : 15;
  if (weekend) return line === "RD" ? 8 : 12;
  if (peak) return line === "RD" ? 5 : 6;
  return line === "RD" ? 6 : 10;
}

function nextMark(line: LineNetwork, dist: number, direction: 1 | -1) {
  if (direction === 1) {
    for (const mark of line.marks) {
      if (mark.dist_m > dist + 8) return mark;
    }
    return line.marks[line.marks.length - 1];
  }
  for (let i = line.marks.length - 1; i >= 0; i--) {
    if (line.marks[i].dist_m < dist - 8) return line.marks[i];
  }
  return line.marks[0];
}

export class Simulator {
  trains: SimTrain[] = [];
  private runtime: Record<LineCode, LineRuntime>;
  private stations: Map<string, string>;

  constructor(network: Network) {
    this.stations = new Map(network.stations.map((s) => [s.code, s.name]));
    this.runtime = {} as Record<LineCode, LineRuntime>;
    for (const code of LINE_ORDER) {
      const line = network.lines[code];
      this.runtime[code] = {
        line,
        cum: cumulative(line.path),
        displayCum: cumulative(line.display),
      };
    }
    this.seed(new Date());
  }

  private seed(now: Date) {
    this.trains = [];
    for (const code of LINE_ORDER) {
      const rt = this.runtime[code];
      const headway = headwayMinutes(code, now) * 60;
      const cycle = rt.line.length_m / CRUISE + rt.line.marks.length * DWELL_S + TURN_S;
      const count = Math.max(2, Math.round(cycle / headway));
      for (const direction of [1, -1] as const) {
        for (let i = 0; i < count; i++) {
          const phase = ((i + (direction === 1 ? 0 : 0.5)) / count) * rt.line.length_m;
          const dist = direction === 1 ? phase : rt.line.length_m - phase;
          const train = this.makeTrain(code, direction, dist, i);
          this.trains.push(train);
        }
      }
    }
    // Advance from a stable morning origin so reloads land near the same pattern,
    // then keep moving from wall-clock seconds within the minute.
    const seconds =
      easternParts(now).hour * 3600 +
      easternParts(now).minute * 60 +
      now.getSeconds();
    const steps = Math.min(seconds, 6 * 3600);
    for (let s = 0; s < steps; s += 2) this.step(2);
  }

  private makeTrain(
    line: LineCode,
    direction: 1 | -1,
    dist: number,
    index: number,
  ): SimTrain {
    const rt = this.runtime[line];
    const train: SimTrain = {
      id: `${line}-${direction === 1 ? "E" : "W"}-${index + 1}`,
      line,
      direction,
      dist,
      speed: CRUISE,
      dwell: 0,
      status: "Moving",
      destination:
        direction === 1 ? rt.line.terminals[1] : rt.line.terminals[0],
      cars: line === "RD" || line === "OR" ? 8 : 6,
      nextCode: "",
      nextName: "",
      nextDistM: 0,
      lon: 0,
      lat: 0,
      bearing: 0,
    };
    this.locate(train);
    return train;
  }

  step(dt: number) {
    for (const train of this.trains) {
      const rt = this.runtime[train.line];
      if (train.dwell > 0) {
        train.dwell -= dt;
        train.status = "Boarding";
        if (train.dwell <= 0) {
          train.dwell = 0;
          train.status = "Moving";
          const atEnd =
            (train.direction === 1 && train.dist >= rt.line.length_m - 5) ||
            (train.direction === -1 && train.dist <= 5);
          if (atEnd) {
            train.direction = train.direction === 1 ? -1 : 1;
            train.destination =
              train.direction === 1 ? rt.line.terminals[1] : rt.line.terminals[0];
          }
        }
        this.locate(train);
        continue;
      }

      const prev = train.dist;
      train.dist += train.direction * train.speed * dt;

      const hitEnd =
        (train.direction === 1 && train.dist >= rt.line.length_m - 1) ||
        (train.direction === -1 && train.dist <= 1);
      if (hitEnd) {
        train.dist = train.direction === 1 ? rt.line.length_m : 0;
        train.dwell = TURN_S;
        train.status = "Boarding";
        this.locate(train);
        continue;
      }

      const crossed = rt.line.marks.find((mark) => {
        if (train.direction === 1) return prev < mark.dist_m && train.dist >= mark.dist_m;
        return prev > mark.dist_m && train.dist <= mark.dist_m;
      });
      if (crossed) {
        train.dist = crossed.dist_m;
        const terminal =
          crossed.code === rt.line.stations[0] ||
          crossed.code === rt.line.stations[rt.line.stations.length - 1];
        train.dwell = terminal ? TURN_S : DWELL_S;
        train.status = "Boarding";
      }
      this.locate(train);
    }
  }

  private locate(train: SimTrain) {
    const rt = this.runtime[train.line];
    // Place the consist on the offset display ribbon so it sits on the colored track.
    const sample = samplePath(rt.line.display, rt.displayCum, train.dist);
    train.lon = sample.lon;
    train.lat = sample.lat;
    train.bearing = train.direction === 1 ? sample.bearing : (sample.bearing + 180) % 360;
    const mark = nextMark(rt.line, train.dist, train.direction);
    train.nextCode = mark.code;
    train.nextName = this.stations.get(mark.code) || mark.code;
    train.nextDistM = Math.abs(mark.dist_m - train.dist);
    if (train.dwell > 0) {
      train.nextDistM = 0;
      train.nextCode = mark.code;
    }
  }

  upcoming(train: SimTrain, limit = 6) {
    const rt = this.runtime[train.line];
    const marks =
      train.direction === 1
        ? rt.line.marks.filter((m) => m.dist_m >= train.dist - 5)
        : [...rt.line.marks].reverse().filter((m) => m.dist_m <= train.dist + 5);
    return marks.slice(0, limit).map((mark) => {
      const meters = Math.abs(mark.dist_m - train.dist);
      const minutes = Math.max(0, Math.round(meters / CRUISE / 60 + (train.dwell > 0 ? 0.3 : 0)));
      return {
        code: mark.code,
        name: this.stations.get(mark.code) || mark.code,
        meters,
        minutes: meters < 40 ? 0 : Math.max(1, minutes),
      };
    });
  }
}
