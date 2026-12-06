import * as THREE from 'three';
import { Rng } from '../util/Rng.ts';

/** Trench dimensions in metres (voxel size is 0.5 m). */
export const VOXEL = 0.5;
export const TRENCH_WIDTH = 30;
export const PLATEAU_WIDTH = 260;

const STEP = 1;
const MAX_CURVATURE = 0.0035;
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
