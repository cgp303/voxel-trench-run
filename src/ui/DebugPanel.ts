/** Top-left debug controls. */
export class DebugPanel {
  private readonly root = document.createElement('div');
  private readonly body = document.createElement('div');

  constructor() {
    Object.assign(this.root.style, {
      position: 'absolute',
      top: '76px',
      left: '12px',
      padding: '8px 10px',
      background: 'rgba(10, 4, 20, 0.6)',
      border: '1px solid #39ff14',
      pointerEvents: 'auto',
      font: '12px monospace',
      color: '#39ff14',
    });
    const header = document.createElement('button');
    Object.assign(header.style, {
      display: 'block',
      width: '100%',
      padding: '0',
      background: 'none',
      border: 'none',
      font: 'inherit',
      color: 'inherit',
      textAlign: 'left',
      cursor: 'pointer',
    });
    const setOpen = (open: boolean): void => {
      this.body.style.display = open ? 'block' : 'none';
      header.textContent = `${open ? '▼' : '▶'} Debug`;
      this.root.style.paddingBottom = open ? '8px' : '4px';
    };
    let open = false;
    setOpen(open);
    header.addEventListener('click', () => {
      open = !open;
      setOpen(open);
      header.blur();
    });
    // Keep arrow keys and Space for the game rather than the focused button.
    header.addEventListener('keydown', (e) => e.preventDefault());
    this.root.append(header, this.body);
    document.getElementById('ui-root')?.appendChild(this.root);
  }

  /** Adds a labelled checkbox. */
  public addCheckbox(label: string, checked: boolean, onChange: (checked: boolean) => void): void {
    const row = document.createElement('label');
    row.style.display = 'block';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = checked;
    input.style.verticalAlign = 'middle';
    input.addEventListener('change', () => {
      onChange(input.checked);
      input.blur();
    });
    input.addEventListener('keydown', (e) => e.preventDefault());
    row.append(input, ` ${label}`);
    this.body.appendChild(row);
  }

  /** Adds a labelled drop-down; `onChange` receives the selected index. */
  public addSelect(label: string, options: string[], selected: number, onChange: (index: number) => void): void {
    const row = document.createElement('label');
    row.style.display = 'block';
    const select = document.createElement('select');
    select.style.verticalAlign = 'middle';
    options.forEach((name, i) => select.add(new Option(name, String(i), false, i === selected)));
    select.addEventListener('change', () => {
      onChange(Number(select.value));
      select.blur();
    });
    // Keep arrow keys and Space for the game rather than the focused control.
    select.addEventListener('keydown', (e) => e.preventDefault());
    row.append(`${label} `, select);
    this.body.appendChild(row);
  }

  /** Adds a labelled line of text and returns a function that updates it. */
  public addReadout(label: string): (text: string) => void {
    const row = document.createElement('div');
    const value = document.createElement('span');
    row.append(`${label} `, value);
    this.body.appendChild(row);
    return (text) => {
      if (value.textContent !== text) value.textContent = text;
    };
  }

  /** Adds a labelled slider; the value readout is updated as it moves. */
  public addSlider(label: string, min: number, max: number, value: number, onChange: (value: number) => void, step = 1): void {
    const row = document.createElement('label');
    row.style.display = 'block';
    const readout = document.createElement('span');
    readout.textContent = String(value);
    readout.style.display = 'inline-block';
    readout.style.width = '4ch';
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);
    input.style.verticalAlign = 'middle';
    input.addEventListener('input', () => {
      const v = Number(input.value);
      readout.textContent = String(v);
      onChange(v);
    });
    // Keep arrow keys and Space for the game rather than the focused slider.
    input.addEventListener('keydown', (e) => e.preventDefault());
    row.append(`${label} `, input, ' ', readout);
    this.body.appendChild(row);
  }
}
