# Voxel Trench Run – Design Notes & Plan

First-person frenetic space shooter loosely based on the Star Wars trench run. Voxel art look with a switchable
neon vector/wireframe look (opaque fill, opaque edges). Stack: Vite + TypeScript + three.js (+ Howler for audio later).

## Requirements
- 1st person, flying down a procedurally generated trench (open to the sky).
- Simple movement: up/down/left/right. Moving sideways banks the view. Movement is clamped: you can't leave the
  trench sideways or climb far above the walls.
- Gentle curves and vertical undulation ("hills") in the trench.
- Obstacles to dodge horizontally and vertically; there must always be a passable gap.
- Far backdrop: huge planet/sun racing towards you.
- Look: references in `reference/` (synthwave sun, neon grid, purple/pink/orange/blue palette). Vector style of
  `292305.jpg`: dark solid fill, bright opaque edges. Switchable with the solid voxel look.

## Decisions so far
| Topic | Decision |
|---|---|
| Voxel size | 0.5 m; trench ~20 m (40 voxels) wide, walls ~12-16 m high |
| Roof | Open to the sky |
| Render modes | Switchable at runtime (`V` key): solid voxel vs neon vector. One shader, one uniform |
| Model format | MagicaVoxel `.vox` (parser + greedy mesh + edge extraction, after milestone 1) |
| Forward speed | ~60 m/s (tunable) |
| Trench width | Constant to start; variation added with obstacles |
| Detail vs FPS | Never draw cubes: mesh only visible faces, one draw call per segment, detail via shader grid, sparse real greebles near the player, fog + short far plane. Budget < 200k tris, < 60 draw calls |

## 1) Trench generation
- **Centreline** `TrenchPath`: deterministic seeded generator. Control points every 70-160 m with random target
  curvature (yaw rate) and pitch, smoothly interpolated (smoothstep). Yaw is the integral of curvature, pitch gives
  the slope; position is integrated at 1 m steps. Targets are clamped and biased back towards yaw 0 / altitude 0 so
  the course stays flyable and never wanders off.
- **Cross-section**: rectangular channel in the local frame (right/up vectors): outer plateau, wall, floor, wall,
  outer plateau. Wall height varies slowly (quantised to voxel size).
- **Chunks**: 32 m segments, one merged `BufferGeometry` each, generated ahead and disposed behind. Same seed gives
  the same trench. (Later: build in a Web Worker, greedy-merge, baked AO, LOD for distant segments.)
- **Detail look** comes from a fragment shader grid in surface coordinates (0.5 m cells, major lines every 2 m),
  distance-faded to avoid moire, plus fog to the horizon colour.

## 2) Curves and hills
- Curves: yaw follows integrated curvature; camera yaws with the path.
- Hills: floor follows the integrated pitch; wall height is measured from the local floor. Camera pitches at ~60% of
  the slope so the horizon stays readable.
- Player lives in trench coordinates `(s, u, v)`: distance, lateral, height above floor. Clamp `u` to the walls,
  `v` between floor and wall top + margin. Banking = roll proportional to lateral velocity (smoothed, capped).

## 3) Guaranteed-passable obstacles (later)
Generate a hidden safe path `(u*(s), v*(s))`, a random walk whose rate of change is limited to what the ship can
reach in the row spacing (with safety factor). Every obstacle row leaves a gap around the safe path at least ship
size + margin. Difficulty ramps by tightening gap/spacing.

## 4) Vector look and `.vox` models
- Two layers conceptually: opaque dark fill + opaque neon edges (shader grid for the trench; extracted hard edges
  for models). Nothing is see-through. Optional bloom (half resolution, toggleable).
- `.vox` pipeline: parse (SIZE/XYZI/RGBA, scene graph) -> greedy mesh -> edge extraction (creases/silhouettes,
  colour boundaries) -> same material with the mode uniform. Palette indices can be marked as "glow" colours.
- Terrain beside the trench in the wavy contour style of `292305.jpg` is a later nice-to-have.

## Backdrop
- Sky dome gradient, stars, striped sun (stripes thicker towards the bottom) with additive glow. Sky follows the
  camera position but not its orientation; the sun slowly scales up with distance travelled to feel like it is
  approaching, and swings across the view on bends.

## Palette (approximate, from references)
dark purple `#2a0a4a`/`#3b0a57`, pink `#ff4f8b`, orange `#ff8f4a`, blue `#2a86d0`/`#5570cc`/`#7b96e8`,
sun gradient yellow `#ffd23a` -> orange -> pink -> magenta.

## Plan
1. [x] Design doc (this file).
2. [x] Milestone 1 – palette, seeded RNG, `TrenchPath` (curves + hills), segment mesher + streaming,
       solid/vector material with `V` toggle + fog, sky/sun/stars, flight (up/down/left/right, banking, clamping).
3. [ ] Optional bloom, FPS tuning with the FPS counter.
4. [ ] `.vox` loader + greedy mesher + edge extraction; ship model.
5. [ ] Obstacles with guaranteed-lane generator; collisions.
6. [ ] Wall greebles (vents, pipes, light strips), LOD, worker meshing.
7. [ ] Enemies, shooting, difficulty ramp, audio (Howler), scoring and scene flow.

## Controls (milestone 1)
Arrows / WASD: fly. `V`: toggle solid / vector look. `Esc`: end game. Open `/?game` to skip straight into the run.
