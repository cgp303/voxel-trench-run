import { FORWARD_SPEED, INTRO_CLEAR_M, MAX_LATERAL_SPEED, MAX_VERTICAL_SPEED } from '../config/constants.ts';
import { Rng } from '../util/Rng.ts';
import { TRENCH_WIDTH, floorDrop, pinchedBetween, rimHeight, slopeWidth } from './TrenchPath.ts';
import { ZONE_MARGIN, type ZoneMap } from './Zones.ts';

export type ObstacleKind = 'bar' | 'partial' | 'gate' | 'solid' | 'tunnel';

/** Solid shape in the trench frame: lateral u0..u1, height v0..v1 (relative to the rim-level path, like the ship's v). */
export interface Rect {
  u0: number;
  u1: number;
  v0: number;
  v1: number;
  /** Filled as a hexagonal beam (pointed fore and aft) rather than a box. */
  hex?: boolean;
}

/** Destructible voxels: cell (i, j, k) covers u in [u0+i, u0+i+1), v in [v0+j, v0+j+1) and s in [obstacle.s0+k, +1). */
export interface CellGrid {
  u0: number;
  v0: number;
  nu: number;
  nv: number;
  ns: number;
  alive: Uint8Array;
  /** Live cells in each (i, j) column over all layers, for quick ship collision. */
  cols: Uint8Array;
  count: number;
}

export interface Obstacle {
  id: number;
  kind: ObstacleKind;
  /** No opening: the ship can't pass until enough of it has been shot away. */
  blocking: boolean;
  /** Distance range along the path occupied by the slab. */
  s0: number;
  s1: number;
  grid: CellGrid;
  /** Bumped whenever cells are destroyed, so the world knows to rebuild the mesh. */
  revision: number;
  /** Centre of a guaranteed clear opening (the player's route through); meaningless for blocking obstacles. */
  gu: number;
  gv: number;
  /** Tunnel sections only: half the width and height of the opening centred on (gu, gv); its inside faces are drawn darker with a centre stripe. */
  gap?: { halfW: number; halfH: number };
  /** Tunnel sections only: the first section is the entrance, the last one the exit. */
  tunnelPart?: 'start' | 'end';
  /** Beams only: true if the clear way is below the beam, false if above. */
  passUnder?: boolean;
}

export interface ObstacleParams {
  enabled: boolean;
  minWall: number;
  spacing: number;
  density: number;
  /** Tunnels: long sheer stretches roofed over with a rectangular opening to fly through. */
  tunnels: boolean;
  /** Chance that a slot starts a tunnel (when the trench is suitable). */
  tunnelChance: number;
  /** Size of the opening in metres; smaller is harder. */
  tunnelGapWidth: number;
  tunnelGapHeight: number;
  /** Tunnel length in metres. */
  tunnelLength: number;
  /** Stretches kept free of obstacles (for turret arrays and dogfights). */
  zones: ZoneMap;
}

/** Bumped whenever obstacle settings change, so the world rebuilds its field. */
export let obstacleVersion = 0;
export function bumpObstacles(): void {
  obstacleVersion++;
}

export const SHIP_RADIUS = 1.5;
const HALF = TRENCH_WIDTH / 2;
const THICKNESS = 3;
const BAR_HEIGHT = 4;
/** Hexagonal beams are chunkier than the plain bars of partial barriers. */
const HEX_HEIGHT = 6;
const HEX_LENGTH = 6;
/** Plain blocking slabs are a little thicker than ordinary barriers. */
const SOLID_LENGTH = 4;
/** Voxel size in metres; every dimension of an obstacle is a whole number of cells along s. */
const CELL = 1;
/** Chance that an obstacle is a blocker that has to be shot open. */
const BLOCK_CHANCE = 0.12;
/** Half the clear opening; 2 * GAP_HALF comfortably exceeds the ship's diameter. */
const GAP_HALF = 4.5;
/** Full gates get a much taller slot. */
const GATE_GAP_HALF = 8.5;
/** Barriers overlap the walls by this much so no seam shows. */
const EMBED = 1;
/** Slabs reach this far above the rim, past the ship's ceiling. */
const ABOVE_RIM = 3;
/** Fraction of the ship's top speeds assumed when deciding whether one opening can be reached from the last. */
const REACH = 0.5;
const FIRST_AT = 150;
/** A tunnel is built from overlapping sections so it follows the bends of the path: each section is this long, and starts this far after the last. */
const TUNNEL_SECTION = 6;
const TUNNEL_STEP = 5;
/** Open trench left after a tunnel before the next obstacle. */
const TUNNEL_EXIT_CLEAR = 40;
/** Beam runs in low-walled stretches: chance a slot starts one, most beams in a run, their spacing (m) and the lowest wall they fit. */
const BEAM_RUN_CHANCE = 0.7;
const BEAM_RUN_MAX = 6;
const BEAM_RUN_SPACING = 30;
const BEAM_MIN_WALL = 18;

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

/**
 * Deterministic barriers along the path, generated lazily in order. Each barrier has a clear opening, and openings are
 * chosen within what the ship can fly between at the distance separating them, so any sequence is passable.
 */
export class ObstacleField {
  private readonly rng: Rng;
  private readonly list: Obstacle[] = [];
  private slot = 0;
  private lastS = 0;
  private lastU = 0;
  private lastV = 4;
  /** Nothing else is generated before this distance (the end of the last tunnel). */
  private nextFree = 0;
  /** Counts down to give extra obstacles (tunnel sections, beam runs) unique negative ids. */
  private extraSeq = 0;

  private readonly params: ObstacleParams;

  public get zones(): ZoneMap {
    return this.params.zones;
  }

  constructor(seed: number, params: ObstacleParams) {
    this.params = params;
    this.rng = new Rng(seed ^ 0x5bd1e995);
  }

  /** Obstacles whose slab overlaps [from, to]. */
  public range(from: number, to: number): Obstacle[] {
    if (!this.params.enabled) return [];
    this.ensure(to);
    let lo = 0;
    let hi = this.list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.list[mid].s1 < from) lo = mid + 1;
      else hi = mid;
    }
    const out: Obstacle[] = [];
    for (let i = lo; i < this.list.length && this.list[i].s0 <= to; i++) out.push(this.list[i]);
    return out;
  }

  private ensure(to: number): void {
    while (FIRST_AT + this.slot * this.params.spacing <= to + this.params.spacing) {
      const centre = FIRST_AT + (this.slot + this.rng.range(0, 0.4)) * this.params.spacing;
      this.generate(this.slot, centre);
      this.slot++;
    }
  }

  private generate(id: number, s: number): void {
    const roll = this.rng.next();
    const kindRoll = this.rng.next();
    const blockRoll = this.rng.next();
    const tunnelRoll = this.rng.next();
    if (s < this.nextFree || s < INTRO_CLEAR_M) return;
    if (pinchedBetween(s - 6, s + 6, ZONE_MARGIN)) return;
    if (this.params.zones.overlaps(s - 6, s + 6, ZONE_MARGIN)) return;
    if (this.params.tunnels && tunnelRoll < this.params.tunnelChance && this.buildTunnel(s)) return;
    if (roll > this.params.density) return;
    if (!this.fits(s)) {
      this.buildBeamRun(s);
      return;
    }
    const order: ObstacleKind[] = kindRoll < 0.4 ? ['bar', 'partial', 'gate'] : kindRoll < 0.7 ? ['partial', 'bar', 'gate'] : ['gate', 'bar', 'partial'];
    const floor = -floorDrop(s);
    const top = rimHeight(s);
    if (blockRoll < BLOCK_CHANCE) {
      // A blocker leaves the flight chain untouched: it has to be shot, so nothing is assumed about where the ship ends up.
      this.list.push(this.buildBlocker(id, s, floor, top, order[0] === 'bar'));
      return;
    }
    const ds = s - this.lastS;
    const ru = REACH * MAX_LATERAL_SPEED * ds / FORWARD_SPEED;
    const rv = REACH * MAX_VERTICAL_SPEED * ds / FORWARD_SPEED;
    for (const kind of order) {
      const o = this.build(kind, id, s, floor, top, ru, rv);
      if (!o) continue;
      this.list.push(o);
      this.lastS = s;
      this.lastU = o.gu;
      this.lastV = o.gv;
      return;
    }
  }

  /**
   * A tunnel starting at `s0`: the whole trench cross-section is filled except a rectangular opening, built as overlapping
   * sections each framed on its own part of the path. The opening is fixed in the path frame with its edges on whole-cell
   * lines, so every section agrees exactly and the lining has no steps. Returns false, building nothing, if the trench
   * isn't sheer and tall enough along its whole length for the opening to sit clear of both floor and rim.
   */
  private buildTunnel(s0: number): boolean {
    const length = this.params.tunnelLength;
    if (this.params.zones.overlaps(s0 - 6, s0 + length + TUNNEL_SECTION + TUNNEL_EXIT_CLEAR, ZONE_MARGIN)) return false;
    if (pinchedBetween(s0 - 6, s0 + length + TUNNEL_SECTION + TUNNEL_EXIT_CLEAR, ZONE_MARGIN)) return false;
    const gw = Math.round(this.params.tunnelGapWidth);
    const gh = Math.round(this.params.tunnelGapHeight);
    let floorMax = -Infinity;
    let rimMin = Infinity;
    for (let x = s0 - 6; x <= s0 + length + TUNNEL_SECTION + 6; x += 4) {
      if (slopeWidth(x) > 0.5 || rimHeight(x) + floorDrop(x) < this.params.minWall) return false;
      floorMax = Math.max(floorMax, -floorDrop(x));
      rimMin = Math.min(rimMin, rimHeight(x));
    }
    // Edges of the opening: as close to where the ship last was as the walls and the floor/rim allow.
    const uMin = Math.ceil(-HALF + 1);
    const uMax = Math.floor(HALF - 1 - gw);
    const vMin = Math.ceil(floorMax);
    const vMax = Math.floor(rimMin - gh);
    if (uMax < uMin || vMax < vMin) return false;
    const uL = clamp(Math.round(this.lastU - gw / 2), uMin, uMax);
    const vB = clamp(Math.round(this.lastV - gh / 2), vMin, vMax);
    const gu = uL + gw / 2;
    const gv = vB + gh / 2;

    const wide = HALF + EMBED;
    const chamfer = Math.max(1, Math.round(Math.min(gw, gh) * 0.3));
    for (let k = 0; k * TUNNEL_STEP < length; k++) {
      const sc = s0 + k * TUNNEL_STEP + TUNNEL_SECTION / 2;
      const start = -floorDrop(sc) - EMBED;
      const end = rimHeight(sc) + ABOVE_RIM;
      const rects: Rect[] = [
        { u0: -wide, u1: uL, v0: start, v1: end },
        { u0: uL + gw, u1: wide, v0: start, v1: end },
        { u0: uL, u1: uL + gw, v0: start, v1: vB },
        { u0: uL, u1: uL + gw, v0: vB + gh, v1: end },
      ];
      // Cut the opening's corners with stepped diagonals to make it octagonal.
      for (let r = 0; r < chamfer; r++) {
        const w = chamfer - r;
        rects.push(
          { u0: uL, u1: uL + w, v0: vB + r, v1: vB + r + 1 },
          { u0: uL + gw - w, u1: uL + gw, v0: vB + r, v1: vB + r + 1 },
          { u0: uL, u1: uL + w, v0: vB + gh - r - 1, v1: vB + gh - r },
          { u0: uL + gw - w, u1: uL + gw, v0: vB + gh - r - 1, v1: vB + gh - r },
        );
      }
      const o = makeObstacle(--this.extraSeq, 'tunnel', false, sc, TUNNEL_SECTION, rects.filter((r) => r.u1 - r.u0 > 0.1 && r.v1 - r.v0 > 0.1), gu, gv);
      o.gap = { halfW: gw / 2, halfH: gh / 2 };
      if (k === 0) o.tunnelPart = 'start';
      else if ((k + 1) * TUNNEL_STEP >= length) o.tunnelPart = 'end';
      this.list.push(o);
    }
    this.lastS = s0 + length;
    this.lastU = gu;
    this.lastV = gv;
    this.nextFree = s0 + length + TUNNEL_EXIT_CLEAR;
    return true;
  }

  /**
   * In stretches where the walls are too low for the usual barriers, a run of 1-6 horizontal beams, each with a clear way
   * under or over it. The run stops early where the trench is no longer sheer or tall enough.
   */
  private buildBeamRun(s0: number): void {
    if (this.rng.next() > BEAM_RUN_CHANCE) return;
    const count = 1 + Math.floor(this.rng.next() * BEAM_RUN_MAX);
    let s = s0;
    for (let k = 0; k < count; k++, s += BEAM_RUN_SPACING) {
      if (!this.fitsBeam(s) || this.params.zones.overlaps(s - 6, s + 6, ZONE_MARGIN) || pinchedBetween(s - 6, s + 6, ZONE_MARGIN)) break;
      const ds = s - this.lastS;
      const ru = REACH * MAX_LATERAL_SPEED * ds / FORWARD_SPEED;
      const rv = REACH * MAX_VERTICAL_SPEED * ds / FORWARD_SPEED;
      const o = this.build('bar', --this.extraSeq, s, -floorDrop(s), rimHeight(s), ru, rv);
      if (!o) break;
      this.list.push(o);
      this.lastS = s;
      this.lastU = o.gu;
      this.lastV = o.gv;
      this.nextFree = s + BEAM_RUN_SPACING;
    }
  }

  /** A beam only needs a sheer trench tall enough to fly under or over it. */
  private fitsBeam(s: number): boolean {
    for (let x = s - HEX_LENGTH / 2 - 3; x <= s + HEX_LENGTH / 2 + 3; x += 3) {
      if (slopeWidth(x) > 0.5 || rimHeight(x) + floorDrop(x) < BEAM_MIN_WALL) return false;
    }
    return true;
  }

  /** The wall must be sheer and tall enough for the whole slab (plus a margin), not just its centre. */
  private fits(s: number): boolean {
    for (let x = s - THICKNESS / 2 - 6; x <= s + THICKNESS / 2 + 6; x += 3) {
      if (slopeWidth(x) > 0.5 || rimHeight(x) + floorDrop(x) < this.params.minWall) return false;
    }
    return true;
  }

  /** A value in [lo, hi] within `reach` of `centre`, or null if the two ranges don't meet. */
  private pick(lo: number, hi: number, centre: number, reach: number): number | null {
    const a = Math.max(lo, centre - reach);
    const b = Math.min(hi, centre + reach);
    return a > b ? null : this.rng.range(a, b);
  }

  /** A wall across the whole trench: a plain slab, or a stack of hexagonal beams. */
  private buildBlocker(id: number, s: number, floor: number, top: number, hex: boolean): Obstacle {
    const wide = HALF + EMBED;
    const rects: Rect[] = [];
    const start = floor - EMBED;
    const end = top + ABOVE_RIM;
    if (hex) {
      for (let v = start; v < end; v += HEX_HEIGHT) rects.push({ u0: -wide, u1: wide, v0: v, v1: v + HEX_HEIGHT, hex: true });
    } else {
      rects.push({ u0: -wide, u1: wide, v0: start, v1: end });
    }
    return makeObstacle(id, hex ? 'bar' : 'solid', true, s, hex ? HEX_LENGTH : SOLID_LENGTH, rects, 0, 0);
  }

  private build(kind: ObstacleKind, id: number, s: number, floor: number, top: number, ru: number, rv: number): Obstacle | null {
    const maxU = HALF - GAP_HALF;
    const wide = HALF + EMBED;
    const rects: Rect[] = [];
    let gu: number | null;
    let gv: number | null;
    let passUnder: boolean | undefined;
    if (kind === 'bar') {
      // A hexagonal beam across the trench with a clear way under or over it.
      const under = this.rng.next() < 0.5;
      passUnder = under;
      gu = this.pick(-maxU, maxU, this.lastU, ru);
      gv = under
        ? this.pick(floor + GAP_HALF, top - GAP_HALF - HEX_HEIGHT, this.lastV, rv)
        : this.pick(floor + GAP_HALF + HEX_HEIGHT, top - GAP_HALF, this.lastV, rv);
      if (gu === null || gv === null) return null;
      const v0 = under ? gv + GAP_HALF : gv - GAP_HALF - HEX_HEIGHT;
      rects.push({ u0: -wide, u1: wide, v0, v1: v0 + HEX_HEIGHT, hex: true });
    } else if (kind === 'partial') {
      // A bar from one wall that stops short, leaving the other side open at any height.
      const reach = HALF - GAP_HALF - 3;
      gu = this.pick(-reach, reach, this.lastU, ru);
      gv = this.pick(floor + SHIP_RADIUS + 1, top, this.lastV, rv);
      if (gu === null || gv === null) return null;
      const side = this.rng.next() < 0.5 ? -1 : 1;
      const v0 = this.rng.range(floor + 1, top - BAR_HEIGHT - 1);
      const edge = gu + side * GAP_HALF;
      rects.push({ u0: Math.min(edge, side * wide), u1: Math.max(edge, side * wide), v0, v1: v0 + BAR_HEIGHT });
    } else {
      // A full wall with a tall slot spanning the whole trench width, so only the height has to be matched.
      gu = this.lastU;
      gv = this.pick(floor + GATE_GAP_HALF, top - GATE_GAP_HALF, this.lastV, rv);
      if (gv === null) return null;
      rects.push(
        { u0: -wide, u1: wide, v0: floor - EMBED, v1: gv - GATE_GAP_HALF },
        { u0: -wide, u1: wide, v0: gv + GATE_GAP_HALF, v1: top + ABOVE_RIM },
      );
    }
    const made = makeObstacle(id, kind, false, s, kind === 'bar' ? HEX_LENGTH : THICKNESS, rects.filter((r) => r.u1 - r.u0 > 0.1 && r.v1 - r.v0 > 0.1), gu, gv);
    made.passUnder = passUnder;
    return made;
  }
}

function makeObstacle(id: number, kind: ObstacleKind, blocking: boolean, s: number, length: number, rects: Rect[], gu: number, gv: number): Obstacle {
  const s0 = s - length / 2;
  return { id, kind, blocking, s0, s1: s0 + length, grid: makeGrid(rects, length), revision: 0, gu, gv };
}

/** Fills the cell grid: a cell is solid when its centre is inside a box, or inside a hexagonal beam's outline. */
function makeGrid(rects: Rect[], length: number): CellGrid {
  const u0 = Math.floor(Math.min(...rects.map((r) => r.u0)));
  const v0 = Math.floor(Math.min(...rects.map((r) => r.v0)));
  const nu = Math.ceil(Math.max(...rects.map((r) => r.u1))) - u0;
  const nv = Math.ceil(Math.max(...rects.map((r) => r.v1))) - v0;
  const ns = Math.round(length / CELL);
  const alive = new Uint8Array(nu * nv * ns);
  const cols = new Uint8Array(nu * nv);
  let count = 0;
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const u = u0 + i + 0.5;
      const v = v0 + j + 0.5;
      for (const r of rects) {
        if (u < r.u0 || u > r.u1 || v < r.v0 || v > r.v1) continue;
        const dy = Math.abs(v - (r.v0 + r.v1) / 2);
        const hy = (r.v1 - r.v0) / 2;
        for (let k = 0; k < ns; k++) {
          const z = Math.abs(k + 0.5 - ns / 2);
          // Hexagon in (s, v): full length at the middle, half length at the flat top and bottom.
          if (r.hex && z > (ns / 2) * (1 - 0.5 * (dy / hy))) continue;
          const at = (k * nv + j) * nu + i;
          if (alive[at]) continue;
          alive[at] = 1;
          cols[j * nu + i]++;
          count++;
        }
      }
    }
  }
  return { u0, v0, nu, nv, ns, alive, cols, count };
}

export interface FlightBounds {
  minU: number;
  maxU: number;
  minV: number;
  maxV: number;
}

/** Walls can be shot or smashed away, including full-width blockers; beams (across the trench or part way) and tunnels cannot. */
export function destructible(o: Obstacle): boolean {
  return o.blocking || o.kind === 'solid' || o.kind === 'gate';
}

/** True if any live cell lies within `radius` of (u, v), whatever its depth. */
export function blockedAt(o: Obstacle, u: number, v: number, radius: number): boolean {
  const g = o.grid;
  const i0 = Math.max(0, Math.floor(u - radius - g.u0));
  const i1 = Math.min(g.nu - 1, Math.floor(u + radius - g.u0));
  const j0 = Math.max(0, Math.floor(v - radius - g.v0));
  const j1 = Math.min(g.nv - 1, Math.floor(v + radius - g.v0));
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (g.cols[j * g.nu + i] > 0) return true;
  return false;
}

/** Vertical distance (m) from height `v` to the nearest live cell of the obstacle, whatever the sideways position; Infinity if it is empty. */
export function verticalGap(o: Obstacle, v: number): number {
  const g = o.grid;
  let best = Infinity;
  for (let j = 0; j < g.nv; j++) {
    let solid = false;
    for (let i = 0; i < g.nu && !solid; i++) solid = g.cols[j * g.nu + i] > 0;
    if (!solid) continue;
    const cv = g.v0 + j;
    best = Math.min(best, Math.max(cv - v, 0, v - (cv + 1)));
  }
  return best;
}

/** Gap (m) between a ship of `radius` at (u, v) and the nearest live cell within `reach` of it; `reach` if there is none. */
export function clearance(o: Obstacle, u: number, v: number, radius: number, reach: number): number {
  const g = o.grid;
  const r = radius + reach;
  const i0 = Math.max(0, Math.floor(u - r - g.u0));
  const i1 = Math.min(g.nu - 1, Math.floor(u + r - g.u0));
  const j0 = Math.max(0, Math.floor(v - r - g.v0));
  const j1 = Math.min(g.nv - 1, Math.floor(v + r - g.v0));
  let best = reach;
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      if (g.cols[j * g.nu + i] <= 0) continue;
      const cu = g.u0 + i;
      const cv = g.v0 + j;
      const du = Math.max(cu - u, 0, u - (cu + 1));
      const dv = Math.max(cv - v, 0, v - (cv + 1));
      best = Math.min(best, Math.hypot(du, dv) - radius);
    }
  }
  return Math.max(0, best);
}

/** Fraction (0..1) of the ship's square footprint at (u, v) that lies inside the tunnel opening of `o`. */
export function holeOverlap(o: Obstacle, u: number, v: number, radius: number): number {
  if (!o.gap) return 0;
  const w = Math.min(u + radius, o.gu + o.gap.halfW) - Math.max(u - radius, o.gu - o.gap.halfW);
  const h = Math.min(v + radius, o.gv + o.gap.halfH) - Math.max(v - radius, o.gv - o.gap.halfH);
  return w > 0 && h > 0 ? (w * h) / (4 * radius * radius) : 0;
}

const SLIDE_DIRECTIONS: Array<[number, number]> = [[0, 1], [0, -1], [1, 0], [-1, 0], [0.7071, 0.7071], [-0.7071, 0.7071], [0.7071, -0.7071], [-0.7071, -0.7071]];

/**
 * Nearest legal position outside the obstacle's live cells (the ship slides along the face to it); null if the ship isn't
 * touching, or 'stop' if there is nowhere to slide to because the obstacle blocks the whole trench.
 */
export function pushOut(o: Obstacle, u: number, v: number, b: FlightBounds): { u: number; v: number } | 'stop' | null {
  const R = SHIP_RADIUS;
  if (!blockedAt(o, u, v, R)) return null;
  for (let d = 0.5; d <= 90; d += 0.5) {
    for (const [dx, dy] of SLIDE_DIRECTIONS) {
      const cu = u + dx * d;
      const cv = v + dy * d;
      if (cu < b.minU || cu > b.maxU || cv < b.minV || cv > b.maxV) continue;
      if (!blockedAt(o, cu, cv, R)) return { u: cu, v: cv };
    }
  }
  return 'stop';
}

/** Distance along the path of the first live cell on the line (u, v) between s0 and s1, or null. */
export function firstHit(o: Obstacle, u: number, v: number, s0: number, s1: number): number | null {
  const g = o.grid;
  const i = Math.floor(u - g.u0);
  const j = Math.floor(v - g.v0);
  if (i < 0 || i >= g.nu || j < 0 || j >= g.nv || g.cols[j * g.nu + i] === 0) return null;
  const from = Math.max(s0, o.s0);
  const to = Math.min(s1, o.s1);
  for (let s = from; s <= to + 0.25; s += 0.25) {
    const k = Math.floor(Math.min(s, o.s1 - 1e-6) - o.s0);
    if (k >= 0 && k < g.ns && g.alive[(k * g.nv + j) * g.nu + i]) return Math.min(s, to);
  }
  return null;
}

/** True if the cell containing (u, v, s) is live. */
export function cellAt(o: Obstacle, u: number, v: number, s: number): boolean {
  const g = o.grid;
  const i = Math.floor(u - g.u0);
  const j = Math.floor(v - g.v0);
  const k = Math.floor(s - o.s0);
  if (i < 0 || i >= g.nu || j < 0 || j >= g.nv || k < 0 || k >= g.ns) return false;
  return g.alive[(k * g.nv + j) * g.nu + i] === 1;
}

/**
 * Destroys live cells within `radius` (across the trench) and `depth` (along it) of a point, i.e. a cylinder along the path;
 * returns their centres as (u, v, s) triples.
 */
export function destroyBall(o: Obstacle, u: number, v: number, s: number, radius: number, depth = radius): Array<[number, number, number]> {
  const g = o.grid;
  const out: Array<[number, number, number]> = [];
  const i0 = Math.max(0, Math.floor(u - radius - g.u0));
  const i1 = Math.min(g.nu - 1, Math.floor(u + radius - g.u0));
  const j0 = Math.max(0, Math.floor(v - radius - g.v0));
  const j1 = Math.min(g.nv - 1, Math.floor(v + radius - g.v0));
  const k0 = Math.max(0, Math.floor(s - depth - o.s0));
  const k1 = Math.min(g.ns - 1, Math.floor(s + depth - o.s0));
  for (let k = k0; k <= k1; k++) {
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const at = (k * g.nv + j) * g.nu + i;
        if (!g.alive[at]) continue;
        const cu = g.u0 + i + 0.5;
        const cv = g.v0 + j + 0.5;
        const cs = o.s0 + k + 0.5;
        if (Math.hypot(cu - u, cv - v) > radius || Math.abs(cs - s) > depth) continue;
        g.alive[at] = 0;
        g.cols[j * g.nu + i]--;
        g.count--;
        out.push([cu, cv, cs]);
      }
    }
  }
  if (out.length) o.revision++;
  return out;
}

