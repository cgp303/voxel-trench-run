import * as THREE from 'three';
import { BLOOM_LAYER } from '../scene/Bloom.ts';
import { cellAt, type ObstacleField } from '../trench/Obstacles.ts';
import { newFrame, terrainV, type TrenchPath } from '../trench/TrenchPath.ts';
import { meshVox, type VoxModel, type VoxOrientation } from '../voxel/VoxModel.ts';

/** How many pieces a destroyed ship breaks into. */
export const WRECK_PIECES = 6;
const MAX_WRECKS = 8;
const GRAVITY = 30;
const RESTITUTION = 0.45;
const FRICTION = 0.15;
const PIECE_LIFE = 6;
/** Speed range (m/s) at which pieces fly outward from the ship's centre, a little upward kick, and the spin range (rad/s). */
const PIECE_SPREAD = [5, 14];
const PIECE_KICK = 6;
const PIECE_SPIN = [2, 7];

const EMBERS_PER_WRECK = 70;
const MAX_EMBERS = 600;
const EMBER_SIZE = 0.5;
const EMBER_LIFE = [0.7, 1.8];
const EMBER_SPEED = [6, 32];
const EMBER_GRAVITY = 14;
const WHITE = new THREE.Color(1, 1, 1);
const YELLOW = new THREE.Color(1, 0.85, 0.1);
const RED = new THREE.Color(0.85, 0.1, 0);
const DIM = new THREE.Color(0.2, 0, 0);

export interface PieceShape {
  /** Geometry centred on the piece's own centroid. */
  geometry: THREE.BufferGeometry;
  /** Centroid relative to the ship's centre, in the ship's frame. */
  centre: THREE.Vector3;
  radius: number;
}

/**
 * Cuts a model into `count` chunks of neighbouring voxels (each voxel goes to the nearest of a few well-spread seed voxels),
 * each meshed on its own. Call after any marker voxels have been removed from the model.
 */
export function splitVox(model: VoxModel, voxelSize: number, orient: VoxOrientation, count: number): PieceShape[] {
  const voxels: number[][] = [];
  for (let z = 0; z < model.sz; z++) {
    for (let y = 0; y < model.sy; y++) {
      for (let x = 0; x < model.sx; x++) if (model.cells[x + model.sx * (y + model.sy * z)] !== 0) voxels.push([x, y, z]);
    }
  }
  if (voxels.length === 0) return [];
  const dist2 = (a: number[], b: number[]): number => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  const mean = [0, 1, 2].map((a) => voxels.reduce((sum, v) => sum + v[a], 0) / voxels.length);

  // Farthest-point seeds: the extremes of the ship (nose, wing tips, tail) each get a piece.
  const seeds: number[][] = [voxels.reduce((best, v) => (dist2(v, mean) > dist2(best, mean) ? v : best))];
  while (seeds.length < Math.min(count, voxels.length)) {
    let far = voxels[0];
    let farD = -1;
    for (const v of voxels) {
      const d = Math.min(...seeds.map((s) => dist2(v, s)));
      if (d > farD) {
        farD = d;
        far = v;
      }
    }
    seeds.push(far);
  }

  const subs = seeds.map(() => new Uint8Array(model.cells.length));
  for (const v of voxels) {
    let nearest = 0;
    for (let k = 1; k < seeds.length; k++) if (dist2(v, seeds[k]) < dist2(v, seeds[nearest])) nearest = k;
    const i = v[0] + model.sx * (v[1] + model.sy * v[2]);
    subs[nearest][i] = model.cells[i];
  }

  return subs.map((cells) => {
    const geometry = meshVox({ ...model, cells }, voxelSize, orient);
    geometry.computeBoundingBox();
    const centre = geometry.boundingBox!.getCenter(new THREE.Vector3());
    geometry.translate(-centre.x, -centre.y, -centre.z);
    geometry.computeBoundingSphere();
    return { geometry, centre, radius: geometry.boundingSphere!.radius };
  });
}

interface Piece {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  q: THREE.Quaternion;
  /** Angular velocity (rad/s) as an axis scaled by rate. */
  w: THREE.Vector3;
  life: number;
  /** Distance along the path, and the last obstacle-free (lateral, height, distance) used to find which face was hit. */
  s: number;
  pu: number;
  pv: number;
  ps: number;
}

/** A destroyed ship: a few big pieces that tumble, fall and bounce off terrain and obstacles, plus a burst of glowing embers. */
export class Wreckage {
  public readonly group = Object.assign(new THREE.Group(), { name: 'wreckage' });
  private readonly shapes: PieceShape[];
  private readonly meshes: THREE.InstancedMesh[] = [];
  private readonly pieces: Piece[] = [];
  private nextWreck = 0;
  private readonly path: TrenchPath;

  private readonly embers: THREE.InstancedMesh;
  private readonly ePos = new Float32Array(MAX_EMBERS * 3);
  private readonly eVel = new Float32Array(MAX_EMBERS * 3);
  private readonly eAge = new Float32Array(MAX_EMBERS).fill(1);
  private readonly eLife = new Float32Array(MAX_EMBERS).fill(1);
  private nextEmber = 0;

  private readonly frame = newFrame();
  private readonly rel = new THREE.Vector3();
  private readonly prev = new THREE.Vector3();
  private readonly normal = new THREE.Vector3();
  private readonly axis = new THREE.Vector3();
  private readonly dq = new THREE.Quaternion();
  private readonly m = new THREE.Matrix4();
  private readonly scale = new THREE.Vector3();
  private readonly at = new THREE.Vector3();
  private readonly colour = new THREE.Color();
  private readonly identity = new THREE.Quaternion();

  constructor(shapes: PieceShape[], path: TrenchPath) {
    this.shapes = shapes;
    this.path = path;
    const material = new THREE.MeshBasicMaterial({ vertexColors: true, fog: false });
    this.m.makeScale(0, 0, 0);
    for (const shape of shapes) {
      const mesh = new THREE.InstancedMesh(shape.geometry, material, MAX_WRECKS);
      mesh.frustumCulled = false;
      for (let i = 0; i < MAX_WRECKS; i++) {
        mesh.setMatrixAt(i, this.m);
        mesh.setColorAt(i, WHITE);
        this.pieces.push({ pos: new THREE.Vector3(), vel: new THREE.Vector3(), q: new THREE.Quaternion(), w: new THREE.Vector3(), life: 0, s: 0, pu: 0, pv: 0, ps: 0 });
      }
      this.meshes.push(mesh);
      this.group.add(mesh);
    }

    this.embers = new THREE.InstancedMesh(
      new THREE.BoxGeometry(EMBER_SIZE, EMBER_SIZE, EMBER_SIZE),
      new THREE.MeshBasicMaterial({ fog: false, toneMapped: false }),
      MAX_EMBERS,
    );
    this.embers.frustumCulled = false;
    this.embers.layers.enable(BLOOM_LAYER);
    for (let i = 0; i < MAX_EMBERS; i++) {
      this.embers.setMatrixAt(i, this.m);
      this.embers.setColorAt(i, WHITE);
    }
    this.group.add(this.embers);
  }

  /**
   * Breaks a ship at `origin` (orientation `quat`, velocity `velocity`, distance `s` along the path) into pieces and embers.
   * `tint` multiplies the pieces' colours, so a ship that was a distant silhouette stays one.
   */
  public explode(origin: THREE.Vector3, quat: THREE.Quaternion, velocity: THREE.Vector3, s: number, tint: THREE.Color): void {
    const slot = this.nextWreck;
    this.nextWreck = (this.nextWreck + 1) % MAX_WRECKS;
    this.shapes.forEach((shape, k) => {
      const p = this.pieces[k * MAX_WRECKS + slot];
      p.pos.copy(shape.centre).applyQuaternion(quat).add(origin);
      p.q.copy(quat);
      this.rel.copy(p.pos).sub(origin);
      if (this.rel.lengthSq() < 1e-4) this.rel.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5);
      p.vel.copy(velocity).addScaledVector(this.rel.normalize(), PIECE_SPREAD[0] + Math.random() * (PIECE_SPREAD[1] - PIECE_SPREAD[0]));
      p.vel.y += PIECE_KICK * Math.random();
      p.w.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize().multiplyScalar(PIECE_SPIN[0] + Math.random() * (PIECE_SPIN[1] - PIECE_SPIN[0]));
      p.life = PIECE_LIFE * (0.8 + 0.4 * Math.random());
      p.s = s;
      this.syncPath(p);
      this.meshes[k].setColorAt(slot, tint);
      this.meshes[k].instanceColor!.needsUpdate = true;
    });

    for (let n = 0; n < EMBERS_PER_WRECK; n++) {
      const i = this.nextEmber;
      this.nextEmber = (this.nextEmber + 1) % MAX_EMBERS;
      this.axis.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
      const speed = EMBER_SPEED[0] + Math.random() * (EMBER_SPEED[1] - EMBER_SPEED[0]);
      this.ePos[i * 3] = origin.x + this.axis.x * 1.5;
      this.ePos[i * 3 + 1] = origin.y + this.axis.y * 1.5;
      this.ePos[i * 3 + 2] = origin.z + this.axis.z * 1.5;
      this.eVel[i * 3] = velocity.x + this.axis.x * speed;
      this.eVel[i * 3 + 1] = velocity.y + this.axis.y * speed;
      this.eVel[i * 3 + 2] = velocity.z + this.axis.z * speed;
      this.eAge[i] = 0;
      this.eLife[i] = EMBER_LIFE[0] + Math.random() * (EMBER_LIFE[1] - EMBER_LIFE[0]);
    }
  }

  /** Records the piece's current path coordinates as its last known free position. */
  private syncPath(p: Piece): void {
    let f = this.path.sample(p.s, this.frame);
    p.s += this.rel.copy(p.pos).sub(f.pos).dot(f.forward);
    f = this.path.sample(p.s, this.frame);
    this.rel.copy(p.pos).sub(f.pos);
    p.pu = this.rel.dot(f.right);
    p.pv = this.rel.dot(f.up);
    p.ps = p.s;
  }

  public update(dt: number, obstacles: ObstacleField): void {
    // Slots are handed out round-robin, so only instances up to the highest live one are drawn; a dead slot is zero-scaled.
    let top = 0;
    this.pieces.forEach((p, i) => {
      const k = Math.floor(i / MAX_WRECKS);
      if (p.life > 0) this.step(p, this.shapes[k].radius, dt, obstacles);
      if (p.life > 0) top = Math.max(top, (i % MAX_WRECKS) + 1);
      this.m.compose(p.pos, p.q, this.scale.setScalar(p.life > 0 ? Math.min(1, p.life) : 0));
      this.meshes[k].setMatrixAt(i % MAX_WRECKS, this.m);
    });
    for (const mesh of this.meshes) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.count = top;
      mesh.visible = top > 0;
    }
    this.updateEmbers(dt);
  }

  private step(p: Piece, radius: number, dt: number, obstacles: ObstacleField): void {
    p.life -= dt;
    p.vel.y -= GRAVITY * dt;
    this.prev.copy(p.pos);
    p.pos.addScaledVector(p.vel, dt);

    const rate = p.w.length();
    if (rate > 1e-3) {
      this.dq.setFromAxisAngle(this.axis.copy(p.w).divideScalar(rate), rate * dt);
      p.q.premultiply(this.dq);
    }
    if (p.life <= 0) return;

    let f = this.path.sample(p.s, this.frame);
    p.s += this.rel.copy(p.pos).sub(f.pos).dot(f.forward);
    f = this.path.sample(p.s, this.frame);
    this.rel.copy(p.pos).sub(f.pos);
    const u = this.rel.dot(f.right);
    const h = this.rel.dot(f.up);

    for (const o of obstacles.range(p.s - 1, p.s + 1)) {
      if (o.grid.count === 0 || !cellAt(o, u, h, p.s)) continue;
      // The face that was hit is the axis along which stepping back leaves the cell; the largest such move wins.
      const du = u - p.pu;
      const dv = h - p.pv;
      const ds = p.s - p.ps;
      let best = -1;
      let bestMove = 0;
      if (!cellAt(o, p.pu, h, p.s) && Math.abs(du) > bestMove) {
        best = 0;
        bestMove = Math.abs(du);
      }
      if (!cellAt(o, u, p.pv, p.s) && Math.abs(dv) > bestMove) {
        best = 1;
        bestMove = Math.abs(dv);
      }
      if (!cellAt(o, u, h, p.ps) && Math.abs(ds) > bestMove) best = 2;
      if (best === 0) this.normal.copy(f.right).multiplyScalar(-Math.sign(du));
      else if (best === 1) this.normal.copy(f.up).multiplyScalar(-Math.sign(dv));
      else if (best === 2) this.normal.copy(f.forward).multiplyScalar(-Math.sign(ds));
      else this.normal.copy(p.vel).normalize().negate();
      p.pos.copy(this.prev);
      p.s = p.ps;
      this.bounce(p, this.normal);
      return;
    }

    const floor = terrainV(u, p.s) + radius;
    if (h < floor) {
      // Surface normal in the path frame from the height field's gradient, so banks and trench walls deflect pieces too.
      const e = 0.5;
      const gu = (terrainV(u + e, p.s) - terrainV(u - e, p.s)) / (2 * e);
      const gs = (terrainV(u, p.s + e) - terrainV(u, p.s - e)) / (2 * e);
      this.normal.set(0, 0, 0).addScaledVector(f.right, -gu).addScaledVector(f.up, 1).addScaledVector(f.forward, -gs).normalize();
      p.pos.addScaledVector(this.normal, Math.max(0.01, (floor - h) * this.normal.dot(f.up)));
      this.bounce(p, this.normal);
    }
    p.pu = u;
    p.pv = h;
    p.ps = p.s;
  }

  /** Reflects a piece's velocity off a surface, losing energy; small bounces are killed so pieces settle. */
  private bounce(p: Piece, normal: THREE.Vector3): void {
    const vn = p.vel.dot(normal);
    if (vn >= 0) return;
    p.w.multiplyScalar(0.7);
    p.vel.addScaledVector(normal, -(1 + RESTITUTION) * vn).multiplyScalar(1 - FRICTION);
    if (-vn < 1.5) p.vel.addScaledVector(normal, -p.vel.dot(normal));
  }

  private updateEmbers(dt: number): void {
    let top = 0;
    for (let i = 0; i < MAX_EMBERS; i++) {
      if (this.eAge[i] >= this.eLife[i]) continue;
      top = i + 1;
      this.eAge[i] += dt;
      const k = this.eAge[i] / this.eLife[i];
      this.eVel[i * 3 + 1] -= EMBER_GRAVITY * dt;
      for (let a = 0; a < 3; a++) this.ePos[i * 3 + a] += this.eVel[i * 3 + a] * dt;
      this.at.set(this.ePos[i * 3], this.ePos[i * 3 + 1], this.ePos[i * 3 + 2]);
      // White-hot, then yellow, then red embers that dim and shrink as they die.
      if (k < 0.2) this.colour.copy(WHITE).lerp(YELLOW, k / 0.2);
      else if (k < 0.6) this.colour.copy(YELLOW).lerp(RED, (k - 0.2) / 0.4);
      else this.colour.copy(RED).lerp(DIM, (k - 0.6) / 0.4);
      this.embers.setColorAt(i, this.colour);
      this.m.compose(this.at, this.identity, this.scale.setScalar(k < 1 ? 1 - 0.7 * Math.max(0, (k - 0.5) / 0.5) : 0));
      this.embers.setMatrixAt(i, this.m);
    }
    this.embers.instanceMatrix.needsUpdate = true;
    this.embers.count = top;
    this.embers.visible = top > 0;
    if (this.embers.instanceColor) this.embers.instanceColor.needsUpdate = true;
  }

  public dispose(): void {
    (this.meshes[0]?.material as THREE.Material | undefined)?.dispose();
    for (const mesh of this.meshes) {
      mesh.geometry.dispose();
      mesh.dispose();
    }
    this.embers.geometry.dispose();
    (this.embers.material as THREE.Material).dispose();
    this.embers.dispose();
  }
}
