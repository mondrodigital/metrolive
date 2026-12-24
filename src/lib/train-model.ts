import * as THREE from "three";
import type { LineCode } from "@/lib/types";

export const VIVID_LINE_COLOR: Record<LineCode, string> = {
  RD: "#f03e4d",
  OR: "#ff8c1a",
  SV: "#dce4ee",
  BL: "#1e9bff",
  YL: "#ffd426",
  GR: "#16c47f",
};

export const ROOF_LINE_COLOR: Record<LineCode, string> = {
  RD: "#ff5c6a",
  OR: "#ff9e33",
  SV: "#f1f5f9",
  BL: "#42adff",
  YL: "#ffe04d",
  GR: "#2fd68f",
};

export const SIDE_LINE_COLOR: Record<LineCode, string> = {
  RD: "#e02438",
  OR: "#f07c00",
  SV: "#b8c4d4",
  BL: "#0d84e8",
  YL: "#eab308",
  GR: "#0ea669",
};

// WMATA 7000-series proportions (articulated car-by-car along curves)
export const DEFAULT_CAR_COUNT = 8;
export const CAR_LEN = 15.5;
export const CAR_GAP = 1.3;
export const CAR_W = 3.45;
export const CAR_H = 3.65;

/** Trains ride directly on the rail surface (meters above ground). */
export const TRAIN_RAIL_ALT_M = 0.15;

export type CarKind = "front" | "middle" | "rear" | "single";

interface LineTrainMaterials {
  sidePanel: THREE.MeshBasicMaterial;
  roofTop: THREE.MeshBasicMaterial;
  lineAccent: THREE.MeshBasicMaterial;
  lineHeader: THREE.MeshBasicMaterial;
  trail: THREE.MeshBasicMaterial;
}

interface SharedMaterials {
  steelBody: THREE.MeshBasicMaterial;
  steelCab: THREE.MeshBasicMaterial;
  steelDark: THREE.MeshBasicMaterial;
  undercarriage: THREE.MeshBasicMaterial;
  bogie: THREE.MeshBasicMaterial;
  gangway: THREE.MeshBasicMaterial;
  hvacBody: THREE.MeshBasicMaterial;
  hvacGrille: THREE.MeshBasicMaterial;
  windshield: THREE.MeshBasicMaterial;
  windshieldGlint: THREE.MeshBasicMaterial;
  headlight: THREE.MeshBasicMaterial;
  headlightHalo: THREE.MeshBasicMaterial;
  taillight: THREE.MeshBasicMaterial;
  shadow: THREE.MeshBasicMaterial;
}

interface SharedGeoms {
  shadow: THREE.PlaneGeometry;
  underFrame: THREE.BoxGeometry;
  bogie: THREE.BoxGeometry;
  wheelHub: THREE.BoxGeometry;
  bodyMid: THREE.BoxGeometry;
  bodyEnd: THREE.BoxGeometry;
  sideMid: THREE.PlaneGeometry;
  sideEnd: THREE.PlaneGeometry;
  roofMid: THREE.BoxGeometry;
  roofEnd: THREE.BoxGeometry;
  roofRailMid: THREE.BoxGeometry;
  roofRailEnd: THREE.BoxGeometry;
  hvacBox: THREE.BoxGeometry;
  hvacGrille: THREE.PlaneGeometry;
  gangway: THREE.BoxGeometry;
  couplerBar: THREE.BoxGeometry;
  cabWedge: THREE.ExtrudeGeometry;
  cabBumper: THREE.BoxGeometry;
  cabNoseStripe: THREE.PlaneGeometry;
  cabMask: THREE.PlaneGeometry;
  cabWindshield: THREE.PlaneGeometry;
  cabGlint: THREE.PlaneGeometry;
  cabHeader: THREE.PlaneGeometry;
  lamp: THREE.BoxGeometry;
  lampHalo: THREE.BoxGeometry;
  trail: THREE.PlaneGeometry;
}

let sharedMats: SharedMaterials | null = null;
let sharedGeoms: SharedGeoms | null = null;
const lineMatCache = new Map<LineCode, LineTrainMaterials>();

function createShadowTexture(): THREE.DataTexture {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = ((x + 0.5) / size) * 2 - 1;
      const ny = ((y + 0.5) / size) * 2 - 1;
      const d = Math.pow(Math.abs(nx), 4) + Math.pow(Math.abs(ny), 6);
      const a = Math.max(0, Math.min(1, (1 - d) * 2.2));
      const i = (y * size + x) * 4;
      data[i] = 8;
      data[i + 1] = 12;
      data[i + 2] = 20;
      data[i + 3] = Math.round(a * 165);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.needsUpdate = true;
  return tex;
}

function getSharedMaterials(): SharedMaterials {
  if (sharedMats) return sharedMats;
  sharedMats = {
    steelBody: new THREE.MeshBasicMaterial({ color: "#cfd8e3", side: THREE.DoubleSide }),
    steelCab: new THREE.MeshBasicMaterial({ color: "#d8e1ec", side: THREE.DoubleSide }),
    steelDark: new THREE.MeshBasicMaterial({ color: "#8e9eb2", side: THREE.DoubleSide }),
    undercarriage: new THREE.MeshBasicMaterial({ color: "#151c26", side: THREE.DoubleSide }),
    bogie: new THREE.MeshBasicMaterial({ color: "#222c3a", side: THREE.DoubleSide }),
    gangway: new THREE.MeshBasicMaterial({ color: "#1b2432", side: THREE.DoubleSide }),
    hvacBody: new THREE.MeshBasicMaterial({ color: "#3b4758", side: THREE.DoubleSide }),
    hvacGrille: new THREE.MeshBasicMaterial({ color: "#1f2937", side: THREE.DoubleSide }),
    windshield: new THREE.MeshBasicMaterial({ color: "#0b1322", side: THREE.DoubleSide }),
    windshieldGlint: new THREE.MeshBasicMaterial({
      color: "#60a5fa",
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
    headlight: new THREE.MeshBasicMaterial({ color: "#fffef2", side: THREE.DoubleSide }),
    headlightHalo: new THREE.MeshBasicMaterial({
      color: "#fef9c3",
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
    taillight: new THREE.MeshBasicMaterial({ color: "#ff2520", side: THREE.DoubleSide }),
    shadow: new THREE.MeshBasicMaterial({
      map: createShadowTexture(),
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  };
  return sharedMats;
}

/**
 * Procedural 512x160 CanvasTexture for a WMATA 7000-series stainless-steel car side:
 * brushed silver metallic gradient, fluted lower stainless ribs, bold line-color stripe,
 * 3 double sliding door pairs, and dark tinted passenger windows with subtle glass glint.
 */
function createSideTexture(lineCode: LineCode): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const w = 512;
  const h = 160;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  // 1. Brushed stainless-steel silver vertical metallic gradient
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0.0, "#e2e9f2");
  grad.addColorStop(0.14, "#d1dbe7");
  grad.addColorStop(0.55, "#dfe6f0");
  grad.addColorStop(0.76, "#bcc8d7");
  grad.addColorStop(1.0, "#97a6b9");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // 2. Subtle horizontal stainless-steel fluting ribs on lower body (classic 7000-series detail)
  ctx.fillStyle = "rgba(30, 41, 59, 0.10)";
  for (let y = 114; y < 152; y += 6) {
    ctx.fillRect(0, y, w, 2);
  }
  ctx.fillStyle = "rgba(255, 255, 255, 0.22)";
  for (let y = 116; y < 154; y += 6) {
    ctx.fillRect(0, y, w, 1);
  }

  // 3. Bold WMATA line-color stripe along the lower-mid beltline
  const stripeY = 92;
  const stripeH = 22;
  ctx.fillStyle = "#1e293b";
  ctx.fillRect(0, stripeY - 2, w, stripeH + 4);
  ctx.fillStyle = VIVID_LINE_COLOR[lineCode];
  ctx.fillRect(0, stripeY, w, stripeH);
  // Subtle metallic highlight along top of stripe
  ctx.fillStyle = "rgba(255, 255, 255, 0.24)";
  ctx.fillRect(0, stripeY, w, 3);

  // 4. Thin upper roof-cant line-color pinstripe
  ctx.fillStyle = VIVID_LINE_COLOR[lineCode];
  ctx.fillRect(0, 4, w, 7);

  // 5. Dark tinted passenger windows + 3 double sliding door pairs
  const drawWindow = (x: number, y: number, ww: number, wh: number) => {
    // Black rubber gasket
    ctx.fillStyle = "#090e18";
    ctx.beginPath();
    ctx.roundRect(x - 2, y - 2, ww + 4, wh + 4, 5);
    ctx.fill();
    // Tinted glass gradient
    const wg = ctx.createLinearGradient(x, y, x, y + wh);
    wg.addColorStop(0, "#101b2e");
    wg.addColorStop(0.5, "#17263d");
    wg.addColorStop(1, "#0b1322");
    ctx.fillStyle = wg;
    ctx.beginPath();
    ctx.roundRect(x, y, ww, wh, 3);
    ctx.fill();
    // Diagonal sky reflection glint
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, y, ww, wh, 3);
    ctx.clip();
    ctx.fillStyle = "rgba(186, 220, 255, 0.16)";
    ctx.beginPath();
    ctx.moveTo(x + ww * 0.15, y);
    ctx.lineTo(x + ww * 0.42, y);
    ctx.lineTo(x + ww * 0.22, y + wh);
    ctx.lineTo(x - ww * 0.05, y + wh);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };

  const drawDoorPair = (cx: number) => {
    const dw = 54;
    const x0 = cx - dw / 2;
    // Slight brushed-steel door leaf frame
    ctx.fillStyle = "rgba(15, 23, 42, 0.14)";
    ctx.fillRect(x0 - 2, 18, dw + 4, 136);
    ctx.strokeStyle = "rgba(30, 41, 59, 0.55)";
    ctx.lineWidth = 2;
    ctx.strokeRect(x0, 20, dw, 132);
    // Center seam between sliding door leaves
    ctx.fillStyle = "#1e293b";
    ctx.fillRect(cx - 1.5, 20, 3, 132);
    // Two tall door windows
    drawWindow(x0 + 5, 28, 19, 54);
    drawWindow(cx + 3, 28, 19, 54);
    // Subtle silver door threshold at bottom
    ctx.fillStyle = "#475569";
    ctx.fillRect(x0, 148, dw, 4);
  };

  // 3 door pairs along the 512px car side
  const doorCenters = [98, 256, 414];
  for (const cx of doorCenters) drawDoorPair(cx);

  // Passenger windows in the bays between and outside the doors
  // End bays (left & right)
  drawWindow(14, 28, 48, 52);
  drawWindow(450, 28, 48, 52);
  // Inner bays (two sleek rectangular windows per bay)
  drawWindow(136, 28, 40, 52);
  drawWindow(184, 28, 40, 52);
  drawWindow(288, 28, 40, 52);
  drawWindow(336, 28, 40, 52);

  // Vertical stainless panel seams at car ends
  ctx.fillStyle = "rgba(30, 41, 59, 0.35)";
  ctx.fillRect(0, 0, 3, h);
  ctx.fillRect(w - 3, 0, 3, h);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Procedural roof texture: brushed silver center crown with bold line-color edge bands
 * so trains remain unmistakably color-coded even from high overview zoom.
 */
function createRoofTexture(lineCode: LineCode): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const w = 128;
  const h = 256;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  // Brushed silver roof center
  const grad = ctx.createLinearGradient(0, 0, w, 0);
  grad.addColorStop(0.0, "#b7c4d4");
  grad.addColorStop(0.3, "#d5dfe9");
  grad.addColorStop(0.5, "#e2e8f0");
  grad.addColorStop(0.7, "#d5dfe9");
  grad.addColorStop(1.0, "#b7c4d4");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Bold line-color crown edges (left & right)
  const bandW = 24;
  ctx.fillStyle = VIVID_LINE_COLOR[lineCode];
  ctx.fillRect(0, 0, bandW, h);
  ctx.fillRect(w - bandW, 0, bandW, h);

  // Crisp inner divider line
  ctx.fillStyle = "rgba(15, 23, 42, 0.28)";
  ctx.fillRect(bandW, 0, 2, h);
  ctx.fillRect(w - bandW - 2, 0, 2, h);

  // Subtle roof panel seams
  ctx.fillStyle = "rgba(30, 41, 59, 0.14)";
  for (let y = 32; y < h; y += 32) {
    ctx.fillRect(bandW + 4, y, w - 2 * bandW - 8, 1.5);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function getLineMaterials(lineCode: LineCode): LineTrainMaterials {
  const cached = lineMatCache.get(lineCode);
  if (cached) return cached;

  const sideTex = createSideTexture(lineCode);
  const roofTex = createRoofTexture(lineCode);

  const mats: LineTrainMaterials = {
    sidePanel: sideTex
      ? new THREE.MeshBasicMaterial({ map: sideTex, side: THREE.DoubleSide })
      : new THREE.MeshBasicMaterial({ color: SIDE_LINE_COLOR[lineCode], side: THREE.DoubleSide }),
    roofTop: roofTex
      ? new THREE.MeshBasicMaterial({ map: roofTex, side: THREE.DoubleSide })
      : new THREE.MeshBasicMaterial({ color: ROOF_LINE_COLOR[lineCode], side: THREE.DoubleSide }),
    lineAccent: new THREE.MeshBasicMaterial({
      color: VIVID_LINE_COLOR[lineCode],
      side: THREE.DoubleSide,
    }),
    lineHeader: new THREE.MeshBasicMaterial({
      color: VIVID_LINE_COLOR[lineCode],
      side: THREE.DoubleSide,
    }),
    trail: new THREE.MeshBasicMaterial({
      color: VIVID_LINE_COLOR[lineCode],
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  };
  lineMatCache.set(lineCode, mats);
  return mats;
}

function getSharedGeoms(): SharedGeoms {
  if (sharedGeoms) return sharedGeoms;
  const L = CAR_LEN;
  const W = CAR_W;
  const noseLen = 1.25;
  const endBodyLen = L - noseLen;
  const bodyH = 2.82;
  const roofH = 0.28;

  // Aerodynamic sloped 7000-series cab nose profile in Y-Z plane (extruded across width X)
  // Shape 2D coords: x -> Y (forward 0..noseLen), y -> Z (height 0..bodyH + roofH)
  const cabShape = new THREE.Shape();
  cabShape.moveTo(0, 0);
  cabShape.lineTo(noseLen, 0);
  cabShape.lineTo(noseLen, 1.15); // vertical lower front apron
  cabShape.lineTo(0.28, bodyH + roofH * 0.85); // sloped panoramic windshield
  cabShape.lineTo(0, bodyH + roofH);
  cabShape.closePath();

  const cabWedge = new THREE.ExtrudeGeometry(cabShape, {
    depth: W * 0.98,
    bevelEnabled: false,
  });
  // Rotate so shape +X -> world +Y, shape +Y -> world +Z, extrude depth -> centered on X
  cabWedge.translate(0, 0, -(W * 0.98) / 2);
  cabWedge.rotateX(Math.PI / 2);
  cabWedge.rotateZ(Math.PI / 2);

  sharedGeoms = {
    shadow: new THREE.PlaneGeometry(W * 1.36, L * 1.05),
    underFrame: new THREE.BoxGeometry(W * 0.84, L * 0.92, 0.36),
    bogie: new THREE.BoxGeometry(W * 0.94, 2.7, 0.44),
    wheelHub: new THREE.BoxGeometry(W * 0.98, 0.65, 0.36),
    bodyMid: new THREE.BoxGeometry(W, L, bodyH),
    bodyEnd: new THREE.BoxGeometry(W, endBodyLen, bodyH),
    sideMid: new THREE.PlaneGeometry(L - 0.04, bodyH - 0.02),
    sideEnd: new THREE.PlaneGeometry(endBodyLen - 0.04, bodyH - 0.02),
    roofMid: new THREE.BoxGeometry(W * 0.98, L, roofH),
    roofEnd: new THREE.BoxGeometry(W * 0.98, endBodyLen + 0.28, roofH),
    roofRailMid: new THREE.BoxGeometry(0.32, L - 0.08, 0.14),
    roofRailEnd: new THREE.BoxGeometry(0.32, endBodyLen + 0.2, 0.14),
    hvacBox: new THREE.BoxGeometry(W * 0.56, 3.1, 0.28),
    hvacGrille: new THREE.PlaneGeometry(W * 0.44, 2.55),
    gangway: new THREE.BoxGeometry(W * 0.56, CAR_GAP + 0.55, 2.38),
    couplerBar: new THREE.BoxGeometry(0.72, CAR_GAP + 0.65, 0.34),
    cabWedge,
    cabBumper: new THREE.BoxGeometry(W * 0.92, 0.26, 0.32),
    cabNoseStripe: new THREE.PlaneGeometry(W * 0.94, 0.32),
    cabMask: new THREE.PlaneGeometry(W * 0.84, 1.88),
    cabWindshield: new THREE.PlaneGeometry(W * 0.76, 1.24),
    cabGlint: new THREE.PlaneGeometry(W * 0.52, 0.24),
    cabHeader: new THREE.PlaneGeometry(W * 0.46, 0.22),
    lamp: new THREE.BoxGeometry(0.52, 0.22, 0.28),
    lampHalo: new THREE.BoxGeometry(0.72, 0.16, 0.44),
    trail: new THREE.PlaneGeometry(W * 0.62, 14.0),
  };
  return sharedGeoms;
}

/**
 * Builds a single realistic 3D WMATA 7000-series railcar in local meter frame:
 * +X = Right (East), +Y = Forward (North at heading 0), +Z = Up.
 * Uses shared geometries and cached procedural CanvasTextures for 60fps across 60+ trains.
 */
export function makeCar(lineCode: LineCode, kind: CarKind): THREE.Group {
  const car = new THREE.Group();
  const sMats = getSharedMaterials();
  const lMats = getLineMaterials(lineCode);
  const g = getSharedGeoms();

  const L = CAR_LEN;
  const W = CAR_W;
  const noseLen = 1.25;
  const bodyZ0 = 0.44;
  const bodyH = 2.82;
  const roofH = 0.28;
  const isEnd = kind === "front" || kind === "rear";
  const bodyShiftY = kind === "front" ? -noseLen / 2 : kind === "rear" ? noseLen / 2 : 0;

  // 1. Ground contact shadow hugging the rails
  const shadow = new THREE.Mesh(g.shadow, sMats.shadow);
  shadow.position.z = 0.05;
  car.add(shadow);

  // 2. Undercarriage chassis & 2 bogie/wheel trucks
  const under = new THREE.Mesh(g.underFrame, sMats.undercarriage);
  under.position.z = 0.24;
  car.add(under);

  for (const by of [-4.4, 4.4]) {
    const bogie = new THREE.Mesh(g.bogie, sMats.bogie);
    bogie.position.set(0, by, 0.24);
    car.add(bogie);
    for (const wy of [-0.75, 0.75]) {
      const wheel = new THREE.Mesh(g.wheelHub, sMats.steelDark);
      wheel.position.set(0, by + wy, 0.2);
      car.add(wheel);
    }
  }

  // 3. Stainless-steel main body core + left/right 7000-series textured side panels
  const bodyGeom = isEnd ? g.bodyEnd : g.bodyMid;
  const body = new THREE.Mesh(bodyGeom, sMats.steelBody);
  body.position.set(0, bodyShiftY, bodyZ0 + bodyH / 2);
  car.add(body);

  const sideGeom = isEnd ? g.sideEnd : g.sideMid;
  const rightSide = new THREE.Mesh(sideGeom, lMats.sidePanel);
  rightSide.rotation.order = "ZXY";
  rightSide.rotation.set(Math.PI / 2, 0, Math.PI / 2);
  rightSide.position.set(W / 2 + 0.025, bodyShiftY, bodyZ0 + bodyH / 2);
  car.add(rightSide);

  const leftSide = new THREE.Mesh(sideGeom, lMats.sidePanel);
  leftSide.rotation.order = "ZXY";
  leftSide.rotation.set(Math.PI / 2, 0, -Math.PI / 2);
  leftSide.position.set(-W / 2 - 0.025, bodyShiftY, bodyZ0 + bodyH / 2);
  car.add(leftSide);

  // 4. Contoured roof crown (brushed silver center + bold line-color edge bands)
  const roofShiftY = kind === "front" ? -(noseLen - 0.28) / 2 : kind === "rear" ? (noseLen - 0.28) / 2 : 0;
  const roof = new THREE.Mesh(isEnd ? g.roofEnd : g.roofMid, [
    lMats.lineAccent, // +X
    lMats.lineAccent, // -X
    sMats.steelDark,  // +Y
    sMats.steelDark,  // -Y
    lMats.roofTop,    // +Z (top)
    sMats.steelDark,  // -Z
  ]);
  roof.position.set(0, roofShiftY, bodyZ0 + bodyH + roofH / 2);
  car.add(roof);

  // Raised line-color roof cant rails so line identity pops at any camera pitch/zoom
  const railGeom = isEnd ? g.roofRailEnd : g.roofRailMid;
  for (const sx of [-1, 1]) {
    const rail = new THREE.Mesh(railGeom, lMats.lineAccent);
    rail.position.set(sx * (W / 2 - 0.18), roofShiftY, bodyZ0 + bodyH + roofH + 0.05);
    car.add(rail);
  }

  // 5. Two rooftop HVAC / AC units per car
  const hvacZ = bodyZ0 + bodyH + roofH + 0.14;
  for (const hy of [-3.6, 3.6]) {
    const hvac = new THREE.Mesh(g.hvacBox, sMats.hvacBody);
    hvac.position.set(0, hy + bodyShiftY * 0.35, hvacZ);
    car.add(hvac);
    const grille = new THREE.Mesh(g.hvacGrille, sMats.hvacGrille);
    grille.position.set(0, hy + bodyShiftY * 0.35, hvacZ + 0.155);
    car.add(grille);
  }

  // 6. Sloped aerodynamic cab nose + panoramic windshield + headlights / taillights
  const buildCab = (dir: 1 | -1) => {
    const cab = new THREE.Group();
    // Base of nose sits at y = L/2 - noseLen (for dir = 1)
    const wedge = new THREE.Mesh(g.cabWedge, sMats.steelCab);
    wedge.position.set(0, L / 2 - noseLen, bodyZ0);
    cab.add(wedge);

    // Lower charcoal anti-climber bumper
    const bumper = new THREE.Mesh(g.cabBumper, sMats.undercarriage);
    bumper.position.set(0, L / 2 + 0.05, bodyZ0 + 0.22);
    cab.add(bumper);

    // Line-color nose stripe wrapping across the front apron
    const noseStripe = new THREE.Mesh(g.cabNoseStripe, lMats.lineAccent);
    noseStripe.rotation.x = Math.PI / 2;
    noseStripe.position.set(0, L / 2 + 0.025, bodyZ0 + 0.72);
    cab.add(noseStripe);

    // Sloped windshield angle: rises (bodyH + roofH*0.85 - 1.15) = 1.91m over run (noseLen - 0.28) = 0.97m
    const slopeTilt = Math.atan2(0.97, 1.91); // ~27 deg from vertical
    const wsCenterY = L / 2 - noseLen + (noseLen + 0.28) / 2 + 0.08;
    const wsCenterZ = bodyZ0 + (1.15 + bodyH + roofH * 0.85) / 2 - 0.06;

    const ws = new THREE.Mesh(g.cabWindshield, sMats.windshield);
    ws.rotation.x = Math.PI / 2 + slopeTilt;
    ws.position.set(0, wsCenterY, wsCenterZ);
    cab.add(ws);

    const glint = new THREE.Mesh(g.cabGlint, sMats.windshieldGlint);
    glint.rotation.x = Math.PI / 2 + slopeTilt;
    glint.position.set(0, wsCenterY + 0.03, wsCenterZ + 0.16);
    cab.add(glint);

    // Glowing LED line-color destination header above windshield
    const header = new THREE.Mesh(g.cabHeader, lMats.lineHeader);
    header.rotation.x = Math.PI / 2 + slopeTilt;
    header.position.set(0, wsCenterY - 0.30, wsCenterZ + 0.72);
    cab.add(header);

    // Headlights (front) or Taillights (rear)
    const isFront = dir === 1;
    const lampMat = isFront ? sMats.headlight : sMats.taillight;
    for (const sx of [-1, 1]) {
      const lamp = new THREE.Mesh(g.lamp, lampMat);
      lamp.position.set(sx * (W * 0.30), L / 2 + 0.06, bodyZ0 + 0.82);
      cab.add(lamp);
      if (isFront) {
        const halo = new THREE.Mesh(g.lampHalo, sMats.headlightHalo);
        halo.position.set(sx * (W * 0.30), L / 2 + 0.11, bodyZ0 + 0.82);
        cab.add(halo);
      }
    }

    if (dir === -1) {
      cab.rotation.z = Math.PI;
    }
    car.add(cab);
  };

  if (kind === "front" || kind === "single") {
    buildCab(1);
  }
  if (kind === "rear" || kind === "single") {
    buildCab(-1);
    const trail = new THREE.Mesh(g.trail, lMats.trail);
    trail.position.set(0, -L / 2 - 7.8, 0.35);
    car.add(trail);
  }

  // 7. Articulated inter-car accordion gangway + coupler bar connecting to the next car behind
  if (kind === "front" || kind === "middle") {
    const gangway = new THREE.Mesh(g.gangway, sMats.gangway);
    gangway.position.set(0, -L / 2 - CAR_GAP / 2, bodyZ0 + 1.32);
    car.add(gangway);
    const coupler = new THREE.Mesh(g.couplerBar, sMats.undercarriage);
    coupler.position.set(0, -L / 2 - CAR_GAP / 2, 0.42);
    car.add(coupler);
  }

  return car;
}
