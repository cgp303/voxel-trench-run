import { formatScore, highScores, NAME_LENGTH } from '../game/HighScores.ts';
import { Overlay } from './Overlay.ts';
import type { GoFn, Scene } from './Scene.ts';

const ROWS = ['ABCDEFGHI', 'JKLMNOPQR', 'STUVWXYZ'];
/** Pause after the last letter before the name is accepted (seconds). */
const DONE_PAUSE = 1;

/** Name entry for a new high score: click (or type) letters until the name is complete. */
export class EntryScene implements Scene {
  private readonly overlay = new Overlay();
  private go: GoFn = () => {};
  private name = '';
  private doneT = -1;
  private nameEl: HTMLDivElement | null = null;

  public enter(go: GoFn): void {
    this.go = go;
    this.name = '';
    this.doneT = -1;
    const o = this.overlay;
    o.clear();
    o.line('NEW HIGH SCORE', 40, true);
    o.line(formatScore(highScores.pending), 24);
    o.line(`CLICK ${NAME_LENGTH} LETTERS`, 18);
    this.nameEl = o.line('', 56, true);
    this.drawName();
    for (const row of ROWS) {
      const line = document.createElement('div');
      line.style.cssText = 'display:flex;gap:8px;justify-content:center';
      for (const ch of row) {
        const key = document.createElement('div');
        key.textContent = ch;
        key.style.cssText = 'width:44px;height:48px;line-height:48px;font-size:30px;cursor:pointer;pointer-events:auto;user-select:none';
        key.addEventListener('pointerenter', () => this.hover(key, true));
        key.addEventListener('pointerleave', () => this.hover(key, false));
        key.addEventListener('pointerdown', () => this.add(ch));
        line.appendChild(key);
      }
      o.root.appendChild(line);
    }
    o.show(true);
  }

  public exit(): void {
    this.overlay.show(false);
  }

  private hover(key: HTMLElement, on: boolean): void {
    key.style.color = on && this.name.length < NAME_LENGTH ? '#ff2a8a' : '';
  }

  private drawName(): void {
    if (this.nameEl) this.nameEl.textContent = this.name + '.'.repeat(NAME_LENGTH - this.name.length);
  }

  private add(ch: string): void {
    if (this.name.length >= NAME_LENGTH) return;
    this.name += ch;
    this.drawName();
    if (this.name.length === NAME_LENGTH) this.doneT = 0;
  }

  public update(dt: number): void {
    if (this.doneT < 0) return;
    this.doneT += dt;
    if (this.doneT < DONE_PAUSE) return;
    this.doneT = -1;
    highScores.insert(this.name, highScores.pending);
    highScores.pending = 0;
    this.go('highScore');
  }

  public onKey(code: string): void {
    if (this.doneT >= 0) return;
    if (code.startsWith('Key')) this.add(code.slice(3));
    else if (code === 'Backspace') {
      this.name = this.name.slice(0, -1);
      this.drawName();
    }
  }
}
