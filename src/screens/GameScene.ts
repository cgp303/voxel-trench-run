import * as THREE from 'three';
import type { Renderer } from '../scene/Renderer.ts';
import { settings } from '../config/settings.ts';
import { FORWARD_SPEED, MAX_LATERAL_SPEED, MAX_VERTICAL_SPEED } from '../config/constants.ts';
import { Player } from '../game/Player.ts';
import { Debris } from '../game/Debris.ts';
import { Lasers } from '../game/Lasers.ts';
import { EnemyLasers, ENEMY_BOLT_DAMAGE } from '../game/EnemyLasers.ts';
import { Enemies } from '../game/Enemies.ts';
import { blockedAt, SHIP_RADIUS } from '../trench/Obstacles.ts';
import { Sky } from '../trench/Sky.ts';
import { TRENCH_WIDTH, newFrame, rimHeight, slopeWidth, terrainV } from '../trench/TrenchPath.ts';
import { TrenchWorld } from '../trench/TrenchWorld.ts';
import type { RenderMode } from '../trench/TrenchMaterial.ts';
import type { GoFn, Scene } from './Scene.ts';

const RESPONSE = 9;
// A side-wall hit moves the ship this far inward, throws it away from the wall at this speed, and locks steering for this long.
const BOUNCE_DISTANCE = 2.5;
const BOUNCE_SPEED = 14;
const BOUNCE_TIME = 0.35;
// Metres of travel over which the path's turn rate is converted into drift speed when lateral guidance is off.
const DRIFT_REACH = 25;
const SIDE_MARGIN = 1.5;
const MIN_HEIGHT = 1.2;
const CEILING_ALLOWANCE = 2.5;
// Ground pushing the ship up faster than this (m/s) counts as an impact rather than a graze along a bank.
const PUSH_HIT_SPEED = 3;
// A hard floor impact rebounds at this fraction of the impact speed (capped), and vertical input is ignored for the lock time.
const FLOOR_REBOUND = 0.4;
const MAX_REBOUND_SPEED = 6;
const FLOOR_LOCK_TIME = 0.2;
const PITCH_FOLLOW = 0.6;
const DEG = Math.PI / 180;
// Collision shake: positional jitter in metres, angular jitter in radians, and how fast it ramps up and dies away.
const SHAKE_OFFSET = 0.35;
const SHAKE_ANGLE = 0.025;
const SHAKE_ATTACK = 40;
const SHAKE_DECAY = 8;

const KEYS = {
  left: ['ArrowLeft', 'KeyA'],
  right: ['ArrowRight', 'KeyD'],
  up: ['ArrowUp', 'KeyW'],
  down: ['ArrowDown', 'KeyS'],
};

/** Flight down the trench: distance s, lateral u and height v above the floor, in the trench frame. */
export class GameScene implements Scene {
  private readonly renderer: Renderer;
  private readonly sky = new Sky();
  private world: TrenchWorld | null = null;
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
  /** Enemy bolts that hit the ship since the last collision check. */
  private shotPending = 0;
  private readonly debris = new Debris();
  private enemies: Enemies | null = null;
  /** Seconds until the next enemy is introduced. */
  private spawnTimer = 3;
  /** How far the ship's heading is turned off the path direction by lateral drift (radians). */
  private driftHeading = 0;
  public readonly player = new Player();

  constructor(renderer: Renderer) {
    this.renderer = renderer;
  }

  public enter(go: GoFn): void {
    this.go = go;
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
    this.world = new TrenchWorld(Math.floor(Math.random() * 1e9));
    this.world.setMode(this.mode);
    this.debris.mode = this.mode;
    this.world.update(0, true);
    this.lasers = new Lasers(this.world, this.debris);
    this.enemyLasers = new EnemyLasers(this.world, this.debris, this.lasers);
    this.shotPending = 0;
    this.renderer.scene.add(this.sky.group, this.world.group, this.lasers.mesh, this.enemyLasers.mesh, this.debris.mesh);
    this.spawnTimer = 3;
    const world = this.world;
    Enemies.create(world.path).then((enemies) => {
      if (this.world !== world) {
        enemies.dispose();
        return;
      }
      this.enemies = enemies;
      if (this.lasers) this.lasers.target = enemies;
      this.renderer.scene.add(enemies.group);
    }).catch(console.error);
    window.addEventListener('keydown', this.onDown);
    window.addEventListener('keyup', this.onUp);
    this.placeCamera();
  }

  public exit(): void {
    window.removeEventListener('keydown', this.onDown);
    window.removeEventListener('keyup', this.onUp);
    this.held.clear();
    this.renderer.scene.remove(this.sky.group, this.debris.mesh);
    if (this.enemies) {
      this.renderer.scene.remove(this.enemies.group);
      this.enemies.dispose();
      this.enemies = null;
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
    if (this.world) {
      this.renderer.scene.remove(this.world.group);
      this.world.dispose();
      this.world = null;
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

    // Read player input axes.
    // Horizontal: right = +1, left = -1.
    // Steering is ignored briefly after a side-wall bounce so the ship can't be held against the wall.
    this.bounceT = Math.max(0, this.bounceT - dt);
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
    const k = 1 - Math.exp(-RESPONSE * dt);

    // Smoothly move current lateral/vertical velocity
    // toward the desired velocity based on player input.
    this.velU += (ax * MAX_LATERAL_SPEED - this.velU) * k;
    this.velV += (ay * MAX_VERTICAL_SPEED - this.velV) * k;

    // Forward speed is constant: obstacles never slow the ship.
    const prevS = this.s;
    this.s += this.speed * dt;
    this.player.update(dt);

    // Determine current movement limits based on trench shape.
    const maxU =
      TRENCH_WIDTH / 2 +
      slopeWidth(this.s) * 0.9 -
      SIDE_MARGIN;

    // Without lateral guidance the ship keeps flying straight through bends, so it drifts towards the outside.
    // The drift speed is the path's turn rate times DRIFT_REACH, which is about the ship's lateral top speed at the tightest bend.
    const turn = this.world.path.sample(this.s + 1, this.aheadFrame).yaw - this.world.path.sample(this.s, this.frame).yaw;
    const driftU = this.bounceT > 0 ? 0 : -(1 - settings.guidance) * turn * this.speed * DRIFT_REACH;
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
    let hit =
      sideHit ||
      push > PUSH_HIT_SPEED;

    // Obstacles are always smashed through: the ship takes the hit (damage, shake) but keeps its forward speed.
    let shotHit = false;
    for (const o of this.world.obstacles.range(prevS, this.s)) {
      if (o.grid.count === 0 || this.s < o.s0 || prevS > o.s1) continue;
      if (!blockedAt(o, this.u, this.v, SHIP_RADIUS)) continue;
      hit = true;
      this.lasers?.smash(o, this.u, this.v, this.s);
    }

    if (this.shotPending > 0) {
      this.player.shot(this.shotPending * ENEMY_BOLT_DAMAGE);
      this.shotPending = 0;
      shotHit = true;
    }
    if (hit) this.player.collide();

    // Stop movement into a wall.
    if (Math.abs(this.u) >= maxU) this.velU = 0;

    // Stop movement into floor or ceiling. A hard floor impact rebounds the ship off the ground instead of pinning it.
    if (push > PUSH_HIT_SPEED) {
      this.velV = Math.min(push * FLOOR_REBOUND, MAX_REBOUND_SPEED);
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
    this.world.update(this.s);

    this.lasers?.update(dt, { position: this.renderer.camera.position, quaternion: this.renderer.camera.quaternion, s: this.s, speed: this.speed, firing: this.held.has('Space') });
    this.debris.update(dt);

    if (this.enemies) {
      this.spawnTimer -= dt;
      if (this.spawnTimer <= 0) {
        this.spawnTimer = Infinity;
        this.enemies.spawn();
      }
      this.enemies.update(dt, this.s, this.world.obstacles);
      for (const shot of this.enemies.shots) this.enemyLasers?.fire(shot);
    }
    this.shotPending += this.enemyLasers?.update(dt, this.renderer.camera.position, this.s) ?? 0;

    // Position and orient the camera.
    this.placeCamera(dt);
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
    // while applying ship banking as roll.
    cam.rotation.set(
      f.pitch * PITCH_FOLLOW,
      -(f.yaw + this.driftHeading),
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
      -(f.yaw + this.driftHeading),
    );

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
