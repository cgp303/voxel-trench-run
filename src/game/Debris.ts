import * as THREE from 'three';
import { BLOOM_LAYER } from '../scene/Bloom.ts';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { PALETTE } from '../config/palette.ts';
import { newFrame, terrainV, type TrenchPath } from '../trench/TrenchPath.ts';
import { hueShift } from '../trench/Hue.ts';
import type { RenderMode } from '../trench/TrenchMaterial.ts';

const MAX_PARTICLES = 320;
const LIFE = 1.3;
const SIZE = 0.6;

/** Chunks are irregular slabs of a few voxels; each variant shape has its own instanced mesh. */
const SLAB_VARIANTS = 8;
const CHUNKS_PER_VARIANT = 14;
const MAX_CHUNKS = SLAB_VARIANTS * CHUNKS_PER_VARIANT;
const SLAB_CELL = 0.5;
const CHUNK_LIFE = 4;
const CHUNK_MIN = 0.8;
const CHUNK_MAX = 1.3;
/** Collision radius of a chunk at scale 1. */
const CHUNK_RADIUS = 0.6;
// Wall colour ramps from TrenchMaterial: neon mode blends blue to pink; solid mode blends dimmed violet to dimmed pink.
const WALL_BLUE = new THREE.Color(PALETTE.blue);
const WALL_PINK = new THREE.Color(PALETTE.pink);
const WALL_VIOLET = new THREE.Color(PALETTE.violet).multiplyScalar(0.7);
const WALL_PINK_SOLID = new THREE.Color(PALETTE.pink).multiplyScalar(0.8);
const CHUNK_SPREAD = 14;
const CHUNK_TUMBLE = 6;
const GRAVITY = 30;
const RESTITUTION = 0.45;
const FRICTION = 0.15;

// Chunk look mirrors the trench wall: neon = dark fill with glowing voxel edges, solid = shaded voxels with dark seams.
const CHUNK_VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vBase;
varying float vShade;
void main() {
  vUv = uv;
  vBase = instanceColor;
  vShade = color.r;
  vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
}
`;
const CHUNK_FRAG = /* glsl */ `
uniform float uMode;
uniform vec3 uFill;
varying vec2 vUv;
varying vec3 vBase;
varying float vShade;
void main() {
  vec2 d = min(vUv, 1.0 - vUv) / max(fwidth(vUv), vec2(1e-4));
  float edge = 1.0 - min(min(d.x, d.y) / 1.6, 1.0);
  vec3 col;
  if (uMode > 0.5) {
    col = mix(uFill + 0.03, vBase * 1.5, edge);
  } else {
    col = vBase * vShade * (1.0 - 0.5 * edge);
  }
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}
`;

/** Builds a random flat slab: a connected blob of 3-6 voxels in a 3x3 layer, sometimes with a second layer on part of it. */
function makeSlab(): THREE.BufferGeometry {
  const cells = new Map<string, [number, number, number]>();
  const add = (x: number, y: number, z: number): void => void cells.set(`${x},${y},${z}`, [x, y, z]);
  add(1, 1, 0);
  const target = 3 + Math.floor(Math.random() * 4);
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  for (let guard = 0; cells.size < target && guard < 50; guard++) {
    const list = [...cells.values()];
    const [x, y] = list[Math.floor(Math.random() * list.length)];
    const [dx, dy] = dirs[Math.floor(Math.random() * 4)];
    if (x + dx >= 0 && x + dx <= 2 && y + dy >= 0 && y + dy <= 2) add(x + dx, y + dy, 0);
  }
  if (Math.random() < 0.5) for (const [x, y] of [...cells.values()]) if (Math.random() < 0.4) add(x, y, 1);

  const parts: THREE.BufferGeometry[] = [];
  let cx = 0, cy = 0, cz = 0;
  for (const [x, y, z] of cells.values()) { cx += x; cy += y; cz += z; }
  cx /= cells.size; cy /= cells.size; cz /= cells.size;
  for (const [x, y, z] of cells.values()) {
    const box = new THREE.BoxGeometry(SLAB_CELL, SLAB_CELL, SLAB_CELL);
    box.translate((x - cx) * SLAB_CELL, (y - cy) * SLAB_CELL, (z - cz) * SLAB_CELL);
    // Slight per-voxel shade so the individual voxels read.
    const shade = 0.75 + 0.35 * Math.random();
    const colors: number[] = [];
    for (let v = 0; v < box.attributes.position.count; v++) colors.push(shade, shade, shade);
    box.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    parts.push(box);
  }
  const merged = mergeGeometries(parts)!;
  for (const p of parts) p.dispose();
  return merged;
}

/** Short-lived cubes flung from destroyed obstacle cells, in world space. Oldest particles are recycled when the pool is full. */
export class Debris {
  public readonly mesh: THREE.InstancedMesh;
  private readonly pos = new Float32Array(MAX_PARTICLES * 3);
  private readonly vel = new Float32Array(MAX_PARTICLES * 3);
  private readonly life = new Float32Array(MAX_PARTICLES);
  private next = 0;

  /** Trench path, set when a world exists; chunks need it to collide with the terrain. */
  public path: TrenchPath | null = null;
  /** Render mode of the trench (1 neon, 0 solid); chunks take the matching wall colour. */
  public get mode(): RenderMode { return this.chunkUniforms.uMode.value as RenderMode; }
  public set mode(m: RenderMode) { this.chunkUniforms.uMode.value = m; }
  private readonly chunkUniforms = { uMode: { value: 1 }, uFill: { value: new THREE.Color(PALETTE.fill) } };
  private readonly colour = new THREE.Color();
  /** Wall chunks (children of `mesh`, so they are added to and removed from the scene with it). */
  private readonly chunks: THREE.InstancedMesh[] = [];
  private readonly cPos = new Float32Array(MAX_CHUNKS * 3);
  private readonly cVel = new Float32Array(MAX_CHUNKS * 3);
  private readonly cS = new Float32Array(MAX_CHUNKS);
  private readonly cSize = new Float32Array(MAX_CHUNKS);
  private readonly cLife = new Float32Array(MAX_CHUNKS);
  private readonly cSpin = new Float32Array(MAX_CHUNKS * 3);
  private readonly cAngle = new Float32Array(MAX_CHUNKS);
  private nextChunk = 0;
  private readonly frame = newFrame();
  private readonly rel = new THREE.Vector3();
  private readonly normal = new THREE.Vector3();
  private readonly vel3 = new THREE.Vector3();
  private readonly spinAxis = new THREE.Vector3();
  private readonly m = new THREE.Matrix4();
  private readonly scale = new THREE.Vector3();
  private readonly quat = new THREE.Quaternion();
  private readonly at = new THREE.Vector3();

  constructor() {
    const material = new THREE.MeshBasicMaterial({ color: PALETTE.orange, fog: false, toneMapped: false });
    this.mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(SIZE, SIZE, SIZE), material, MAX_PARTICLES);
    this.mesh.frustumCulled = false;
    this.mesh.layers.enable(BLOOM_LAYER);
    this.mesh.count = MAX_PARTICLES;
    this.m.makeScale(0, 0, 0);
    for (let i = 0; i < MAX_PARTICLES; i++) this.mesh.setMatrixAt(i, this.m);

    const chunkMaterial = new THREE.ShaderMaterial({
      vertexColors: true,
      uniforms: this.chunkUniforms,
      vertexShader: CHUNK_VERT,
      fragmentShader: CHUNK_FRAG,
    });
    for (let k = 0; k < SLAB_VARIANTS; k++) {
      const chunks = new THREE.InstancedMesh(makeSlab(), chunkMaterial, CHUNKS_PER_VARIANT);
      chunks.frustumCulled = false;
      for (let i = 0; i < CHUNKS_PER_VARIANT; i++) chunks.setMatrixAt(i, this.m);
      // The shader reads instanceColor, so the attribute must exist before the first draw.
      chunks.setColorAt(0, this.wallColour(0));
      this.chunks.push(chunks);
      this.mesh.add(chunks);
    }
  }

  /** Spawns a particle at `position`, thrown along `push` plus a random spread. */
  public spawn(position: THREE.Vector3, push: THREE.Vector3): void {
    const i = this.next;
    this.next = (this.next + 1) % MAX_PARTICLES;
    this.pos[i * 3] = position.x;
    this.pos[i * 3 + 1] = position.y;
    this.pos[i * 3 + 2] = position.z;
    const spread = 9;
    this.vel[i * 3] = push.x + (Math.random() - 0.5) * spread;
    this.vel[i * 3 + 1] = push.y + (Math.random() - 0.5) * spread;
    this.vel[i * 3 + 2] = push.z + (Math.random() - 0.5) * spread;
    this.life[i] = LIFE * (0.6 + 0.4 * Math.random());
  }

  public update(dt: number): void {
    for (let i = 0; i < MAX_PARTICLES; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      const k = Math.max(0, this.life[i] / LIFE);
      for (let a = 0; a < 3; a++) this.pos[i * 3 + a] += this.vel[i * 3 + a] * dt;
      this.at.set(this.pos[i * 3], this.pos[i * 3 + 1], this.pos[i * 3 + 2]);
      this.scale.setScalar(this.life[i] > 0 ? Math.min(1, k * 2) : 0);
      this.m.compose(this.at, this.quat, this.scale);
      this.mesh.setMatrixAt(i, this.m);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.updateChunks(dt);
  }

  /** Spawns a chunk of wall at `position` moving at `velocity` plus a random spread; it falls and bounces off the terrain. `t` is the cell's height up the wall (0 floor, 1 rim), which sets its colour. */
  public spawnChunk(position: THREE.Vector3, velocity: THREE.Vector3, s: number, t: number): void {
    const i = this.nextChunk;
    this.nextChunk = (this.nextChunk + 1) % MAX_CHUNKS;
    const mesh = this.chunks[i % SLAB_VARIANTS];
    mesh.setColorAt(Math.floor(i / SLAB_VARIANTS), this.wallColour(t));
    mesh.instanceColor!.needsUpdate = true;
    this.cPos[i * 3] = position.x;
    this.cPos[i * 3 + 1] = position.y;
    this.cPos[i * 3 + 2] = position.z;
    this.cVel[i * 3] = velocity.x + (Math.random() - 0.5) * CHUNK_SPREAD;
    this.cVel[i * 3 + 1] = velocity.y + (Math.random() - 0.5) * CHUNK_SPREAD;
    this.cVel[i * 3 + 2] = velocity.z + (Math.random() - 0.5) * CHUNK_SPREAD;
    this.cS[i] = s;
    this.cSize[i] = CHUNK_MIN + (CHUNK_MAX - CHUNK_MIN) * Math.random();
    this.cLife[i] = CHUNK_LIFE * (0.7 + 0.3 * Math.random());
    this.spinAxis.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize().multiplyScalar(CHUNK_TUMBLE * (0.5 + Math.random()));
    this.cSpin[i * 3] = this.spinAxis.x;
    this.cSpin[i * 3 + 1] = this.spinAxis.y;
    this.cSpin[i * 3 + 2] = this.spinAxis.z;
    this.cAngle[i] = Math.random() * Math.PI * 2;
  }

  /** The trench wall's colour at height fraction `t` in the current render mode, with the global hue shift applied (mirrors TrenchMaterial). */
  private wallColour(t: number): THREE.Color {
    const c = this.colour;
    const k = Math.min(1, Math.max(0, t));
    const lo = this.mode === 1 ? WALL_BLUE : WALL_VIOLET;
    const hi = this.mode === 1 ? WALL_PINK : WALL_PINK_SOLID;
    c.copy(lo).lerp(hi, k).multiplyScalar(0.55 + 0.45 * k);
    const a = hueShift.value;
    if (a !== 0) {
      const cs = Math.cos(a);
      const sn = Math.sin(a);
      const { r, g, b } = c;
      const kk = 0.57735;
      const dot = kk * (r + g + b) * (1 - cs);
      c.setRGB(
        r * cs + kk * (b - g) * sn + kk * dot,
        g * cs + kk * (r - b) * sn + kk * dot,
        b * cs + kk * (g - r) * sn + kk * dot,
      );
    }
    return c;
  }

  private updateChunks(dt: number): void {
    const path = this.path;
    for (let i = 0; i < MAX_CHUNKS; i++) {
      if (this.cLife[i] <= 0) continue;
      this.cLife[i] -= dt;
      const p = this.cPos;
      const v = this.cVel;
      v[i * 3 + 1] -= GRAVITY * dt;
      for (let a = 0; a < 3; a++) p[i * 3 + a] += v[i * 3 + a] * dt;

      if (path && this.cLife[i] > 0) {
        this.at.set(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
        let f = path.sample(this.cS[i], this.frame);
        this.cS[i] += this.rel.copy(this.at).sub(f.pos).dot(f.forward);
        f = path.sample(this.cS[i], this.frame);
        this.rel.copy(this.at).sub(f.pos);
        const u = this.rel.dot(f.right);
        const h = this.rel.dot(f.up);
        const s = this.cS[i];
        const floor = terrainV(u, s) + this.cSize[i] * CHUNK_RADIUS;
        if (h < floor) {
          // Surface normal in the path frame from the height field's gradient.
          const e = 0.5;
          const du = (terrainV(u + e, s) - terrainV(u - e, s)) / (2 * e);
          const ds = (terrainV(u, s + e) - terrainV(u, s - e)) / (2 * e);
          this.normal.set(0, 0, 0).addScaledVector(f.right, -du).addScaledVector(f.up, 1).addScaledVector(f.forward, -ds).normalize();
          // Lift out of the ground along the normal.
          this.at.addScaledVector(this.normal, Math.max(0.01, (floor - h) * this.normal.dot(f.up)));
          this.vel3.set(v[i * 3], v[i * 3 + 1], v[i * 3 + 2]);
          const vn = this.vel3.dot(this.normal);
          if (vn < 0) {
            // Bounces knock the tumble down so slabs settle.
            for (let a = 0; a < 3; a++) this.cSpin[i * 3 + a] *= 0.6;
            this.vel3.addScaledVector(this.normal, -(1 + RESTITUTION) * vn).multiplyScalar(1 - FRICTION);
            // Resting on the ground: kill the tiny bounces so chunks settle instead of jittering.
            if (-vn < 1.5) this.vel3.addScaledVector(this.normal, -this.vel3.dot(this.normal));
            v[i * 3] = this.vel3.x;
            v[i * 3 + 1] = this.vel3.y;
            v[i * 3 + 2] = this.vel3.z;
          }
          p[i * 3] = this.at.x;
          p[i * 3 + 1] = this.at.y;
          p[i * 3 + 2] = this.at.z;
        }
      }

      this.at.set(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
      const rx = this.cSpin[i * 3], ry = this.cSpin[i * 3 + 1], rz = this.cSpin[i * 3 + 2];
      const rate = Math.hypot(rx, ry, rz);
      if (rate > 1e-3) {
        this.cAngle[i] += rate * dt;
        this.quat.setFromAxisAngle(this.spinAxis.set(rx / rate, ry / rate, rz / rate), this.cAngle[i]);
      }
      const size = this.cLife[i] > 0 ? this.cSize[i] * Math.min(1, this.cLife[i] * 2) : 0;
      this.m.compose(this.at, this.quat, this.scale.setScalar(size));
      this.chunks[i % SLAB_VARIANTS].setMatrixAt(Math.floor(i / SLAB_VARIANTS), this.m);
    }
    for (const c of this.chunks) c.instanceMatrix.needsUpdate = true;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.dispose();
    (this.chunks[0].material as THREE.Material).dispose();
    for (const c of this.chunks) {
      c.geometry.dispose();
      c.dispose();
    }
  }
}
