import { TITLE_FADE_START_S, TITLE_FADE_S, TITLE_DURATION_S } from '../config/constants.ts';
import { Overlay } from './Overlay.ts';
import type { GoFn, Scene } from './Scene.ts';

export const GAME_TITLE = 'VOID RUNNER';

/** The game's title over the backdrop flight; it fades slowly away, leaving just the trench scrolling by. */
export class TitleScene implements Scene {
  private readonly overlay = new Overlay();
  private go: GoFn = () => {};
  private t = 0;

  public enter(go: GoFn): void {
    this.go = go;
    this.t = 0;
    const o = this.overlay;
    o.clear();
    o.line(GAME_TITLE, 96).style.letterSpacing = '0.15em';
    o.line('PRESS ENTER TO PLAY', 18).style.marginTop = '24px';
    o.root.style.opacity = '1';
    o.show(true);
  }

  public exit(): void {
    this.overlay.show(false);
  }

  public update(dt: number): void {
    this.t += dt;
    const fade = Math.min(Math.max((this.t - TITLE_FADE_START_S) / TITLE_FADE_S, 0), 1);
    this.overlay.root.style.opacity = String(1 - fade);
    if (this.t >= TITLE_DURATION_S) this.go('highScore');
  }

  public onKey(code: string): void {
    if (code === 'Enter') this.go('game');
  }
}
