/** How long the Loading, High score and Game title scenes stay up before moving on. */
export const SCENE_DURATION_MS = 5000;
/** How long Game over stays up after Escape is pressed in Game. */
export const GAME_OVER_MS = 3000;
/** Ship flight limits in m/s: cruising speed down the trench, and top lateral / vertical speeds. */
export const FORWARD_SPEED = 70;
export const MAX_LATERAL_SPEED = 14;
/** Height of the HUD strip above the 3D view (pixels). */
export const HUD_HEIGHT = 64;
// Must out-climb the steepest floor slope (~0.3) at FORWARD_SPEED so a rising hill is always avoidable.
export const MAX_VERTICAL_SPEED = 28;
