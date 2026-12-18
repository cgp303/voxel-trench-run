import {
  CATEGORIES,
  CROWD_WINDOW_S,
  DOPPLER_MAX,
  DOPPLER_MIN,
  DOPPLER_SMOOTHING,
  POSITION_EPSILON,
  GLOBAL_MAX_VOICES,
  NEAR_MISS_MAX,
  NEAR_MISS_MIN,
  SOUND_TYPES,
  SPEED_OF_SOUND,
  STEAL_FADE_MS,
  STEAL_MARGIN,
  WHIZZ_LEAD_S,
  WHIZZ_MIN_GAP_S,
} from '../config/audio.ts';
import type { AudioManager, Vec3 } from './AudioManager.ts';

/** Largest speed (m/s) believed for the listener; a bigger jump is a teleport, not motion. */
const MAX_LISTENER_SPEED = 300;

interface Request {
  type: string;
  pos: Vec3;
  vel: Vec3;
  /** Extra volume factor, e.g. a near miss that passes closer is louder. */
  gain: number;
  score: number;
  /** A looping sound's emitter, whose live position and velocity the voice follows. */
  follow?: Emitter;
}

/** Something that makes a continuous sound, e.g. an enemy ship's engine. */
export interface Emitter {
  pos: Vec3;
  vel: Vec3;
}

interface Voice {
  type: string;
  category: string;
  sound: string;
  inst: number;
  pos: Vec3;
  vel: Vec3;
  gain: number;
  baseRate: number;
  rate: number;
  /** Volume before distance attenuation (the instance's own volume; Howler's panner applies the distance). */
  volume: number;
  score: number;
  ended: boolean;
  flat: boolean;
  /** The position and rate last handed to the audio manager. */
  sent: Vec3;
  sentRate: number;
  follow?: Emitter;
}

interface Stats {
  played: number;
  dropped: number;
  stolen: number;
}

/** A bolt as the near-miss detector sees it. */
export interface WatchedBolt {
  pos: Vec3;
  dir: Vec3;
  speed: number;
}

const vec = (): Vec3 => ({ x: 0, y: 0, z: 0 });

/**
 * Decides which requested sounds actually play. Game code only calls `request()`; every frame `update()` ranks the
 * requests (priority x proximity), applies the budgets, voice caps and crowding gain, starts the winners as 3D voices
 * and keeps all live voices' positions and Doppler pitch up to date.
 */
export class AudioDirector {
  private readonly audio: AudioManager;
  private readonly pending: Request[] = [];
  private readonly voices: Voice[] = [];
  private readonly stats = new Map<string, Stats>();
  private readonly tokens = new Map<string, number>();
  private readonly recent = new Map<string, number[]>();
  private readonly lastVariant = new Map<string, number>();
  private readonly whizzed = new WeakSet<object>();
  private readonly loops = new Map<Emitter, Voice>();
  private clock = 0;
  private lastWhizz = -Infinity;

  private readonly listenerPos = vec();
  private readonly listenerVel = vec();
  private haveListener = false;

  constructor(audio: AudioManager) {
    this.audio = audio;
  }

  /** Doppler and random pitch variation; off until the sounds are tuned. Toggled from the debug panel. */
  public pitchShift = false;

  /** Where the player's ears are (the camera); also derives the listener's velocity for Doppler. */
  public setListener(pos: Vec3, forward: Vec3, up: Vec3, dt: number): void {
    if (this.haveListener && dt > 0) {
      const vx = (pos.x - this.listenerPos.x) / dt;
      const vy = (pos.y - this.listenerPos.y) / dt;
      const vz = (pos.z - this.listenerPos.z) / dt;
      const speed = Math.hypot(vx, vy, vz);
      const k = speed > MAX_LISTENER_SPEED ? 0 : 1;
      this.listenerVel.x = vx * k;
      this.listenerVel.y = vy * k;
      this.listenerVel.z = vz * k;
    }
    this.listenerPos.x = pos.x;
    this.listenerPos.y = pos.y;
    this.listenerPos.z = pos.z;
    this.haveListener = true;
    this.audio.setListener(pos, forward, up);
  }

  /** Asks for a sound of `type` at `pos`, moving at `vel`. Whether it plays is decided in the next update(). */
  public request(type: string, pos: Vec3, vel: Vec3 = vec(), gain = 1): void {
    const def = SOUND_TYPES[type];
    if (!def || !this.haveListener || !this.audio.running) return;
    const d = this.distanceTo(pos);
    if (d > def.maxDistance) {
      this.stat(type).dropped++;
      return;
    }
    this.pending.push({ type, pos: { ...pos }, vel: { ...vel }, gain, score: this.score(type, d, gain) });
  }

  /** Looks at the bolts heading for the listener and requests a whizz for each one that is about to pass close by. */
  public watchBolts(bolts: Iterable<WatchedBolt>, dt: number): void {
    if (!this.haveListener) return;
    const lv = this.listenerVel;
    for (const b of bolts) {
      if (this.whizzed.has(b)) continue;
      const rx = b.pos.x - this.listenerPos.x;
      const ry = b.pos.y - this.listenerPos.y;
      const rz = b.pos.z - this.listenerPos.z;
      const vx = b.dir.x * b.speed - lv.x;
      const vy = b.dir.y * b.speed - lv.y;
      const vz = b.dir.z * b.speed - lv.z;
      const vv = vx * vx + vy * vy + vz * vz;
      if (vv < 1) continue;
      // Time to closest approach, and the miss distance there.
      const t = -(rx * vx + ry * vy + rz * vz) / vv;
      if (t > WHIZZ_LEAD_S) continue;
      // Every bolt is judged once, when it comes within the lead time; ones already past are ignored.
      this.whizzed.add(b);
      if (t < -2 * dt) continue;
      const mx = rx + vx * t;
      const my = ry + vy * t;
      const mz = rz + vz * t;
      const miss = Math.hypot(mx, my, mz);
      if (miss > NEAR_MISS_MAX || miss < NEAR_MISS_MIN) continue;
      if (this.clock - this.lastWhizz < WHIZZ_MIN_GAP_S) continue;
      this.lastWhizz = this.clock;
      const closeness = 1 - (miss - NEAR_MISS_MIN) / (NEAR_MISS_MAX - NEAR_MISS_MIN);
      this.request('boltWhizz', b.pos, { x: b.dir.x * b.speed, y: b.dir.y * b.speed, z: b.dir.z * b.speed }, 0.5 + 0.5 * closeness);
    }
  }

  /**
   * Keeps one looping voice of `type` on each of the emitters that deserve one: the best-scoring ones, within the
   * category cap. Call every frame with all current emitters of the type; loops on emitters that left are faded out.
   */
  public syncLoops(type: string, emitters: ReadonlyArray<Emitter>): void {
    const def = SOUND_TYPES[type];
    if (!def || !this.haveListener || !this.audio.running) return;
    const present = new Set<Emitter>(emitters);
    for (const [em, voice] of this.loops) {
      if (voice.type !== type) continue;
      if (voice.ended) this.loops.delete(em);
      else if (!present.has(em)) {
        this.release(voice);
        this.loops.delete(em);
      }
    }
    const waiting = emitters.filter((e) => !this.loops.has(e) && this.distanceTo(e.pos) <= def.maxDistance);
    waiting.sort((a, b) => this.distanceTo(a.pos) - this.distanceTo(b.pos));
    const cat = CATEGORIES[def.category];
    for (const em of waiting) {
      const score = this.score(type, this.distanceTo(em.pos), 1);
      const inCategory = this.voices.filter((v) => v.category === def.category);
      // Skip emitters that would not win a voice anyway, so they do not count as drops every frame.
      if (inCategory.length >= cat.maxVoices) {
        let weakest = inCategory[0].score;
        for (const v of inCategory) weakest = Math.min(weakest, v.score);
        if (score < weakest * STEAL_MARGIN) continue;
      }
      const voice = this.admit({ type, pos: { ...em.pos }, vel: { ...em.vel }, gain: 1, score, follow: em });
      if (voice) this.loops.set(em, voice);
    }
  }

  /** Runs once per frame, after setListener() and any watchBolts() / request() calls. */
  public update(dt: number): void {
    this.clock += dt;
    this.refillBudgets(dt);

    for (let i = this.voices.length - 1; i >= 0; i--) if (this.voices[i].ended) this.voices.splice(i, 1);

    this.pending.sort((a, b) => b.score - a.score);
    for (const req of this.pending) this.admit(req);
    this.pending.length = 0;

    for (const v of this.voices) {
      if (v.flat) continue;
      v.pos.x += v.vel.x * dt;
      v.pos.y += v.vel.y * dt;
      v.pos.z += v.vel.z * dt;
      const def = SOUND_TYPES[v.type];
      if (v.follow) {
        v.pos.x = v.follow.pos.x;
        v.pos.y = v.follow.pos.y;
        v.pos.z = v.follow.pos.z;
        v.vel.x = v.follow.vel.x;
        v.vel.y = v.follow.vel.y;
        v.vel.z = v.follow.vel.z;
      }
      if (def.attached) {
        v.pos.x = this.listenerPos.x;
        v.pos.y = this.listenerPos.y;
        v.pos.z = this.listenerPos.z;
      }
      v.score = this.score(v.type, this.distanceTo(v.pos), v.gain);
      if (def.doppler) {
        const target = this.pitchShift ? v.baseRate * this.dopplerRatio(v) : 1;
        v.rate += (target - v.rate) * (1 - Math.exp(-DOPPLER_SMOOTHING * dt));
      }
      if (Math.hypot(v.pos.x - v.sent.x, v.pos.y - v.sent.y, v.pos.z - v.sent.z) > POSITION_EPSILON) {
        v.sent.x = v.pos.x;
        v.sent.y = v.pos.y;
        v.sent.z = v.pos.z;
        this.audio.moveAt(v.sound, v.inst, v.pos);
      }
      if (Math.abs(v.rate - v.sentRate) > 0.002) {
        v.sentRate = v.rate;
        this.audio.rateAt(v.sound, v.inst, v.rate);
      }
    }
  }

  /** Stops everything and forgets pending requests (e.g. when a game ends). */
  public clear(): void {
    this.pending.length = 0;
    for (const v of this.voices) {
      v.ended = true;
      this.audio.stopInstance(v.sound, v.inst, STEAL_FADE_MS);
    }
    this.voices.length = 0;
    this.loops.clear();
  }

  /** One line for the debug panel: per type, voices playing / started / dropped / stolen. */
  public report(): string {
    const parts: string[] = [];
    for (const type of Object.keys(SOUND_TYPES)) {
      const s = this.stat(type);
      const playing = this.voices.filter((v) => v.type === type).length;
      parts.push(`${type} ${playing} on, ${s.played} played, ${s.dropped} dropped, ${s.stolen} stolen`);
    }
    return parts.join(' | ');
  }

  private admit(req: Request): Voice | null {
    const def = SOUND_TYPES[req.type];
    const stat = this.stat(req.type);
    const tokens = this.tokens.get(req.type) ?? def.maxPerSecond;
    if (tokens < 1) {
      stat.dropped++;
      return null;
    }

    const cat = CATEGORIES[def.category];
    const inCategory = this.voices.filter((v) => v.category === def.category);
    if (inCategory.length >= cat.maxVoices && !this.steal(inCategory, req, stat)) return null;
    if (cat.global) {
      const global = this.voices.filter((v) => CATEGORIES[v.category].global);
      if (global.length >= GLOBAL_MAX_VOICES && !this.steal(global, req, stat)) return null;
    }

    this.tokens.set(req.type, tokens - 1);
    const voice = this.start(req, def.variants);
    if (voice) stat.played++;
    return voice;
  }

  /** Frees the weakest of `candidates` if `req` clearly outranks it; false if it does not. */
  private steal(candidates: Voice[], req: Request, stat: Stats): boolean {
    let weakest = candidates[0];
    for (const v of candidates) if (v.score < weakest.score) weakest = v;
    if (req.score < weakest.score * STEAL_MARGIN) {
      stat.dropped++;
      return false;
    }
    this.stat(weakest.type).stolen++;
    this.release(weakest);
    return true;
  }

  private release(voice: Voice): void {
    voice.ended = true;
    this.voices.splice(this.voices.indexOf(voice), 1);
    this.audio.stopInstance(voice.sound, voice.inst, STEAL_FADE_MS);
  }

  private start(req: Request, variants: string[]): Voice | null {
    const def = SOUND_TYPES[req.type];
    let pick = Math.floor(Math.random() * variants.length);
    if (variants.length > 1 && pick === this.lastVariant.get(req.type)) pick = (pick + 1) % variants.length;
    this.lastVariant.set(req.type, pick);

    // Crowding: the more of this type that just started, the quieter each new one is.
    const recent = (this.recent.get(req.type) ?? []).filter((t) => this.clock - t < CROWD_WINDOW_S);
    const crowdGain = 1 / Math.sqrt(1 + recent.length * def.crowd);
    recent.push(this.clock);
    this.recent.set(req.type, recent);

    const volume = def.volume * req.gain * crowdGain * (1 + (Math.random() * 2 - 1) * def.volVar);
    const baseRate = this.pitchShift ? 1 + (Math.random() * 2 - 1) * def.pitchVar : 1;
    const voice: Voice = {
      type: req.type,
      category: def.category,
      sound: variants[pick],
      inst: 0,
      pos: req.pos,
      vel: req.vel,
      gain: req.gain,
      baseRate,
      rate: baseRate,
      volume,
      score: req.score,
      ended: false,
      flat: def.flat ?? false,
      sent: { ...req.pos },
      sentRate: baseRate,
      follow: req.follow,
    };
    const inst = this.audio.playAt(
      voice.sound,
      voice.pos,
      { refDistance: def.refDistance, maxDistance: def.maxDistance, rolloffFactor: def.rolloff },
      volume,
      baseRate,
      () => {
        voice.ended = true;
      },
      voice.flat,
    );
    if (inst === null) return null;
    voice.inst = inst;
    this.voices.push(voice);
    return voice;
  }

  private refillBudgets(dt: number): void {
    for (const [type, def] of Object.entries(SOUND_TYPES)) {
      const now = this.tokens.get(type) ?? def.maxPerSecond;
      this.tokens.set(type, Math.min(def.maxPerSecond, now + def.maxPerSecond * dt));
    }
  }

  /** Priority x proximity x loudness: closer and louder sounds outrank distant ones of the same type. */
  private score(type: string, distance: number, gain: number): number {
    const def = SOUND_TYPES[type];
    const proximity = 1 / (1 + Math.max(0, distance - def.refDistance) * def.rolloff / def.refDistance);
    return def.priority * proximity * def.volume * gain;
  }

  /** Doppler pitch ratio: above 1 while emitter and listener close on each other, below 1 as they part. */
  private dopplerRatio(v: Voice): number {
    const dx = v.pos.x - this.listenerPos.x;
    const dy = v.pos.y - this.listenerPos.y;
    const dz = v.pos.z - this.listenerPos.z;
    const d = Math.hypot(dx, dy, dz);
    if (d < 0.5) return 1;
    const nx = dx / d;
    const ny = dy / d;
    const nz = dz / d;
    const listener = this.listenerVel.x * nx + this.listenerVel.y * ny + this.listenerVel.z * nz;
    const emitter = v.vel.x * nx + v.vel.y * ny + v.vel.z * nz;
    const ratio = (SPEED_OF_SOUND + listener) / Math.max(SPEED_OF_SOUND * 0.2, SPEED_OF_SOUND + emitter);
    return Math.min(DOPPLER_MAX, Math.max(DOPPLER_MIN, ratio));
  }

  private distanceTo(p: Vec3): number {
    return Math.hypot(p.x - this.listenerPos.x, p.y - this.listenerPos.y, p.z - this.listenerPos.z);
  }

  private stat(type: string): Stats {
    let s = this.stats.get(type);
    if (!s) {
      s = { played: 0, dropped: 0, stolen: 0 };
      this.stats.set(type, s);
    }
    return s;
  }
}
