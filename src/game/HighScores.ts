const KEY = 'voxel-trench-run.highscores';

export interface ScoreEntry {
  name: string;
  score: number;
}

export const TABLE_SIZE = 10;
export const NAME_LENGTH = 3;
export const SCORE_DIGITS = 10;

const DEFAULTS: readonly ScoreEntry[] = [
  { name: 'ACE', score: 100000 },
  { name: 'TOP', score: 90000 },
  { name: 'PRO', score: 80000 },
  { name: 'VET', score: 70000 },
  { name: 'EXP', score: 60000 },
  { name: 'ADV', score: 50000 },
  { name: 'MID', score: 40000 },
  { name: 'LOW', score: 30000 },
  { name: 'NEW', score: 20000 },
  { name: 'BEG', score: 10000 },
];

/** Zero-padded to exactly SCORE_DIGITS characters. */
export function formatScore(score: number): string {
  const max = 10 ** SCORE_DIGITS - 1;
  return String(Math.min(Math.max(0, Math.floor(score)), max)).padStart(SCORE_DIGITS, '0');
}

/** The top-ten table, kept in localStorage. `highlight` is the row of the newest entry, or -1. */
export class HighScores {
  public scores: ScoreEntry[] = DEFAULTS.map((e) => ({ ...e }));
  public highlight = -1;
  /** Score of the game that has just ended, waiting to be entered or discarded. */
  public pending = 0;
  /** Metres flown in that game, for the distance bonus. */
  public distance = 0;

  constructor() {
    try {
      const stored = JSON.parse(localStorage.getItem(KEY) ?? 'null') as ScoreEntry[] | null;
      if (Array.isArray(stored) && stored.every((e) => typeof e?.name === 'string' && typeof e?.score === 'number')) {
        this.scores = stored.slice(0, TABLE_SIZE);
      }
    } catch {
      // Ignore unreadable stored scores.
    }
  }

  /** True when the score would earn a place in the table. */
  public qualifies(score: number): boolean {
    if (score <= 0) return false;
    return this.scores.length < TABLE_SIZE || score > this.scores[this.scores.length - 1].score;
  }

  /** Inserts the score (after any equal ones), keeps the best ten, marks the new row and saves. */
  public insert(name: string, score: number): void {
    let at = this.scores.findIndex((e) => score > e.score);
    if (at < 0) at = this.scores.length;
    this.scores.splice(at, 0, { name, score });
    this.scores.length = Math.min(this.scores.length, TABLE_SIZE);
    this.highlight = at < TABLE_SIZE ? at : -1;
    try {
      localStorage.setItem(KEY, JSON.stringify(this.scores));
    } catch {
      // Storage may be unavailable; the table still works for this session.
    }
  }
}

export const highScores = new HighScores();
