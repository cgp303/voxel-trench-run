import { AudioDirector } from './AudioDirector.ts';
import { AudioManager } from './AudioManager.ts';

/** The game's one audio manager and director. */
export const audio = new AudioManager();
export const director = new AudioDirector(audio);

/** The kinds of ambience, one looping file each; only one is audible except while crossfading between them. */
export type AtmosZone = 'trench' | 'open' | 'tunnel';
const ATMOS_SOUND: Record<AtmosZone, string> = { trench: 'atmosTrench', open: 'atmosOpen', tunnel: 'atmosTunnel' };
const ATMOS_FADE_S = 0.6;
let atmosZone: AtmosZone | null = null;

/** The zone the ship is in, or null for silence (outside a game). */
export function setAtmosZone(zone: AtmosZone | null): void {
  atmosZone = zone;
}

/** Call every frame: each zone ramps to 1 (the current zone) or 0 over ATMOS_FADE_S; the manager only acts when a target changes. */
export function updateAtmos(): void {
  if (!audio.running) return;
  for (const zone of Object.keys(ATMOS_SOUND) as AtmosZone[]) {
    audio.setLoopTarget(ATMOS_SOUND[zone], zone === atmosZone ? 1 : 0, ATMOS_FADE_S);
  }
}

/**
 * Background music: it fades in when a game ends, plays through the menu screens, and fades out slowly over the next
 * game's intro cinematic. Not spatial; it bypasses the director.
 */
let wanted = false;
let started = false;
let fadeInMs = 3000;

export function setMusic(on: boolean, fadeMs = 3000): void {
  if (on === wanted) return;
  wanted = on;
  fadeInMs = fadeMs;
  applyMusic(fadeMs);
}

function applyMusic(fadeMs: number): void {
  if (wanted) return updateMusic();
  started = false;
  audio.fade('music', fadeMs);
}

/** Call every frame: starts wanted music as soon as the browser allows audio and the file has loaded. */
export function updateMusic(): void {
  if (started || !wanted || !audio.running || !audio.ready('music')) return;
  started = true;
  audio.fadeIn('music', fadeInMs);
}
