import { HUD_HEIGHT } from '../config/constants.ts';
import { MAX_HEALTH } from '../game/Player.ts';

const SCORE_DIGITS = 10;
/** How quickly the displayed score closes on the real one (per second). */
const ROLL_RATE = 6;

/** Strip above the 3D view: a segmented health bar (red to green, emptied from the right), the score and the distance flown. */
export class Hud {
  private readonly root = document.createElement('div');
  private readonly bar = document.createElement('div');
  private readonly score = document.createElement('div');
  private readonly distance = document.createElement('div');
  private shown = 0;

  constructor() {
    Object.assign(this.root.style, {
      position: 'absolute',
      top: '0',
      left: '0',
      right: '0',
      height: `${HUD_HEIGHT}px`,
      display: 'none',
      pointerEvents: 'none',
      font: '16px monospace',
      color: '#39ff14',
      textShadow: '0 0 6px #39ff14',
    });
    const bar = this.bar;
    Object.assign(bar.style, {
      position: 'absolute',
      top: '10px',
      left: '12px',
      right: '12px',
      height: '8px',
      background: 'linear-gradient(to right, #ff2a2a, #ffd23a 50%, #39ff14)',
    });
    // Thin gaps divide the bar into one segment per health point; a CSS mask keeps them truly transparent.
    const seg = 100 / MAX_HEALTH;
    const gapMask = `repeating-linear-gradient(to right, #000 0, #000 calc(${seg}% - 1px), transparent calc(${seg}% - 1px), transparent ${seg}%)`;
    bar.style.maskImage = gapMask;
    bar.style.webkitMaskImage = gapMask;
    Object.assign(this.score.style, { position: 'absolute', top: '34px', left: '12px', font: '12px monospace' });
    Object.assign(this.distance.style, { position: 'absolute', top: '34px', right: '12px', font: '12px monospace' });
    this.root.append(bar, this.score, this.distance);
    document.getElementById('game-frame')?.appendChild(this.root);
  }

  public show(visible: boolean): void {
    this.root.style.display = visible ? 'block' : 'none';
    this.shown = 0;
  }

  public update(dt: number, health: number, score: number, metres: number): void {
    this.bar.style.clipPath = `inset(0 ${100 - (100 * Math.max(0, health)) / MAX_HEALTH}% 0 0)`;
    const gap = score - this.shown;
    this.shown = gap <= 1 ? score : this.shown + Math.max(1, Math.ceil(gap * Math.min(1, dt * ROLL_RATE)));
    this.score.textContent = String(this.shown).padStart(SCORE_DIGITS, '0');
    this.distance.textContent = `${Math.floor(metres)} m`;
  }
}
