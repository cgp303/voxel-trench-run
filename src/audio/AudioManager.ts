// Adapted from voxel-asteroids/src/audio/AudioManager.ts: the Preloader hook is dropped, and spatial voices, a per-type
// instance pool and a master limiter are added.
import { Howl, Howler } from 'howler';
import { AUDIO_PATHS, LIMITER, SOUND_TYPES } from '../config/audio.ts';
import type { TrackLoad } from '../ui/Preloader.ts';

/** Position in the world, in metres. */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface SpatialAttrs {
  refDistance: number;
  maxDistance: number;
  rolloffFactor: number;
}

const FLAT_FADE_IN_MS = 8;

export class AudioManager {
  private readonly sounds = new Map<string, Howl>();
  private readonly baseVolume = new Map<string, number>();
  private limiterInstalled = false;

  /**
   * Creates every sound and waits for those marked `preload`. Sounds not marked `preload` are created unloaded; call
   * loadBackground() to fetch them. A sound that fails to load is logged and counted as done, so this never stalls.
   */
  public async preload(track: TrackLoad = (load) => load): Promise<void> {
    const loads: Promise<void>[] = [];
    for (const [id, asset] of Object.entries(AUDIO_PATHS)) {
      this.baseVolume.set(id, asset.volume);
      let settle: () => void = () => { };
      const loaded = new Promise<void>((resolve) => (settle = resolve));
      const sound = new Howl({
        src: [asset.src],
        volume: asset.volume,
        loop: asset.loop,
        preload: asset.preload,
        pool: this.poolSize(id),
        panningModel: 'equalpower',
        onload: () => settle(),
        onloaderror: (_soundId, err) => {
          console.error(`[AudioManager] could not load "${id}" (${asset.src}):`, err);
          settle();
        },
      });
      this.sounds.set(id, sound);
      if (asset.preload) loads.push(track(loaded));
    }
    this.installLimiter();
    await Promise.all(loads);
  }

  private poolSize(id: string): number {
    for (const type of Object.values(SOUND_TYPES)) if (type.variants.includes(id)) return type.poolSize;
    return 5;
  }

  /** Puts a compressor between Howler's master gain and the speakers so a pile-up of sounds cannot clip. */
  private installLimiter(): void {
    const ctx = Howler.ctx;
    const master = Howler.masterGain;
    if (this.limiterInstalled || !ctx || !master) return;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = LIMITER.threshold;
    limiter.knee.value = LIMITER.knee;
    limiter.ratio.value = LIMITER.ratio;
    limiter.attack.value = LIMITER.attack;
    limiter.release.value = LIMITER.release;
    master.disconnect();
    master.connect(limiter);
    limiter.connect(ctx.destination);
    this.limiterInstalled = true;
  }

  /** Starts loading every sound not marked `preload`. One played before it has loaded starts once it has. */
  public loadBackground(): void {
    for (const [id, asset] of Object.entries(AUDIO_PATHS)) {
      if (asset.preload) continue;
      const sound = this.sounds.get(id);
      if (sound && sound.state() === 'unloaded') sound.load();
    }
  }

  /** False until the browser has allowed audio (after the first key press or click). */
  public get running(): boolean {
    return Howler.ctx?.state === 'running';
  }

  public play(id: string): void {
    const sound = this.sounds.get(id);
    if (!sound) return;
    // Cancel any fade-out still pending from an earlier run, and restore full volume.
    sound.off('fade');
    // play() always starts a new instance; stop a loop first so a restart never overlaps one still fading.
    if (sound.loop()) sound.stop();
    sound.volume(this.baseVolume.get(id) ?? 1);
    sound.play();
  }

  /** Starts a loop if it is not already playing. A fade in progress is cancelled and the volume restored, without a restart. */
  public playLoop(id: string): void {
    const sound = this.sounds.get(id);
    if (!sound) return;
    sound.off('fade');
    sound.volume(this.baseVolume.get(id) ?? 1);
    if (!sound.playing()) sound.play();
  }

  /** Plays a loop at `level` (0..1) of its manifest volume, starting it if needed; at 0 it is stopped. For crossfades. */
  public setLoopLevel(id: string, level: number): void {
    const sound = this.sounds.get(id);
    if (!sound || !this.ready(id)) return;
    if (level <= 0.001) {
      if (sound.playing()) sound.stop();
      return;
    }
    sound.volume(level * (this.baseVolume.get(id) ?? 1));
    if (!sound.playing()) sound.play();
  }

  /** Whether a sound is fully loaded and so can start at once. */
  public ready(id: string): boolean {
    return this.sounds.get(id)?.state() === 'loaded';
  }

  /** Starts the sound silent (if it is not already playing) and ramps it up to its manifest volume. */
  public fadeIn(id: string, durationMs: number): void {
    const sound = this.sounds.get(id);
    if (!sound) return;
    sound.off('fade');
    const target = this.baseVolume.get(id) ?? 1;
    if (!sound.playing()) {
      sound.volume(0);
      sound.play();
    }
    sound.fade(sound.volume() as number, target, durationMs);
  }

  /** Ramps the sound to silence, then stops it and restores its volume for the next play. */
  public fade(id: string, durationMs = 1000): void {
    const sound = this.sounds.get(id);
    if (!sound || !sound.playing()) return;
    const from = sound.volume();
    const restore = this.baseVolume.get(id) ?? from;
    sound.once('fade', () => {
      sound.stop();
      sound.volume(restore);
    });
    sound.fade(from, 0, durationMs);
  }

  /** Stops the sound immediately. */
  public stop(id: string): void {
    const sound = this.sounds.get(id);
    if (!sound) return;
    sound.off('fade');
    sound.stop();
    sound.volume(this.baseVolume.get(id) ?? 1);
  }

  /** Moves Howler's listener (the player's ears). `up` must be perpendicular to `forward`. */
  public setListener(pos: Vec3, forward: Vec3, up: Vec3): void {
    Howler.pos(pos.x, pos.y, pos.z);
    Howler.orientation(forward.x, forward.y, forward.z, up.x, up.y, up.z);
  }

  /** Starts a new instance of `id` at `pos`; returns its instance id, or null if it cannot play. `onEnd` runs when it finishes or is stopped. */
  public playAt(id: string, pos: Vec3, attrs: SpatialAttrs, volume: number, rate: number, onEnd: () => void, flat = false): number | null {
    const sound = this.sounds.get(id);
    if (!sound) return null;
    const inst = sound.play();
    if (!inst) return null;
    if (flat) {
      // No panner, and a short ramp up from silence so a start on a non-zero sample does not click.
      sound.volume(0, inst);
      sound.fade(0, volume, FLAT_FADE_IN_MS, inst);
      if (rate !== 1) sound.rate(rate, inst);
    } else {
      sound.pannerAttr({ ...attrs, panningModel: 'equalpower', distanceModel: 'inverse' }, inst);
      sound.pos(pos.x, pos.y, pos.z, inst);
      sound.volume(volume, inst);
      sound.rate(rate, inst);
    }
    // A loop emits 'end' on every repeat, so only 'stop' means it is over.
    if (!sound.loop()) sound.once('end', onEnd, inst);
    sound.once('stop', onEnd, inst);
    return inst;
  }

  /** Updates a playing instance's position, volume and rate. */
  public updateAt(id: string, inst: number, pos: Vec3, volume: number, rate: number): void {
    const sound = this.sounds.get(id);
    if (!sound) return;
    sound.pos(pos.x, pos.y, pos.z, inst);
    sound.volume(volume, inst);
    sound.rate(rate, inst);
  }

  /** Fades one instance out and stops it. */
  public stopInstance(id: string, inst: number, fadeMs: number): void {
    const sound = this.sounds.get(id);
    if (!sound) return;
    sound.fade(sound.volume(inst) as number, 0, fadeMs, inst);
    sound.once('fade', () => sound.stop(inst), inst);
  }
}
