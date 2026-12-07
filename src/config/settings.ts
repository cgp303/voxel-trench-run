const KEY = 'voxel-trench-run.settings';

/** Runtime options, persisted in localStorage. */
export const settings = {
  /** Up arrow pushes the ship down and Down arrow pulls it up. */
  invertY: false,
  /** Far end of the trench fades with alpha blending instead of an opaque dither. */
  smoothFade: true,
  /** Roll in degrees per m/s of sideways velocity. */
  bankPerSpeed: 3.4,
  /** Roll cap in degrees. */
  maxBank: 46,
  /** How quickly the roll eases towards its target (higher is snappier). */
  bankResponse: 6,
  /** Index into the terrain presets (current / midway / extreme jaggedness). */
  terrainPreset: 0,
};

try {
  Object.assign(settings, JSON.parse(localStorage.getItem(KEY) ?? '{}'));
} catch {
  // Ignore unreadable stored settings.
}

export function saveSettings(): void {
  localStorage.setItem(KEY, JSON.stringify(settings));
}
