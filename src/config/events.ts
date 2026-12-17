import type { Vec3 } from '../audio/AudioManager.ts';

/** Every event on the bus. */
export const GameEvents = {
  shipFires: 'shipFires',
  shipDestroyed: 'shipDestroyed',
  opponentHit: 'opponentHit',
  enemyFires: 'enemyFires',
  groundTurretFires: 'groundTurretFires',
  wallTurretFires: 'wallTurretFires',
  explosion: 'explosion',
  obstacleDestroyed: 'obstacleDestroyed',
  barrierNearMiss: 'barrierNearMiss',
  obstaclePass: 'obstaclePass',
  enemyHit: 'enemyHit',
} as const;

export type GameEventName = keyof typeof GameEvents;

/** Payload of an event that happens somewhere in the world, so its sound can be placed in 3D. */
export interface SpatialPayload {
  position: Vec3;
  velocity?: Vec3;
  /** Extra volume factor for this one sound. */
  gain?: number;
  /** Wait this long (ms) before requesting the sound, for events that are known to happen shortly. */
  delayMs?: number;
}

/** Event -> sound type (a key of SOUND_TYPES). The event's payload is a SpatialPayload. An event with no entry makes no sound. */
export const AUDIO: Partial<Record<GameEventName, string>> = {
  enemyFires: 'enemyFire',
  groundTurretFires: 'groundTurretFire',
  wallTurretFires: 'wallTurretFire',
  explosion: 'explosion',
  shipFires: 'playerFire',
  enemyHit: 'enemyHit',
  obstacleDestroyed: 'obstacleExplosion',
  barrierNearMiss: 'boltWhizz',
  obstaclePass: 'obstacleWhump',
};
