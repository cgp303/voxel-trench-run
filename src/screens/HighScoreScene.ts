import { SCENE_DURATION_MS } from '../config/constants.ts';
import { formatScore, highScores } from '../game/HighScores.ts';
import { Overlay } from './Overlay.ts';
import type { GoFn, Scene } from './Scene.ts';

const ROW_WIDTH = 520;

/** The top-ten table over the backdrop flight. Enter starts a game; otherwise it moves on to the title after a while. */
export class HighScoreScene implements Scene {
  private readonly overlay = new Overlay();
  private go: GoFn = () => {};
  private elapsedMs = 0;

  public enter(go: GoFn): void {
    this.go = go;
    this.elapsedMs = 0;
    const o = this.overlay;
    o.clear();
    o.line('HIGH SCORES', 40).style.marginBottom = '16px';
    highScores.scores.forEach((e, i) => {
      const hot = i === highScores.highlight;
      const row = o.line('', 22, hot);
      Object.assign(row.style, { display: 'flex', width: `${ROW_WIDTH}px`, alignItems: 'baseline', gap: '10px' });
      const rank = document.createElement('span');
      rank.textContent = `${i + 1}.`;
      rank.style.width = '32px';
      rank.style.textAlign = 'right';
      const name = document.createElement('span');
      name.textContent = e.name;
      const dots = document.createElement('span');
      dots.style.cssText = 'flex:1;overflow:hidden;white-space:nowrap;opacity:0.5';
      dots.textContent = '.'.repeat(80);
      const score = document.createElement('span');
      score.textContent = formatScore(e.score);
      row.append(rank, name, dots, score);
    });
    o.line('PRESS ENTER TO PLAY', 18).style.marginTop = '16px';
    o.show(true);
  }

  public exit(): void {
    this.overlay.show(false);
    highScores.highlight = -1;
  }

  public update(dt: number): void {
    this.elapsedMs += dt * 1000;
    if (this.elapsedMs >= SCENE_DURATION_MS) this.go('gameTitle');
  }

  public onKey(code: string): void {
    if (code === 'Enter') this.go('game');
  }
}
