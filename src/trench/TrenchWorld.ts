import * as THREE from 'three';
import {
  PLATEAU_WIDTH,
  TRENCH_WIDTH,
  TrenchPath,
  bankHeight,
  floorDrop,
  newFrame,
  rimHeight,
  slopeWidth,
  terrainShape,
  terrainVersion,
} from './TrenchPath.ts';
import { VIEW_DISTANCE, createTrenchMaterial, fadeSmooth, type RenderMode } from './TrenchMaterial.ts';

const SEGMENT_LENGTH = 32;
const ROW_STEP = 1;
const BEHIND = 40;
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

  constructor(seed: number) {
    this.path = new TrenchPath(seed);
  }

  public setMode(mode: RenderMode): void {
    this.material.uniforms.uMode.value = mode;
  }

  public update(s: number, buildAll = false): void {
    this.material.transparent = fadeSmooth.value > 0.5;
    if (this.builtVersion !== terrainVersion) {
      // Terrain shape changed: drop everything and rebuild in one go so nothing pops in.
      this.builtVersion = terrainVersion;
      for (const mesh of this.segments.values()) {
        this.group.remove(mesh);
        mesh.geometry.dispose();
      }
      this.segments.clear();
      buildAll = true;
    }
    const first = Math.floor((s - BEHIND) / SEGMENT_LENGTH);
    const last = Math.floor((s + VIEW_DISTANCE) / SEGMENT_LENGTH);
    for (const [index, mesh] of this.segments) {
      if (index < first || index > last) {
        this.group.remove(mesh);
        mesh.geometry.dispose();
        this.segments.delete(index);
      }
    }
    let budget = buildAll ? Infinity : BUILDS_PER_FRAME;
    for (let index = Math.max(first, 0); index <= last && budget > 0; index++) {
      if (this.segments.has(index)) continue;
      const mesh = new THREE.Mesh(this.buildSegment(index), this.material);
      mesh.frustumCulled = false;
      this.segments.set(index, mesh);
      this.group.add(mesh);
      budget--;
    }
  }

  public dispose(): void {
    for (const mesh of this.segments.values()) mesh.geometry.dispose();
    this.segments.clear();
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
      // Heading change per metre; positive turns towards +right, making the +u side the inside of the bend.
      const curvature = this.path.sample(s + 1, this.nextFrame).yaw - f.yaw;
      const radius = Math.abs(curvature) > 1e-5 ? 1 / Math.abs(curvature) : Infinity;
      const side = (sign: number): Pt[] => {
        const k = sign < 0 ? 0 : 1;
        const pts: Pt[] = [];
        for (let i = 1; i <= bankSteps; i++) {
          const t = i / bankSteps;
          pts.push({ u: sign * (HALF + t * sw), v: bankHeight(t, s, k), plain: false, edge: t * sw });
        }
        const top = bankHeight(1, s, k);
        const inside = sign * curvature > 0;
        // Compress the plain smoothly (never past the bend's centre) so it doesn't cross over neighbouring sections.
        const reach = inside ? Math.max(TURN_REACH * radius - HALF - sw, 10) : Infinity;
        for (const o of PLAIN_OFFSETS.slice(1)) {
          const lateral = Number.isFinite(reach) ? reach * Math.tanh(o / reach) : o;
          pts.push({ u: sign * (HALF + sw + lateral), v: top, plain: true, edge: sw + o });
        }
        return pts;
      };
      const floorEdge = (sign: number): Pt => ({ u: sign * HALF, v: 0, plain: false, edge: 0 });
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
