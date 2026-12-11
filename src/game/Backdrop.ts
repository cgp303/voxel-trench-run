import * as THREE from 'three';
import type { Renderer } from '../scene/Renderer.ts';
import { FORWARD_SPEED } from '../config/constants.ts';
import { Debris } from './Debris.ts';
import { Sky } from '../trench/Sky.ts';
import { TRENCH_BEHIND, TrenchWorld } from '../trench/TrenchWorld.ts';
import type { RenderMode } from '../trench/TrenchMaterial.ts';
import { newFrame, rimHeight, terrainV } from '../trench/TrenchPath.ts';

/** The camera cruises this far above the rim, looking this far (radians) below the path's heading. */
export const BACKDROP_ALTITUDE = 20;
export const BACKDROP_PITCH = 0.25;
/** Pitch follows the path's slope by this fraction. */
export const PITCH_FOLLOW = 0.6;
/** How long GAME OVER stays up after the game hands over. */
const BANNER_HOLD = 4.5;

/** What the game hands over when it ends, so the flight carries on unbroken. */
export interface FlightState {
  world: TrenchWorld;
  s: number;
  u: number;
  v: number;
}

/**
 * An unmanned flight high above the trench, shown behind the title, high-score and game-over screens. It owns the sky and
 * debris so the game can hand its world over (with the wreckage still falling) when it ends.
 */
export class Backdrop {
  public readonly sky = new Sky();
  public readonly debris = new Debris();
  private world: TrenchWorld | null = null;
  private s = 0;
  private u = 0;
  private v = BACKDROP_ALTITUDE;
  private banner = 0;
  private readonly frame = newFrame();
  private readonly aheadFrame = newFrame();
  private readonly camPos = new THREE.Vector3();
  private readonly bannerEl = document.createElement('div');
  private readonly renderer: Renderer;

  constructor(renderer: Renderer) {
    this.renderer = renderer;
    Object.assign(this.bannerEl.style, {
      position: 'absolute',
      left: '0',
      right: '0',
      top: '45%',
      textAlign: 'center',
      font: 'bold 72px monospace',
      color: '#ff2a8a',
      textShadow: '0 0 16px #ff2a8a',
      display: 'none',
      pointerEvents: 'none',
    });
    this.bannerEl.textContent = 'GAME OVER';
    document.getElementById('game-frame')?.appendChild(this.bannerEl);
  }

  /** Shows or hides the GAME OVER text. */
  public showBanner(visible: boolean): void {
    this.bannerEl.style.display = visible ? 'block' : 'none';
    this.banner = 0;
  }

  /** Begins a fresh flight over a new trench. */
  public start(mode: RenderMode): void {
    this.stop();
    const world = new TrenchWorld(Math.floor(Math.random() * 1e9));
    world.setMode(mode);
    world.update(0, true);
    this.s = 0;
    this.u = 0;
    this.v = rimHeight(0) + BACKDROP_ALTITUDE;
    this.attach(world);
  }

  /** Carries on from the game's own flight. */
  public adopt(state: FlightState): void {
    this.stop();
    this.s = state.s;
    this.u = state.u;
    this.v = state.v;
    state.world.behind = TRENCH_BEHIND;
    this.attach(state.world);
    this.bannerEl.style.display = 'block';
    this.banner = BANNER_HOLD;
  }

  /** Removes the backdrop's world from the scene (the game is about to bring its own). */
  public stop(): void {
    this.bannerEl.style.display = 'none';
    this.banner = 0;
    if (!this.world) return;
    this.renderer.scene.remove(this.sky.group, this.world.group, this.debris.mesh);
    this.world.dispose();
    this.world = null;
  }

  private attach(world: TrenchWorld): void {
    this.world = world;
    this.renderer.scene.add(this.sky.group, world.group, this.debris.mesh);
    this.place(0);
  }

  public update(dt: number): void {
    const world = this.world;
    if (!world) return;
    this.s += FORWARD_SPEED * dt;
    const k = 1 - Math.exp(-dt);
    this.u += (0 - this.u) * k;
    const target = Math.max(rimHeight(this.s) + BACKDROP_ALTITUDE, terrainV(this.u, this.s) + 3);
    this.v += (target - this.v) * k;
    world.update(this.s);
    this.debris.update(dt);
    if (this.banner > 0) {
      this.banner -= dt;
      if (this.banner <= 0) this.bannerEl.style.display = 'none';
    }
    this.place(dt);
  }

  private place(dt: number): void {
    const world = this.world;
    if (!world) return;
    const f = world.path.sample(this.s, this.frame);
    this.camPos.copy(f.pos).addScaledVector(f.right, this.u).addScaledVector(f.up, this.v);
    const cam = this.renderer.camera;
    cam.position.copy(this.camPos);
    cam.rotation.set(f.pitch * PITCH_FOLLOW - BACKDROP_PITCH, -f.yaw, 0, 'YXZ');
    this.sky.update(this.camPos, this.s, world.path.sample(this.s + 300, this.aheadFrame).pos, dt, -f.yaw);
  }
}
