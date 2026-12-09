import * as THREE from 'three';
import { newFrame, terrainV, type TrenchPath } from '../trench/TrenchPath.ts';

const GRID = 7;
/** Half extents of the shadow across (u) and along (s) the trench, in metres. */
const HALF_U = 3.8;
const HALF_S = 3;
/** Lift above the terrain to keep it clear of the faceted surface. */
const LIFT = 0.15;
/** The shadow fades out as the ship rises this far above the ground. */
const FADE_HEIGHT = 30;
const MAX_ALPHA = 0.7;

/** Soft dark patch projected straight down onto the terrain under a ship; its vertices follow the floor and banks. */
export class EnemyShadow {
  public readonly mesh: THREE.Mesh;
  private readonly positions = new Float32Array(GRID * GRID * 3);
  private readonly colors = new Float32Array(GRID * GRID * 4);
  private readonly frame = newFrame();

  private readonly path: TrenchPath;

  constructor(path: TrenchPath) {
    this.path = path;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('color', new THREE.BufferAttribute(this.colors, 4).setUsage(THREE.DynamicDrawUsage));
    const indices: number[] = [];
    for (let j = 0; j < GRID - 1; j++) {
      for (let i = 0; i < GRID - 1; i++) {
        const a = i + j * GRID;
        indices.push(a, a + 1, a + GRID, a + 1, a + GRID + 1, a + GRID);
      }
    }
    geometry.setIndex(indices);
    // Vertices move every frame, so a cached bound would go stale.
    this.mesh = new THREE.Mesh(
      geometry,
      new THREE.MeshBasicMaterial({
        vertexColors: true, transparent: true, depthWrite: false, fog: false,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
  }

  /** `strength` (0-1) scales the whole shadow, e.g. to hide it while the ship is still far away. */
  public update(s: number, u: number, height: number, strength: number): void {
    const fade = strength * MAX_ALPHA * (1 - THREE.MathUtils.smoothstep(height, 0, FADE_HEIGHT));
    this.mesh.visible = fade > 0.01;
    if (!this.mesh.visible) return;

    for (let j = 0; j < GRID; j++) {
      for (let i = 0; i < GRID; i++) {
        const x = (i / (GRID - 1)) * 2 - 1;
        const z = (j / (GRID - 1)) * 2 - 1;
        const vs = s + z * HALF_S;
        const vu = u + x * HALF_U;
        const f = this.path.sample(vs, this.frame);
        const y = terrainV(vu, vs) + LIFT;
        const k = i + j * GRID;
        this.positions[k * 3] = f.pos.x + f.right.x * vu + f.up.x * y;
        this.positions[k * 3 + 1] = f.pos.y + f.right.y * vu + f.up.y * y;
        this.positions[k * 3 + 2] = f.pos.z + f.right.z * vu + f.up.z * y;
        // Soft edge: opaque in the middle, transparent at the rim of the ellipse.
        const alpha = fade * (1 - THREE.MathUtils.smoothstep(Math.hypot(x, z), 0.35, 1));
        this.colors[k * 4 + 3] = alpha;
      }
    }
    const g = this.mesh.geometry;
    g.attributes.position.needsUpdate = true;
    g.attributes.color.needsUpdate = true;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
