import { AudioDirector } from './AudioDirector.ts';
import { AudioManager } from './AudioManager.ts';
import { settings } from '../config/settings.ts';

/** The game's one audio manager and director. */
export const audio = new AudioManager();
export const director = new AudioDirector(audio);

/** The kinds of ambience, one looping file each; only one is audible except while crossfading between them. */
export type AtmosZone = 'trench' | 'open' | 'tunnel';
const ATMOS_SOUND: Record<AtmosZone, string> = { trench: 'atmosTrench', open: 'atmosOpen', tunnel: 'atmosTunnel' };
const ATMOS_FADE_S = 0.6;
const atmosLevel: Record<AtmosZone, number> = { trench: 0, open: 0, tunnel: 0 };
let atmosZone: AtmosZone | null = null;

/** The zone the ship is in, or null for silence (outside a game). */
export function setAtmosZone(zone: AtmosZone | null): void {
  atmosZone = zone;
}

/** Call every frame: moves each zone's level towards 1 (the current zone) or 0, so a change crossfades in ATMOS_FADE_S. */
export function updateAtmos(dt: number): void {
  if (!audio.running) return;
  const step = dt / ATMOS_FADE_S;
  for (const zone of Object.keys(atmosLevel) as AtmosZone[]) {
    const target = zone === atmosZone ? 1 : 0;
    const level = atmosLevel[zone];
    atmosLevel[zone] = level < target ? Math.min(target, level + step) : Math.max(target, level - step);
    audio.setLoopLevel(ATMOS_SOUND[zone], atmosLevel[zone]);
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

export function syncMusic(): void {
  fadeInMs = 1500;
  applyMusic(1500);
}

function applyMusic(fadeMs: number): void {
  if (wanted && settings.music) return updateMusic();
  started = false;
  audio.fade('music', fadeMs);
}

/** Call every frame: starts wanted music as soon as the browser allows audio and the file has loaded. */
export function updateMusic(): void {
  if (started || !wanted || !settings.music || !audio.running || !audio.ready('music')) return;
  started = true;
  audio.fadeIn('music', fadeInMs);
}
