import type { EventBus } from '../core/EventBus.ts';
import { AUDIO, GameEvents, type GameEventName, type SpatialPayload } from '../config/events.ts';
import type { AudioDirector } from './AudioDirector.ts';

/** Turns bus events into sound requests, so game code only emits events and never touches audio. */
export class AudioEventTrigger {
  private readonly bus: EventBus;
  private readonly director: AudioDirector;
  private unsubscribers: Array<() => void> = [];

  constructor(bus: EventBus, director: AudioDirector) {
    this.bus = bus;
    this.director = director;
  }

  public attach(): void {
    this.detach();
    for (const key of Object.keys(AUDIO) as GameEventName[]) {
      const type = AUDIO[key]!;
      this.unsubscribers.push(
        this.bus.on<SpatialPayload>(GameEvents[key], (payload) => {
          if (!payload?.position) return;
          const send = (): void => this.director.request(type, payload.position, payload.velocity, payload.gain);
          if (payload.delayMs && payload.delayMs > 0) setTimeout(send, payload.delayMs);
          else send();
        }),
      );
    }
  }

  public detach(): void {
    this.unsubscribers.forEach((off) => off());
    this.unsubscribers = [];
  }
}
