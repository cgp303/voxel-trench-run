import * as THREE from 'three';
import { cellAt, destructible, type Obstacle } from '../trench/Obstacles.ts';
import { newFrame, terrainV } from '../trench/TrenchPath.ts';
import type { TrenchWorld } from '../trench/TrenchWorld.ts';
import type { Debris } from './Debris.ts';
import type { Lasers } from './Lasers.ts';

/** Damage from one enemy bolt. */
export const ENEMY_BOLT_DAMAGE = 1;
/** Absolute bolt speed (m/s), flying back along the trench. The player closes on it at this plus the ship's speed. */
export const ENEMY_BOLT_SPEED = 100;
const BOLT_LIFE = 6;
const BOLT_LENGTH = 6;
const BOLT_WIDTH = 0.3;
/** A bolt this close to the ship's position counts as a hit. */
const HIT_RADIUS = 2.2;
/** Bolts are dropped once the ship has flown this far past them. */
const PASSED_DISTANCE = 30;
const SPARKS = 6;
const MAX_BOLTS = 128;
const CORE_COLOR = 0xffc8ff;
const GLOW_COLOR = 0xff00ff;
/** Glow shells as [width multiplier, opacity]; additive, like the player's bolts. */
const GLOW_SHELLS: Array<[number, number]> = [[2.5, 0.7], [5, 0.4], [10, 0.2]];
const STEP = 0.5;

/** A bolt an enemy wants to fire: where it leaves, which way it goes and the enemy's distance along the path. */
export interface EnemyShot {
  position: THREE.Vector3;
  direction: THREE.Vector3;
  s: number;
  /** Absolute speed (m/s); defaults to ENEMY_BOLT_SPEED. */
  speed?: number;
  /** The shooter's own velocity, for the sound's Doppler shift. */
  velocity?: THREE.Vector3;
  life?: number;
  /** Wall-breaking shots blast holes in destructible obstacles; ordinary ones just stop against them. */
  breaker?: boolean;
}

interface Bolt {
  pos: THREE.Vector3;
  dir: THREE.Vector3;
  s: number;
  life: number;
  speed: number;
  breaker: boolean;
}

/** Magenta bolts fired by enemies. They stop at terrain and obstacles (without damaging them) and hurt the player on contact. */
export class EnemyLasers {
  public readonly mesh: THREE.InstancedMesh;
  /** Anything these bolts can hit besides the player, terrain and obstacles (e.g. enemy ships for turret bolts). */
  public target: { hit(at: THREE.Vector3): boolean } | null = null;
  private readonly bolts: Bolt[] = [];
  private readonly world: TrenchWorld;
  private readonly debris: Debris;
  private readonly lasers: Lasers;
  private readonly frame = newFrame();
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3(BOLT_WIDTH, BOLT_WIDTH, BOLT_LENGTH);
  private readonly at = new THREE.Vector3();
  private readonly push = new THREE.Vector3();
  private readonly z = new THREE.Vector3(0, 0, 1);

  constructor(world: TrenchWorld, debris: Debris, lasers: Lasers, coreColor = CORE_COLOR, glowColor = GLOW_COLOR) {
    this.lasers = lasers;
    this.world = world;
    this.debris = debris;
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const material = new THREE.MeshBasicMaterial({ color: coreColor, fog: false, toneMapped: false });
    this.mesh = new THREE.InstancedMesh(geometry, material, MAX_BOLTS);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    for (const [grow, opacity] of GLOW_SHELLS) {
      const shell = new THREE.MeshBasicMaterial({
        color: glowColor,
        fog: false,
        toneMapped: false,
        transparent: true,
        opacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      shell.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader.replace(
          '#include <begin_vertex>',
          `vec3 transformed = position * vec3(${grow.toFixed(2)}, ${grow.toFixed(2)}, 1.0 + ${(grow * 0.04).toFixed(3)});`,
        );
      };
      const glow = new THREE.InstancedMesh(geometry, shell, MAX_BOLTS);
      glow.frustumCulled = false;
      glow.instanceMatrix = this.mesh.instanceMatrix;
      glow.count = 0;
      this.mesh.add(glow);
    }
  }

  /** Bolts in flight, for read-only use (near-miss detection). */
  public get active(): readonly { pos: THREE.Vector3; dir: THREE.Vector3; speed: number }[] {
    return this.bolts;
  }

  public fire(shot: EnemyShot): void {
    if (this.bolts.length >= MAX_BOLTS) return;
    this.bolts.push({ pos: shot.position.clone(), dir: shot.direction.clone(), s: shot.s, life: shot.life ?? BOLT_LIFE, speed: shot.speed ?? ENEMY_BOLT_SPEED, breaker: shot.breaker ?? false });
  }

  /** Advances the bolts; returns how many hit the ship at `shipPos` (distance `shipS` along the path). */
  public update(dt: number, shipPos: THREE.Vector3, shipS: number): number {
    let hits = 0;
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const b = this.bolts[i];
      b.life -= dt;
      const outcome = b.life <= 0 || b.s < shipS - PASSED_DISTANCE ? 'gone' : this.fly(b, b.speed * dt, shipPos);
      if (outcome === 'hit') hits++;
      if (outcome) this.bolts.splice(i, 1);
    }

    this.mesh.count = this.bolts.length;
    for (const child of this.mesh.children) (child as THREE.InstancedMesh).count = this.bolts.length;
    this.bolts.forEach((b, i) => {
      this.q.setFromUnitVectors(this.z, b.dir);
      this.m.compose(this.at.copy(b.pos), this.q, this.scale);
      this.mesh.setMatrixAt(i, this.m);
    });
    this.mesh.instanceMatrix.needsUpdate = true;
    return hits;
  }

  /** Moves a bolt along its line; returns 'hit' if it struck the ship, 'gone' if it hit the world, or null if still flying. */
  private fly(b: Bolt, distance: number, shipPos: THREE.Vector3): 'hit' | 'gone' | null {
    for (let travelled = 0; travelled < distance;) {
      const step = Math.min(STEP, distance - travelled);
      travelled += step;
      b.pos.addScaledVector(b.dir, step);
      if (b.pos.distanceToSquared(shipPos) < HIT_RADIUS * HIT_RADIUS) return 'hit';
      if (this.target?.hit(b.pos)) {
        this.push.copy(b.dir).multiplyScalar(-12);
        for (let i = 0; i < SPARKS; i++) this.debris.spawn(b.pos, this.push);
        return 'gone';
      }

      const f = this.world.path.sample(b.s, this.frame);
      this.at.copy(b.pos).sub(f.pos);
      b.s += this.at.dot(f.forward);
      this.world.path.sample(b.s, this.frame);
      this.at.copy(b.pos).sub(f.pos);
      const u = this.at.dot(f.right);
      const v = this.at.dot(f.up);

      let blocked = v < terrainV(u, b.s);
      let wall: Obstacle | null = null;
      if (!blocked) {
        for (const o of this.world.obstacles.range(b.s - 1, b.s + 1)) {
          if (o.grid.count !== 0 && cellAt(o, u, v, b.s)) {
            blocked = true;
            if (destructible(o)) wall = o;
            break;
          }
        }
      }
      if (blocked) {
        if (b.breaker && wall) {
          this.lasers.blast(wall, u, v, b.s, b.dir, b.speed);
          return 'gone';
        }
        this.push.copy(b.dir).multiplyScalar(-12);
        for (let i = 0; i < SPARKS; i++) this.debris.spawn(b.pos, this.push);
        return 'gone';
      }
    }
    return null;
  }

  public dispose(): void {
    for (const child of this.mesh.children) {
      const glow = child as THREE.InstancedMesh;
      (glow.material as THREE.Material).dispose();
      glow.dispose();
    }
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.dispose();
  }
}
