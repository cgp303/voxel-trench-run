import type { Scene, SceneId } from '../screens/Scene.ts';

export class SceneManager {
  private readonly scenes: Record<SceneId, Scene>;
  private readonly label = document.getElementById('scene-label');
  private current: Scene | null = null;

  constructor(scenes: Record<SceneId, Scene>) {
    this.scenes = scenes;
  }

  public readonly go = (id: SceneId): void => {
    this.current?.exit();
    this.current = this.scenes[id];
    if (this.label) this.label.textContent = `SCENE: ${id}`;
    this.current.enter(this.go);
  };

  public update(dt: number): void {
    this.current?.update(dt);
  }

  public key(code: string): void {
    this.current?.onKey(code);
  }
}
