/** How long the Loading, High score and Game title scenes stay up before moving on. */
export const SCENE_DURATION_MS = 5000;
/** How long Game over stays up after Escape is pressed in Game. */
export const GAME_OVER_MS = 3000;
/** Score card after Game over: points per metre flown, seconds the roll-up takes, the fade of the labels, and the hold on the final score. */
export const DISTANCE_BONUS_PER_M = 100;
export const BONUS_ROLL_S = 3;
export const BONUS_FADE_S = 1;
export const BONUS_HOLD_S = 2;
/** Title page: total time, when the title starts fading, and how long the fade takes (seconds). */
export const TITLE_DURATION_S = 10;
export const TITLE_FADE_START_S = 5;
export const TITLE_FADE_S = 4;
/** Colour palette rotation in degrees per second (the whole palette cycles round and wraps); 0 stops it. */
export const HUE_ROTATE_DEG_PER_S = 0;
/** Difficulty ramp: seconds of play to reach medium (level 1) and very hard (level 2). */
export const DIFFICULTY_MEDIUM_S = 180;
export const DIFFICULTY_HARD_S = 300;
/**
 * What difficulty adds to the debug panel values, as [at medium, at very hard]; it is 0 at the start.
 * Chances, accuracy and tracking are capped at 1. fireRate is a fraction of the configured rate, wallInterval a fraction
 * taken off the configured interval, wallRows whole rows, tunnelLength metres.
 */
export const DIFFICULTY_GAINS = {
    turretChance: [0.1, 0.25],
    zoneTurretChance: [0.1, 0.25],
    turretAccuracy: [0.04, 0.09],
    turretTracking: [0.4, 0.8],
    fireRate: [0.25, 0.5],
    wallInterval: [0.2, 0.375],
    wallRows: [1, 2],
    tunnelLength: [60, 140],
} as const;
/** Health for a clean tunnel: at the start and medium, and at very hard. */
export const TUNNEL_BONUS_START = 20;
export const TUNNEL_BONUS_HARD = 1;
/** Ship flight limits in m/s: cruising speed down the trench, and top lateral / vertical speeds. */
export const FORWARD_SPEED = 70;
export const MAX_LATERAL_SPEED = 14;
/** Player-only steering: top sideways speed (m/s) and how fast it is reached (higher = snappier). Enemies and obstacle layout use MAX_LATERAL_SPEED. */
export const PLAYER_LATERAL_SPEED = 20;
export const PLAYER_RESPONSE = 9;
/** Height of the HUD strip above the 3D view (pixels). */
export const HUD_HEIGHT = 54;
// Must out-climb the steepest floor slope (~0.3) at FORWARD_SPEED so a rising hill is always avoidable.
export const MAX_VERTICAL_SPEED = 28;
/**
 * Opening cinematic: the camera swoops from INTRO_HEIGHT above the path (INTRO_SIDE to one side, looking INTRO_PITCH
 * radians down) to the ship's start position over INTRO_S seconds. The count-down starts at COUNTDOWN_START_S and
 * changes every COUNTDOWN_STEP_S seconds; each word bursts into sparks, and control passes to the player at INTRO_S.
 */
export const INTRO_S = 6;
export const INTRO_HEIGHT = 260;
export const INTRO_SIDE = 60;
export const INTRO_PITCH = 0.7;
export const COUNTDOWN_START_S = 0.6;
export const COUNTDOWN_STEP_S = 1.4;
/** The ground flown over in the intro is a sloping valley that closes into the sheer trench by the end of it (metres of fade). */
export const INTRO_VALLEY_FADE_M = 150;
/** Length of the quiet stretch (no obstacles, turrets or tunnels) that begins where the player takes control. */
export const INTRO_QUIET_M = 200;
export const INTRO_CLEAR_M = INTRO_S * FORWARD_SPEED + INTRO_QUIET_M;
