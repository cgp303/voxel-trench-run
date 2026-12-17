import * as THREE from 'three';
import { PALETTE } from '../config/palette.ts';
import { cellAt, destroyBall, destructible, type Obstacle } from '../trench/Obstacles.ts';
import { floorDrop, newFrame, rimHeight, terrainV } from '../trench/TrenchPath.ts';
import type { TrenchWorld } from '../trench/TrenchWorld.ts';
import type { Debris } from './Debris.ts';

/** Shots per second; both wing cannons fire together. */
export const FIRE_RATE = 6;
/** Bolt speed relative to the ship's speed when fired (m/s). */
const BOLT_SPEED = 300;
const BOLT_LIFE = 2;
const BOLT_LENGTH = 8;
const BOLT_WIDTH = 0.25;
/** Lateral distance of each wing cannon from the ship's centre line, and how far below the camera they sit. */
const WING_OFFSET = 3.6;
const MUZZLE_DROP = 0.4;
const MUZZLE_AHEAD = 1;
/** A hit carves a cylinder this wide (radius) and this deep along the path, enough for the ship to fly through. */
const BLAST_RADIUS = 5.5;
const BLAST_DEPTH = 8;
/** The ship smashing through an obstacle clears this radius around itself. */
const SMASH_RADIUS = 2;
const SMASH_DEPTH = 2.5;
const DEBRIS_PER_HIT = 14;
const SPARKS = 8;
const CHUNKS_PER_HIT = 7;
/** Fraction of the bolt's velocity handed to wall chunks, and the forward speed of chunks knocked off by the ship. */
const CHUNK_INHERIT = 0.2;
const SMASH_CHUNK_SPEED = 20;
const MAX_BOLTS = 64;
const CORE_COLOR = 0xc8ffc0;
const GLOW_COLOR = 0x39ff14;
/** Glow shells as [width multiplier, opacity]; they are additive so overlapping shells brighten the bolt. */
const GLOW_SHELLS: Array<[number, number]> = [[2.5, 0.7], [5, 0.4], [10, 0.2]];
/** Collision sampling interval along a bolt's flight (m); cells are 1 m. */
const STEP = 0.5;

interface Bolt {
  pos: THREE.Vector3;
  dir: THREE.Vector3;
  /** Estimated distance along the path at the bolt's position. */
  s: number;
  /** Absolute speed (m/s). */
  speed: number;
  life: number;
}

export interface ShipState {
  position: THREE.Vector3;
  /** Orientation of the ship (looks down -z, banked and pitched like the player). */
  quaternion: THREE.Quaternion;
  /** Distance along the path. */
  s: number;
  speed: number;
  firing: boolean;
}

/** Twin laser bolts that fly in a straight line along the ship's heading, carve voxels out of obstacles and spark out on terrain. */
export class Lasers {
  public readonly mesh: THREE.InstancedMesh;
  private readonly bolts: Bolt[] = [];
  private cooldown = 0;
  /** Anything bolts can hit besides terrain and obstacles (the enemies). */
  public target: { hit(at: THREE.Vector3): boolean } | null = null;
  /** Called once per volley the ship fires. */
  public onFire: (() => void) | null = null;
  /** Called with the world position of the first cell blown out of an obstacle. */
  public onObstacleBlast: ((pos: THREE.Vector3) => void) | null = null;
  private readonly world: TrenchWorld;
  private readonly debris: Debris;
  private readonly frame = newFrame();
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3(BOLT_WIDTH, BOLT_WIDTH, BOLT_LENGTH);
  private readonly at = new THREE.Vector3();
  private readonly push = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();
  private readonly z = new THREE.Vector3(0, 0, 1);

  constructor(world: TrenchWorld, debris: Debris) {
    this.world = world;
    this.debris = debris;
    debris.path = world.path;
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const material = new THREE.MeshBasicMaterial({ color: CORE_COLOR, fog: false, toneMapped: false });
    this.mesh = new THREE.InstancedMesh(geometry, material, MAX_BOLTS);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    // Glow: wider additive shells sharing the core's instance matrices, scaled up per shell in the vertex shader.
    for (const [grow, opacity] of GLOW_SHELLS) {
      const shell = new THREE.MeshBasicMaterial({
        color: GLOW_COLOR,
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

  public update(dt: number, ship: ShipState): void {
    this.cooldown -= dt;
    if (ship.firing && this.cooldown <= 0 && this.bolts.length + 2 <= MAX_BOLTS) {
      this.cooldown = 1 / FIRE_RATE;
      this.onFire?.();
      this.dir.set(0, 0, -1).applyQuaternion(ship.quaternion);
      this.right.set(1, 0, 0).applyQuaternion(ship.quaternion);
      this.up.set(0, 1, 0).applyQuaternion(ship.quaternion);
      for (const side of [-1, 1]) {
        const pos = ship.position
          .clone()
          .addScaledVector(this.right, side * WING_OFFSET)
          .addScaledVector(this.up, -MUZZLE_DROP)
          .addScaledVector(this.dir, MUZZLE_AHEAD);
        this.bolts.push({ pos, dir: this.dir.clone(), s: ship.s + MUZZLE_AHEAD, speed: ship.speed + BOLT_SPEED, life: BOLT_LIFE });
      }
    }

    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const b = this.bolts[i];
      b.life -= dt;
      if (b.life <= 0 || this.fly(b, b.speed * dt)) this.bolts.splice(i, 1);
    }

    this.mesh.count = this.bolts.length;
    for (const child of this.mesh.children) (child as THREE.InstancedMesh).count = this.bolts.length;
    this.bolts.forEach((b, i) => {
      this.q.setFromUnitVectors(this.z, b.dir);
      this.m.compose(this.at.copy(b.pos), this.q, this.scale);
      this.mesh.setMatrixAt(i, this.m);
    });
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  /** The ship ploughs through an obstacle: clears the cells around it. */
  public smash(o: Obstacle, u: number, v: number, s: number): void {
    if (!destructible(o)) return;
    this.burst(destroyBall(o, u, v, s, SMASH_RADIUS, SMASH_DEPTH), null);
  }

  /** An enemy bolt blasts a hole in an obstacle, with the same debris as a player's bolt. */
  public blast(o: Obstacle, u: number, v: number, s: number, dir: THREE.Vector3, speed: number): void {
    this.burst(destroyBall(o, u, v, s, BLAST_RADIUS, BLAST_DEPTH), { dir, speed });
  }

  /** Advances a bolt along its line; returns true if it hit something and should be removed. */
  private fly(b: Bolt, distance: number): boolean {
    for (let travelled = 0; travelled < distance;) {
      const step = Math.min(STEP, distance - travelled);
      travelled += step;
      b.pos.addScaledVector(b.dir, step);
      const f = this.world.path.sample(b.s, this.frame);
      this.at.copy(b.pos).sub(f.pos);
      b.s += this.at.dot(f.forward);
      this.world.path.sample(b.s, this.frame);
      this.at.copy(b.pos).sub(f.pos);
      const u = this.at.dot(f.right);
      const v = this.at.dot(f.up);

      for (const o of this.world.obstacles.range(b.s - 1, b.s + 1)) {
        if (o.grid.count === 0 || !cellAt(o, u, v, b.s)) continue;
        // Walls can be shot away; tunnels just stop the bolt.
        if (destructible(o)) this.burst(destroyBall(o, u, v, b.s, BLAST_RADIUS, BLAST_DEPTH), b);
        else this.sparks(b);
        return true;
      }
      if (v < terrainV(u, b.s)) {
        this.sparks(b);
        return true;
      }
      if (this.target?.hit(b.pos)) {
        this.sparks(b);
        return true;
      }
    }
    return false;
  }

  private sparks(b: Bolt): void {
    this.push.copy(b.dir).multiplyScalar(-12);
    for (let i = 0; i < SPARKS; i++) this.debris.spawn(b.pos, this.push);
  }

  /** Throws sparks and wall chunks from a sample of the destroyed cells; chunks inherit part of the bolt's velocity. */
  private burst(cells: Array<[number, number, number]>, bolt: { dir: THREE.Vector3; speed: number } | null): void {
    if (cells.length === 0) return;
    if (this.onObstacleBlast) {
      const [u0, v0, s0] = cells[0];
      const f0 = this.world.path.sample(s0, this.frame);
      this.onObstacleBlast(this.at.copy(f0.pos).addScaledVector(f0.right, u0).addScaledVector(f0.up, v0));
    }
    const stride = Math.max(1, Math.floor(cells.length / DEBRIS_PER_HIT));
    const chunkStride = Math.max(1, Math.floor(cells.length / CHUNKS_PER_HIT));
    for (let i = 0; i < cells.length; i += 1) {
      const sparky = i % stride === 0;
      const chunky = i % chunkStride === 0;
      if (!sparky && !chunky) continue;
      const [u, v, s] = cells[i];
      const f = this.world.path.sample(s, this.frame);
      this.at.copy(f.pos).addScaledVector(f.right, u).addScaledVector(f.up, v);
      if (sparky) {
        this.push.copy(f.forward).multiplyScalar(25);
        this.debris.spawn(this.at, this.push);
      }
      if (chunky) {
        if (bolt) this.push.copy(bolt.dir).multiplyScalar(bolt.speed * CHUNK_INHERIT);
        else this.push.copy(f.forward).multiplyScalar(SMASH_CHUNK_SPEED);
        const height = (v + floorDrop(s)) / (rimHeight(s) + floorDrop(s));
        this.debris.spawnChunk(this.at, this.push, s, height);
      }
    }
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
