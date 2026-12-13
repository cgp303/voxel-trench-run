import * as THREE from 'three';
import { PALETTE } from '../config/palette.ts';
import type { Debris } from './Debris.ts';

const HOLD = 1.1;
/** Distance ahead of the camera, and the text's world height. */
const AHEAD = 36;
const HEIGHT = 8;
const SPARKS = 160;
const BURST_SPEED = 14;
const W = 512;
const H = 100;

/** Words shown for a bonus; one is picked at random each time. Add more here. */
export const BONUS_WORDS = ['WOW', 'NINJA', 'BRO!', 'BRUH!', 'INCROIABLE', 'WORD', 'TRUE', 'THE ORIGINAL G', 'OMG', 'LETS ROCK'];
const MAX_FONT = 80;

/** A bonus word floating ahead of the camera for a moment, then bursting into sparks. */
export class Wow {
  public readonly sprite: THREE.Sprite;
  private readonly points: Array<[number, number]> = [];
  private readonly canvas = document.createElement('canvas');
  private readonly texture: THREE.CanvasTexture;
  private t = -1;
  private readonly dir = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly at = new THREE.Vector3();
  private readonly push = new THREE.Vector3();

  constructor() {
    this.canvas.width = W;
    this.canvas.height = H;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.draw(BONUS_WORDS[0]);

    const material = new THREE.SpriteMaterial({ map: this.texture, transparent: true, depthTest: false, fog: false, toneMapped: false });
    this.sprite = new THREE.Sprite(material);
    this.sprite.scale.set(HEIGHT * (W / H), HEIGHT, 1);
    this.sprite.renderOrder = 10;
    this.sprite.visible = false;
  }

  /** Renders `word` into the texture, shrinking the font so long words fit, and samples its pixels for the burst. */
  private draw(word: string): void {
    const g = this.canvas.getContext('2d', { willReadFrequently: true })!;
    g.clearRect(0, 0, W, H);
    // Monospace glyphs are about 0.6 em wide.
    const size = Math.min(MAX_FONT, (W - 24) / (word.length * 0.6));
    g.font = `bold ${size}px monospace`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = 2;
    g.strokeStyle = `#${new THREE.Color(PALETTE.yellow).getHexString()}`;
    g.fillStyle = `#${new THREE.Color(PALETTE.pink).getHexString()}`;
    g.strokeText(word, W / 2, H / 2);
    g.fillText(word, W / 2, H / 2);
    const data = g.getImageData(0, 0, W, H).data;
    this.points.length = 0;
    for (let y = 0; y < H; y += 6) for (let x = 0; x < W; x += 6) if (data[(y * W + x) * 4 + 3] > 128) this.points.push([x / W - 0.5, 0.5 - y / H]);
    this.texture.needsUpdate = true;
  }

  public trigger(): void {
    this.draw(BONUS_WORDS[Math.floor(Math.random() * BONUS_WORDS.length)]);
    this.t = 0;
    this.sprite.visible = true;
  }

  public reset(): void {
    this.t = -1;
    this.sprite.visible = false;
  }

  /** Keeps the text in front of `camera`, and throws it as sparks into `debris` once it has been up long enough. */
  public update(dt: number, camera: THREE.Camera, speed: number, debris: Debris): void {
    if (this.t < 0) return;
    this.t += dt;
    camera.getWorldDirection(this.dir);
    this.right.set(1, 0, 0).applyQuaternion(camera.quaternion);
    this.up.set(0, 1, 0).applyQuaternion(camera.quaternion);
    this.sprite.position.copy(camera.position).addScaledVector(this.dir, AHEAD).addScaledVector(this.up, 1.5);
    const pop = Math.min(1, this.t * 6);
    this.sprite.scale.set(HEIGHT * (W / H) * pop, HEIGHT * pop, 1);
    if (this.t < HOLD) return;

    const w = HEIGHT * (W / H);
    for (let i = 0; i < SPARKS; i++) {
      const [px, py] = this.points[Math.floor(Math.random() * this.points.length)];
      this.at.copy(this.sprite.position).addScaledVector(this.right, px * w).addScaledVector(this.up, py * HEIGHT);
      this.push.copy(this.dir).multiplyScalar(speed).addScaledVector(this.right, px * BURST_SPEED).addScaledVector(this.up, py * BURST_SPEED);
      debris.spawn(this.at, this.push);
    }
    this.reset();
  }

  public dispose(): void {
    this.sprite.material.map?.dispose();
    this.sprite.material.dispose();
  }
}
