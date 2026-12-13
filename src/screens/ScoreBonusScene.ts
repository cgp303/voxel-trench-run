import { BONUS_ROLL_S, BONUS_FADE_S, BONUS_HOLD_S, DISTANCE_BONUS_PER_M } from '../config/constants.ts';
import { formatScore, highScores } from '../game/HighScores.ts';
import { Overlay } from './Overlay.ts';
import type { GoFn, Scene } from './Scene.ts';

const START_DELAY_S = 0.5;

/** Card between game over and the table: the score, then the distance flown rolling down into it as a bonus. */
export class ScoreBonusScene implements Scene {
  private readonly overlay = new Overlay();
  private go: GoFn = () => {};
  private t = 0;
  private base = 0;
  private metres = 0;
  private total = 0;
  private scoreEl!: HTMLElement;
  private labelEl!: HTMLElement;
  private distEl!: HTMLElement;

  public enter(go: GoFn): void {
    this.go = go;
    this.t = 0;
    this.base = highScores.pending;
    this.metres = Math.floor(highScores.distance);
    this.total = this.base + this.metres * DISTANCE_BONUS_PER_M;
    const o = this.overlay;
    o.clear();
    this.scoreEl = o.line('', 40);
    this.labelEl = o.line(`Distance bonus x ${DISTANCE_BONUS_PER_M}`, 24);
    this.distEl = o.line('', 32);
    this.render(0);
    o.root.style.opacity = '1';
    o.show(true);
  }

  public exit(): void {
    this.overlay.show(false);
  }

  public update(dt: number): void {
    this.t += dt;
    const roll = Math.min(Math.max((this.t - START_DELAY_S) / BONUS_ROLL_S, 0), 1);
    this.render(roll);
    const fadeAt = START_DELAY_S + BONUS_ROLL_S;
    const fade = Math.min(Math.max((this.t - fadeAt) / BONUS_FADE_S, 0), 1);
    for (const el of [this.labelEl, this.distEl]) el.style.opacity = String(1 - fade);
    if (this.t >= fadeAt + BONUS_FADE_S + BONUS_HOLD_S) {
      highScores.pending = this.total;
      this.go(highScores.qualifies(this.total) ? 'entry' : 'highScore');
    }
  }

  public onKey(): void {}

  private render(roll: number): void {
    const eased = 1 - (1 - roll) * (1 - roll);
    this.scoreEl.textContent = `Score: ${formatScore(this.base + this.metres * DISTANCE_BONUS_PER_M * eased)}`;
    this.distEl.textContent = `${Math.ceil(this.metres * (1 - eased))} m`;
  }
}
