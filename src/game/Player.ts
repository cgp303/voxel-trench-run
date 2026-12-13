import { settings } from '../config/settings.ts';

export const MAX_HEALTH = 100;

/** Ship state that outlives a single frame: accumulated damage. */
export class Player {
  public damage = 0;

  public get destroyed(): boolean {
    return this.damage >= MAX_HEALTH;
  }

  public get health(): number {
    return Math.max(0, MAX_HEALTH - this.damage);
  }

  public reset(): void {
    this.damage = 0;
  }

  /** Restores health, up to the maximum. */
  public heal(amount: number): void {
    this.damage = Math.max(0, this.damage - amount);
  }

  /** Applies damage; returns true if it counted (not while immortal or already destroyed). */
  public hurt(amount: number): boolean {
    if (settings.immortal || amount <= 0 || this.destroyed) return false;
    this.damage += amount;
    return true;
  }
}
