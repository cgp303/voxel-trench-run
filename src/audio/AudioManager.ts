// Adapted from voxel-asteroids/src/audio/AudioManager.ts: the Preloader hook is dropped, and spatial voices, a per-type
// instance pool and a master limiter are added.
import { Howl, Howler } from 'howler';
import { AUDIO_PATHS, LIMITER, POSITION_SMOOTH_S, SOUND_TYPES, VOICE_FADE_IN_MS } from '../config/audio.ts';
import type { TrackLoad } from '../ui/Preloader.ts';

/** The parts of Howler's per-instance record used for sample-accurate ramps (Howler has no public API for them). */
interface HowlInstance {
  _node?: GainNode;
  _panner?: PannerNode;
  _volume: number;
  _pos?: number[];
  _playStart?: number;
}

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

interface LoopState {
  target: number;
  inst: number | null;
}

export class AudioManager {
  private readonly sounds = new Map<string, Howl>();
  private readonly baseVolume = new Map<string, number>();
  private readonly loops = new Map<string, LoopState>();
  private limiterInstalled = false;

  private instance(sound: Howl, inst: number): HowlInstance | null {
    return (sound as unknown as { _soundById(id: number): HowlInstance | null })._soundById(inst);
  }

  /** Ramps an instance's gain linearly from its current value to `volume` over `ms`; falls back to a jump without Web Audio. */
  private ramp(sound: Howl, inst: number, volume: number, ms: number, from?: number): void {
    const ctx = Howler.ctx;
    const rec = this.instance(sound, inst);
    const gain = rec?._node?.gain;
    if (!ctx || !rec || !gain) {
      sound.volume(volume, inst);
      return;
    }
    const now = ctx.currentTime;
    const start = from ?? gain.value;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(start, now);
    gain.linearRampToValueAtTime(volume, now + ms / 1000);
    rec._volume = volume;
  }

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

  /**
   * Crossfade helper: moves a loop to `level` (0..1) of its manifest volume with one Web Audio ramp of `fadeS` seconds.
   * Call it every frame; it does nothing until the target changes. A loop at 0 is stopped once its ramp has finished.
   */
  public setLoopTarget(id: string, level: number, fadeS: number): void {
    const sound = this.sounds.get(id);
    if (!sound || !this.ready(id)) return;
    let state = this.loops.get(id);
    if (!state) {
      state = { target: -1, inst: null };
      this.loops.set(id, state);
    }
    if (state.target === level) return;
    state.target = level;
    const volume = level * (this.baseVolume.get(id) ?? 1);
    const ms = fadeS * 1000;

    if (level <= 0) {
      const inst = state.inst;
      if (inst === null || !sound.playing(inst)) return;
      this.ramp(sound, inst, 0, ms);
      window.setTimeout(() => {
        if (state.target === 0 && state.inst === inst) {
          sound.stop(inst);
          state.inst = null;
        }
      }, ms + 20);
      return;
    }
    if (state.inst === null || !sound.playing(state.inst)) {
      const inst = sound.play();
      state.inst = inst;
      this.ramp(sound, inst, volume, ms, 0);
      return;
    }
    this.ramp(sound, state.inst, volume, ms);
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

  /** Moves the listener (the player's ears), smoothed so a camera turn or shake does not step the panning. `up` must be perpendicular to `forward`. */
  public setListener(pos: Vec3, forward: Vec3, up: Vec3): void {
    const ctx = Howler.ctx;
    const l = ctx?.listener;
    if (!ctx || !l || !l.positionX) {
      Howler.pos(pos.x, pos.y, pos.z);
      Howler.orientation(forward.x, forward.y, forward.z, up.x, up.y, up.z);
      return;
    }
    const t = ctx.currentTime;
    const k = POSITION_SMOOTH_S;
    l.positionX.setTargetAtTime(pos.x, t, k);
    l.positionY.setTargetAtTime(pos.y, t, k);
    l.positionZ.setTargetAtTime(pos.z, t, k);
    l.forwardX.setTargetAtTime(forward.x, t, k);
    l.forwardY.setTargetAtTime(forward.y, t, k);
    l.forwardZ.setTargetAtTime(forward.z, t, k);
    l.upX.setTargetAtTime(up.x, t, k);
    l.upY.setTargetAtTime(up.y, t, k);
    l.upZ.setTargetAtTime(up.z, t, k);
  }

  /** Starts a new instance of `id` at `pos`; returns its instance id, or null if it cannot play. `onEnd` runs when it finishes or is stopped. */
  public playAt(id: string, pos: Vec3, attrs: SpatialAttrs, volume: number, rate: number, onEnd: () => void, flat = false): number | null {
    const sound = this.sounds.get(id);
    if (!sound) return null;
    const inst = sound.play();
    if (!inst) return null;
    if (!flat) {
      sound.pannerAttr({ ...attrs, panningModel: 'equalpower', distanceModel: 'inverse' }, inst);
      sound.pos(pos.x, pos.y, pos.z, inst);
    }
    if (rate !== 1) sound.rate(rate, inst);
    // Every voice ramps up from silence so a start on a non-zero sample does not click.
    this.ramp(sound, inst, volume, VOICE_FADE_IN_MS, 0);
    // A loop emits 'end' on every repeat, so only 'stop' means it is over.
    if (!sound.loop()) sound.once('end', onEnd, inst);
    sound.once('stop', onEnd, inst);
    return inst;
  }

  /** Glides a playing instance to a new position; the panner follows with a short time constant instead of jumping. */
  public moveAt(id: string, inst: number, pos: Vec3): void {
    const sound = this.sounds.get(id);
    const ctx = Howler.ctx;
    const rec = sound && this.instance(sound, inst);
    const panner = rec?._panner;
    if (!sound || !ctx || !rec || !panner?.positionX) {
      sound?.pos(pos.x, pos.y, pos.z, inst);
      return;
    }
    const t = ctx.currentTime;
    panner.positionX.setTargetAtTime(pos.x, t, POSITION_SMOOTH_S);
    panner.positionY.setTargetAtTime(pos.y, t, POSITION_SMOOTH_S);
    panner.positionZ.setTargetAtTime(pos.z, t, POSITION_SMOOTH_S);
    rec._pos = [pos.x, pos.y, pos.z];
  }

  /** Changes a playing instance's pitch. Howler reschedules the instance's end on every call, so only call it when the rate has really changed. */
  public rateAt(id: string, inst: number, rate: number): void {
    this.sounds.get(id)?.rate(rate, inst);
  }

  /** Fades one instance out with a Web Audio ramp, then stops it once the ramp is over. */
  public stopInstance(id: string, inst: number, fadeMs: number): void {
    const sound = this.sounds.get(id);
    if (!sound) return;
    const rec = this.instance(sound, inst);
    if (!rec || !sound.playing(inst)) return;
    // Howler recycles instance ids, so only stop the one that was playing when the fade began.
    const playStart = rec._playStart;
    this.ramp(sound, inst, 0, fadeMs);
    window.setTimeout(() => {
      const now = this.instance(sound, inst);
      if (now && now._playStart === playStart) sound.stop(inst);
    }, fadeMs + 20);
  }
}
