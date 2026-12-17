import * as THREE from 'three';
import { FORWARD_SPEED, INTRO_S, INTRO_VALLEY_FADE_M } from '../config/constants.ts';
import { Rng } from '../util/Rng.ts';

/** Trench dimensions in metres (voxel size is 0.5 m). */
export const VOXEL = 0.5;
export const TRENCH_WIDTH = 30;
export const PLATEAU_WIDTH = 520;

const STEP = 1;
const MAX_CURVATURE = 0.0065;
const MAX_PITCH = 0.2;

/** Local coordinate frame of the trench centreline (at floor level). */
export interface Frame {
  pos: THREE.Vector3;
  forward: THREE.Vector3;
  right: THREE.Vector3;
  up: THREE.Vector3;
  yaw: number;
  pitch: number;
}

const smooth = (t: number): number => t * t * (3 - 2 * t);

export const MIN_WALL_HEIGHT = 14;
export const MAX_WALL_HEIGHT = 75;
const MIN_RIM = 6;

/**
 * Total depth (rim to floor) at distance `s`. Slowly swings between shallow and very deep, lingering near both
 * extremes, with a little fine variation on top.
 */
function rawDepth(s: number): number {
  const wave = 0.5 + 0.5 * (0.7 * Math.sin(s * 0.0035) + 0.3 * Math.sin(s * 0.0091 + 2));
  const depth = smooth(Math.min(1, Math.max(0, (wave - 0.15) / 0.7)));
  const detail = 2.2 * Math.sin(s * 0.021) + 1.4 * Math.sin(s * 0.057 + 1.3);
  return MIN_WALL_HEIGHT + (MAX_WALL_HEIGHT - MIN_WALL_HEIGHT) * depth + detail;
}

/** Fraction of the extra depth (beyond the minimum) that is made by raising the rim rather than sinking the floor. */
function rimShare(s: number): number {
  return 0.5 + 0.3 * Math.sin(s * 0.0027 + 1) + 0.2 * Math.sin(s * 0.0063 + 4);
}

/** Rim height above the path at distance `s`. */
export function rimHeight(s: number): number {
  return MIN_RIM + (rawDepth(s) - MIN_WALL_HEIGHT) * rimShare(s);
}

/** How far the floor sits below the path at distance `s`. Continuous so the floor ramps smoothly. */
export function floorDrop(s: number): number {
  return rawDepth(s) - rimHeight(s);
}

const HALF_WIDTH = TRENCH_WIDTH / 2;

/** Pinch zones: the trench closes from its regular width to PINCH_WIDTH and opens out again. One per cell, placed within it. */
export const PINCH_WIDTH = 14;
const PINCH_CELL = 1600;
const PINCH_EASE = 120;
const PINCH_HOLD = 60;
const PINCH_FIRST = 600;

const hash01 = (n: number): number => {
  const v = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return v - Math.floor(v);
};

/** 0 = regular width, 1 = fully pinched. Absent in valleys, whose banks slope away. */
export function pinchAmount(s: number): number {
  if (s < PINCH_FIRST - PINCH_EASE) return 0;
  const half = PINCH_EASE + PINCH_HOLD / 2;
  let best = 0;
  const cell = Math.floor(s / PINCH_CELL);
  for (let c = cell - 1; c <= cell + 1; c++) {
    const centre = c * PINCH_CELL + half + hash01(c) * (PINCH_CELL - 2 * half);
    if (centre < PINCH_FIRST) continue;
    const d = Math.abs(s - centre) - PINCH_HOLD / 2;
    best = Math.max(best, 1 - smooth(Math.min(1, Math.max(0, d / PINCH_EASE))));
  }
  return best * (1 - valleyBlend(s));
}

/** Half the width of the trench floor at distance `s`. */
export function halfWidth(s: number): number {
  return HALF_WIDTH + (PINCH_WIDTH / 2 - HALF_WIDTH) * pinchAmount(s);
}

/** True if the trench is narrower than usual anywhere in [from, to] (widened by `margin` each side). */
export function pinchedBetween(from: number, to: number, margin = 0): boolean {
  for (let x = from - margin; x <= to + margin; x += 5) if (pinchAmount(x) > 0.001) return true;
  return false;
}
export const MAX_SLOPE_WIDTH = 70;
const SLOPE_POWER = 1.7;

/** 0 = sheer-walled trench, 1 = valley with sloping sides. Slowly varying; valleys are short breaks between long sheer trenches. */
export function valleyBlend(s: number): number {
  const wave = 0.5 + 0.5 * (0.7 * Math.sin(s * 0.0021 - 1.2) + 0.3 * Math.sin(s * 0.0057));
  const natural = smooth(Math.min(1, Math.max(0, (wave - 0.74) / 0.14)));
  // The opening is a sloping valley that closes into the sheer trench where the intro ends.
  const introEnd = INTRO_S * FORWARD_SPEED;
  const intro = 1 - smooth(Math.min(1, Math.max(0, (s - (introEnd - INTRO_VALLEY_FADE_M)) / INTRO_VALLEY_FADE_M)));
  return Math.max(natural, intro);
}

export interface TerrainShape {
  name: string;
  /** Strips across each bank; more strips allow finer facets. */
  steps: number;
  /** Multiplier on the maximum bank width. */
  widthScale: number;
  /** Lateral (fraction of bank) and along-path (metres) feature sizes of the broad and fine noise layers. */
  coarseT: number;
  coarseS: number;
  fineT: number;
  fineS: number;
  /** Contrast applied to the noise, pushing it towards sharp peaks and deep gullies. */
  gain: number;
  /** Exponent on the noise when lowering the bank: higher leaves fewer, sharper peaks. */
  power: number;
  /** How far gullies can pull the bank down (fraction of full height). */
  amp: number;
  /** How much of that lowering is kept at the crest (1 keeps all of it; lower keeps the plain beyond flatter). */
  crestKeep: number;
  /** Extra height of spires, as a fraction of full depth, which may rise above the rim. */
  spike: number;
}

export const TERRAIN_PRESETS: TerrainShape[] = [
  { name: 'Current', steps: 10, widthScale: 1, coarseT: 0.2, coarseS: 48, fineT: 0.1, fineS: 9, gain: 1, power: 2, amp: 0.7, crestKeep: 0.45, spike: 0 },
  { name: 'Midway', steps: 14, widthScale: 1.2, coarseT: 0.18, coarseS: 36, fineT: 1 / 14, fineS: 6, gain: 1.8, power: 1.6, amp: 0.8, crestKeep: 0.65, spike: 0.2 },
  { name: 'Extreme', steps: 20, widthScale: 1.45, coarseT: 0.15, coarseS: 24, fineT: 0.05, fineS: 3.5, gain: 3, power: 1.4, amp: 0.9, crestKeep: 0.85, spike: 0.5 },
];

/** Active terrain shape. Bumping `terrainVersion` tells the world to rebuild its geometry. */
export const terrainShape: TerrainShape = { ...TERRAIN_PRESETS[0] };
export let terrainVersion = 0;

export function setTerrainPreset(index: number): void {
  Object.assign(terrainShape, TERRAIN_PRESETS[index] ?? TERRAIN_PRESETS[0]);
  terrainVersion++;
}

/** Lateral run of each bank from the floor edge to the rim; 0 gives a vertical wall. */
export function slopeWidth(s: number): number {
  return MAX_SLOPE_WIDTH * terrainShape.widthScale * valleyBlend(s);
}

/** Piecewise-linear value noise on a (t, s) lattice, so banks come out faceted rather than smooth. */
function facetNoise(t: number, s: number, cellT: number, cellS: number, seed: number): number {
  const a = t / cellT;
  const b = s / cellS;
  const i = Math.floor(a);
  const j = Math.floor(b);
  const fa = a - i;
  const fb = b - j;
  const h = (x: number, y: number): number => {
    const v = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453;
    return v - Math.floor(v);
  };
  const top = h(i, j) + (h(i + 1, j) - h(i, j)) * fa;
  const bottom = h(i, j + 1) + (h(i + 1, j + 1) - h(i, j + 1)) * fa;
  return top + (bottom - top) * fb;
}

/**
 * Height above the floor of a bank at fraction `t` (0 floor edge, 1 rim) of its width. `side` is 0 or 1 and gives each
 * side its own ridge line. At zero slope width this collapses to the plain trench wall.
 */
export function bankHeight(t: number, s: number, side: number): number {
  const k = terrainShape;
  const total = rawDepth(s);
  const b = valleyBlend(s);
  const raw = 0.55 * facetNoise(t, s, k.coarseT, k.coarseS, side) + 0.45 * facetNoise(t, s, k.fineT, k.fineS, side + 2);
  const n = Math.min(1, Math.max(0, (raw - 0.5) * k.gain + 0.5));
  // Mostly lowered with peaks and gullies; the crest varies less so the plain beyond stays flat.
  const amp = k.amp * b * (1 - (1 - k.crestKeep) * t * t);
  const spire = k.spike * b * 6.75 * t * t * (1 - t) * THREE.MathUtils.smoothstep(n, 0.6, 1);
  const ridge = 1 - amp * (1 - Math.pow(n, k.power)) + spire;
  return total * Math.pow(t, SLOPE_POWER) * ridge;
}

/** Terrain height relative to the path (v axis) at lateral offset `u`; the floor sits at `-floorDrop`. */
export function terrainV(u: number, s: number): number {
  const a = Math.abs(u) - halfWidth(s);
  const sw = slopeWidth(s);
  const drop = floorDrop(s);
  if (a <= 0) return -drop;
  const t = sw < 1e-3 ? 1 : Math.min(1, a / sw);
  return bankHeight(t, s, u < 0 ? 0 : 1) - drop;
}

/**
 * Deterministic trench centreline. Yaw is the integral of a smoothly varying curvature, pitch is a smoothly varying
 * slope; both are biased back towards zero so the course stays flyable. Samples are generated lazily at 1 m steps.
 */
export class TrenchPath {
  private readonly rng: Rng;
  private readonly px = [0];
  private readonly py = [0];
  private readonly pz = [0];
  private readonly yaws = [0];
  private readonly pitches = [0];

  private ctrlStart = 0;
  private ctrlLen = 0;
  private k0 = 0;
  private k1 = 0;
  private p0 = 0;
  private p1 = 0;

  constructor(seed: number) {
    this.rng = new Rng(seed);
    this.nextControl(true);
  }

  public sample(s: number, out: Frame = newFrame()): Frame {
    this.ensure(s + 2 * STEP);
    const f = Math.max(0, s) / STEP;
    const i = Math.floor(f);
    const a = f - i;
    const lerp = (arr: number[]): number => arr[i] + (arr[i + 1] - arr[i]) * a;
    const yaw = lerp(this.yaws);
    const pitch = lerp(this.pitches);
    out.pos.set(lerp(this.px), lerp(this.py), lerp(this.pz));
    const sy = Math.sin(yaw);
    const cy = Math.cos(yaw);
    const sp = Math.sin(pitch);
    const cp = Math.cos(pitch);
    out.forward.set(sy * cp, sp, -cy * cp);
    out.right.set(cy, 0, sy);
    out.up.set(-sy * sp, cp, cy * sp);
    out.yaw = yaw;
    out.pitch = pitch;
    return out;
  }

  private ensure(s: number): void {
    const needed = Math.ceil(s / STEP) + 1;
    while (this.px.length <= needed) this.advance();
  }

  private advance(): void {
    const i = this.px.length - 1;
    const s = i * STEP;
    while (s >= this.ctrlStart + this.ctrlLen) this.nextControl(false);
    const t = smooth((s - this.ctrlStart) / this.ctrlLen);
    const k = this.k0 + (this.k1 - this.k0) * t;
    const pitch = this.p0 + (this.p1 - this.p0) * t;
    const yaw = this.yaws[i] + k * STEP;
    this.yaws.push(yaw);
    this.pitches.push(pitch);
    const cp = Math.cos(pitch);
    this.px.push(this.px[i] + Math.sin(yaw) * cp * STEP);
    this.py.push(this.py[i] + Math.sin(pitch) * STEP);
    this.pz.push(this.pz[i] - Math.cos(yaw) * cp * STEP);
  }

  private nextControl(first: boolean): void {
    const i = this.px.length - 1;
    const yaw = this.yaws[i];
    const y = this.py[i];
    this.ctrlStart = first ? 0 : this.ctrlStart + this.ctrlLen;
    this.ctrlLen = this.rng.range(70, 160);
    this.k0 = first ? 0 : this.k1;
    this.p0 = first ? 0 : this.p1;
    let k = this.rng.range(-MAX_CURVATURE, MAX_CURVATURE) - yaw * 0.004;
    if (this.rng.next() < 0.3) k *= 0.2;
    this.k1 = Math.max(-MAX_CURVATURE, Math.min(MAX_CURVATURE, first ? 0 : k));
    const p = this.rng.range(-0.15, 0.15) - y * 0.002;
    this.p1 = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, first ? 0 : p));
  }
}

export function newFrame(): Frame {
  return {
    pos: new THREE.Vector3(),
    forward: new THREE.Vector3(),
    right: new THREE.Vector3(),
    up: new THREE.Vector3(),
    yaw: 0,
    pitch: 0,
  };
}
