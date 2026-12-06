const REPORT_INTERVAL_MS = 500;

/** Shows frames per second in the top-right corner, refreshed twice a second. */
export class FpsCounter {
  private readonly element = document.getElementById('fps');
  private frames = 0;
  private windowStartMs = 0;

  public tick(nowMs: number): void {
    if (this.windowStartMs === 0) this.windowStartMs = nowMs;
    this.frames++;
    const elapsed = nowMs - this.windowStartMs;
    if (elapsed < REPORT_INTERVAL_MS) return;
    if (this.element) {
      this.element.textContent = `${Math.round((this.frames * 1000) / elapsed)} FPS`;
    }
    this.frames = 0;
    this.windowStartMs = nowMs;
  }
}
