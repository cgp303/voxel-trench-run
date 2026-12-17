/** A full-frame DOM layer for text screens drawn over the backdrop flight. */
export class Overlay {
  public readonly root = document.createElement('div');

  constructor() {
    Object.assign(this.root.style, {
      position: 'absolute',
      inset: '0',
      display: 'none',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      gap: '10px',
      font: '20px monospace',
      color: '#39ff14',
      textShadow: '0 0 8px #39ff14',
      textAlign: 'center',
      pointerEvents: 'none',
    });
    document.getElementById('game-frame')?.appendChild(this.root);
  }

  public show(visible: boolean): void {
    this.root.style.display = visible ? 'flex' : 'none';
  }

  public clear(): void {
    this.root.replaceChildren();
  }

  /** Adds a line of text; `magenta` is the highlight colour. */
  public line(text: string, size = 20, magenta = false): HTMLDivElement {
    const el = document.createElement('div');
    el.textContent = text;
    el.style.fontSize = `${size}px`;
    if (magenta) {
      el.style.color = '#ff2a8a';
      el.style.textShadow = '0 0 8px #ff2a8a';
    }
    this.root.appendChild(el);
    return el;
  }
}
