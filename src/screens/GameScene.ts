import * as THREE from 'three';
import type { Renderer } from '../scene/Renderer.ts';
import { glows } from '../scene/Bloom.ts';
import { settings } from '../config/settings.ts';
import { bus } from '../core/EventBus.ts';
import { director, setAtmosZone, setMusic } from '../audio/audio.ts';
import { GameEvents, type SpatialPayload } from '../config/events.ts';
import type { EnemyShot } from '../game/EnemyLasers.ts';
import {
  COUNTDOWN_START_S,
  COUNTDOWN_STEP_S,
  FORWARD_SPEED,
  INTRO_HEIGHT,
  INTRO_PITCH,
  INTRO_S,
  INTRO_SIDE,
  MAX_VERTICAL_SPEED,
  PLAYER_LATERAL_SPEED,
  PLAYER_RESPONSE,
} from '../config/constants.ts';
import { MAX_HEALTH, Player } from '../game/Player.ts';
import { highScores } from '../game/HighScores.ts';
import { difficulty } from '../game/Difficulty.ts';
import { hueShift } from '../trench/Hue.ts';
import type { Debris } from '../game/Debris.ts';
import { Lasers } from '../game/Lasers.ts';
import { EnemyLasers, ENEMY_BOLT_DAMAGE, ENEMY_BOLT_SPEED } from '../game/EnemyLasers.ts';
import { Enemies } from '../game/Enemies.ts';
import { Turrets } from '../game/Turrets.ts';
import { Wow } from '../game/Wow.ts';
import { BACKDROP_ALTITUDE, BACKDROP_PITCH, PITCH_FOLLOW, type Backdrop } from '../game/Backdrop.ts';
import { Hud } from '../ui/Hud.ts';
import { Flash } from '../ui/Flash.ts';
import { blockedAt, clearance, holeOverlap, SHIP_RADIUS, verticalGap } from '../trench/Obstacles.ts';

/** A barrier passed with less than this gap (m) to the ship's edge, without a hit, counts as a near miss. */
const BARRIER_NEAR_MISS = 2.5;
/** Health restored for flying under a full-width barrier without touching it. */
const BARRIER_HEAL = 2;
/** The obstacle whump starts this long (s) before the ship reaches the obstacle's middle. */
const WHUMP_LEAD_S = 0.25;
/** Vertical distance (m) at which the whump is half as loud as for an obstacle at the ship's height. */
const WHUMP_FALLOFF = 6;
const WHUMP_MIN_GAIN = 0.03;
import type { Sky } from '../trench/Sky.ts';
import { floorDrop, halfWidth, newFrame, rimHeight, slopeWidth, terrainV, valleyBlend } from '../trench/TrenchPath.ts';
import { TrenchWorld, TRENCH_BEHIND } from '../trench/TrenchWorld.ts';
import { VIEW_DISTANCE, type RenderMode } from '../trench/TrenchMaterial.ts';
import type { GoFn, Scene } from './Scene.ts';

const COUNTDOWN_WORDS = ['3', '2', '1', 'GO!'];
const TURRET_BOLT_CORE = 0xd8ecff;
const TURRET_BOLT_GLOW = 0x1e6bff;
const WALL_BOLT_CORE = 0xffe0d8;
const WALL_BOLT_GLOW = 0xff1e1e;
// A side-wall hit moves the ship this far inward, throws it away from the wall at this speed, and locks steering for this long.
const BOUNCE_DISTANCE = 2.5;
const BOUNCE_SPEED = 14;
const BOUNCE_TIME = 0.35;
// Metres of travel over which the path's turn rate is converted into drift speed when lateral guidance is off.
const DRIFT_REACH = 25;
const DRIFT_RAMP_S = 2;
/** Bolts of one volley leave within this distance (m) of each other. */
const VOLLEY_SPREAD = 6;
const SIDE_MARGIN = 1.5;
const MIN_HEIGHT = 1.2;
const CEILING_ALLOWANCE = 2.5;
// Ground pushing the ship up faster than this (m/s) counts as an impact rather than a graze along a bank.
const PUSH_HIT_SPEED = 3;
// A hard floor impact rebounds at this fraction of the impact speed (capped), and vertical input is ignored for the lock time.
const FLOOR_REBOUND = 0.4;
const MAX_REBOUND_SPEED = 6;
const MIN_REBOUND_SPEED = 3;
const FLOOR_LOCK_TIME = 0.3;
const DEG = Math.PI / 180;
// Collision shake: positional jitter in metres, angular jitter in radians, and how fast it ramps up and dies away.
const SHAKE_OFFSET = 0.35;
const SHAKE_ANGLE = 0.025;
const SHAKE_ATTACK = 40;
const SHAKE_DECAY = 8;

// Damage per source (the ship has 100 health), and the minimum time between scrape damage ticks.
const BARRIER_DAMAGE = 10;
const TUNNEL_ENTRANCE_MIN_DAMAGE = 10;
/** Share of the ship over the opening at which the entrance damage bottoms out at the minimum. */
const TUNNEL_ENTRANCE_FULL_OVERLAP = 0.6;

/** Hitting the entrance wall: no overlap with the opening is fatal, mostly over it costs the minimum, linear in between. */
function tunnelEntranceDamage(overlap: number): number {
  const t = Math.min(1, overlap / TUNNEL_ENTRANCE_FULL_OVERLAP);
  return MAX_HEALTH - (MAX_HEALTH - TUNNEL_ENTRANCE_MIN_DAMAGE) * t;
}
const SCRAPE_DAMAGE = 1;
const SCRAPE_INTERVAL = 0.25;

// Score awards.
const SCORE_ENEMY_HIT = 100;
const SCORE_ENEMY_KILL = 2500;
const SCORE_WALL_TURRET_HIT = 1000;
const SCORE_GROUND_TURRET_HIT = 2000;
const SCORE_BONUS = 5000;
/** Beams passed cleanly in a row for the bonus. */
const BARRIER_STREAK = 5;
/** Beams must be flown under in a trench at most this high (m), and all five fall within this stretch (m). */
const BARRIER_MAX_WALL = 30;
const BARRIER_RUN_LENGTH = 150;

// Game over: after the ship is destroyed the camera climbs, turns to look back at the wreckage, holds, then turns round again
// to face down the trench and the flight is handed to the backdrop.
const DEATH_TURN_TIME = 2.5;
const DEATH_LOOK_DOWN = 0.45;
const DEATH_RISE_SPEED = 10;
const DEATH_TEXT_AT = 1.2;
const DEATH_RETURN_AT = 5.5;
const DEATH_END_AT = DEATH_RETURN_AT + DEATH_TURN_TIME;
// Halfway through the turn back to face forward the camera looks square across the trench, so the obstacles can vanish unseen.
const DEATH_CLEAR_AT = DEATH_RETURN_AT + DEATH_TURN_TIME / 2;
const DEATH_SPARKS = 220;
const DEATH_CHUNKS = 60;

const KEYS = {
  left: ['ArrowLeft', 'KeyA'],
  right: ['ArrowRight', 'KeyD'],
  up: ['ArrowUp', 'KeyW'],
  down: ['ArrowDown', 'KeyS'],
};

/** Flight down the trench: distance s, lateral u and height v above the floor, in the trench frame. */
export class GameScene implements Scene {
  private readonly renderer: Renderer;
  private readonly backdrop: Backdrop;
  private readonly sky: Sky;
  private world: TrenchWorld | null = null;
  /** Set when the flight has been passed on to the backdrop, which then owns the world. */
  private handedOver = false;
  private go: GoFn = () => { };
  private readonly held = new Set<string>();
  private readonly frame = newFrame();
  private readonly aheadFrame = newFrame();
  private readonly camPos = new THREE.Vector3();
  private mode: RenderMode = 1;

  private s = 0;
  private u = 0;
  private v = 4;
  private velU = 0;
  private velV = 0;
  private roll = 0;
  private bounceT = 0;
  private floorT = 0;
  private shake = 0;
  private speed = FORWARD_SPEED;
  private lasers: Lasers | null = null;
  private enemyLasers: EnemyLasers | null = null;
  private turretLasers: EnemyLasers | null = null;
  private turrets: Turrets | null = null;
  private wallTurretLasers: EnemyLasers | null = null;
  private wallTurrets: Turrets | null = null;
  /** Damage from enemy and turret bolts that hit the ship since the last collision check. */
  private shotPending = 0;
  private readonly debris: Debris;
  private enemies: Enemies | null = null;
  /** Seconds until the next enemy is introduced. */
  private spawnTimer = 3;
  /** Seconds into the opening cinematic while it plays, otherwise -1. */
  private introT = -1;
  /** Seconds since the game started, for the count-down text. */
  private clockT = 0;
  /** Where the distance travelled counts from: the end of the opening cinematic. */
  private distanceBase = 0;
  private countdownStep = 0;
  private volleyAt: THREE.Vector3 | null = null;
  private readonly listenerForward = new THREE.Vector3();
  private readonly listenerUp = new THREE.Vector3();
  /** Seconds since the player took control; eases the bend drift in so the hand-over has no jolt. */
  private controlT = 0;
  /** How far the ship's heading is turned off the path direction by lateral drift (radians). */
  private driftHeading = 0;
  public readonly player = new Player();
  private readonly hud = new Hud();
  private readonly flash = new Flash();
  private readonly wow = new Wow();
  private score = 0;
  private scrapeT = 0;
  /** Obstacles that have already hurt the ship, so each one only counts once. */
  private readonly hitIds = new Set<number>();
  /** Smallest gap between the ship and each barrier it is crossing, for the near-miss whizz. */
  private readonly barGap = new Map<number, number>();
  private readonly whumped = new Set<number>();
  /** Beams passed cleanly in a row. */
  private streak = 0;
  private streakS0 = 0;
  private inTunnel = false;
  private tunnelClean = false;
  /** Seconds since the ship was destroyed, or -1 while it is flying. */
  private deathT = -1;
  private readonly push = new THREE.Vector3();

  constructor(renderer: Renderer, backdrop: Backdrop) {
    this.renderer = renderer;
    this.backdrop = backdrop;
    this.sky = backdrop.sky;
    this.debris = backdrop.debris;
  }

  public enter(go: GoFn): void {
    this.go = go;
    this.backdrop.stop();
    setMusic(false, INTRO_S * 1000);
    this.handedOver = false;
    this.hud.show(true);
    this.score = 0;
    this.scrapeT = 0;
    this.hitIds.clear();
    this.barGap.clear();
    this.whumped.clear();
    this.streakS0 = 0;
    this.inTunnel = false;
    this.tunnelClean = false;
    this.deathT = -1;
    this.wow.reset();
    this.renderer.scene.add(this.wow.sprite);
    this.s = 0;
    this.u = 0;
    this.v = 4;
    this.velU = 0;
    this.velV = 0;
    this.roll = 0;
    this.bounceT = 0;
    this.floorT = 0;
    this.shake = 0;
    this.speed = FORWARD_SPEED;
    this.driftHeading = 0;
    this.player.reset();
    difficulty.reset();
    hueShift.value = 0;
    const seed = Math.floor(Math.random() * 1e9);
    this.world = new TrenchWorld(seed);
    this.world.setMode(this.mode);
    this.debris.mode = this.mode;
    this.world.update(0, true);
    this.lasers = new Lasers(this.world, this.debris);
    this.lasers.onFire = () => bus.emit<SpatialPayload>(GameEvents.shipFires, { position: this.camPos.clone() });
    this.lasers.onObstacleBlast = (pos) => bus.emit<SpatialPayload>(GameEvents.obstacleDestroyed, { position: pos.clone() });
    this.enemyLasers = new EnemyLasers(this.world, this.debris, this.lasers);
    this.turretLasers = new EnemyLasers(this.world, this.debris, this.lasers, TURRET_BOLT_CORE, TURRET_BOLT_GLOW);
    this.turretLasers.target = { hit: (at) => this.enemies?.hit(at, settings.turretBoltDamage) ?? false };
    this.wallTurretLasers = new EnemyLasers(this.world, this.debris, this.lasers, WALL_BOLT_CORE, WALL_BOLT_GLOW);
    this.lasers.target = {
      hit: (at) => {
        const enemies = this.enemies;
        if (enemies?.hit(at)) {
          bus.emit(GameEvents.opponentHit);
          if (!enemies.lastHitKilled) bus.emit<SpatialPayload>(GameEvents.enemyHit, { position: at.clone() });
          this.addScore(SCORE_ENEMY_HIT + (enemies.lastHitKilled ? SCORE_ENEMY_KILL : 0));
          return true;
        }
        if (this.turrets?.hit(at)) {
          bus.emit(GameEvents.opponentHit);
          this.addScore(SCORE_GROUND_TURRET_HIT);
          return true;
        }
        if (this.wallTurrets?.hit(at)) {
          bus.emit(GameEvents.opponentHit);
          this.addScore(SCORE_WALL_TURRET_HIT);
          return true;
        }
        return false;
      },
    };
    this.shotPending = 0;
    for (const m of [this.lasers.mesh, this.enemyLasers.mesh, this.turretLasers.mesh, this.wallTurretLasers.mesh]) glows(m);
    this.lasers.mesh.name = 'playerBolts';
    this.enemyLasers.mesh.name = 'enemyBolts';
    this.turretLasers.mesh.name = 'turretBolts';
    this.wallTurretLasers.mesh.name = 'wallBolts';
    this.debris.mesh.name = 'debris';
    this.renderer.scene.add(this.sky.group, this.world.group, this.lasers.mesh, this.enemyLasers.mesh, this.turretLasers.mesh, this.wallTurretLasers.mesh, this.debris.mesh);
    this.spawnTimer = 3;
    this.introT = 0;
    this.clockT = 0;
    this.distanceBase = 0;
    this.u = INTRO_SIDE;
    this.v = INTRO_HEIGHT;
    this.countdownStep = 0;
    this.controlT = 0;
    const world = this.world;
    Enemies.create(world.path).then((enemies) => {
      if (this.world !== world) {
        enemies.dispose();
        return;
      }
      enemies.onDestroyed = (pos, velocity) => bus.emit<SpatialPayload>(GameEvents.explosion, { position: pos.clone(), velocity: velocity.clone() });
      this.enemies = enemies;
      this.renderer.scene.add(enemies.group);
    }).catch(console.error);
    Turrets.create(world.path, seed, 'ground').then((turrets) => {
      if (this.world !== world) {
        turrets.dispose();
        return;
      }
      turrets.onDestroyed = (pos) => bus.emit<SpatialPayload>(GameEvents.explosion, { position: pos.clone() });
      this.turrets = turrets;
      this.renderer.scene.add(turrets.group);
    }).catch(console.error);
    Turrets.create(world.path, seed, 'wall').then((turrets) => {
      if (this.world !== world) {
        turrets.dispose();
        return;
      }
      turrets.onDestroyed = (pos) => bus.emit<SpatialPayload>(GameEvents.explosion, { position: pos.clone() });
      this.wallTurrets = turrets;
      this.renderer.scene.add(turrets.group);
    }).catch(console.error);
    window.addEventListener('keydown', this.onDown);
    window.addEventListener('keyup', this.onUp);
    this.placeCamera();
  }

  public exit(): void {
    window.removeEventListener('keydown', this.onDown);
    window.removeEventListener('keyup', this.onUp);
    this.held.clear();
    difficulty.reset();
    highScores.pending = this.score;
    highScores.distance = this.s - this.distanceBase;
    this.hud.show(false);
    this.flash.clear();
    this.wow.reset();
    this.renderer.scene.remove(this.wow.sprite);
    if (!this.handedOver) this.renderer.scene.remove(this.sky.group, this.debris.mesh);
    this.clearHostiles();
    director.clear();
    setAtmosZone(null);
    setMusic(true);
    if (this.wallTurretLasers) {
      this.renderer.scene.remove(this.wallTurretLasers.mesh);
      this.wallTurretLasers.dispose();
      this.wallTurretLasers = null;
    }
    if (this.turretLasers) {
      this.renderer.scene.remove(this.turretLasers.mesh);
      this.turretLasers.dispose();
      this.turretLasers = null;
    }
    if (this.enemyLasers) {
      this.renderer.scene.remove(this.enemyLasers.mesh);
      this.enemyLasers.dispose();
      this.enemyLasers = null;
    }
    if (this.lasers) {
      this.renderer.scene.remove(this.lasers.mesh);
      this.lasers.dispose();
      this.lasers = null;
    }
    if (this.world && !this.handedOver) {
      this.renderer.scene.remove(this.world.group);
      this.world.dispose();
    }
    this.world = null;
    if (!this.handedOver) this.backdrop.start(this.mode);
  }

  /** Removes the enemy fighters and both kinds of turret. */
  private clearHostiles(): void {
    if (this.enemies) {
      this.renderer.scene.remove(this.enemies.group);
      this.enemies.dispose();
      this.enemies = null;
    }
    if (this.turrets) {
      this.renderer.scene.remove(this.turrets.group);
      this.turrets.dispose();
      this.turrets = null;
    }
    if (this.wallTurrets) {
      this.renderer.scene.remove(this.wallTurrets.group);
      this.wallTurrets.dispose();
      this.wallTurrets = null;
    }
  }

  public onKey(code: string): void {
    if (code === 'Escape') this.go('gameOver');
    if (code === 'KeyV') {
      this.mode = this.mode === 1 ? 0 : 1;
      this.world?.setMode(this.mode);
      this.debris.mode = this.mode;
    }
  }

  public update(dt: number): void {
    // Cannot update player movement until a world exists.
    if (!this.world) return;

    if (this.deathT >= 0) {
      this.updateDeath(dt);
      return;
    }

    this.updateCountdown(dt);
    if (this.introT >= 0) {
      this.updateIntro(dt);
      return;
    }
    // Read player input axes.
    // Horizontal: right = +1, left = -1.
    // Steering is ignored briefly after a side-wall bounce so the ship can't be held against the wall.
    this.bounceT = Math.max(0, this.bounceT - dt);
    this.controlT += dt;
    difficulty.tick(dt);
    this.floorT = Math.max(0, this.floorT - dt);
    const ax = this.bounceT > 0 ? 0 : this.axis(KEYS.right) - this.axis(KEYS.left);

    // Vertical input, optionally inverted by user settings.
    // Ignored briefly after a floor/ceiling impact so the rebound isn't immediately cancelled by held keys.
    const ay =
      this.floorT > 0 ? 0 :
        (this.axis(KEYS.up) - this.axis(KEYS.down)) *
        (settings.invertY ? -1 : 1);

    // Exponential smoothing factor.
    // Produces framerate-independent acceleration/deceleration.
    const k = 1 - Math.exp(-PLAYER_RESPONSE * dt);

    // Smoothly move current lateral/vertical velocity
    // toward the desired velocity based on player input.
    this.velU += (ax * PLAYER_LATERAL_SPEED - this.velU) * k;
    // A floor rebound keeps its speed for the lock time instead of being pulled back towards the (ignored) input.
    if (this.floorT <= 0) this.velV += (ay * MAX_VERTICAL_SPEED - this.velV) * k;

    // Forward speed is constant: obstacles never slow the ship.
    const prevS = this.s;
    this.s += this.speed * dt;
    this.scrapeT = Math.max(0, this.scrapeT - dt);

    // Determine current movement limits based on trench shape.
    const maxU =
      halfWidth(this.s) +
      slopeWidth(this.s) * 0.9 -
      SIDE_MARGIN;

    // Without lateral guidance the ship keeps flying straight through bends, so it drifts towards the outside.
    // The drift speed is the path's turn rate times DRIFT_REACH, which is about the ship's lateral top speed at the tightest bend.
    const turn = this.world.path.sample(this.s + 1, this.aheadFrame).yaw - this.world.path.sample(this.s, this.frame).yaw;
    const driftRamp = THREE.MathUtils.smoothstep(this.controlT, 0, DRIFT_RAMP_S);
    const driftU = this.bounceT > 0 ? 0 : -(1 - settings.guidance) * turn * this.speed * DRIFT_REACH * driftRamp;
    this.driftHeading += (Math.atan2(driftU, this.speed) - this.driftHeading) * k;

    // Position the player would like to move to this frame.
    const wantU = this.u + (this.velU + driftU) * dt;
    const wantV = this.v + this.velV * dt;

    // Clamp lateral movement to trench boundaries.
    this.u = THREE.MathUtils.clamp(wantU, -maxU, maxU);

    // Side-wall impact: bounce back inside the wall and away from it.
    const sideHit = Math.abs(wantU) > maxU;
    if (sideHit) {
      const side = Math.sign(wantU);
      this.u = side * (maxU - BOUNCE_DISTANCE);
      this.velU = -side * BOUNCE_SPEED;
      this.bounceT = BOUNCE_TIME;
    }

    // v is measured from the fixed rim level,
    // so the floor can sink below 0 while banks rise upward.
    const minV = terrainV(this.u, this.s) + MIN_HEIGHT;

    // Open sky above, but spires can stand higher than the rim, so never put the ceiling below the ground.
    const maxV = Math.max(rimHeight(this.s) + CEILING_ALLOWANCE, minV);

    // Clamp vertical movement between floor and ceiling.
    this.v = THREE.MathUtils.clamp(wantV, minV, maxV);

    // Estimate how strongly the terrain is pushing
    // the ship upward this frame.
    const push =
      (minV - wantV) / Math.max(dt, 1e-4);

    // Consider it a collision if:
    // 1. We attempted to leave the trench laterally, or
    // 2. The ground had to push us upward aggressively.
    // Terrain and side walls scrape for a point per tick; obstacles hurt once each (a tunnel entrance more than a barrier).
    let scraping = sideHit || push > PUSH_HIT_SPEED;
    let hit = scraping;
    let damage = 0;

    // Obstacles are always smashed through: the ship takes the hit (damage, shake) but keeps its forward speed.
    let shotHit = false;
    for (const o of this.world.obstacles.range(prevS, this.s)) {
      if (o.grid.count === 0 || this.s < o.s0 || prevS > o.s1) continue;
      if (o.kind === 'bar' && !o.blocking) {
        const gap = clearance(o, this.u, this.v, SHIP_RADIUS, BARRIER_NEAR_MISS);
        this.barGap.set(o.id, Math.min(this.barGap.get(o.id) ?? BARRIER_NEAR_MISS, gap));
      }
      if (!blockedAt(o, this.u, this.v, SHIP_RADIUS)) continue;
      hit = true;
      this.lasers?.smash(o, this.u, this.v, this.s);
      if (o.tunnelPart !== 'start' && o.kind === 'tunnel') scraping = true;
      else if (!this.hitIds.has(o.id)) damage += o.tunnelPart === 'start' ? tunnelEntranceDamage(holeOverlap(o, this.u, this.v, SHIP_RADIUS)) : BARRIER_DAMAGE;
      this.hitIds.add(o.id);
    }
    if (this.hitIds.size > 400) this.hitIds.clear();

    if (scraping && this.scrapeT <= 0) {
      damage += SCRAPE_DAMAGE;
      this.scrapeT = SCRAPE_INTERVAL;
    }
    if (this.shotPending > 0) {
      this.flash.trigger();
      damage += this.shotPending;
      this.shotPending = 0;
      shotHit = true;
    }
    if (hit || shotHit) {
      this.streak = 0;
      this.tunnelClean = false;
    }
    this.player.hurt(damage);
    this.trackProgress(prevS, hit || shotHit);
    if (this.player.destroyed) this.startDeath();

    // Stop movement into a wall.
    if (Math.abs(this.u) >= maxU) this.velU = 0;

    // Stop movement into floor or ceiling. A hard floor impact rebounds the ship off the ground instead of pinning it.
    if (push > PUSH_HIT_SPEED) {
      // The rebound is on top of the speed the ground itself is rising (a ramp), so the ship actually leaves it.
      const rise = Math.max(0, (terrainV(this.u, this.s) - terrainV(this.u, prevS)) / Math.max(dt, 1e-4));
      this.velV = Math.min(Math.max(push * FLOOR_REBOUND, MIN_REBOUND_SPEED), MAX_REBOUND_SPEED) + rise;
      this.floorT = FLOOR_LOCK_TIME;
    } else if (this.v <= minV) {
      this.velV = Math.max(0, this.velV);
    } else if (this.v >= maxV) {
      this.velV = Math.min(0, this.velV);
    }

    // Smoothly blend camera shake in and out.
    // Collision increases shake quickly (attack),
    // no collision lets it decay slowly.
    this.shake +=
      ((hit || shotHit ? 1 : 0) - this.shake) *
      (1 -
        Math.exp(
          -(hit || shotHit ? SHAKE_ATTACK : SHAKE_DECAY) * dt
        ));

    // Update world systems based on current progress.
    this.updateWorld(dt, this.held.has('Space'));

    // Position and orient the camera.
    this.placeCamera(dt);
  }

  /** The opening swoop: the camera flies down and in from high above the valley while the ship cruises on, uncontrollable and unharmed. */
  private updateIntro(dt: number): void {
    this.introT += dt;
    const p = Math.min(1, this.introT / INTRO_S);
    const e = THREE.MathUtils.smootherstep(p, 0, 1);
    const prevU = this.u;
    this.s += this.speed * dt;
    this.u = INTRO_SIDE * (1 - e);
    this.v = 4 + (INTRO_HEIGHT - 4) * Math.pow(1 - e, 1.3);
    // The sideways sweep is what banks the camera, through the usual bank response.
    this.velU = dt > 0 ? (this.u - prevU) / dt : 0;
    this.velV = 0;
    this.distanceBase = this.s;
    if (this.introT >= INTRO_S) {
      this.introT = -1;
      this.u = 0;
      this.v = 4;
      this.velU = 0;
    }
    this.updateWorld(dt, false);
    this.placeCamera(dt);
  }

  /** Each count-down word appears in turn and bursts into sparks, like a bonus word. */
  private updateCountdown(dt: number): void {
    if (this.countdownStep >= COUNTDOWN_WORDS.length) return;
    this.clockT += dt;
    const due = Math.floor((this.clockT - COUNTDOWN_START_S) / COUNTDOWN_STEP_S);
    if (due >= this.countdownStep) {
      this.wow.trigger(COUNTDOWN_WORDS[this.countdownStep]);
      this.countdownStep++;
    }
  }

  private updateWorld(dt: number, firing: boolean): void {
    const world = this.world!;
    world.update(this.s);

    this.lasers?.update(dt, { position: this.renderer.camera.position, quaternion: this.renderer.camera.quaternion, s: this.s, speed: this.speed, firing });
    this.debris.update(dt);
    this.wow.update(dt, this.renderer.camera, this.speed, this.debris);
    this.hud.update(dt, this.player.health, this.score, this.s - this.distanceBase);

    if (this.enemies && this.introT < 0) {
      this.spawnTimer -= dt;
      if (this.spawnTimer <= 0) {
        this.spawnTimer = Infinity;
        this.enemies.spawn();
      }
      this.enemies.update(dt, this.s, world.obstacles);
      this.volleyAt = null;
      for (const shot of this.enemies.shots) {
        this.enemyLasers?.fire(shot);
        this.announceShot(shot, GameEvents.enemyFires);
      }
    }
    this.shotPending += (this.enemyLasers?.update(dt, this.renderer.camera.position, this.s) ?? 0) * ENEMY_BOLT_DAMAGE;
    if (this.turrets) {
      this.turrets.update(dt, this.renderer.camera.position, this.s, this.speed, world.obstacles);
      this.volleyAt = null;
      for (const shot of this.turrets.shots) {
        this.turretLasers?.fire(shot);
        this.announceShot(shot, GameEvents.groundTurretFires);
      }
    }
    this.shotPending += (this.turretLasers?.update(dt, this.renderer.camera.position, this.s) ?? 0) * settings.turretBoltDamage;
    if (this.wallTurrets) {
      this.wallTurrets.update(dt, this.renderer.camera.position, this.s, this.speed, world.obstacles);
      this.volleyAt = null;
      for (const shot of this.wallTurrets.shots) {
        this.wallTurretLasers?.fire(shot);
        this.announceShot(shot, GameEvents.wallTurretFires);
      }
    }
    this.shotPending += (this.wallTurretLasers?.update(dt, this.renderer.camera.position, this.s) ?? 0) * settings.turretBoltDamage;
  }

  private addScore(points: number): void {
    this.score += points;
  }

  private bonus(sub?: string): void {
    this.addScore(SCORE_BONUS);
    this.wow.trigger(undefined, sub);
  }

  /** Awards the tunnel and beam-run bonuses for what the ship has just flown past; `hit` is whether it was hurt this frame. */
  private trackProgress(prevS: number, hit: boolean): void {
    for (const o of this.world!.obstacles.range(prevS, this.s)) {
      if (o.tunnelPart === 'start' && prevS < o.s0 && this.s >= o.s0) {
        this.inTunnel = true;
        this.tunnelClean = !hit && !this.hitIds.has(o.id);
      } else if (o.tunnelPart === 'end' && this.inTunnel && prevS < o.s1 && this.s >= o.s1) {
        this.inTunnel = false;
        if (this.tunnelClean) {
          this.bonus('health bonus');
          this.player.heal(difficulty.tunnelBonus());
        }
      } else if (o.kind === 'bar' && !o.blocking && prevS < o.s1 && this.s >= o.s1) {
        // Only beams flown under in a trench at most BARRIER_MAX_WALL high count, and all five must fit within BARRIER_RUN_LENGTH.
        const mid = (o.s0 + o.s1) / 2;
        const gap = this.barGap.get(o.id);
        this.barGap.delete(o.id);
        if (gap !== undefined && gap < BARRIER_NEAR_MISS && !this.hitIds.has(o.id)) {
          bus.emit<SpatialPayload>(GameEvents.barrierNearMiss, { position: this.camPos.clone() });
        }
        const lowWall = rimHeight(mid) + floorDrop(mid) <= BARRIER_MAX_WALL;
        // Any beam flown under without a touch heals, wherever its clear way was.
        const beamMid = o.grid.v0 + o.grid.nv / 2;
        if (!this.hitIds.has(o.id) && this.v < beamMid) {
          this.player.heal(BARRIER_HEAL);
          this.wow.trigger(`+${BARRIER_HEAL}`, 'health bonus');
        }
        const clean = !this.hitIds.has(o.id) && o.passUnder === true && this.v < o.gv && lowWall;
        if (!clean || o.s1 - this.streakS0 > BARRIER_RUN_LENGTH) this.streak = 0;
        if (!clean) continue;
        if (this.streak === 0) this.streakS0 = o.s0;
        if (++this.streak >= BARRIER_STREAK) {
          this.streak = 0;
          this.bonus();
        }
      }
    }
  }

  /** Blows the ship up: a burst of sparks and wall chunks, then the camera takes over (see `updateDeath`). */
  private startDeath(): void {
    if (this.deathT >= 0 || !this.world) return;
    this.deathT = 0;
    setMusic(true);
    bus.emit(GameEvents.shipDestroyed);
    this.world.behind = VIEW_DISTANCE;
    this.velU = 0;
    this.velV = 0;
    this.wow.reset();
    const forward = this.world.path.sample(this.s, this.frame).forward;
    for (let i = 0; i < DEATH_SPARKS + DEATH_CHUNKS; i++) {
      this.push.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize().multiplyScalar(10 + Math.random() * 25).addScaledVector(forward, this.speed);
      if (i < DEATH_SPARKS) this.debris.spawn(this.camPos, this.push);
      else this.debris.spawnChunk(this.camPos, this.push, this.s, Math.random());
    }
    this.shake = 1;
  }

  /** After the ship is destroyed the world keeps scrolling while the camera climbs, turns round and looks back at the explosion. */
  private updateDeath(dt: number): void {
    this.deathT += dt;
    this.s += this.speed * dt;
    this.shotPending = 0;
    this.driftHeading *= Math.exp(-2 * dt);
    this.shake += ((this.deathT < 0.5 ? 1 : 0) - this.shake) * (1 - Math.exp(-SHAKE_DECAY * dt));
    const ceiling = Math.max(rimHeight(this.s) + BACKDROP_ALTITUDE, terrainV(this.u, this.s) + 3);
    this.v = Math.max(Math.min(this.v + DEATH_RISE_SPEED * dt, ceiling), terrainV(this.u, this.s) + 3);
    if (this.deathT >= DEATH_CLEAR_AT) {
      this.world?.setEmpty(true);
      this.clearHostiles();
    }
    this.updateWorld(dt, false);
    this.placeCamera(dt);
    if (this.deathT >= DEATH_TEXT_AT) this.backdrop.showBanner(true);
    if (this.deathT >= DEATH_END_AT && this.world) {
      this.world.behind = TRENCH_BEHIND;
      this.backdrop.adopt({ world: this.world, s: this.s, u: this.u, v: this.v });
      this.handedOver = true;
      this.go('gameOver');
    }
  }


  private placeCamera(dt = 0): void {
    // Cannot place the camera without a world.
    if (!this.world) return;

    // Sample the current path frame.
    // Provides position and orientation vectors
    // describing the trench at distance s.
    const f = this.world.path.sample(
      this.s,
      this.frame
    );

    // Start at the trench centreline, then offset
    // by player-controlled lateral (u) and vertical (v)
    // movement relative to the path frame.
    this.camPos
      .copy(f.pos)
      .addScaledVector(f.right, this.u)
      .addScaledVector(f.up, this.v);

    const cam = this.renderer.camera;

    // Place the camera.
    cam.position.copy(this.camPos);

    // Compute desired roll angle from lateral velocity.
    // Faster side movement produces more banking.
    const maxBank = settings.maxBank * DEG;

    const target = THREE.MathUtils.clamp(
      -this.velU * settings.bankPerSpeed * DEG,
      -maxBank,
      maxBank
    );

    // Smoothly rotate toward the desired bank angle.
    this.roll +=
      (target - this.roll) *
      (1 - Math.exp(-settings.bankResponse * dt));

    // Orient camera to follow trench pitch and yaw,
    // while applying ship banking as roll. After the ship is destroyed it turns round and looks back down at the wreckage.
    const turnOut = this.deathT < 0 ? 0 : THREE.MathUtils.smoothstep(this.deathT, 0, DEATH_TURN_TIME);
    const turnBack = this.deathT < 0 ? 0 : THREE.MathUtils.smoothstep(this.deathT, DEATH_RETURN_AT, DEATH_END_AT);
    // 1 while looking back at the wreckage; the two turns together are a full circle, ending facing forward again.
    const lookBack = turnOut - turnBack;
    const yaw = -(f.yaw + this.driftHeading) + Math.PI * (turnOut + turnBack);
    const intro = this.introT >= 0 ? Math.pow(1 - THREE.MathUtils.smootherstep(this.introT / INTRO_S, 0, 1), 1.3) : 0;
    cam.rotation.set(
      f.pitch * PITCH_FOLLOW * (1 - lookBack) - DEATH_LOOK_DOWN * lookBack - BACKDROP_PITCH * turnBack - INTRO_PITCH * intro,
      yaw,
      this.roll,
      'YXZ'
    );

    // Update sky system using:
    // - current camera position
    // - distance travelled
    // - a point ahead on the path
    // - current yaw direction
    this.sky.update(
      this.camPos,
      this.s,
      this.world.path.sample(
        this.s + 300,
        this.aheadFrame
      ).pos,
      dt,
      yaw,
    );

    this.updateAudio(dt);
    this.flash.update(dt);
    // Apply collision shake to camera position and rotation.
    if (this.shake > 0.01) {
      // Random value between -1 and +1.
      const j = (): number => Math.random() * 2 - 1;

      const a = this.shake;

      // Small random positional offsets.
      cam.position
        .addScaledVector(
          f.right,
          j() * SHAKE_OFFSET * a
        )
        .addScaledVector(
          f.up,
          j() * SHAKE_OFFSET * a
        );

      // Small random rotational offsets.
      cam.rotation.x += j() * SHAKE_ANGLE * a;
      cam.rotation.y += j() * SHAKE_ANGLE * a;
      cam.rotation.z += j() * SHAKE_ANGLE * 2 * a;
    }
  }

  /** A fighter's volley has several bolts leaving a few metres apart; they make one sound, so only the first is announced. */
  private announceShot(shot: EnemyShot, event: typeof GameEvents.enemyFires | typeof GameEvents.groundTurretFires | typeof GameEvents.wallTurretFires): void {
    if (this.volleyAt && this.volleyAt.distanceToSquared(shot.position) < VOLLEY_SPREAD * VOLLEY_SPREAD) return;
    this.volleyAt = shot.position;
    // The sound is the bolt itself, so it moves at the bolt's velocity rather than the shooter's.
    const velocity = shot.direction.clone().multiplyScalar(shot.speed ?? ENEMY_BOLT_SPEED);
    bus.emit<SpatialPayload>(event, { position: shot.position, velocity });
  }

  /** Feeds the camera (the player's ears) and the bolts in flight to the audio director. Called before the camera shake is applied. */
  private updateAudio(dt: number): void {
    if (dt <= 0) return;
    const cam = this.renderer.camera;
    this.listenerForward.set(0, 0, -1).applyQuaternion(cam.quaternion);
    this.listenerUp.set(0, 1, 0).applyQuaternion(cam.quaternion);
    director.setListener(this.camPos, this.listenerForward, this.listenerUp, dt);
    // Open ground is where ground turrets can stand (see Turrets.place); the ambience goes quiet once the ship is destroyed.
    setAtmosZone(this.deathT >= 0 ? null : this.inTunnel ? 'tunnel' : valleyBlend(this.s) >= 0.15 ? 'open' : 'trench');
    if (this.enemyLasers) director.watchBolts(this.enemyLasers.active, dt);
    if (this.turretLasers) director.watchBolts(this.turretLasers.active, dt);
    director.syncLoops('enemyEngine', this.enemies?.emitters ?? []);
    if (this.wallTurretLasers) director.watchBolts(this.wallTurretLasers.active, dt);
    if (this.deathT < 0) this.whump(dt);
  }

  /** Emits the whump for each obstacle the ship is about to pass: WHUMP_LEAD_S before its middle, louder the closer it is in height. */
  private whump(dt: number): void {
    const world = this.world;
    if (!world || this.speed <= 0) return;
    for (const o of world.obstacles.range(this.s, this.s + this.speed * (WHUMP_LEAD_S + dt))) {
      if (o.kind === 'tunnel' || o.kind === 'partial' || this.whumped.has(o.id)) continue;
      const t = ((o.s0 + o.s1) / 2 - this.s) / this.speed;
      if (t > WHUMP_LEAD_S + dt) continue;
      this.whumped.add(o.id);
      if (t <= 0) continue;
      const gap = verticalGap(o, this.v);
      const gain = 1 / (1 + (gap / WHUMP_FALLOFF) ** 2);
      if (gain < WHUMP_MIN_GAIN) continue;
      // The trigger lands in (LEAD, LEAD + dt]; the delay makes up the difference, less half a frame for the director's next update.
      bus.emit<SpatialPayload>(GameEvents.obstaclePass, { position: this.camPos.clone(), gain, delayMs: Math.max(0, t - WHUMP_LEAD_S - dt / 2) * 1000 });
    }
    if (this.whumped.size > 400) this.whumped.clear();
  }

  private axis(codes: string[]): number {
    return codes.some((c) => this.held.has(c)) ? 1 : 0;
  }

  private readonly onDown = (e: KeyboardEvent): void => {
    this.held.add(e.code);
  };

  private readonly onUp = (e: KeyboardEvent): void => {
    this.held.delete(e.code);
  };
}
