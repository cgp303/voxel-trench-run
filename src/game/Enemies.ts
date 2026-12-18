import * as THREE from 'three';
import { FORWARD_SPEED, MAX_LATERAL_SPEED, MAX_VERTICAL_SPEED } from '../config/constants.ts';
import { settings } from '../config/settings.ts';
import { blockedAt, destructible, type Obstacle, type ObstacleField } from '../trench/Obstacles.ts';
import { halfWidth, newFrame, rimHeight, slopeWidth, terrainV, type TrenchPath } from '../trench/TrenchPath.ts';
import { loadVox, meshVox, extractMuzzles } from '../voxel/VoxModel.ts';
import { EnemyBars, type BarState } from './EnemyBars.ts';
import { EnemyShadow } from './EnemyShadow.ts';
import { Wreckage, splitVox, WRECK_PIECES } from './Wreckage.ts';
import type { EnemyShot } from './EnemyLasers.ts';

/** Wingspan in metres, twice the player's ship (about 3 m across). The voxel size is derived from it. */
export const ENEMY_SPAN = 6;
/** Collision / avoidance radius in metres. */
const RADIUS = 3.2;
/** Set to false if the model's nose turns out to be at the low-x end. */
const NOSE_AT_HIGH_X = false;

const MAX_ENEMIES = 8;
/** Farthest the enemy stays ahead of the player once it has been introduced. */
const MAX_GAP = 300;
const MIN_GAP = 18;
/** Where an enemy appears, near the edge of the streamed trench, and how fast the player closes on it. */
const INTRO_GAP = 650;
const INTRO_CLOSE_SPEED = 60;
/** Limits on the gap's rate of change (m/s) and its acceleration (m/s^2). */
const GAP_SPEED = 45;
const GAP_ACCEL = 18;
const RESPONSE = 5;
/** How far ahead (m) it looks for terrain to climb and for obstacles to dodge. */
const OBSTACLE_LOOK = 170;
/**
 * Terrain is read as an envelope over a long look-ahead: a feature `l` metres ahead only needs the ship to be CLIMB * l
 * higher than it, so a rising wall is met with a steady ramp begun early, not a late leap. The ceiling (rim) works the
 * same way with DESCENT, and the usable width narrows at LATERAL_CLOSE.
 */
const V_LOOK_MAX = 300;
const V_LOOK_STEP = 10;
const CLIMB = 0.18;
const DESCENT = 0.18;
const LATERAL_LOOK_MAX = 250;
const LATERAL_LOOK_STEP = 25;
const LATERAL_CLOSE = 0.05;
/** Cap on the ship's vertical acceleration (m/s^2), so velocity never snaps. */
const V_ACCEL = 30;
/** Slack (m) allowed when judging if the ship can still climb to the terrain ahead, and the lateral step used to retreat inboard. */
const SAFE_SLACK = 0.5;
const INBOARD_STEP = 1.5;
/** Formation drops to single file if the terrain under a slot differs from the leader's by more than this (m) within FOOTPRINT_LOOK. */
const FOOTPRINT_STEP = 8;
const FOOTPRINT_LOOK = 200;
/** Fastest a pair of ships can be eased apart (m/s). */
const SEPARATE_RATE = 25;
const FLOOR_MARGIN = 2.4;
const CEILING_ALLOWANCE = 2.5;
/** Fraction of the bank width the enemy will wander across. */
const BANK_USE = 0.85;
/** Silhouette against the sun: fully dark beyond SILHOUETTE_FAR, normal colour inside SILHOUETTE_NEAR. */
const SILHOUETTE_NEAR = 150;
const SILHOUETTE_FAR = 320;
const SILHOUETTE_COLOR = new THREE.Color(0x0a0212);
/** Enemies only fire from at least this far ahead of the player (m), which leaves time to dodge, and no farther than FIRE_MAX_GAP. */
const FIRE_MIN_GAP = 40;
const FIRE_MAX_GAP = 320;
/** Volleys per burst (min, max), seconds between volleys, and the pause between bursts (min, max seconds). */
const BURST_VOLLEYS = [3, 10];
const VOLLEY_INTERVAL = 0.3;
const BURST_PAUSE = [1.5, 3];
/**
 * Wall blasting: an enemy only blasts full-width walls (anything else it dodges). It sees one BLAST_FAR..BLAST_NEAR metres
 * ahead, flips so its guns face forward and keeps firing until it is through the wall (BLAST_CLEAR metres past it), then
 * flips back.
 */
const BLAST_FAR = 190;
const BLAST_NEAR = 70;
const BLAST_CLEAR = 6;
const BLAST_INTERVAL = 0.2;
const FLIP_RATE = 7;
/** Wall-breaking bolts travel this much faster than the enemy, and live this long (s). */
const BLAST_BOLT_SPEED = 220;
const BLAST_BOLT_LIFE = 1.2;

/** Damage model: hit points, per player bolt, per obstacle collision (with a grace period), and the bolt hit radius (m). */
const MAX_HEALTH = 100;
const BOLT_DAMAGE = 5;
const COLLISION_DAMAGE = 50;
const COLLISION_GRACE = 0.8;
const COLLISION_RADIUS = 2.2;
const HIT_RADIUS = 3.2;
/** How long the life bar shows after a hit (s), and how high above the ship it floats (m). */
const BAR_TIME = 1.6;
/** How long a hit ship flashes white, and how far over 1 its colour is pushed so it saturates to white. */
const HIT_FLASH_S = 0.09;
const FLASH_BOOST = 5;
const BAR_LIFT = 2.6;

/**
 * Formations. Followers keep a slot relative to their leader: a pair flies side by side, three fly in a V with the leader
 * VEE_LEAD metres ahead. When obstacles or a narrow trench ahead won't let them fly abreast they line up single file,
 * FILE_GAP metres apart. MIN_SEP is the closest any two ships may ever be.
 */
interface Slot {
  du: number;
  dg: number;
}
const PAIR_SLOTS: Slot[] = [{ du: 10, dg: 0 }];
const VEE_SLOTS: Slot[] = [{ du: -9, dg: -12 }, { du: 9, dg: -12 }];
const FILE_GAP = 14;
const FILE_LOOK_BEHIND = 40;
const FILE_HOLD = 1;
const SLOT_U_RATE = 14;
const SLOT_G_RATE = 20;
const MIN_SEP = 8;
/** A ship blocks another's line of fire if it is within this lateral / vertical distance of the shot lane. */
const SIGHT_LANE = 5.5;
const SIGHT_HEIGHT = 4;
const SIGHT_AHEAD = 60;

interface Formation {
  members: Enemy[];
  fileHold: number;
}

function slotsFor(count: number): Slot[] {
  return count === 2 ? PAIR_SLOTS : count === 3 ? VEE_SLOTS : [];
}

const clamp = THREE.MathUtils.clamp;
const AXIS_X = new THREE.Vector3(1, 0, 0);

/** Half the model's wingspan plus room for banking: the wing tips must stay clear of the walls and banks. */
const WING = 3.6;

/** Widest lateral offset at which the whole ship is still inside the trench at distance s. */
function sideLimit(s: number): number {
  return halfWidth(s) + slopeWidth(s) * 0.9 - WING;
}

/** Distances ahead (m) the enemy checks for the trench narrowing, so it moves inboard before a valley closes into a trench. */
const WIDTH_LOOK = [0, 25, 50, 75, 100, 125, 150];

/** Highest terrain under the ship's width at (u, s), so a wing tip never ends up inside a bank. */
function floorAt(u: number, s: number): number {
  return Math.max(terrainV(u - WING, s), terrainV(u, s), terrainV(u + WING, s));
}

/** Lowest height at s that still lets a ship climbing at CLIMB clear the terrain ahead at lateral offset u. */
function floorEnvelope(u: number, s: number): number {
  let need = -Infinity;
  for (let l = 0; l <= V_LOOK_MAX; l += V_LOOK_STEP) need = Math.max(need, floorAt(u, s + l) - CLIMB * l);
  return need;
}

/** Highest height at s from which a ship descending at DESCENT still gets under the rim ahead. */
function ceilingEnvelope(s: number): number {
  let room = Infinity;
  for (let l = 0; l <= V_LOOK_MAX; l += V_LOOK_STEP) room = Math.min(room, rimHeight(s + l) + CEILING_ALLOWANCE + DESCENT * l);
  return room;
}

/** Usable lateral reach at s, allowing for the trench narrowing ahead no faster than the ship can move inboard. */
function lateralReach(s: number): number {
  let reach = Infinity;
  for (let l = 0; l <= LATERAL_LOOK_MAX; l += LATERAL_LOOK_STEP) {
    reach = Math.min(reach, Math.max(0, sideLimit(s + l) - slopeWidth(s + l) * (0.9 - BANK_USE)) + LATERAL_CLOSE * l);
  }
  return Math.max(0, reach - 1);
}

class Enemy {
  public gap = INTRO_GAP;
  public gapVel = -INTRO_CLOSE_SPEED;
  public u = 0;
  public v = 20;
  public velU = 0;
  public velV = 0;
  public intro = true;
  public health = MAX_HEALTH;
  /** Seconds left that the life bar stays visible, and seconds left in which collisions can't hurt again. */
  public hitBar = 0;
  public grace = 0;
  /** Seconds left in which the ship is drawn flash-white after a hit. */
  public flash = 0;
  /** True once `pos` holds a real world position (so bolts can't hit an enemy sitting at the origin). */
  public placed = false;
  public readonly pos = new THREE.Vector3();
  public readonly vel = new THREE.Vector3();
  /** Formation: the ship this one follows (null for a leader), its current and wanted slot offsets. */
  public leader: Enemy | null = null;
  public slotU = 0;
  public slotG = 0;
  public wantU = 0;
  public wantG = 0;
  /** For a leader: lateral room its followers need either side, and how far behind it they sit. */
  public spreadL = 0;
  public spreadR = 0;
  public backDepth = 0;
  private targetGap = 120;
  private retarget = 0;
  private t = Math.random() * 100;
  private readonly p = [Math.random() * 6.3, Math.random() * 6.3, Math.random() * 6.3];
  private burstLeft = 0;
  private fireTimer = 0;
  private cooldown = 1 + Math.random() * 2;
  /** Roll about the ship's own x axis (radians): 0 normally, PI when flipped so the guns face forward. */
  public flip = 0;
  private blastWall: Obstacle | null = null;
  private blastTimer = 0;
  private decidedWall: number | null = null;

  public get blasting(): boolean {
    return this.blastWall !== null;
  }

  /** Decides to blast the next full-width wall ahead: the ship can't dodge it, and it's far enough to open a hole in time. */
  private planBlast(obstacles: ObstacleField, s: number): void {
    if (this.blastWall) {
      // Commit to the wall: keep firing until the ship is clear of it.
      if (s > this.blastWall.s1 + BLAST_CLEAR) this.blastWall = null;
      return;
    }
    if (this.intro) return;
    for (const o of obstacles.range(s + BLAST_NEAR, s + BLAST_FAR)) {
      if (!o.blocking || !destructible(o) || o.grid.count === 0 || o.id === this.decidedWall) continue;
      this.decidedWall = o.id;
      this.blastWall = o;
      this.blastTimer = 0;
      break;
    }
  }

  /** Once flipped, returns true each time a wall-breaking volley should leave. */
  public tickBlast(dt: number, clear: boolean): boolean {
    if (!this.blastWall || this.flip < Math.PI - 0.15 || !clear) return false;
    this.blastTimer -= dt;
    if (this.blastTimer > 0) return false;
    this.blastTimer = BLAST_INTERVAL;
    return true;
  }

  public get bursting(): boolean {
    return this.burstLeft > 0;
  }

  /** Advances the burst state machine; returns true when a volley (one bolt per muzzle) should leave now. */
  public tickFire(dt: number, inRange: boolean, mayStart: boolean): boolean {
    if (this.burstLeft > 0) {
      this.fireTimer -= dt;
      if (this.fireTimer > 0) return false;
      if (!inRange) {
        this.endBurst();
        return false;
      }
      this.burstLeft--;
      this.fireTimer = VOLLEY_INTERVAL;
      if (this.burstLeft === 0) this.endBurst();
      return true;
    }
    this.cooldown -= dt;
    if (this.cooldown <= 0 && inRange && mayStart) {
      this.burstLeft = BURST_VOLLEYS[0] + Math.floor(Math.random() * (BURST_VOLLEYS[1] - BURST_VOLLEYS[0] + 1));
      this.fireTimer = 0;
    }
    return false;
  }

  private endBurst(): void {
    this.burstLeft = 0;
    this.cooldown = BURST_PAUSE[0] + Math.random() * (BURST_PAUSE[1] - BURST_PAUSE[0]);
  }

  public update(dt: number, playerS: number, obstacles: ObstacleField): void {
    this.t += dt;
    this.slotU += clamp(this.wantU - this.slotU, -SLOT_U_RATE * dt, SLOT_U_RATE * dt);
    this.slotG += clamp(this.wantG - this.slotG, -SLOT_G_RATE * dt, SLOT_G_RATE * dt);
    this.updateGap(dt);

    const s = playerS + this.gap;
    const lead = this.leader;
    const reachU = lateralReach(s);
    const wander = 0.6 * Math.sin(this.t * 0.45 + this.p[0]) + 0.4 * Math.sin(this.t * 0.83 + this.p[1]);
    const lift = this.intro ? 12 * THREE.MathUtils.smoothstep(this.gap, MAX_GAP, INTRO_GAP) : 0;
    const hover = 3.5 + 2.5 * Math.sin(this.t * 0.6 + this.p[2]) + lift;

    let targetU: number;
    let targetV: number;
    if (lead) {
      targetU = this.climbableU(lead.u + this.slotU, s);
      const lo = this.floorAhead(targetU, s) + 3.5;
      targetV = Math.max(Math.min(lead.v, ceilingEnvelope(s)), lo);
    } else {
      // Keep room either side for any followers.
      const lo = -reachU + this.spreadL;
      const hi = reachU - this.spreadR;
      targetU = this.climbableU(lo <= hi ? clamp(wander * reachU, lo, hi) : (lo + hi) / 2, s);
      const floor = this.floorAhead(targetU, s);
      targetV = Math.max(Math.min(floor + hover, ceilingEnvelope(s)), floor + FLOOR_MARGIN);
    }
    this.planBlast(obstacles, s);
    if (this.blastWall) {
      // A leader holds course so the hole opens right where the ship will pass; followers keep station.
      if (!lead) {
        targetU = this.u;
        targetV = this.v;
      }
    } else {
      [targetU, targetV] = this.dodge(obstacles, s, targetU, targetV);
    }
    targetU = clamp(targetU, -sideLimit(s), sideLimit(s));
    const flipWanted = this.blastWall ? Math.PI : 0;
    this.flip += clamp(flipWanted - this.flip, -FLIP_RATE * dt, FLIP_RATE * dt);

    const k = 1 - Math.exp(-RESPONSE * dt);
    this.velU += (clamp((targetU - this.u) * 1.2, -MAX_LATERAL_SPEED, MAX_LATERAL_SPEED) - this.velU) * k;
    const maxDv = V_ACCEL * dt;
    const wantV = this.velV + (clamp((targetV - this.v) * 1.5, -MAX_VERTICAL_SPEED * 0.8, MAX_VERTICAL_SPEED * 0.8) - this.velV) * k;
    this.velV += clamp(wantV - this.velV, -maxDv, maxDv);

    const maxU = sideLimit(s);
    this.u = clamp(this.u + this.velU * dt, -maxU, maxU);
    if (Math.abs(this.u) >= maxU) this.velU = 0;
    const minV = floorAt(this.u, s) + FLOOR_MARGIN;
    this.v = clamp(this.v + this.velV * dt, minV, Math.max(rimHeight(s) + CEILING_ALLOWANCE, minV));
  }

  /** Speed along the path, for banking and pitch. */
  public get forwardSpeed(): number {
    return Math.max(20, FORWARD_SPEED + this.gapVel);
  }

  private updateGap(dt: number): void {
    const lead = this.leader;
    if (lead) {
      // Followers match the leader's speed and hold their slot relative to it.
      this.intro = lead.intro;
      const lim = Math.max(GAP_SPEED, Math.abs(lead.gapVel) + 15);
      const wanted = clamp(lead.gapVel + (lead.gap + this.slotG - this.gap) * 1.5, -lim, lim);
      this.gapVel += clamp(wanted - this.gapVel, -GAP_ACCEL * 1.5 * dt, GAP_ACCEL * 1.5 * dt);
      this.gap = this.intro ? this.gap + this.gapVel * dt : clamp(this.gap + this.gapVel * dt, MIN_GAP, MAX_GAP);
      return;
    }
    if (this.intro && this.gap <= MAX_GAP) this.intro = false;
    if (!this.intro) {
      this.retarget -= dt;
      if (this.retarget <= 0) {
        // Mostly stays close, with occasional longer drops back or surges ahead.
        const r = Math.random();
        this.retarget = r < 0.75 ? 6 + Math.random() * 8 : 3 + Math.random() * 4;
        this.targetGap = r < 0.75 ? 20 + Math.random() * 35 : r < 0.95 ? 60 + Math.random() * 70 : 130 + Math.random() * 100;
      }
    }
    const wanted = this.intro ? -INTRO_CLOSE_SPEED : clamp((this.targetGap - this.gap) * 0.4, -GAP_SPEED, GAP_SPEED);
    this.gapVel += clamp(wanted - this.gapVel, -GAP_ACCEL * dt, GAP_ACCEL * dt);
    this.gap = this.intro ? this.gap + this.gapVel * dt : clamp(this.gap + this.gapVel * dt, MIN_GAP + this.backDepth, MAX_GAP);
  }

  /**
   * Moves a lateral target (and, if need be, the ship itself) inboard until the terrain ahead is something the ship can
   * still climb to from its current height: a closing valley leaves a wall that no climb rate could beat once it's close.
   */
  private climbableU(u: number, s: number): number {
    const inboard = (x: number): number => {
      for (let i = 0; i < 16 && Math.abs(x) > 0 && floorEnvelope(x, s) > this.v + SAFE_SLACK; i++) {
        x = Math.abs(x) <= INBOARD_STEP ? 0 : x - Math.sign(x) * INBOARD_STEP;
      }
      return x;
    };
    const target = inboard(u);
    const here = inboard(this.u);
    if (here === this.u) return target;
    return this.u > 0 ? Math.min(target, here) : Math.max(target, here);
  }

  /** Height the ship must hold at s to clear the terrain ahead by climbing steadily, both where it is and where it is heading. */
  private floorAhead(u: number, s: number): number {
      return Math.max(floorEnvelope(u, s), floorEnvelope(this.u, s));
  }

  /** Steers the target to a free spot if an obstacle ahead would block it (or the enemy's current position). */
  private dodge(obstacles: ObstacleField, s: number, tu: number, tv: number): [number, number] {
    for (const o of obstacles.range(s, s + OBSTACLE_LOOK)) {
      if (o.grid.count === 0 || o.s1 < s) continue;
      if (!blockedAt(o, tu, tv, RADIUS) && !blockedAt(o, this.u, this.v, RADIUS)) continue;
      if (!o.blocking && !blockedAt(o, o.gu, o.gv, RADIUS)) return [o.gu, o.gv];

      // Blocking slab or an opening that has been closed: nearest free point around the current position.
      const so = o.s0;
      const maxU = sideLimit(so);
      for (let d = 1; d <= 60; d += 1) {
        for (let a = 0; a < 16; a++) {
          const cu = this.u + Math.cos((a / 16) * Math.PI * 2) * d;
          const cv = this.v + Math.sin((a / 16) * Math.PI * 2) * d;
          if (Math.abs(cu) > maxU || cv < floorAt(cu, so) + FLOOR_MARGIN) continue;
          if (!blockedAt(o, cu, cv, RADIUS)) return [cu, cv];
        }
      }
    }
    return [tu, tv];
  }
}

/** The flying enemies, drawn as one instanced mesh of the greedy-meshed enemy-1.vox. */
export class Enemies {
  public readonly mesh: THREE.InstancedMesh;
  /** Add this to the scene: the ships plus their shadows. */
  public readonly group = Object.assign(new THREE.Group(), { name: 'enemies' });
  private readonly shadows: EnemyShadow[] = [];
  private readonly list: Enemy[] = [];
  private readonly path: TrenchPath;
  private readonly frame = newFrame();
  private readonly basis = new THREE.Matrix4();
  private readonly qBasis = new THREE.Quaternion();
  private readonly qLocal = new THREE.Quaternion();
  private readonly qFlip = new THREE.Quaternion();
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly pos = new THREE.Vector3();
  private readonly back = new THREE.Vector3();
  private readonly one = new THREE.Vector3(1, 1, 1);
  private readonly m = new THREE.Matrix4();
  private readonly tint = new THREE.Color();
  private readonly flashTint = new THREE.Color();
  /** Gun positions in the model's game-space frame (from magenta marker voxels). */
  private readonly muzzles: THREE.Vector3[];
  /** Bolts fired during the latest update; the owner passes them on to EnemyLasers. */
  public readonly shots: EnemyShot[] = [];
  /** Limit on enemies firing bursts at once; Infinity means no limit. */
  public maxShooters = Infinity;
  private readonly muzzle = new THREE.Vector3();
  private readonly wreckage: Wreckage;
  private readonly bars = new EnemyBars();
  private readonly barStates: BarState[] = [];
  private readonly qPath = new THREE.Quaternion();
  private readonly velocity = new THREE.Vector3();

  private constructor(geometry: THREE.BufferGeometry, muzzles: THREE.Vector3[], wreckage: Wreckage, path: TrenchPath) {
    this.path = path;
    this.muzzles = muzzles;
    this.wreckage = wreckage;
    this.group.add(wreckage.group, this.bars.mesh);
    const material = new THREE.MeshBasicMaterial({ vertexColors: true, fog: false });
    this.mesh = new THREE.InstancedMesh(geometry, material, MAX_ENEMIES);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.mesh);
  }

  public static async create(path: TrenchPath): Promise<Enemies> {
    const model = await loadVox('vox/enemy-1.vox');
    const size = ENEMY_SPAN / model.sy;
    const orient = { noseAtHighX: NOSE_AT_HIGH_X };
    let muzzles = extractMuzzles(model, size, orient);
    // Models without markers get a gun under each wing.
    if (muzzles.length === 0) muzzles = [-1, 1].map((side) => new THREE.Vector3(side * ENEMY_SPAN * 0.375, -0.2, -1));
    const pieces = splitVox(model, size, orient, WRECK_PIECES);
    return new Enemies(meshVox(model, size, orient), muzzles, new Wreckage(pieces, path), path);
  }

  /** Ships launched so far: the first formation is 1 ship, the second 2, the third 3, then random. */
  private launched = 0;
  private readonly formations: Formation[] = [];

  /** Sends up the next formation from the far end of the trench. */
  public spawn(): void {
    const count = this.launched < 3 ? this.launched + 1 : 1 + Math.floor(Math.random() * 3);
    if (this.list.length + count > MAX_ENEMIES) return;
    this.launched++;
    const slots = slotsFor(count);
    const members: Enemy[] = [];
    for (let i = 0; i < count; i++) {
      const e = new Enemy();
      if (i > 0) {
        e.u = slots[i - 1].du;
        e.slotU = e.wantU = slots[i - 1].du;
        e.gap = INTRO_GAP + slots[i - 1].dg;
        e.slotG = e.wantG = slots[i - 1].dg;
      }
      members.push(e);
      this.list.push(e);
    }
    this.formations.push({ members, fileHold: 0 });
  }

  /** Sets each member's slot: abreast normally, single file when obstacles or a narrow trench ahead won't fit them side by side. */
  private arrange(f: Formation, dt: number, playerS: number, obstacles: ObstacleField): void {
    const [lead, ...rest] = f.members;
    lead.leader = null;
    lead.spreadL = lead.spreadR = lead.backDepth = 0;
    if (rest.length === 0) return;
    const slots = slotsFor(f.members.length);
    const s = playerS + lead.gap;

    let need = Math.min(...WIDTH_LOOK.map((l) => sideLimit(s + l))) * 2 < Math.max(0, ...slots.map((k) => k.du)) - Math.min(0, ...slots.map((k) => k.du)) + 2;
    if (!need) {
      // Terrain that differs across the formation's footprint (a bank rising on one side) breaks it up until it's past.
      for (let l = 0; l <= FOOTPRINT_LOOK && !need; l += 20) {
        const base = terrainV(lead.u, s + l);
        need = slots.some((k) => Math.abs(terrainV(lead.u + k.du, s + l) - base) > FOOTPRINT_STEP);
      }
    }
    if (!need) {
      for (const o of obstacles.range(s - FILE_LOOK_BEHIND, s + OBSTACLE_LOOK)) {
        if (o.grid.count === 0 || o.s1 < s - FILE_LOOK_BEHIND) continue;
        // A wall is blasted open at the leader's position only, so everyone goes through that hole in line.
        if (o.blocking || slots.some((k) => blockedAt(o, o.gu + k.du, o.gv, RADIUS))) {
          need = true;
          break;
        }
      }
    }
    f.fileHold = need ? FILE_HOLD : Math.max(0, f.fileHold - dt);
    const file = f.fileHold > 0;

    rest.forEach((e, i) => {
      e.leader = lead;
      e.wantU = file ? 0 : slots[i].du;
      e.wantG = file ? -FILE_GAP * (i + 1) : slots[i].dg;
      lead.spreadL = Math.max(lead.spreadL, -e.slotU);
      lead.spreadR = Math.max(lead.spreadR, e.slotU);
      lead.backDepth = Math.max(lead.backDepth, -e.wantG);
    });
  }

  /** True if no other ship sits in the lane in front of this one's guns: ahead (towards the wall) or behind (towards the player). */
  private clearView(e: Enemy, ahead: boolean): boolean {
    const reach = ahead ? SIGHT_AHEAD : FIRE_MAX_GAP;
    for (const o of this.list) {
      if (o === e) continue;
      const dg = ahead ? o.gap - e.gap : e.gap - o.gap;
      if (dg > 0 && dg < reach && Math.abs(o.u - e.u) < SIGHT_LANE && Math.abs(o.v - e.v) < SIGHT_HEIGHT) return false;
    }
    return true;
  }

  /** Pilots never collide: any two ships closer than MIN_SEP are eased apart. */
  private separate(dt: number): void {
    for (let i = 0; i < this.list.length; i++) {
      for (let j = i + 1; j < this.list.length; j++) {
        const a = this.list[i];
        const b = this.list[j];
        let dg = a.gap - b.gap;
        let du = a.u - b.u;
        let dv = a.v - b.v;
        const d = Math.hypot(dg, du, dv);
        if (d >= MIN_SEP) continue;
        if (d < 1e-3) {
          du = 1;
        } else {
          dg /= d;
          du /= d;
          dv /= d;
        }
        const push = Math.min((MIN_SEP - d) / 2, SEPARATE_RATE * dt);
        a.gap += dg * push;
        b.gap -= dg * push;
        a.u += du * push;
        b.u -= du * push;
        a.v += dv * push;
        b.v -= dv * push;
      }
    }
  }

  /** Called with the ship's position and velocity when one is destroyed. */
  public onDestroyed: ((pos: THREE.Vector3, vel: THREE.Vector3) => void) | null = null;

  /** Whether the most recent successful `hit` destroyed its target. */
  public lastHitKilled = false;

  /** Live ships as sound emitters (their position and velocity objects are updated in place). */
  public get emitters(): ReadonlyArray<{ pos: THREE.Vector3; vel: THREE.Vector3 }> {
    return this.list.filter((e) => e.placed && e.health > 0);
  }

  /** A player bolt at `at`: damages the first enemy it touches and returns true if one was hit. */
  public hit(at: THREE.Vector3, damage = BOLT_DAMAGE): boolean {
    for (const e of this.list) {
      if (!e.placed || e.health <= 0 || e.pos.distanceToSquared(at) > HIT_RADIUS * HIT_RADIUS) continue;
      e.health -= damage;
      this.lastHitKilled = e.health <= 0;
      e.hitBar = BAR_TIME;
      e.flash = HIT_FLASH_S;
      return true;
    }
    return false;
  }

  public update(dt: number, playerS: number, obstacles: ObstacleField): void {
    this.shots.length = 0;
    let shooters = this.list.filter((e) => e.bursting).length;
    const dead: number[] = [];
    let replace = 0;
    this.barStates.length = 0;
    for (const f of this.formations) this.arrange(f, dt, playerS, obstacles);
    for (const e of this.list) e.update(dt, playerS, obstacles);
    this.separate(dt);
    this.list.forEach((e, i) => {
      e.hitBar = Math.max(0, e.hitBar - dt);
      e.flash = Math.max(0, e.flash - dt);
      e.grace = Math.max(0, e.grace - dt);
      const f = this.path.sample(playerS + e.gap, this.frame);
      this.pos.copy(f.pos).addScaledVector(f.right, e.u).addScaledVector(f.up, e.v);
      e.pos.copy(this.pos);
      e.vel.copy(f.forward).multiplyScalar(e.forwardSpeed).addScaledVector(f.right, e.velU).addScaledVector(f.up, e.velV);
      e.placed = true;

      if (!e.intro) {
        const s = playerS + e.gap;
        for (const o of obstacles.range(s - 1, s + 1)) {
          if (o.grid.count === 0 || s < o.s0 - 1 || s > o.s1 + 1 || !blockedAt(o, e.u, e.v, COLLISION_RADIUS)) continue;
          // Missing the tunnel mouth is fatal whatever the ship's health or grace; once inside, a clip is ordinary damage.
          if (o.tunnelPart === 'start') {
            e.health = 0;
            e.hitBar = BAR_TIME;
            break;
          }
          if (e.grace > 0) continue;
          e.health -= COLLISION_DAMAGE;
          e.grace = COLLISION_GRACE;
          e.hitBar = BAR_TIME;
          break;
        }
      }

      // Face along the path, turn towards where it is moving and bank into lateral movement.
      this.back.copy(f.forward).negate();
      this.basis.makeBasis(f.right, f.up, this.back);
      this.qBasis.setFromRotationMatrix(this.basis);
      this.qPath.copy(this.qBasis);
      const fwd = e.forwardSpeed;
      this.euler.set(
        clamp(Math.atan2(e.velV, fwd), -0.6, 0.6),
        clamp(-Math.atan2(e.velU, fwd), -0.6, 0.6),
        clamp(-e.velU * 0.05, -0.8, 0.8),
      );
      this.qLocal.setFromEuler(this.euler);
      this.qBasis.multiply(this.qLocal);
      this.qBasis.multiply(this.qFlip.setFromAxisAngle(AXIS_X, e.flip));
      this.m.compose(this.pos, this.qBasis, this.one);
      this.mesh.setMatrixAt(i, this.m);

      const inRange = e.gap >= FIRE_MIN_GAP && e.gap <= FIRE_MAX_GAP && !e.blasting && e.flip < 0.05 && this.clearView(e, false);
      const wasBursting = e.bursting;
      if (e.tickFire(dt, inRange, shooters < this.maxShooters)) {
        for (const local of this.muzzles) {
          this.muzzle.copy(local).applyQuaternion(this.qBasis).add(this.pos);
          this.shots.push({ position: this.muzzle.clone(), direction: this.back.clone(), s: playerS + e.gap, velocity: f.forward.clone().multiplyScalar(e.forwardSpeed) });
        }
      }
      if (!wasBursting && e.bursting) shooters++;
      // Flipped, the guns face forward: a wall-breaking volley along the path.
      if (e.tickBlast(dt, this.clearView(e, true))) {
        for (const local of this.muzzles) {
          this.muzzle.copy(local).applyQuaternion(this.qBasis).add(this.pos);
          this.shots.push({
            position: this.muzzle.clone(),
            direction: f.forward.clone(),
            s: playerS + e.gap,
            speed: e.forwardSpeed + BLAST_BOLT_SPEED,
            life: BLAST_BOLT_LIFE,
            breaker: true,
          });
        }
      }
      const dark = settings.silhouettes ? THREE.MathUtils.smoothstep(e.gap, SILHOUETTE_NEAR, SILHOUETTE_FAR) : 0;
      this.tint.set(0xffffff).lerp(SILHOUETTE_COLOR, dark);
      const dying = e.health <= 0;
      if (e.flash > 0 && !dying) {
        this.flashTint.setScalar(FLASH_BOOST);
        this.mesh.setColorAt(i, this.flashTint);
      } else {
        this.mesh.setColorAt(i, this.tint);
      }

      if (!this.shadows[i]) {
        this.shadows[i] = new EnemyShadow(this.path);
        this.group.add(this.shadows[i].mesh);
      }
      const s = playerS + e.gap;
      this.shadows[i].update(s, e.u, e.v - terrainV(e.u, s), 1 - THREE.MathUtils.smoothstep(e.gap, 200, MAX_GAP));

      if (e.hitBar > 0) {
        this.barStates.push({
          position: this.pos.clone().addScaledVector(f.up, BAR_LIFT),
          quaternion: this.qPath.clone(),
          fill: Math.max(0, e.health) / MAX_HEALTH,
          alpha: Math.min(1, e.hitBar / 0.4),
        });
      }

      if (e.health <= 0) {
        this.velocity.copy(f.forward).multiplyScalar(e.forwardSpeed).addScaledVector(f.right, e.velU).addScaledVector(f.up, e.velV);
        this.wreckage.explode(this.pos, this.qBasis, this.velocity, s, this.tint);
        this.onDestroyed?.(this.pos, this.velocity);
        dead.push(i);
      }
    });

    // Remove the destroyed ships (and their shadows); a formation that is wiped out is replaced by a new one from the city.
    for (let k = dead.length - 1; k >= 0; k--) {
      const [gone] = this.list.splice(dead[k], 1);
      const [sh] = this.shadows.splice(dead[k], 1);
      this.group.remove(sh.mesh);
      sh.dispose();
      const fi = this.formations.findIndex((f) => f.members.includes(gone));
      const members = this.formations[fi].members;
      members.splice(members.indexOf(gone), 1);
      if (members.length > 0) continue;
      this.formations.splice(fi, 1);
      replace++;
    }
    for (let r = 0; r < replace; r++) this.spawn();
    this.mesh.count = this.list.length;
    this.wreckage.update(dt, obstacles);
    this.bars.update(this.barStates);
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  public dispose(): void {
    for (const sh of this.shadows) sh.dispose();
    this.wreckage.dispose();
    this.bars.dispose();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.dispose();
  }
}
