import * as THREE from 'three';
import type { Renderer } from '../scene/Renderer.ts';
import { settings } from '../config/settings.ts';
import { Sky } from '../trench/Sky.ts';
import { TRENCH_WIDTH, newFrame, rimHeight, slopeWidth, terrainV } from '../trench/TrenchPath.ts';
import { TrenchWorld } from '../trench/TrenchWorld.ts';
import type { RenderMode } from '../trench/TrenchMaterial.ts';
import type { GoFn, Scene } from './Scene.ts';

const FORWARD_SPEED = 60;
const MAX_LATERAL_SPEED = 14;
// Must out-climb the steepest floor slope (~0.3) at FORWARD_SPEED so a rising hill is always avoidable.
const MAX_VERTICAL_SPEED = 28;
const RESPONSE = 9;
const SIDE_MARGIN = 1.5;
const MIN_HEIGHT = 1.2;
const CEILING_ALLOWANCE = 2.5;
// Ground pushing the ship up faster than this (m/s) counts as an impact rather than a graze along a bank.
const PUSH_HIT_SPEED = 3;
const PITCH_FOLLOW = 0.6;
const DEG = Math.PI / 180;
// Collision shake: positional jitter in metres, angular jitter in radians, and how fast it ramps up and dies away.
const SHAKE_OFFSET = 0.35;
const SHAKE_ANGLE = 0.025;
const SHAKE_ATTACK = 40;
const SHAKE_DECAY = 8;

const KEYS = {
  left: ['ArrowLeft', 'KeyA'],
  right: ['ArrowRight', 'KeyD'],
  up: ['ArrowUp', 'KeyW'],
  down: ['ArrowDown', 'KeyS'],
};

/** Flight down the trench: distance s, lateral u and height v above the floor, in the trench frame. */
export class GameScene implements Scene {
  private readonly renderer: Renderer;
  private readonly sky = new Sky();
  private world: TrenchWorld | null = null;
  private go: GoFn = () => { };
  private readonly held = new Set<string>();
  private readonly frame = newFrame();
  private readonly aheadFrame = newFrame();
  private readonly camPos = new THREE.Vector3();
  private mode: RenderMode = 1;

  private s = 0;
  private u = 0;
  private v = 4;
  private velU = 0;
  private velV = 0;
  private roll = 0;
  private shake = 0;

  constructor(renderer: Renderer) {
    this.renderer = renderer;
  }

  public enter(go: GoFn): void {
    this.go = go;
    this.s = 0;
    this.u = 0;
    this.v = 4;
    this.velU = 0;
    this.velV = 0;
    this.roll = 0;
    this.shake = 0;
    this.world = new TrenchWorld(Math.floor(Math.random() * 1e9));
    this.world.setMode(this.mode);
    this.world.update(0, true);
    this.renderer.scene.add(this.sky.group, this.world.group);
    window.addEventListener('keydown', this.onDown);
    window.addEventListener('keyup', this.onUp);
    this.placeCamera();
  }

  public exit(): void {
    window.removeEventListener('keydown', this.onDown);
    window.removeEventListener('keyup', this.onUp);
    this.held.clear();
    this.renderer.scene.remove(this.sky.group);
    if (this.world) {
      this.renderer.scene.remove(this.world.group);
      this.world.dispose();
      this.world = null;
    }
  }

  public onKey(code: string): void {
    if (code === 'Escape') this.go('gameOver');
    if (code === 'KeyV') {
      this.mode = this.mode === 1 ? 0 : 1;
      this.world?.setMode(this.mode);
    }
  }

  public update(dt: number): void {
    if (!this.world) return;
    const ax = this.axis(KEYS.right) - this.axis(KEYS.left);
    const ay = (this.axis(KEYS.up) - this.axis(KEYS.down)) * (settings.invertY ? -1 : 1);
    const k = 1 - Math.exp(-RESPONSE * dt);
    this.velU += (ax * MAX_LATERAL_SPEED - this.velU) * k;
    this.velV += (ay * MAX_VERTICAL_SPEED - this.velV) * k;

    this.s += FORWARD_SPEED * dt;
    const maxU = TRENCH_WIDTH / 2 + slopeWidth(this.s) * 0.9 - SIDE_MARGIN;
    const maxV = rimHeight(this.s) + CEILING_ALLOWANCE;
    const wantU = this.u + this.velU * dt;
    const wantV = this.v + this.velV * dt;
    this.u = THREE.MathUtils.clamp(wantU, -maxU, maxU);
    // v is measured from the fixed rim level, so the floor sinks below 0; banks rise from it as you move outwards.
    const minV = Math.min(terrainV(this.u, this.s) + MIN_HEIGHT, maxV);
    this.v = THREE.MathUtils.clamp(wantV, minV, maxV);
    // Pressing into a wall or being pushed hard by the ground is a collision; gliding up a bank is not.
    const push = (minV - wantV) / Math.max(dt, 1e-4);
    const hit = Math.abs(wantU) > maxU || push > PUSH_HIT_SPEED;
    if (Math.abs(this.u) >= maxU) this.velU = 0;
    if (this.v <= minV || this.v >= maxV) this.velV = 0;
    this.shake += ((hit ? 1 : 0) - this.shake) * (1 - Math.exp(-(hit ? SHAKE_ATTACK : SHAKE_DECAY) * dt));

    this.world.update(this.s);
    this.placeCamera(dt);
  }

  private placeCamera(dt = 0): void {
    if (!this.world) return;
    const f = this.world.path.sample(this.s, this.frame);
    this.camPos.copy(f.pos).addScaledVector(f.right, this.u).addScaledVector(f.up, this.v);
    const cam = this.renderer.camera;
    cam.position.copy(this.camPos);
    const maxBank = settings.maxBank * DEG;
    const target = THREE.MathUtils.clamp(-this.velU * settings.bankPerSpeed * DEG, -maxBank, maxBank);
    this.roll += (target - this.roll) * (1 - Math.exp(-settings.bankResponse * dt));
    cam.rotation.set(f.pitch * PITCH_FOLLOW, -f.yaw, this.roll, 'YXZ');
    this.sky.update(
      this.camPos,
      this.s,
      this.world.path.sample(this.s + 300, this.aheadFrame).pos,
      dt,
      -f.yaw,
    );
    if (this.shake > 0.01) {
      const j = (): number => Math.random() * 2 - 1;
      const a = this.shake;
      cam.position.addScaledVector(f.right, j() * SHAKE_OFFSET * a).addScaledVector(f.up, j() * SHAKE_OFFSET * a);
      cam.rotation.x += j() * SHAKE_ANGLE * a;
      cam.rotation.y += j() * SHAKE_ANGLE * a;
      cam.rotation.z += j() * SHAKE_ANGLE * 2 * a;
    }
  }

  private axis(codes: string[]): number {
    return codes.some((c) => this.held.has(c)) ? 1 : 0;
  }

  private readonly onDown = (e: KeyboardEvent): void => {
    this.held.add(e.code);
  };

  private readonly onUp = (e: KeyboardEvent): void => {
    this.held.delete(e.code);
  };
}
