import * as THREE from 'three';
import { PALETTE } from '../config/palette.ts';

/** Owns the three.js renderer and the (currently empty) 3D scene. */
export class Renderer {
  private readonly renderer = new THREE.WebGLRenderer({ antialias: true });
  public readonly scene = new THREE.Scene();
  public readonly camera = new THREE.PerspectiveCamera(70, 1, 0.1, 1000);

  constructor() {
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setClearColor(PALETTE.horizon);
    document.getElementById('game-frame')?.prepend(this.renderer.domElement);
    window.addEventListener('resize', this.resize);
    this.resize();
  }

  public render(): void {
    this.renderer.render(this.scene, this.camera);
  }

  private readonly resize = (): void => {
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
  };
}
