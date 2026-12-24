export type LineCode = "RD" | "OR" | "SV" | "BL" | "YL" | "GR";

export type TrainStatus = "Moving" | "Boarding";

export interface Station {
  code: string;
  name: string;
  lon: number;
  lat: number;
  lines: string[];
  lineCodes: LineCode[];
  address: string;
  ground: string;
}

export interface StationMark {
  code: string;
  pathIndex: number;
  snap_m: number;
  dist_m: number;
}

export interface LineNetwork {
  code: LineCode;
  name: string;
  color: string;
  text: string;
  terminals: [string, string];
  stations: string[];
  path: [number, number][];
  display: [number, number][];
  marks: StationMark[];
  length_m: number;
}

export interface Neighborhood {
  name: string;
  lon: number;
  lat: number;
  station: string;
}

export interface Network {
  generatedFrom: string;
  lines: Record<LineCode, LineNetwork>;
  stations: Station[];
  neighborhoods: Neighborhood[];
  center: [number, number];
}

export interface LiveTrain {
  id: string;
  trainNumber?: string;
  line: LineCode;
  lat: number;
  lon: number;
  destination: string;
  cars: number;
  direction: 1 | -1;
  serviceType?: string;
}

export interface ServiceAlert {
  id: string;
  lines: LineCode[];
  incidentType: string;
  description: string;
  updatedAt: string;
}

export interface LivePayload {
  mode: "live" | "simulated";
  updatedAt: string;
  trains: LiveTrain[];
  alerts?: ServiceAlert[];
  reason?: string;
}

export interface Prediction {
  line: LineCode;
  destination: string;
  minutes: number | null;
  cars: number;
}

export const LINE_ORDER: LineCode[] = ["RD", "OR", "SV", "BL", "YL", "GR"];

export const LINE_META: Record<
  LineCode,
  { name: string; color: string; text: string; gtfs: string }
> = {
  RD: { name: "Red", color: "#E51636", text: "#FFFFFF", gtfs: "RED" },
  OR: { name: "Orange", color: "#F18A00", text: "#1A1A1A", gtfs: "ORANGE" },
  SV: { name: "Silver", color: "#A2AAAD", text: "#1A1A1A", gtfs: "SILVER" },
  BL: { name: "Blue", color: "#0796D6", text: "#FFFFFF", gtfs: "BLUE" },
  YL: { name: "Yellow", color: "#F5C400", text: "#1A1A1A", gtfs: "YELLOW" },
  GR: { name: "Green", color: "#00A651", text: "#FFFFFF", gtfs: "GREEN" },
};
