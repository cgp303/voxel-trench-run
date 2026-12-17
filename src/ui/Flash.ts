/** A full-screen white flash that fades out in a fraction of a second; trigger() it on a hit. */
const PEAK = 0.75;
const DURATION_S = 0.12;

export class Flash {
  private readonly el = document.createElement('div');
  private left = 0;

  constructor() {
    Object.assign(this.el.style, {
      position: 'absolute',
      inset: '0',
      background: '#fff',
      opacity: '0',
      pointerEvents: 'none',
      zIndex: '10',
    });
    document.getElementById('game-frame')?.appendChild(this.el);
  }

  public trigger(): void {
    this.left = DURATION_S;
    this.el.style.opacity = String(PEAK);
  }

  public update(dt: number): void {
    if (this.left <= 0) return;
    this.left = Math.max(0, this.left - dt);
    this.el.style.opacity = String((PEAK * this.left) / DURATION_S);
  }

  public clear(): void {
    this.left = 0;
    this.el.style.opacity = '0';
  }
}
