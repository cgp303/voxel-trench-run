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
  /** Lateral guidance along bends: 1 keeps the ship centred as the path turns, 0 lets it fly straight and drift outwards. */
  guidance: 1,
  /** Barriers across sheer-walled stretches. */
  obstacles: true,
  /** Barriers only appear where the wall is at least this tall (metres). */
  obstacleMinWall: 30,
  /** Average distance between barrier slots (metres). */
  obstacleSpacing: 70,
  /** Chance that a slot gets a barrier. */
  obstacleDensity: 0.9,
  /** Tunnels along long sheer stretches. */
  tunnels: true,
  /** Chance that a slot starts a tunnel where the trench allows one. */
  tunnelChance: 0.2,
  /** Size of the opening to fly through (metres); the main difficulty control for tunnels. */
  tunnelGapWidth: 14,
  tunnelGapHeight: 14,
  /** Tunnel length (metres). */
  tunnelLength: 120,
};

try {
  Object.assign(settings, JSON.parse(localStorage.getItem(KEY) ?? '{}'));
} catch {
  // Ignore unreadable stored settings.
}

export function saveSettings(): void {
  localStorage.setItem(KEY, JSON.stringify(settings));
}
