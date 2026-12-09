export const MAX_HEALTH = 100;
/** Damage taken from any single collision. */
export const COLLISION_DAMAGE = 35;
/** After a hit, further collisions are ignored for this long (seconds) so one impact isn't counted every frame. */
const INVULNERABLE_TIME = 1;

/** Ship state that outlives a single frame: accumulated damage and the short grace period after a hit. */
export class Player {
  public damage = 0;
  private grace = 0;

  public get destroyed(): boolean {
    return this.damage >= MAX_HEALTH;
  }

  public get health(): number {
    return Math.max(0, MAX_HEALTH - this.damage);
  }

  public reset(): void {
    this.damage = 0;
    this.grace = 0;
  }

  public update(dt: number): void {
    this.grace = Math.max(0, this.grace - dt);
  }

  /** Damage from a weapon hit. Unlike a collision it has no grace period; shots are already spaced out. */
  public shot(amount: number): void {
    this.damage += amount;
  }

  /** Registers a collision; returns true if it dealt damage (false while still in the grace period). */
  public collide(amount = COLLISION_DAMAGE): boolean {
    if (this.grace > 0) return false;
    this.damage += amount;
    this.grace = INVULNERABLE_TIME;
    return true;
  }
}
