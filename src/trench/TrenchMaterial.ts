import * as THREE from 'three';
import { PALETTE } from '../config/palette.ts';
import { HUE_GLSL, hueShift } from './Hue.ts';
import { settings } from '../config/settings.ts';

/** 1 = smooth alpha fade at the far end, 0 = opaque ordered-dither dissolve. */
export const fadeSmooth = { value: settings.smoothFade ? 1 : 0 };

/** Terrain is fully faded by VIEW_DISTANCE * FADE_END (~634 m), just inside the nearest city layer at 640 m. */
export const VIEW_DISTANCE = 720;
/** Fog start stays at its original absolute distance so the near look is unchanged. */
const FOG_NEAR = 140;

/** Ground colour near the horizon: `base` darkens towards `uDark` as the view direction approaches level. Shared by terrain fog and sky. */
export const HORIZON_GLSL = /* glsl */ `
uniform vec3 uDark;
vec3 horizonFog(vec3 base, float y) {
  float g = pow(smoothstep(-0.14, 0.0, y), 0.8) * (1.0 - smoothstep(0.0, 0.015, y));
  return mix(base, uDark, g);
}
`;
export const horizonDark = { value: new THREE.Color(0x040008) };
/** Geometry is fully fogged and dissolved by this fraction of the view distance, before the segment ends pop in. */
const FADE_END = 0.88;
const FADE_START = 0.78;

/** 0 = solid voxel look, 1 = neon vector look (opaque dark fill, opaque edges). */
export type RenderMode = 0 | 1;

const vertexShader = /* glsl */ `
attribute vec2 aUv;
attribute vec3 aInfo;
attribute float aTop;
varying float vTop;
varying vec2 vUv;
varying vec3 vInfo;
varying float vDist;
varying float vDirY;
void main() {
  vUv = aUv;
  vInfo = aInfo;
  vTop = aTop;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vDist = length(mv.xyz);
  vDirY = normalize((modelMatrix * vec4(position, 1.0)).xyz - cameraPosition).y;
  gl_Position = projectionMatrix * mv;
}
`;

// aInfo = (surface kind: 0 floor / 1 wall / 2 plateau, lateral metres, height above floor)
// aUv   = (distance along the surface across the trench, distance along the trench)
const fragmentShader = /* glsl */ `
uniform float uMode;
uniform float uCell;
uniform float uFogNear;
uniform float uFogFar;
uniform float uFadeStart;
uniform float uFadeEnd;
uniform float uSmooth;
uniform vec3 uFill;
uniform vec3 uFog;
uniform vec3 uBlue;
uniform vec3 uPink;
uniform vec3 uOrange;
uniform vec3 uPurple;
uniform vec3 uViolet;
uniform vec3 uYellow;
varying vec2 vUv;
varying vec3 vInfo;
varying float vTop;
varying float vDist;
varying float vDirY;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

float gridLine(vec2 cell, vec2 fw, float width) {
  vec2 d = abs(fract(cell - 0.5) - 0.5) / max(fw, vec2(1e-4));
  return 1.0 - min(min(d.x, d.y) / width, 1.0);
}

// Grid line at a nested level: each level is 4x coarser, so lines of coarser levels coincide with finer ones.
float levelLine(vec2 cell, vec2 fw, float level, float width) {
  float k = exp2(2.0 * level);
  return gridLine(cell / k, fw / k, width);
}

void main() {
  float kind = vInfo.x > 2.5 ? 1.0 : vInfo.x;
  bool lining = vInfo.x > 2.5;
  float lateral = vInfo.y;
  float h = vInfo.z;
  float t = clamp(h / vTop, 0.0, 1.0);
  vec2 cell = vUv / (kind > 1.5 ? uCell * 4.0 : uCell);
  vec2 fw = fwidth(cell);

  // Screen-space LOD: as cells shrink below a few pixels, blend to the next coarser grid instead of going moire.
  float lod = max(0.0, log2(max(max(fw.x, fw.y), 1e-4) / 0.3) / 2.0);
  float l0 = floor(lod);
  float f = lod - l0;
  float minor = mix(levelLine(cell, fw, l0, 1.4), levelLine(cell, fw, l0 + 1.0, 1.4), f);
  float major = mix(levelLine(cell, fw, l0 + 1.0, 1.8), levelLine(cell, fw, l0 + 2.0, 1.8), f);
  float far = 1.0 - smoothstep(2.0, 4.0, lod);
  minor *= far;
  major *= far;

  vec3 col;
  if (uMode > 0.5) {
    vec3 edge = kind < 0.5 ? mix(uBlue, uViolet * 2.0, 0.3)
              : kind < 1.5 ? mix(uBlue, uPink, t) * mix(0.55, 1.0, t)
              : uOrange;
    float l = clamp(minor * 0.7 + major, 0.0, 1.0);
    col = mix(uFill + 0.03 * t, edge * (0.8 + 0.6 * major), l);
    if (kind < 0.5) {
      float centre = (1.0 - smoothstep(0.15, 0.35, abs(lateral))) * step(mod(vUv.y, 8.0), 4.0);
      col = mix(col, uPink * 1.3, centre);
    }
  } else {
    vec3 base = kind < 0.5 ? uPurple * 1.4
              : kind < 1.5 ? mix(uViolet * 0.7, uPink * 0.8, t) * mix(0.55, 1.0, t)
              : mix(uViolet, uOrange, 0.25);
    float shade = 0.82 + 0.28 * hash(floor(cell));
    col = base * shade;
    col *= 1.0 - 0.45 * minor;
    col *= 1.0 - 0.2 * major;
    if (kind < 0.5) {
      float centre = (1.0 - smoothstep(0.15, 0.35, abs(lateral))) * step(mod(vUv.y, 8.0), 4.0);
      col = mix(col, uOrange, centre);
    }
  }
  // Tunnel lining: the wall's colour, darkened, with a neon yellow stripe down the middle of each side (lateral = offset from it).
  if (lining) {
    col *= 0.35;
    col = mix(col, uYellow, 1.0 - smoothstep(0.2, 0.45, abs(lateral)));
  }
  // Dissolve the far end with ordered dithering (still opaque), so segments never pop in against the sky or sun.
  float dissolve = smoothstep(uFadeStart, uFadeEnd, vDist);
  float noise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  if (uSmooth < 0.5 && dissolve > noise) discard;
  // Fade by lateral distance too, so the plain's outer edge is fully fogged before it can be seen.
  float fogDist = max(vDist, abs(lateral) * 1.25);
  // Terrain stays its normal fog colour; it only takes on the dark horizon tone as it dissolves at the path limit.
  vec3 fogCol = mix(uFog, horizonFog(uFog, vDirY), dissolve);
  col = mix(col, fogCol, smoothstep(uFogNear, uFogFar, fogDist));
  gl_FragColor = vec4(hueRotate(col, uHue), uSmooth > 0.5 ? 1.0 - dissolve : 1.0);
  #include <colorspace_fragment>
}
`;

export function createTrenchMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader: HUE_GLSL + HORIZON_GLSL + fragmentShader,
    uniforms: {
      uHue: hueShift,
      uDark: horizonDark,
      uSmooth: fadeSmooth,
      uMode: { value: 1 },
      uCell: { value: 0.5 },
      uFogNear: { value: FOG_NEAR },
      uFadeStart: { value: VIEW_DISTANCE * FADE_START },
      uFadeEnd: { value: VIEW_DISTANCE * FADE_END },
      uFogFar: { value: VIEW_DISTANCE * FADE_END },
      uFill: { value: new THREE.Color(PALETTE.fill) },
      uFog: { value: new THREE.Color(PALETTE.horizon) },
      uBlue: { value: new THREE.Color(PALETTE.blue) },
      uPink: { value: new THREE.Color(PALETTE.pink) },
      uOrange: { value: new THREE.Color(PALETTE.orange) },
      uPurple: { value: new THREE.Color(PALETTE.purple) },
      uViolet: { value: new THREE.Color(PALETTE.violet) },
      uYellow: { value: new THREE.Color(PALETTE.yellow).multiplyScalar(1.3) },
    },
  });
}
