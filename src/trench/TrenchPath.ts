import * as THREE from 'three';
import { Rng } from '../util/Rng.ts';

/** Trench dimensions in metres (voxel size is 0.5 m). */
export const VOXEL = 0.5;
export const TRENCH_WIDTH = 30;
export const PLATEAU_WIDTH = 260;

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
export const MAX_SLOPE_WIDTH = 70;
const SLOPE_POWER = 1.7;

/** 0 = sheer-walled trench, 1 = valley with sloping sides. Slowly varying, so the two run smoothly into each other. */
export function valleyBlend(s: number): number {
  const wave = 0.5 + 0.5 * (0.7 * Math.sin(s * 0.0021 - 1.2) + 0.3 * Math.sin(s * 0.0057));
  return smooth(Math.min(1, Math.max(0, (wave - 0.35) / 0.3)));
}

/** Lateral run of each bank from the floor edge to the rim; 0 gives a vertical wall. */
export function slopeWidth(s: number): number {
  return MAX_SLOPE_WIDTH * valleyBlend(s);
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
  const total = rawDepth(s);
  const b = valleyBlend(s);
  const n = 0.55 * facetNoise(t, s, 0.2, 48, side) + 0.45 * facetNoise(t, s, 0.1, 9, side + 2);
  // Mostly lowered with sparse peaks and gullies; the crest varies less so the plain beyond stays flat.
  const amp = 0.7 * b * (1 - 0.55 * t * t);
  const ridge = 1 - amp * (1 - n * n);
  return total * Math.pow(t, SLOPE_POWER) * ridge;
}

/** Terrain height relative to the path (v axis) at lateral offset `u`; the floor sits at `-floorDrop`. */
export function terrainV(u: number, s: number): number {
  const a = Math.abs(u) - HALF_WIDTH;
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
