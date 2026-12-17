import type { GoFn, Scene, SceneId } from './Scene.ts';

export interface TimedSceneConfig {
  /** Time before automatically moving to `next`. Use Infinity to wait for a key. */
  durationMs: number;
  /** Scene to move to after the time is up; may be chosen when it happens. */
  next: SceneId | (() => SceneId);
  /** Key codes that move to another scene immediately. */
  keys?: Partial<Record<string, SceneId>>;
}

/** Bare-bones scene: optionally leaves after a fixed time, or when a mapped key is pressed. */
export class TimedScene implements Scene {
  private readonly config: TimedSceneConfig;
  private go: GoFn = () => {};
  private elapsedMs = 0;

  constructor(config: TimedSceneConfig) {
    this.config = config;
  }

  public enter(go: GoFn): void {
    this.go = go;
    this.elapsedMs = 0;
  }

  public exit(): void {}

  public update(dt: number): void {
    this.elapsedMs += dt * 1000;
    if (this.elapsedMs >= this.config.durationMs) {
      const next = this.config.next;
      this.go(typeof next === 'function' ? next() : next);
    }
  }

  public onKey(code: string): void {
    const target = this.config.keys?.[code];
    if (target) this.go(target);
  }
}
