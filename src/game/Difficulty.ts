import {
  DIFFICULTY_GAINS,
  DIFFICULTY_HARD_S,
  DIFFICULTY_MEDIUM_S,
  TUNNEL_BONUS_HARD,
  TUNNEL_BONUS_START,
} from '../config/constants.ts';

/**
 * How hard the game has become: 0 is the game as configured, 1 is medium and 2 is very hard (then it holds). It rises
 * smoothly with play time. Gains are 0 at level 0 and reach their configured medium and hard amounts at levels 1 and 2;
 * the game adds them to the debug panel values, so those stay the starting point.
 */
class Difficulty {
  /** Seconds played this game. */
  public elapsed = 0;
  /** When not null, the level is fixed here (debug). */
  public fixed: number | null = null;

  public get level(): number {
    if (this.fixed !== null) return this.fixed;
    if (this.elapsed <= DIFFICULTY_MEDIUM_S) return this.elapsed / DIFFICULTY_MEDIUM_S;
    return Math.min(2, 1 + (this.elapsed - DIFFICULTY_MEDIUM_S) / (DIFFICULTY_HARD_S - DIFFICULTY_MEDIUM_S));
  }

  public tick(dt: number): void {
    this.elapsed += dt;
  }

  /** Back to the starting values, for a new game. */
  public reset(): void {
    this.elapsed = 0;
  }

  /** The amount to add to the configured value of `key` at the current level. */
  public gain(key: keyof typeof DIFFICULTY_GAINS): number {
    const [medium, hard] = DIFFICULTY_GAINS[key];
    const l = this.level;
    return l <= 1 ? medium * l : medium + (hard - medium) * (l - 1);
  }

  /** Health given for clearing a tunnel cleanly: full until medium, then falling to the minimum at very hard. */
  public tunnelBonus(): number {
    const t = Math.min(1, Math.max(0, this.level - 1));
    return Math.round(TUNNEL_BONUS_START + (TUNNEL_BONUS_HARD - TUNNEL_BONUS_START) * t);
  }
}

export const difficulty = new Difficulty();
