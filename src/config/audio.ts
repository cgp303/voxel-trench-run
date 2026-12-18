export interface IAudioManifestEntry {
  /** Served from public/assets/audio/ */
  src: string;
  volume: number;
  loop: boolean;
  preload: boolean;
}

/**
 * Sound id -> file. Add entries as sounds are made, e.g.
 * shipFires: { src: 'assets/audio/ship-fires.ogg', volume: 1, loop: false, preload: true },
 */
export const AUDIO_PATHS: Record<string, IAudioManifestEntry> = {
  music: { src: 'assets/audio/synth-wave-1.ogg', volume: 0.2, loop: true, preload: true },
  atmosTrench: { src: 'assets/audio/main-trench-atmos.ogg', volume: 0.15, loop: true, preload: true },
  atmosOpen: { src: 'assets/audio/open-space-atmos.ogg', volume: 0.15, loop: true, preload: true },
  atmosTunnel: { src: 'assets/audio/tunnel-atmos.ogg', volume: 0.3, loop: true, preload: true },
  enemyLaser1: { src: 'assets/audio/enemy-lazer-1.ogg', volume: 1, loop: false, preload: true },
  enemyLaser2: { src: 'assets/audio/enemy-lazer-2.ogg', volume: 1, loop: false, preload: true },
  enemyLaser3: { src: 'assets/audio/enemy-lazer-3.ogg', volume: 1, loop: false, preload: true },
  boltWhizz1: { src: 'assets/audio/bolt-whizz-1.ogg', volume: 0.5, loop: false, preload: true },
  boltWhizz2: { src: 'assets/audio/bolt-whizz-2.ogg', volume: 0.5, loop: false, preload: true },
  turretLaser1: { src: 'assets/audio/ground-turret-lazer-1.ogg', volume: 1, loop: false, preload: true },
  turretLaser2: { src: 'assets/audio/ground-turret-lazer-2.ogg', volume: 1, loop: false, preload: true },
  turretLaser3: { src: 'assets/audio/ground-turret-lazer-3.ogg', volume: 1, loop: false, preload: true },
  playerLaser: { src: 'assets/audio/player-lazer.ogg', volume: 1, loop: false, preload: true },
  enemyHit: { src: 'assets/audio/enemy-hit.ogg', volume: 1, loop: false, preload: true },
  enemyEngine: { src: 'assets/audio/enemy-engine.ogg', volume: 1, loop: true, preload: true },
  explosion1: { src: 'assets/audio/explosion-1.ogg', volume: 1, loop: false, preload: true },
  obstacleExplosion: { src: 'assets/audio/explosion-2-obsticles.ogg', volume: 1, loop: false, preload: true },
  obstacleWhump: { src: 'assets/audio/obsticle-whump.ogg', volume: 1, loop: false, preload: true },
  wallLaser1: { src: 'assets/audio/wall-turret-lazer-1.ogg', volume: 1, loop: false, preload: true },
  wallLaser2: { src: 'assets/audio/wall-turret-lazer-2.ogg', volume: 1, loop: false, preload: true },
  wallLaser3: { src: 'assets/audio/wall-turret-lazer-3.ogg', volume: 1, loop: false, preload: true },
};

/** A voice category: at most `maxVoices` of its sounds play at once. A category with `global: false` sits outside GLOBAL_MAX_VOICES. */
export interface ICategory {
  maxVoices: number;
  global: boolean;
}

export const CATEGORIES: Record<string, ICategory> = {
  engine: { maxVoices: 3, global: true },
  fire: { maxVoices: 6, global: true },
  impact: { maxVoices: 4, global: true },
  whizz: { maxVoices: 2, global: false },
  ownFire: { maxVoices: 4, global: false },
  hit: { maxVoices: 3, global: true },
  whump: { maxVoices: 3, global: false },
};

/** Voices playing at once across every category that counts towards the global cap. */
export const GLOBAL_MAX_VOICES = 10;

/** One kind of sound the director can be asked for. */
export interface ISoundType {
  /** Ids from AUDIO_PATHS; one is picked per play (never the same twice in a row when there are several). */
  variants: string[];
  category: string;
  /** Higher wins when voices are scarce. Scores are priority x proximity x loudness. */
  priority: number;
  /** Volume before distance attenuation, crowding and variation. */
  volume: number;
  /** Distance (m) at which the sound is at full volume; it falls off as 1 / (1 + rolloff * (d - ref) / ref) beyond. */
  refDistance: number;
  /** Requests further away than this (m) are dropped. */
  maxDistance: number;
  rolloff: number;
  doppler: boolean;
  /** The player's own sound: it stays at the listener (centred, no distance falloff) instead of at the requested position. */
  attached?: boolean;
  /** Played without a panner and never updated after it starts; for sounds that belong to the listener (no pan to flip, no per-frame changes). */
  flat?: boolean;
  /** Crowding: each sound of this type started in the last CROWD_WINDOW_S makes a new one quieter, by 1 / sqrt(1 + n * crowd). */
  crowd: number;
  /** Random pitch (rate) and volume variation, as +/- fractions. */
  pitchVar: number;
  volVar: number;
  /** Budget: starts per second (a token bucket allowing a burst of one second's worth). */
  maxPerSecond: number;
  /** Howler inactive-instance pool size for this type's sounds, so rapid fire recycles instances. */
  poolSize: number;
}

export const SOUND_TYPES: Record<string, ISoundType> = {
  enemyFire: {
    variants: ['enemyLaser1', 'enemyLaser2', 'enemyLaser3'],
    category: 'fire',
    priority: 5,
    volume: 0.5,
    refDistance: 15,
    maxDistance: 400,
    rolloff: 1.2,
    doppler: true,
    crowd: 0.35,
    pitchVar: 0.02,
    volVar: 0.08,
    maxPerSecond: 14,
    poolSize: 12,
  },
  groundTurretFire: {
    variants: ['turretLaser1', 'turretLaser2', 'turretLaser3'],
    category: 'fire',
    priority: 6,
    volume: 0.4,
    refDistance: 15,
    maxDistance: 400,
    rolloff: 1.2,
    doppler: true,
    crowd: 0.35,
    pitchVar: 0.02,
    volVar: 0.08,
    maxPerSecond: 10,
    poolSize: 16,
  },
  wallTurretFire: {
    variants: ['wallLaser1', 'wallLaser2', 'wallLaser3'],
    category: 'fire',
    priority: 6,
    volume: 0.6,
    refDistance: 15,
    maxDistance: 400,
    rolloff: 1.2,
    doppler: true,
    crowd: 0.35,
    pitchVar: 0.02,
    volVar: 0.08,
    maxPerSecond: 10,
    poolSize: 16,
  },
  playerFire: {
    variants: ['playerLaser'],
    category: 'ownFire',
    priority: 10,
    volume: 0.1,
    refDistance: 15,
    maxDistance: 400,
    rolloff: 1,
    doppler: false,
    attached: true,
    flat: true,
    crowd: 0.2,
    pitchVar: 0.02,
    volVar: 0.05,
    maxPerSecond: 12,
    poolSize: 8,
  },
  enemyHit: {
    variants: ['enemyHit'],
    category: 'hit',
    priority: 7,
    volume: 0.2,
    refDistance: 25,
    maxDistance: 400,
    rolloff: 1.2,
    doppler: false,
    crowd: 0.35,
    pitchVar: 0.03,
    volVar: 0.1,
    maxPerSecond: 12,
    poolSize: 8,
  },
  enemyEngine: {
    variants: ['enemyEngine'],
    category: 'engine',
    priority: 3,
    volume: 0.3,
    refDistance: 20,
    maxDistance: 300,
    rolloff: 1.2,
    doppler: true,
    crowd: 0.3,
    pitchVar: 0.03,
    volVar: 0.1,
    maxPerSecond: 4,
    poolSize: 4,
  },
  explosion: {
    variants: ['explosion1'],
    category: 'impact',
    priority: 8,
    volume: 0.6,
    refDistance: 30,
    maxDistance: 600,
    rolloff: 1,
    doppler: true,
    crowd: 0.3,
    pitchVar: 0.03,
    volVar: 0.08,
    maxPerSecond: 6,
    poolSize: 6,
  },
  obstacleExplosion: {
    variants: ['obstacleExplosion'],
    category: 'impact',
    priority: 4,
    volume: 0.4,
    refDistance: 25,
    maxDistance: 400,
    rolloff: 1.2,
    doppler: false,
    crowd: 0.4,
    pitchVar: 0.03,
    volVar: 0.1,
    maxPerSecond: 6,
    poolSize: 6,
  },
  obstacleWhump: {
    variants: ['obstacleWhump'],
    category: 'whump',
    priority: 6,
    volume: 0.3,
    refDistance: 15,
    maxDistance: 400,
    rolloff: 1,
    doppler: false,
    attached: true,
    crowd: 0.3,
    pitchVar: 0,
    volVar: 0.05,
    maxPerSecond: 6,
    poolSize: 4,
  },
  boltWhizz: {
    variants: ['boltWhizz1', 'boltWhizz2'],
    category: 'whizz',
    priority: 9,
    volume: 0.2,
    refDistance: 6,
    maxDistance: 60,
    rolloff: 1,
    doppler: true,
    crowd: 0.5,
    pitchVar: 0.05,
    volVar: 0.1,
    maxPerSecond: 6,
    poolSize: 4,
  },
};

/** Speed of sound used for Doppler (m/s). Lower than real life so the ship's 70 m/s makes an audible shift. */
export const SPEED_OF_SOUND = 150;
export const DOPPLER_MIN = 0.7;
export const DOPPLER_MAX = 1.4;
/** How quickly the Doppler rate follows its target (per second). */
export const DOPPLER_SMOOTHING = 20;
/** Window for the crowding count (seconds). */
export const CROWD_WINDOW_S = 0.1;
/** A new request must beat the weakest live voice by this factor to steal its place. */
export const STEAL_MARGIN = 1.25;
/** Fade-out when a voice is stolen (ms), so there is no click. */
export const STEAL_FADE_MS = 70;

/** A bolt is a near miss if it passes closer than this to the ship (m); one that hits is not. */
export const NEAR_MISS_MAX = 9;
/** Bolts passing closer than this (m) are hits (the game's own hit radius is 2.2), so they get no whizz. */
export const NEAR_MISS_MIN = 2.5;
/** The whizz starts this long (s) before the bolt's closest approach. */
export const WHIZZ_LEAD_S = 0.12;
/** Minimum gap (s) between whizzes, so a volley of misses is one rush rather than a buzz. */
export const WHIZZ_MIN_GAP_S = 0.08;

/** Master limiter (a DynamicsCompressorNode before the speakers). */
export const LIMITER = { threshold: -12, knee: 6, ratio: 5, attack: 0.01, release: 0.15 };

/** Web Audio smoothing: time constant (s) for moving a voice's position and the listener, and the fade-in of every new voice (ms). */
export const POSITION_SMOOTH_S = 0.02;
export const VOICE_FADE_IN_MS = 10;
/** Positions are only re-sent to a voice after moving this far (m). */
export const POSITION_EPSILON = 0.1;
