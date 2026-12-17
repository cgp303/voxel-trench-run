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
  /** Distant ships and turrets fade to dark silhouettes. */
  silhouettes: true,
  /** Glow effects layer (lasers, sparks). */
  bloom: true,
  bloomStrength: 1.2,
  bloomRadius: 0.5,
  /** Gun turrets on the vertical walls, in facing pairs. */
  wallTurrets: true,
  /** Distance along the path between pairs (metres). */
  wallTurretInterval: 40,
  /** Most parallel rows of wall turrets; rows above the first need a wall taller than 50 m. */
  wallTurretRows: 2,
  /** Per 800 m block: chance of a stretch cleared of obstacles and filled with wall turrets, and of one cleared of both. */
  zoneTurretChance: 0.5,
  zoneQuietChance: 0.15,
  /** Average length of those stretches (metres). */
  zoneLength: 300,
  /** Gun turrets along the ground in valley stretches. */
  turrets: true,
  /** Distance from the ship (metres) at which a turret wakes up and opens fire. */
  turretRange: 260,
  /** Average distance along the path between turret slots (metres). */
  turretSpacing: 30,
  /** Chance that a slot gets a turret. */
  turretChance: 0.7,
  /** Hit points of a turret; a player bolt does 5, so the default dies to one hit. */
  turretHp: 5,
  /** Damage of one turret bolt to the player (the ship has 100). */
  turretBoltDamage: 1,
  /** Debug: the ship takes no damage. */
  immortal: false,
  /** Debug: background music during the game. */
  music: true,
  /** Volleys per second while firing (both guns fire together). */
  turretFireRate: 6,
  /** Aim accuracy of a turret's burst, 0 (wild) to 1 (dead on the ship). */
  turretAccuracy: 0.88,
  /** How well a turret follows the ship while firing a burst: 0 holds the aim point fixed, 1 tracks it closely. */
  turretTracking: 0,
};

try {
  Object.assign(settings, JSON.parse(localStorage.getItem(KEY) ?? '{}'));
} catch {
  // Ignore unreadable stored settings.
}

export function saveSettings(): void {
  localStorage.setItem(KEY, JSON.stringify(settings));
}
