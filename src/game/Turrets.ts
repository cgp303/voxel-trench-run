import * as THREE from 'three';
import { INTRO_CLEAR_M } from '../config/constants.ts';
import { settings } from '../config/settings.ts';
import { difficulty } from './Difficulty.ts';
import type { ObstacleField } from '../trench/Obstacles.ts';
import { floorDrop, halfWidth, newFrame, pinchedBetween, rimHeight, slopeWidth, terrainV, valleyBlend, type TrenchPath } from '../trench/TrenchPath.ts';
import { Rng } from '../util/Rng.ts';
import { extractMuzzles, loadVox, meshVox } from '../voxel/VoxModel.ts';
import type { EnemyShot } from './EnemyLasers.ts';
import { Wreckage, splitVox } from './Wreckage.ts';

/** Metres per voxel: the 40-voxel base comes out 6 m across. */
const VOXEL = 0.15;
const PIVOT_COLOUR: [number, number, number] = [255, 0, 0];
const BASE_PIECES = 3;
const GUN_PIECES = 2;

export type TurretKind = 'ground' | 'wall';

/**
 * Wall turrets: the base's flat face goes on the wall and the pivot sticks out of the other side. In game space the models'
 * mount axis is -x (vox y) and the barrel is -z; this turns the mount axis into +y so the aim code is the same as for ground
 * turrets, with y the wall's normal, the guns at rest (yaw 0) pointing down (-z is down) and pitch swinging them off the wall.
 */
const WALL_MODEL_ROTATION = new THREE.Matrix4().makeRotationZ(-Math.PI / 2);
/** Rows are this far apart, the lowest at WALL_ROW_V (height above the path); further rows need a wall taller than WALL_TALL. */
const WALL_ROW_V = -2;
const WALL_ROW_GAP = 30;
const WALL_TALL = 50;
/** Wall turrets fire at this fraction of the ground turret fire rate. */
const WALL_FIRE_RATE = 0.5;
/** Clearance kept from the floor and the rim, and how far a base is sunk into the wall so no gap shows. */
const WALL_MARGIN = 3.5;
const WALL_EMBED = 0.1;
/** Wall turrets need a truly sheer wall (valleyBlend at most this) along their whole footprint. */
const WALL_SHEER = 0.003;
const MAX_WALL_TURRETS = 120;
const WALL_MIN_PITCH = 0;
const WALL_MAX_PITCH = 1.45;

/** Turrets are placed from this far out from the flat floor, searching outwards for level ground. */
const EDGE_MARGIN = 4;
const SEARCH_REACH = 44;
const SEARCH_STEP = 2;
/** Height spread under the base (m) that counts as level, and the largest spread a pedestal will hide. */
const FLAT_TOLERANCE = 0.5;
const PEDESTAL_TOLERANCE = 3;
const FOOT_SAMPLES = 5;
const SPAWN_START = 150;
const SPAWN_AHEAD = 500;
const DESPAWN_BEHIND = 120;
const MAX_TURRETS = 40;
/** A turret goes back to sleep once the ship is this many times the activation range away. */
const SLEEP_FACTOR = 1.4;

const YAW_RATE = 2.2;
const PITCH_RATE = 1.6;
const MIN_PITCH = -0.1;
const MAX_PITCH = 1.3;
/** Cosine of the angle within which the guns must point at the target before they fire. */
const AIM_DOT = 0.998;
/** Aim point error in metres per axis at 0% accuracy; turretAccuracy scales it down. */
const MAX_MISS = 60;
/** How fast (per second, at tracking 1) a burst's aim point follows the ship. */
const TRACK_RATE = 3;
const BOLT_SPEED = 200;
const BOLT_LIFE = 3;
const BURST_VOLLEYS = [4, 8];
const BURST_PAUSE = [0.8, 1.8];

const BOLT_DAMAGE = 5;
const HIT_RADIUS = 3.2;
const WALL_HIT_RADIUS = 2.3;

const SILHOUETTE_NEAR = 150;
const SILHOUETTE_FAR = 320;
const SILHOUETTE = new THREE.Color(0x0a0212);
const PEDESTAL = new THREE.Color(0x3a3442);

class Turret {
  public readonly maxHealth = settings.turretHp;
  public health = this.maxHealth;
  public active = false;
  public yaw: number;
  public pitch = 0;
  public volleys = 0;
  public timer = 0;
  public pause = 0;
  /** World point the current burst is fixed on; null between bursts, when the turret tracks the ship. */
  public lock: THREE.Vector3 | null = null;
  /** Offset of the aim point from the ship's predicted position, re-rolled after each burst. */
  public readonly miss = new THREE.Vector3();
  public readonly pos = new THREE.Vector3();
  public readonly guns = new THREE.Group();
  public readonly group = new THREE.Group();
  public readonly mat = new THREE.MeshBasicMaterial({ vertexColors: true, fog: false });
  public readonly padMat = new THREE.MeshBasicMaterial({ color: PEDESTAL, fog: false });
  public readonly restYaw: number;
  public readonly s: number;
  public readonly side: number;

  constructor(s: number, side: number, restYaw: number) {
    this.s = s;
    this.side = side;
    this.restYaw = restYaw;
    this.yaw = this.restYaw;
    this.guns.rotation.order = 'YXZ';
    this.guns.rotation.set(0, this.yaw, 0);
  }
}

const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * Ground gun turrets on valley floors. They sleep with their guns pointing away from the track; when the ship comes within
 * range they raise, turn around and fire volleys of blue bolts at it. Player bolts destroy them.
 */
export class Turrets {
  /** Add this to the scene: the turrets and their wreckage. */
  public readonly group = new THREE.Group();
  /** Bolts fired during the latest update; the owner passes them on to the turret EnemyLasers. */
  public readonly shots: EnemyShot[] = [];
  /** Called with the turret's position when one is destroyed. */
  public onDestroyed: ((pos: THREE.Vector3) => void) | null = null;
  private readonly list: Turret[] = [];
  private readonly rng: Rng;
  private readonly frame = newFrame();
  private scanS = SPAWN_START;
  private wallStep = 0;
  private readonly padGeometry = new THREE.BoxGeometry(1, 1, 1);
  private readonly basis = new THREE.Matrix4();
  private readonly inverse = new THREE.Quaternion();
  private readonly qGuns = new THREE.Quaternion();
  private readonly tint = new THREE.Color();
  private readonly target = new THREE.Vector3();
  private readonly live = new THREE.Vector3();
  private readonly aim = new THREE.Vector3();
  private readonly barrel = new THREE.Vector3();
  private readonly muzzle = new THREE.Vector3();
  private readonly zero = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();
  private readonly back = new THREE.Vector3();
  private readonly path: TrenchPath;
  private readonly baseGeometry: THREE.BufferGeometry;
  private readonly gunsGeometry: THREE.BufferGeometry;
  private readonly muzzles: THREE.Vector3[];
  private readonly baseWreck: Wreckage;
  private readonly gunsWreck: Wreckage;
  /** Pivot height above the base's underside (ground) or distance from the wall face to the pivot (wall), and half the base footprint. */
  private readonly pivotHeight: number;
  private readonly halfX: number;
  private readonly halfZ: number;
  private readonly kind: TurretKind;
  private readonly seed: number;

  private constructor(
    path: TrenchPath,
    seed: number,
    kind: TurretKind,
    baseGeometry: THREE.BufferGeometry,
    gunsGeometry: THREE.BufferGeometry,
    muzzles: THREE.Vector3[],
    baseWreck: Wreckage,
    gunsWreck: Wreckage,
    pivotHeight: number,
    halfX: number,
    halfZ: number,
  ) {
    this.path = path;
    this.kind = kind;
    this.seed = seed;
    this.baseGeometry = baseGeometry;
    this.gunsGeometry = gunsGeometry;
    this.muzzles = muzzles;
    this.baseWreck = baseWreck;
    this.gunsWreck = gunsWreck;
    this.pivotHeight = pivotHeight;
    this.halfX = halfX;
    this.halfZ = halfZ;
    this.rng = new Rng(seed ^ (kind === 'wall' ? 0x51e7 : 0x7a3c5));
    this.group.add(baseWreck.group, gunsWreck.group);
  }

  public static async create(path: TrenchPath, seed: number, kind: TurretKind = 'ground'): Promise<Turrets> {
    const wall = kind === 'wall';
    const prefix = wall ? 'vox/wall-turret' : 'vox/turret';
    const [baseModel, gunsModel] = await Promise.all([loadVox(`${prefix}-base.vox`), loadVox(`${prefix}-guns.vox`)]);
    // Ground models have their nose at the high x end, the wall models at the low x end.
    const orient = { noseAtHighX: !wall };
    // The red block joins the two parts and is the pivot. It is cut out of the base (the guns' copy fills the gap) so it isn't drawn twice.
    const basePivot = extractMuzzles(baseModel, VOXEL, orient, PIVOT_COLOUR, true)[0];
    const gunsPivot = extractMuzzles(gunsModel, VOXEL, orient, PIVOT_COLOUR, false)[0];
    const muzzles = extractMuzzles(gunsModel, VOXEL, orient);
    if (!basePivot || !gunsPivot || muzzles.length === 0) throw new Error('Turret models need red pivot blocks and magenta muzzles');
    if (wall) {
      for (const v of [basePivot, gunsPivot, ...muzzles]) v.applyMatrix4(WALL_MODEL_ROTATION);
    }
    muzzles.forEach((m) => m.sub(gunsPivot));

    const turn = (g: THREE.BufferGeometry): THREE.BufferGeometry => (wall ? g.applyMatrix4(WALL_MODEL_ROTATION) : g);
    const centred = (model: typeof baseModel, pivot: THREE.Vector3, count: number): Wreckage => {
      const shapes = splitVox(model, VOXEL, orient, count);
      shapes.forEach((shape) => {
        if (wall) shape.centre.applyMatrix4(WALL_MODEL_ROTATION);
        shape.centre.sub(pivot);
        turn(shape.geometry);
      });
      return new Wreckage(shapes, path);
    };
    const baseWreck = centred(baseModel, basePivot, BASE_PIECES);
    const gunsWreck = centred(gunsModel, gunsPivot, GUN_PIECES);

    const baseGeometry = turn(meshVox(baseModel, VOXEL, orient)).translate(-basePivot.x, -basePivot.y, -basePivot.z);
    const gunsGeometry = turn(meshVox(gunsModel, VOXEL, orient)).translate(-gunsPivot.x, -gunsPivot.y, -gunsPivot.z);
    baseGeometry.computeBoundingBox();
    const box = baseGeometry.boundingBox!;
    // Ground: the base stands on its underside (-y). Wall: its flat face is the far end in -y, against the wall.
    return new Turrets(path, seed, kind, baseGeometry, gunsGeometry, muzzles, baseWreck, gunsWreck, -box.min.y, (box.max.x - box.min.x) / 2, (box.max.z - box.min.z) / 2);
  }

  /** Lowest and highest ground under the base's footprint centred at (u, s). */
  private spread(u: number, s: number): [number, number] {
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < FOOT_SAMPLES; i++) {
      for (let j = 0; j < FOOT_SAMPLES; j++) {
        const h = terrainV(u + (i / (FOOT_SAMPLES - 1) - 0.5) * 2 * this.halfX, s + (j / (FOOT_SAMPLES - 1) - 0.5) * 2 * this.halfZ);
        lo = Math.min(lo, h);
        hi = Math.max(hi, h);
      }
    }
    return [lo, hi];
  }

  /** Tries to stand a turret at distance `s` on one side: the level ground nearest the track, else the least sloped within reach. */
  private place(s: number, side: number): boolean {
    if (valleyBlend(s) < 0.15 || s < INTRO_CLEAR_M) return false;
    const slope = slopeWidth(s) * 0.9;
    const hw = halfWidth(s);
    let best: { u: number; lo: number; hi: number } | null = null;
    for (let a = hw + EDGE_MARGIN; a - hw + this.halfX <= Math.min(slope, SEARCH_REACH + hw); a += SEARCH_STEP) {
      const [lo, hi] = this.spread(side * a, s);
      if (!best || hi - lo < best.hi - best.lo) best = { u: side * a, lo, hi };
      if (hi - lo <= FLAT_TOLERANCE) break;
    }
    if (!best || best.hi - best.lo > PEDESTAL_TOLERANCE) return false;

    const t = new Turret(s, side, side > 0 ? -Math.PI / 2 : Math.PI / 2);
    const f = this.path.sample(s, this.frame);
    t.pos.copy(f.pos).addScaledVector(f.right, best.u).addScaledVector(f.up, best.hi + this.pivotHeight);
    this.back.copy(f.forward).negate();
    this.basis.makeBasis(f.right, f.up, this.back);
    t.group.quaternion.setFromRotationMatrix(this.basis);
    t.group.position.copy(t.pos);

    t.group.add(new THREE.Mesh(this.baseGeometry, t.mat));
    const depth = best.hi - best.lo;
    if (depth > FLAT_TOLERANCE) {
      // Level ground wasn't found: the base sits on a pedestal that reaches down to the low side.
      const pedestal = new THREE.Mesh(this.padGeometry, t.padMat);
      pedestal.scale.set(this.halfX * 1.7, depth + 0.6, this.halfZ * 1.7);
      pedestal.position.y = -this.pivotHeight - depth / 2 + 0.3;
      t.group.add(pedestal);
    }
    t.guns.add(new THREE.Mesh(this.gunsGeometry, t.mat));
    t.group.add(t.guns);
    this.group.add(t.group);
    this.pickMiss(t);
    this.list.push(t);
    return true;
  }

  /** Stands turrets on one wall at distance `s`, one per row; rows above the first only where the wall is tall enough to keep them well apart. */
  private placeWallRows(s: number, side: number, obstacles: ObstacleField): void {
    const reach = this.halfZ + 1;
    if (s < INTRO_CLEAR_M) return;
    for (const ds of [-reach, 0, reach]) if (valleyBlend(s + ds) > WALL_SHEER) return;
    if (pinchedBetween(s - reach, s + reach, 10)) return;
    if (obstacles.range(s - reach - 2, s + reach + 2).length > 0) return;
    const floor = Math.max(...[-reach, 0, reach].map((ds) => -floorDrop(s + ds)));
    const rim = Math.min(...[-reach, 0, reach].map((ds) => rimHeight(s + ds)));
    const f = this.path.sample(s, this.frame);
    const normal = new THREE.Vector3();
    const x = new THREE.Vector3();
    const rows = Math.min(4, settings.wallTurretRows + Math.floor(difficulty.gain('wallRows') + 1e-6));
    for (let row = 0; row < rows && this.list.length < MAX_WALL_TURRETS; row++) {
      if (row > 0 && rim - floor <= WALL_TALL) break;
      const v = WALL_ROW_V + row * WALL_ROW_GAP;
      if (v - WALL_MARGIN < floor || v + WALL_MARGIN > rim) continue;
      // The wall's normal points into the trench; the aim frame is (normal x up, normal, up) so rest (-z) points down.
      normal.copy(f.right).multiplyScalar(-side);
      x.crossVectors(normal, f.up);
      this.basis.makeBasis(x, normal, f.up);

      const t = new Turret(s, side, 0);
      t.pos.copy(f.pos).addScaledVector(f.right, side * halfWidth(s)).addScaledVector(f.up, v).addScaledVector(normal, this.pivotHeight - WALL_EMBED);
      t.group.quaternion.setFromRotationMatrix(this.basis);
      t.group.position.copy(t.pos);
      t.group.add(new THREE.Mesh(this.baseGeometry, t.mat));
      t.guns.add(new THREE.Mesh(this.gunsGeometry, t.mat));
      t.group.add(t.guns);
      this.group.add(t.group);
      this.pickMiss(t);
      this.list.push(t);
    }
  }

  private spawnWallAhead(playerS: number, obstacles: ObstacleField): void {
    if (!settings.wallTurrets) {
      this.scanS = Math.max(this.scanS, playerS + SPAWN_AHEAD);
      return;
    }
    // Each wall gets a turret every interval, the two walls offset by half of it.
    while (this.scanS < playerS + SPAWN_AHEAD) {
      const s = this.scanS;
      const side = this.wallStep++ % 2 === 0 ? -1 : 1;
      this.scanS += (settings.wallTurretInterval * (1 - difficulty.gain('wallInterval'))) / 2;
      if (obstacles.zones.at(s, 'turret')) this.placeWallRows(s, side, obstacles);
    }
  }

  private spawnAhead(playerS: number, obstacles: ObstacleField): void {
    if (this.kind === 'wall') {
      this.spawnWallAhead(playerS, obstacles);
      return;
    }
    if (!settings.turrets) {
      this.scanS = Math.max(this.scanS, playerS + SPAWN_AHEAD);
      return;
    }
    while (this.scanS < playerS + SPAWN_AHEAD) {
      const s = this.scanS;
      this.scanS += settings.turretSpacing * this.rng.range(0.7, 1.3);
      if (this.list.length >= MAX_TURRETS || this.rng.next() > Math.min(1, settings.turretChance + difficulty.gain('turretChance'))) continue;
      const side = this.rng.next() < 0.5 ? -1 : 1;
      if (!this.place(s, side)) this.place(s, -side);
    }
  }

  /** A bolt at `at`: damages the first turret it touches and returns true if one was hit. */
  public hit(at: THREE.Vector3, damage = BOLT_DAMAGE): boolean {
    const radius = this.kind === 'wall' ? WALL_HIT_RADIUS : HIT_RADIUS;
    for (const t of this.list) {
      if (t.health <= 0 || t.pos.distanceToSquared(at) > radius * radius) continue;
      t.health -= damage;
      return true;
    }
    return false;
  }

  public update(dt: number, playerPos: THREE.Vector3, playerS: number, playerSpeed: number, obstacles: ObstacleField): void {
    this.shots.length = 0;
    this.spawnAhead(playerS, obstacles);
    const forward = this.path.sample(playerS, this.frame).forward;

    for (let i = this.list.length - 1; i >= 0; i--) {
      const t = this.list[i];
      const d = t.pos.distanceTo(playerPos);
      const dark = settings.silhouettes ? THREE.MathUtils.smoothstep(d, SILHOUETTE_NEAR, SILHOUETTE_FAR) : 0;
      this.tint.set(0xffffff).lerp(SILHOUETTE, dark);
      t.mat.color.copy(this.tint);
      t.padMat.color.copy(PEDESTAL).lerp(SILHOUETTE, dark);

      if (t.health <= 0) {
        this.destroy(t);
        this.remove(i);
        continue;
      }
      if (t.s < playerS - DESPAWN_BEHIND) {
        this.remove(i);
        continue;
      }

      const range = settings.turretRange;
      // Turrets never fire at a ship that has already passed them.
      const passed = t.s < playerS;
      if (passed) t.active = false;
      else if (!t.active && d < range) t.active = true;
      else if (t.active && d > range * SLEEP_FACTOR) t.active = false;

      // Aim at where the ship will be when a bolt arrives.
      const live = this.live.copy(playerPos).addScaledVector(forward, (playerSpeed * d) / BOLT_SPEED).add(t.miss);
      if (!t.active) t.volleys = 0;
      if (t.volleys > 0 && t.lock) {
        // During a burst the aim point drifts towards the ship at the tracking rate (0 holds it fixed).
        t.lock.lerp(live, 1 - Math.exp(-Math.min(1, settings.turretTracking + difficulty.gain('turretTracking')) * TRACK_RATE * dt));
        this.target.copy(t.lock);
      } else {
        t.lock = null;
        this.target.copy(live);
      }
      this.inverse.copy(t.group.quaternion).invert();
      this.aim.copy(this.target).sub(t.pos).applyQuaternion(this.inverse).normalize();
      const wantYaw = t.active ? Math.atan2(-this.aim.x, -this.aim.z) : t.restYaw;
      const [minPitch, maxPitch] = this.kind === 'wall' ? [WALL_MIN_PITCH, WALL_MAX_PITCH] : [MIN_PITCH, MAX_PITCH];
      const wantPitch = t.active ? THREE.MathUtils.clamp(Math.asin(THREE.MathUtils.clamp(this.aim.y, -1, 1)), minPitch, maxPitch) : 0;
      t.yaw += THREE.MathUtils.clamp(wrap(wantYaw - t.yaw), -YAW_RATE * dt, YAW_RATE * dt);
      t.pitch += THREE.MathUtils.clamp(wantPitch - t.pitch, -PITCH_RATE * dt, PITCH_RATE * dt);
      t.guns.rotation.set(t.pitch, t.yaw, 0);

      this.barrel.set(-Math.cos(t.pitch) * Math.sin(t.yaw), Math.sin(t.pitch), -Math.cos(t.pitch) * Math.cos(t.yaw));
      const aimed = t.active && this.barrel.dot(this.aim) > AIM_DOT;
      this.fire(t, dt, aimed);
    }

    this.baseWreck.update(dt, obstacles);
    this.gunsWreck.update(dt, obstacles);
  }

  /** Volleys from both muzzles at the configured rate, in bursts separated by pauses. */
  private fire(t: Turret, dt: number, aimed: boolean): void {
    t.pause = Math.max(0, t.pause - dt);
    t.timer -= dt;
    if (!aimed) return;
    if (t.volleys === 0) {
      if (t.pause > 0) return;
      t.volleys = Math.round(this.rng.range(BURST_VOLLEYS[0], BURST_VOLLEYS[1]));
      t.lock = this.target.clone();
      t.timer = 0;
    }
    if (t.timer > 0) return;
    t.timer = 1 / (settings.turretFireRate * (1 + difficulty.gain('fireRate')) * (this.kind === 'wall' ? WALL_FIRE_RATE : 1));
    t.volleys--;
    if (t.volleys === 0) t.pause = this.rng.range(BURST_PAUSE[0], BURST_PAUSE[1]);
    if (t.volleys === 0) this.pickMiss(t);

    // Every bolt leaves along the guns' axis, so they all share one path.
    this.qGuns.copy(t.group.quaternion).multiply(t.guns.quaternion);
    const direction = this.dir.set(0, 0, -1).applyQuaternion(this.qGuns);
    for (const local of this.muzzles) {
      this.muzzle.copy(local).applyQuaternion(this.qGuns).add(t.pos);
      this.shots.push({ position: this.muzzle.clone(), direction: direction.clone(), s: t.s, speed: BOLT_SPEED, life: BOLT_LIFE });
    }
  }

  /** Picks how far off the ship the next burst is aimed; accuracy 1 is dead on. */
  private pickMiss(t: Turret): void {
    const m = (1 - Math.min(1, settings.turretAccuracy + difficulty.gain('turretAccuracy'))) * MAX_MISS;
    t.miss.set(this.rng.range(-m, m), this.rng.range(-m, m), this.rng.range(-m, m));
  }

  /** The base and the guns each break into a few pieces, 5 in all, with embers. */
  private destroy(t: Turret): void {
    this.tint.copy(t.mat.color);
    this.baseWreck.explode(t.pos, t.group.quaternion, this.zero.set(0, 0, 0), t.s, this.tint);
    this.qGuns.copy(t.group.quaternion).multiply(t.guns.quaternion);
    this.gunsWreck.explode(t.pos, this.qGuns, this.zero, t.s, this.tint);
    this.onDestroyed?.(t.pos);
  }

  private remove(i: number): void {
    const [t] = this.list.splice(i, 1);
    this.group.remove(t.group);
    t.mat.dispose();
    t.padMat.dispose();
  }

  public dispose(): void {
    while (this.list.length > 0) this.remove(this.list.length - 1);
    this.baseWreck.dispose();
    this.gunsWreck.dispose();
    this.baseGeometry.dispose();
    this.gunsGeometry.dispose();
    this.padGeometry.dispose();
  }
}
