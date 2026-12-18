import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { PALETTE } from '../config/palette.ts';
import { settings } from '../config/settings.ts';
import { BLOOM_LAYER } from './Bloom.ts';

/** Choices offered in the debug panel: bloom resolution as a fraction of the main one, and the cap on the device pixel ratio. */
export const BLOOM_SCALES = [1, 0.5, 0.25];
const OCCLUSION_SKIPPED = new Set(['sky', 'skyline', 'debris', 'wreckage']);
export const PIXEL_RATIOS = [2, 1.5, 1, 0.75, 0.5];


const MIX_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const MIX_FRAGMENT = /* glsl */ `
  uniform sampler2D baseTexture;
  uniform sampler2D bloomTexture;
  varying vec2 vUv;
  void main() {
    vec4 base = texture2D(baseTexture, vUv);
    gl_FragColor = vec4(base.rgb + texture2D(bloomTexture, vUv).rgb, base.a);
  }
`;

/**
 * Owns the three.js renderer and scene. Things on BLOOM_LAYER glow: they are drawn alone (everything else blacked out, so
 * terrain still hides them) into a bloom pass, blurred, and added over the normal render.
 */
export class Renderer {
  private readonly renderer = new THREE.WebGLRenderer({ antialias: true });
  public readonly scene = new THREE.Scene();
  public readonly camera = new THREE.PerspectiveCamera(70, 1, 0.1, 1000);

  private topInset = 0;
  private readonly bloomLayer = new THREE.Layers();
  private readonly black = new THREE.MeshBasicMaterial({ color: 0x000000 });
  private readonly bloomComposer: EffectComposer;
  private readonly finalComposer: EffectComposer;
  private readonly bloomPass: UnrealBloomPass;
  private readonly swapped = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
  private readonly hidden: THREE.Object3D[] = [];

  constructor() {
    this.renderer.setClearColor(PALETTE.horizon);
    this.bloomLayer.set(BLOOM_LAYER);

    const bloomRender = new RenderPass(this.scene, this.camera);
    bloomRender.clearColor = new THREE.Color(0x000000);
    bloomRender.clearAlpha = 0;
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(1, 1), settings.bloomStrength, settings.bloomRadius, 0);
    this.bloomComposer = new EffectComposer(this.renderer);
    this.bloomComposer.renderToScreen = false;
    this.bloomComposer.addPass(bloomRender);
    this.bloomComposer.addPass(this.bloomPass);

    const mix = new ShaderPass(
      new THREE.ShaderMaterial({
        uniforms: { baseTexture: { value: null }, bloomTexture: { value: this.bloomComposer.renderTarget2.texture } },
        vertexShader: MIX_VERTEX,
        fragmentShader: MIX_FRAGMENT,
      }),
      'baseTexture',
    );
    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
    this.finalComposer = new EffectComposer(this.renderer, target);
    this.finalComposer.addPass(new RenderPass(this.scene, this.camera));
    this.finalComposer.addPass(mix);
    this.finalComposer.addPass(new OutputPass());

    document.getElementById('game-frame')?.prepend(this.renderer.domElement);
    window.addEventListener('resize', this.resize);
    this.resize();
  }

  /** Reserves a strip of `px` pixels at the top of the window; the 3D view is drawn below it. */
  public setTopInset(px: number): void {
    this.topInset = px;
    this.resize();
  }

  public render(): void {
    if (!settings.bloom) {
      this.renderer.render(this.scene, this.camera);
      return;
    }
    this.bloomPass.strength = settings.bloomStrength;
    this.bloomPass.radius = settings.bloomRadius;

    // Black out everything that does not glow, so only glowing things (hidden behind terrain where appropriate) are blurred.
    // Sky, skyline, debris and wreckage are too distant or small to hide glow, so they are skipped rather than drawn black.
    this.scene.traverse((o) => {
      if (this.bloomLayer.test(o.layers)) return;
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh && !this.skipsOcclusion(o)) {
        this.swapped.set(mesh, mesh.material);
        mesh.material = this.black;
      } else if (o.visible && (mesh.isMesh || (o as THREE.Points).isPoints || (o as THREE.Line).isLine)) {
        this.hidden.push(o);
        o.visible = false;
      }
    });
    this.bloomComposer.render();
    for (const [mesh, material] of this.swapped) mesh.material = material;
    this.swapped.clear();
    for (const o of this.hidden) o.visible = true;
    this.hidden.length = 0;

    this.finalComposer.render();
  }

  private skipsOcclusion(o: THREE.Object3D): boolean {
    if (o.userData.noBloom) return true;
    for (let p: THREE.Object3D | null = o; p; p = p.parent) if (OCCLUSION_SKIPPED.has(p.name)) return true;
    return false;
  }

  /** Re-applies the pixel ratio and bloom scale settings. */
  public applyResolution(): void {
    this.resize();
  }

  private readonly resize = (): void => {
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight - this.topInset);
    this.renderer.domElement.style.position = 'absolute';
    this.renderer.domElement.style.top = `${this.topInset}px`;
    const ratio = Math.min(window.devicePixelRatio, settings.pixelRatio);
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(w, h);
    for (const composer of [this.bloomComposer, this.finalComposer]) {
      composer.setPixelRatio(composer === this.bloomComposer ? ratio * settings.bloomScale : ratio);
      composer.setSize(w, h);
    }
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  };
}
