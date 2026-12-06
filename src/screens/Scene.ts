export type SceneId = 'loading' | 'highScore' | 'gameTitle' | 'game' | 'gameOver';

export type GoFn = (id: SceneId) => void;

export interface Scene {
  enter(go: GoFn): void;
  exit(): void;
  update(dt: number): void;
  onKey(code: string): void;
}
