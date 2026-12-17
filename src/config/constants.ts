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
/** Ship flight limits in m/s: cruising speed down the trench, and top lateral / vertical speeds. */
export const FORWARD_SPEED = 70;
export const MAX_LATERAL_SPEED = 14;
/** Player-only steering: top sideways speed (m/s) and how fast it is reached (higher = snappier). Enemies and obstacle layout use MAX_LATERAL_SPEED. */
export const PLAYER_LATERAL_SPEED = 20;
export const PLAYER_RESPONSE = 9;
/** Height of the HUD strip above the 3D view (pixels). */
export const HUD_HEIGHT = 64;
// Must out-climb the steepest floor slope (~0.3) at FORWARD_SPEED so a rising hill is always avoidable.
export const MAX_VERTICAL_SPEED = 28;
