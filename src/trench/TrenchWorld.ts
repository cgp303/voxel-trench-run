import * as THREE from 'three';
import { settings } from '../config/settings.ts';
import { difficulty } from '../game/Difficulty.ts';
import { ObstacleField, obstacleVersion, type Obstacle } from './Obstacles.ts';
import { ZoneMap } from './Zones.ts';
import {
  PLATEAU_WIDTH,
  TRENCH_WIDTH,
  TrenchPath,
  bankHeight,
  floorDrop,
  halfWidth,
  newFrame,
  rimHeight,
  slopeWidth,
  terrainShape,
  terrainVersion,
} from './TrenchPath.ts';
import { VIEW_DISTANCE, createTrenchMaterial, fadeSmooth, type RenderMode } from './TrenchMaterial.ts';

const SEGMENT_LENGTH = 32;
const ROW_STEP = 1;
export const TRENCH_BEHIND = 40;
const BUILDS_PER_FRAME = 2;

const HALF = TRENCH_WIDTH / 2;
const OUTER = HALF + PLATEAU_WIDTH;
/** Lateral offsets from the wall top at which the plain gets a vertex row (denser near the trench). */
const PLAIN_OFFSETS = [0, 20, 60, 130, 200, 280, 370, 450, PLATEAU_WIDTH];
const DESCEND_FROM = 0;
const DESCEND_TO = 480;
/** On the inside of a bend the plain's reach is kept within this fraction of the turn radius, so it can't fold over. */
const TURN_REACH = 0.85;

/** Streams merged-geometry trench segments around the player's distance along the path. */
export class TrenchWorld {
  public readonly group = new THREE.Group();
  public readonly path: TrenchPath;
  private readonly material = createTrenchMaterial();
  private readonly segments = new Map<number, THREE.Mesh>();
  private readonly frame = newFrame();
  private readonly nextFrame = newFrame();
  private builtVersion = terrainVersion;
  private builtObstacleVersion = obstacleVersion;
  public obstacles: ObstacleField;
  /** How far behind the viewer terrain is kept built; raise it while the camera looks back. */
  public behind = TRENCH_BEHIND;
  /** True for the demo flight: no barriers or tunnels, whatever the settings say. Settings themselves are untouched. */
  private empty = false;
  private readonly obstacleMeshes = new Map<number, { mesh: THREE.Mesh; revision: number }>();
  private readonly seed: number;

  constructor(seed: number) {
    this.seed = seed;
    this.path = new TrenchPath(seed);
    this.obstacles = this.makeField();
  }

  private makeField(): ObstacleField {
    return new ObstacleField(this.seed, {
      enabled: settings.obstacles && !this.empty,
      minWall: settings.obstacleMinWall,
      spacing: Math.max(60, settings.obstacleSpacing),
      density: settings.obstacleDensity,
      tunnels: settings.tunnels && !this.empty,
      tunnelChance: settings.tunnelChance,
      tunnelGapWidth: settings.tunnelGapWidth,
      tunnelGapHeight: settings.tunnelGapHeight,
      get tunnelLength() {
        return settings.tunnelLength + difficulty.gain('tunnelLength');
      },
      zones: new ZoneMap(this.seed, {
        // Read when each block is first looked at, so zones further ahead pick up the current difficulty.
        get turretChance() {
          return Math.min(1 - settings.zoneQuietChance, settings.zoneTurretChance + difficulty.gain('zoneTurretChance'));
        },
        quietChance: settings.zoneQuietChance,
        length: settings.zoneLength,
      }),
    });
  }

  public setEmpty(empty: boolean): void {
    if (this.empty === empty) return;
    this.empty = empty;
    this.obstacles = this.makeField();
    this.clearObstacles();
  }

  public setMode(mode: RenderMode): void {
    this.material.uniforms.uMode.value = mode;
  }

  public update(s: number, buildAll = false): void {
    this.material.transparent = fadeSmooth.value > 0.5;
    if (this.builtObstacleVersion !== obstacleVersion) {
      this.builtObstacleVersion = obstacleVersion;
      this.obstacles = this.makeField();
      this.clearObstacles();
    }
    if (this.builtVersion !== terrainVersion) {
      // Terrain shape changed: drop everything and rebuild in one go so nothing pops in.
      this.builtVersion = terrainVersion;
      for (const mesh of this.segments.values()) {
        this.group.remove(mesh);
        mesh.geometry.dispose();
      }
      this.segments.clear();
      // Barrier placement depends on the wall shape, so regenerate it too.
      this.obstacles = this.makeField();
      this.clearObstacles();
      buildAll = true;
    }
    const first = Math.floor((s - this.behind) / SEGMENT_LENGTH);
    const last = Math.floor((s + VIEW_DISTANCE) / SEGMENT_LENGTH);
    for (const [index, mesh] of this.segments) {
      if (index < first || index > last) {
        this.group.remove(mesh);
        mesh.geometry.dispose();
        this.segments.delete(index);
      }
    }
    let budget = buildAll ? Infinity : this.behind > TRENCH_BEHIND ? BUILDS_PER_FRAME * 3 : BUILDS_PER_FRAME;
    for (let index = Math.max(first, 0); index <= last && budget > 0; index++) {
      if (this.segments.has(index)) continue;
      const mesh = new THREE.Mesh(this.buildSegment(index), this.material);
      mesh.frustumCulled = false;
      this.segments.set(index, mesh);
      this.group.add(mesh);
      budget--;
    }

    const visible = new Set<number>();
    for (const o of this.obstacles.range(first * SEGMENT_LENGTH, (last + 1) * SEGMENT_LENGTH)) {
      if (o.grid.count === 0) continue;
      visible.add(o.id);
      const entry = this.obstacleMeshes.get(o.id);
      if (entry?.revision === o.revision) continue;
      const geometry = this.buildObstacle(o);
      if (entry) {
        entry.mesh.geometry.dispose();
        entry.mesh.geometry = geometry;
        entry.revision = o.revision;
        continue;
      }
      const mesh = new THREE.Mesh(geometry, this.material);
      mesh.frustumCulled = false;
      this.obstacleMeshes.set(o.id, { mesh, revision: o.revision });
      this.group.add(mesh);
    }
    for (const [id, entry] of this.obstacleMeshes) {
      if (visible.has(id)) continue;
      this.group.remove(entry.mesh);
      entry.mesh.geometry.dispose();
      this.obstacleMeshes.delete(id);
    }
  }

  private clearObstacles(): void {
    for (const entry of this.obstacleMeshes.values()) {
      this.group.remove(entry.mesh);
      entry.mesh.geometry.dispose();
    }
    this.obstacleMeshes.clear();
  }

  /** Voxel mesh of an obstacle's live cells (only faces next to empty space), in the path frame at the slab's centre, styled as wall. */
  private buildObstacle(o: Obstacle): THREE.BufferGeometry {
    const g = o.grid;
    const sc = (o.s0 + o.s1) / 2;
    const f = this.path.sample(sc, this.frame);
    // Local z is opposite to the path direction, so a cell's along-path offset t becomes -t.
    const basis = new THREE.Matrix4().makeBasis(f.right, f.up, f.forward.clone().negate());
    basis.setPosition(f.pos);
    const drop = floorDrop(sc);
    const rim = rimHeight(sc);
    const positions: number[] = [];
    const uvs: number[] = [];
    const infos: number[] = [];
    const indices: number[] = [];
    const alive = (i: number, j: number, k: number): boolean =>
      i >= 0 && i < g.nu && j >= 0 && j < g.nv && k >= 0 && k < g.ns && g.alive[(k * g.nv + j) * g.nu + i] === 1;
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const normal = new THREE.Vector3();

    // corners are (u, v, t) points around a face whose outward direction is (di, dj, dk).
    // `inside` marks faces lining a tunnel opening (kind 3), drawn darker with a stripe.
    const quad = (corners: number[][], di: number, dj: number, dk: number, inside: boolean): void => {
      const base = positions.length / 3;
      for (const [x, y, t] of corners) {
        positions.push(x, y, -t);
        // Grid coordinates follow whichever pair of axes lies in the face.
        const s = sc + t;
        if (di !== 0) uvs.push(y, s);
        else if (dj !== 0) uvs.push(x, s);
        else uvs.push(y, x);
        // Same surface kind and height ramp as the trench wall, so the barrier takes its colour.
        // For tunnel linings the lateral slot carries the distance from the stripe at the middle of the face.
        if (inside) infos.push(3, di !== 0 ? y - o.gv : x - o.gu, y + drop);
        else infos.push(1, 0, y + drop);
      }
      a.set(corners[0][0], corners[0][1], -corners[0][2]);
      b.set(corners[1][0], corners[1][1], -corners[1][2]);
      c.set(corners[2][0], corners[2][1], -corners[2][2]);
      normal.crossVectors(b.sub(a), c.sub(a));
      const flip = normal.x * di + normal.y * dj + normal.z * -dk < 0;
      if (flip) indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
      else indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    };

    // Greedy meshing: per face direction and slice, merge neighbouring exposed faces that share a style (plain or tunnel lining).
    // The per-vertex attributes are linear across a face, so a merged quad interpolates to the same values as its cells.
    const dims = [g.nu, g.nv, g.ns];
    const mask = new Uint8Array(Math.max(g.nu * g.nv, g.nv * g.ns, g.ns * g.nu));
    const cell = [0, 0, 0];
    const coord = (axis: number, n: number): number => (axis === 0 ? g.u0 + n : axis === 1 ? g.v0 + n : o.s0 + n - sc);
    // Style of the face of cell `cell` towards (axis, sign): 0 = not drawn, 1 = plain, 2 = tunnel lining.
    const faceStyle = (axis: number, sign: number): number => {
      const [i, j, k] = cell;
      // Cells above the rim only exist to stop the ship; they are not drawn.
      if (g.v0 + j + 0.5 > rim || !alive(i, j, k)) return 0;
      const nb = [i, j, k];
      nb[axis] += sign;
      if (alive(nb[0], nb[1], nb[2])) return 0;
      if (o.gap && axis !== 2) {
        const cx = axis === 0 ? g.u0 + i + (sign > 0 ? 1 : 0) : g.u0 + i + 0.5;
        const cy = axis === 1 ? g.v0 + j + (sign > 0 ? 1 : 0) : g.v0 + j + 0.5;
        if (Math.abs(cx - o.gu) <= o.gap.halfW + 0.6 && Math.abs(cy - o.gv) <= o.gap.halfH + 0.6) return 2;
      }
      return 1;
    };
    for (let axis = 0; axis < 3; axis++) {
      const bAx = (axis + 1) % 3;
      const cAx = (axis + 2) % 3;
      const nb = dims[bAx];
      const nc = dims[cAx];
      for (const sign of [-1, 1]) {
        for (let n = 0; n < dims[axis]; n++) {
          cell[axis] = n;
          for (let c = 0; c < nc; c++) {
            for (let b = 0; b < nb; b++) {
              cell[bAx] = b;
              cell[cAx] = c;
              mask[c * nb + b] = faceStyle(axis, sign);
            }
          }
          for (let c = 0; c < nc; c++) {
            for (let b = 0; b < nb; b++) {
              const style = mask[c * nb + b];
              if (style === 0) continue;
              let w = 1;
              while (b + w < nb && mask[c * nb + b + w] === style) w++;
              let h = 1;
              grow: for (; c + h < nc; h++) {
                for (let x = 0; x < w; x++) if (mask[(c + h) * nb + b + x] !== style) break grow;
              }
              for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) mask[(c + y) * nb + b + x] = 0;
              const p = coord(axis, n + (sign > 0 ? 1 : 0));
              const pt = (bb: number, cc: number): number[] => {
                const v = [0, 0, 0];
                v[axis] = p;
                v[bAx] = coord(bAx, bb);
                v[cAx] = coord(cAx, cc);
                return v;
              };
              const dir = [0, 0, 0];
              dir[axis] = sign;
              quad([pt(b, c), pt(b + w, c), pt(b + w, c + h), pt(b, c + h)], dir[0], dir[1], dir[2], style === 2);
            }
          }
        }
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('aUv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setAttribute('aInfo', new THREE.Float32BufferAttribute(infos, 3));
    geometry.setAttribute('aTop', new THREE.Float32BufferAttribute(new Float32Array(positions.length / 3).fill(rim + drop), 1));
    geometry.setIndex(indices);
    geometry.applyMatrix4(basis);
    return geometry;
  }

  public dispose(): void {
    for (const mesh of this.segments.values()) mesh.geometry.dispose();
    this.segments.clear();
    this.clearObstacles();
    this.group.clear();
    this.material.dispose();
  }


  /**
   * Cross-section as (lateral, height) points: plain, bank, floor, bank, plain. Each bank is `terrainShape.steps` strips whose
   * width scales with the valley blend, so a zero-width bank is exactly the vertical trench wall. The plain blends from
   * tilting with the trench to the world horizontal with distance, so it reads as a flat expanse fading into the fog.
   */
  private buildSegment(index: number): THREE.BufferGeometry {
    const rows = SEGMENT_LENGTH / ROW_STEP + 1;
    const bankSteps = terrainShape.steps;
    const n = PLAIN_OFFSETS.length;
    const strips = 2 * (n - 1) + 2 * bankSteps + 1;
    const vertsPerRow = strips * 2; // each strip keeps its own vertices so it keeps its own surface kind
    const plainKinds = Array<number>(n - 1).fill(2);
    const bankKinds = Array<number>(bankSteps).fill(1);
    const kinds = [...plainKinds, ...bankKinds, 0, ...bankKinds, ...plainKinds];
    const positions = new Float32Array(rows * vertsPerRow * 3);
    const uvs = new Float32Array(rows * vertsPerRow * 2);
    const infos = new Float32Array(rows * vertsPerRow * 3);
    const tops = new Float32Array(rows * vertsPerRow);
    const indices: number[] = [];

    type Pt = { u: number; v: number; plain: boolean; edge: number };
    for (let r = 0; r < rows; r++) {
      const s = index * SEGMENT_LENGTH + r * ROW_STEP;
      const f = this.path.sample(s, this.frame);
      const drop = floorDrop(s); // rim stays at a fixed height; the floor sinks instead
      const rim = rimHeight(s);
      const h = drop + rim;
      const sw = slopeWidth(s);
      const hw = halfWidth(s);
      // Heading change per metre; positive turns towards +right, making the +u side the inside of the bend.
      const curvature = this.path.sample(s + 1, this.nextFrame).yaw - f.yaw;
      const radius = Math.abs(curvature) > 1e-5 ? 1 / Math.abs(curvature) : Infinity;
      const side = (sign: number): Pt[] => {
        const k = sign < 0 ? 0 : 1;
        const pts: Pt[] = [];
        for (let i = 1; i <= bankSteps; i++) {
          const t = i / bankSteps;
          pts.push({ u: sign * (hw + t * sw), v: bankHeight(t, s, k), plain: false, edge: t * sw });
        }
        const top = bankHeight(1, s, k);
        const inside = sign * curvature > 0;
        // Compress the plain smoothly (never past the bend's centre) so it doesn't cross over neighbouring sections.
        const reach = inside ? Math.max(TURN_REACH * radius - hw - sw, 10) : Infinity;
        for (const o of PLAIN_OFFSETS.slice(1)) {
          const lateral = Number.isFinite(reach) ? reach * Math.tanh(o / reach) : o;
          pts.push({ u: sign * (hw + sw + lateral), v: top, plain: true, edge: sw + o });
        }
        return pts;
      };
      const floorEdge = (sign: number): Pt => ({ u: sign * hw, v: 0, plain: false, edge: 0 });
      const pts: Pt[] = [...side(-1).reverse(), floorEdge(-1), floorEdge(1), ...side(1)];

      for (let strip = 0; strip < strips; strip++) {
        for (let side2 = 0; side2 < 2; side2++) {
          const p = pts[strip + side2];
          const vi = r * vertsPerRow + strip * 2 + side2;
          const vw = p.v - drop; // height relative to the rim-level path
          const x = f.pos.x + f.right.x * p.u + f.up.x * vw;
          const z = f.pos.z + f.right.z * p.u + f.up.z * vw;
          let y = f.pos.y + f.right.y * p.u + f.up.y * vw;
          if (p.plain) {
            // Monotonic descent from the bank top straight down to the floor's level; no rising back to the rim,
            // which would put a hill behind the crest and read as an overhang.
            const sea = f.pos.y - drop;
            y += (sea - y) * THREE.MathUtils.smoothstep(p.edge - sw, DESCEND_FROM, DESCEND_TO);
          }
          positions[vi * 3] = x;
          positions[vi * 3 + 1] = y;
          positions[vi * 3 + 2] = z;
          // Grid coordinate across each surface is fixed (not cumulative) so lines don't shift as the bank varies.
          uvs[vi * 2] = kinds[strip] === 1 ? vw + p.edge : p.u + OUTER;
          uvs[vi * 2 + 1] = s;
          infos[vi * 3] = kinds[strip];
          infos[vi * 3 + 1] = p.u;
          infos[vi * 3 + 2] = p.v;
          tops[vi] = h;
        }
      }
    }

    for (let r = 0; r < rows - 1; r++) {
      for (let strip = 0; strip < strips; strip++) {
        const a = r * vertsPerRow + strip * 2;
        const b = a + 1;
        const c = a + vertsPerRow;
        const d = c + 1;
        indices.push(a, b, c, b, d, c);
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('aUv', new THREE.BufferAttribute(uvs, 2));
    geometry.setAttribute('aInfo', new THREE.BufferAttribute(infos, 3));
    geometry.setAttribute('aTop', new THREE.BufferAttribute(tops, 1));
    geometry.setIndex(indices);
    return geometry;
  }
}
