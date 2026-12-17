import { Rng } from '../util/Rng.ts';
import { valleyBlend } from './TrenchPath.ts';

/** 'turret': kept clear of obstacles and filled with wall turrets. 'quiet': kept clear of both, for dogfights. */
export type ZoneKind = 'turret' | 'quiet';

export interface Zone {
  s0: number;
  s1: number;
  kind: ZoneKind;
}

export interface ZoneParams {
  /** Chance that a block has a turret zone, and (of the remainder) a quiet zone. */
  turretChance: number;
  quietChance: number;
  /** Average zone length in metres. */
  length: number;
}

/** Obstacles keep this far clear of either end of a zone. */
export const ZONE_MARGIN = 40;
const BLOCK = 800;
const EDGE = 50;
/** Fraction of a zone that must be sheer-walled, so zones aren't wasted on valleys. */
const MIN_SHEER = 0.7;

/**
 * Deterministic stretches of trench set aside from the seed alone, at most one per block. Obstacle generation and turret
 * placement both read the same map, so they agree however far ahead each has looked.
 */
export class ZoneMap {
  private readonly seed: number;
  private readonly params: ZoneParams;
  private readonly cache = new Map<number, Zone | null>();

  constructor(seed: number, params: ZoneParams) {
    this.seed = seed;
    this.params = params;
  }

  private block(i: number): Zone | null {
    if (this.cache.has(i)) return this.cache.get(i) ?? null;
    const rng = new Rng((this.seed ^ Math.imul(i + 1, 0x9e3779b1)) >>> 0);
    const roll = rng.next();
    const lengthRoll = rng.range(0.67, 1.33);
    const startRoll = rng.next();
    let zone: Zone | null = null;
    const kind: ZoneKind | null = roll < this.params.turretChance ? 'turret' : roll < this.params.turretChance + this.params.quietChance ? 'quiet' : null;
    if (kind) {
      const length = Math.min(BLOCK - 2 * EDGE, this.params.length * lengthRoll);
      const s0 = i * BLOCK + EDGE + startRoll * (BLOCK - 2 * EDGE - length);
      let sheer = 0;
      let total = 0;
      for (let s = s0; s <= s0 + length; s += 10, total++) if (valleyBlend(s) <= 0.003) sheer++;
      if (sheer / total >= MIN_SHEER) zone = { s0, s1: s0 + length, kind };
    }
    this.cache.set(i, zone);
    return zone;
  }

  /** True if [from, to], widened by `margin`, touches any zone. */
  public overlaps(from: number, to: number, margin = 0): boolean {
    for (let i = Math.floor((from - margin) / BLOCK); i <= Math.floor((to + margin) / BLOCK); i++) {
      const z = i < 0 ? null : this.block(i);
      if (z && z.s0 - margin <= to && z.s1 + margin >= from) return true;
    }
    return false;
  }

  /** The zone of the given kind containing `s`, if any. */
  public at(s: number, kind: ZoneKind): Zone | null {
    const z = s < 0 ? null : this.block(Math.floor(s / BLOCK));
    return z && z.kind === kind && s >= z.s0 && s <= z.s1 ? z : null;
  }
}
