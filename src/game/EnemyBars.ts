import * as THREE from 'three';

const MAX_BARS = 16;
const BAR_WIDTH = 5;
const BAR_HEIGHT = 0.55;

export interface BarState {
  position: THREE.Vector3;
  /** Path-frame orientation (right, up, facing back along the path), so the bar stays level and faces the player. */
  quaternion: THREE.Quaternion;
  /** Fraction of life left (0-1). */
  fill: number;
  /** Visibility (0-1). */
  alpha: number;
}

/** Thin life bars drawn above enemies: coloured red to green left to right, with the right part removed as life drops. */
export class EnemyBars {
  public readonly mesh: THREE.InstancedMesh;
  private readonly fill = new Float32Array(MAX_BARS);
  private readonly alpha = new Float32Array(MAX_BARS);
  private readonly m = new THREE.Matrix4();
  private readonly scale = new THREE.Vector3(BAR_WIDTH, BAR_HEIGHT, 1);
  private readonly at = new THREE.Vector3();

  constructor() {
    const geometry = new THREE.PlaneGeometry(1, 1);
    geometry.setAttribute('aFill', new THREE.InstancedBufferAttribute(this.fill, 1).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('aAlpha', new THREE.InstancedBufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthTest: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        attribute float aFill;
        attribute float aAlpha;
        varying vec2 vUv;
        varying float vFill;
        varying float vAlpha;
        void main() {
          vUv = uv;
          vFill = aFill;
          vAlpha = aAlpha;
          gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        varying float vFill;
        varying float vAlpha;
        vec3 hsv(float h) {
          vec3 k = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
          return k;
        }
        void main() {
          // The gradient is fixed across the full bar: red at the left through yellow to green at the right.
          vec3 colour = hsv(vUv.x * 0.33);
          float lit = step(vUv.x, vFill);
          float edge = step(0.06, vUv.y) * step(vUv.y, 0.94);
          vec3 rgb = mix(vec3(0.08, 0.02, 0.1), colour, lit) * mix(0.6, 1.0, edge);
          gl_FragColor = vec4(rgb, vAlpha * mix(0.55, 1.0, lit));
        }
      `,
    });
    this.mesh = new THREE.InstancedMesh(geometry, material, MAX_BARS);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
    this.mesh.userData.noBloom = true;
    this.mesh.count = 0;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  }

  public update(bars: BarState[]): void {
    const n = Math.min(bars.length, MAX_BARS);
    this.mesh.count = n;
    for (let i = 0; i < n; i++) {
      this.m.compose(this.at.copy(bars[i].position), bars[i].quaternion, this.scale);
      this.mesh.setMatrixAt(i, this.m);
      this.fill[i] = bars[i].fill;
      this.alpha[i] = bars[i].alpha;
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.geometry.attributes.aFill.needsUpdate = true;
    this.mesh.geometry.attributes.aAlpha.needsUpdate = true;
  }

  public dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.dispose();
  }
}
