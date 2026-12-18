import * as THREE from 'three';
import { PALETTE } from '../config/palette.ts';
import { HUE_GLSL, hueShift } from './Hue.ts';

const vertex = /* glsl */ `
varying vec3 vPos;
void main() {
  vPos = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const common = /* glsl */ `
uniform float uRadius;
uniform float uBase;
uniform float uSeed;
uniform vec3 uBody;
uniform vec3 uRim;
uniform vec3 uLit;
varying vec3 vPos;

float hash(float n) { return fract(sin(n * 127.1 + uSeed * 311.7) * 43758.5453); }
float hash2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7)) + uSeed * 17.3) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash2(i), hash2(i + vec2(1.0, 0.0)), f.x), mix(hash2(i + vec2(0.0, 1.0)), hash2(i + vec2(1.0, 1.0)), f.x), f.y);
}
// Arc distance ahead of the sun (metres along the layer) and height above the camera's horizon.
float arcX() { return atan(vPos.x, -vPos.z) * uRadius; }
float height() { return vPos.y - uBase; }
`;

const cityFragment = /* glsl */ `
uniform float uCell;
uniform float uMaxH;
uniform float uSpread;
uniform float uGap;
uniform float uMinH;
uniform float uSparkle;
uniform float uTime;
// Hand-placed towers: (centre x, half width, height) in metres along the layer; height 0 = unused.
uniform vec3 uTowers[3];
void main() {
  float x = arcX();
  float y = height();
  float tower = 0.0;
  vec3 tv = vec3(0.0);
  for (int i = 0; i < 3; i++) {
    vec3 t = uTowers[i];
    if (t.z > 0.0 && abs(x - t.x) < t.y) {
      tower = float(i) + 1.0;
      tv = t;
    }
  }
  float cx = x / uCell;
  float cell = floor(cx);
  // Buildings span 1-3 cells: look back for the nearest cell that starts a building reaching this one.
  float b = 0.0;
  float n = 1.0;
  float found = 0.0;
  for (int k = 0; k < 3; k++) {
    float c = cell - float(k);
    float span = 1.0 + floor(hash(c + 31.0) * 3.0);
    if (found < 0.5 && hash(c + 7.0) < 0.8 && span > float(k)) {
      b = c;
      n = span;
      found = 1.0;
    }
  }
  if (found < 0.5 && tower < 0.5) discard;
  float fx = cx - b;
  if (tower > 0.5) {
    b = 500.0 + tower;
    n = 2.0 * tv.y / uCell;
    fx = (x - (tv.x - tv.y)) / uCell;
  }
  float u = fx / n;
  float width = step(0.12, fx) * step(fx, n - 0.12);
  float envelope = exp(-pow(abs(x / uSpread), 2.0));
  // Slow noise groups buildings into districts of tall and low blocks.
  float district = 0.45 + 1.0 * vnoise(vec2(x * 0.012, 9.0));
  float h = uMaxH * (0.12 + 0.88 * pow(hash(b), 2.0)) * envelope * district;
  float landmark = step(0.94, hash(b + 91.0)) * envelope;
  h = mix(h, uMaxH * 1.5, landmark);
  if (tower > 0.5) h = tv.z;
  // Roof shape per building: flat, stepped, slanted, or flat with an antenna.
  float shape = tower > 0.5 ? mix(0.3, 0.75, step(1.5, tower)) : hash(b + 5.0);
  float roofTop = h;
  float stepped = step(0.3, shape) * step(shape, 0.5);
  float slanted = step(0.5, shape) * step(shape, 0.68);
  float mast = step(0.68, shape) * step(shape, 0.82);
  float tier = step(0.25, u) * step(u, 0.75);
  roofTop = mix(roofTop, h * mix(0.72, 1.0, tier), stepped);
  roofTop = mix(roofTop, h * (1.0 - 0.3 * u), slanted);
  float mastTop = h + uMaxH * 0.3;
  float inMast = mast * step(0.45, u) * step(u, 0.55) * step(y, mastTop);
  // Thin out the row: skip some buildings entirely and drop ones shorter than uMinH.
  float keep = max(step(uGap, hash(b + 53.0)) * step(uMinH, h), step(0.5, tower));
  float body = width * step(y, roofTop);
  float solid = max(body, inMast) * step(1.0, h) * step(0.0, y + 20.0) * keep;
  if (solid < 0.5) discard;
  h = roofTop;

  vec3 col = uBody * mix(0.75, 1.25, hash(b + 41.0));
  // Lit windows on a coarse grid; density, brightness and tint vary per building, and some are dark.
  vec2 w = vec2(x * 1.1, y * 0.55);
  vec2 wi = floor(w);
  vec2 wf = fract(w);
  float thr = hash(b + 13.0) < 0.15 ? 1.1 : mix(0.5, 0.88, hash(b + 3.0));
  float on = step(thr, hash2(wi + b * 3.7)) * step(0.25, wf.x) * step(wf.x, 0.75) * step(0.3, wf.y) * step(wf.y, 0.7);
  vec3 lit = mix(uLit, uRim, step(0.8, hash(b + 19.0)));
  col = mix(col, lit, on * step(2.0, y) * mix(0.6, 1.0, hash(b + 29.0)) * step(y, h));
  // Extra fine, twinkling windows on the non-tower buildings.
  if (tower < 0.5 && uSparkle > 0.0) {
    vec2 w2 = vec2(x * 2.4, y * 1.3);
    vec2 wi2 = floor(w2);
    vec2 wf2 = fract(w2);
    float r = hash2(wi2 + b * 5.3);
    float thr2 = mix(0.95, 0.98, hash(b + 61.0));
    float on2 = step(thr2, r) * step(0.2, wf2.x) * step(wf2.x, 0.8) * step(0.25, wf2.y) * step(wf2.y, 0.75);
    float twinkle = 0.55 + 0.45 * sin(uTime * (1.5 + 4.0 * hash2(wi2 + 3.1)) + r * 40.0);

    vec3 lit2 = vec3(1.0, 0.92, 0.7);
    col = mix(col, lit2 * (0.8 + 0.5 * twinkle), on2 * uSparkle * step(y, h - 1.0));
  }
  // Occasional neon band across a tower.
  float neon = step(0.86, hash(b + 23.0)) * step(abs(y - h * 0.6), 0.7) * width;
  col = mix(col, uRim * 1.3, neon);
  // Glowing roofline and a faint edge on each tower.
  float roof = (1.0 - smoothstep(0.0, 1.4, h - y)) * step(y, h);
  float edge = (1.0 - smoothstep(0.0, 0.5, min(fx - 0.12, n - 0.12 - fx))) * step(y, h);
  col = mix(col, uRim, clamp(roof * 0.9 + edge * 0.35 + step(h, y) * 0.9, 0.0, 1.0));
  gl_FragColor = vec4(hueRotate(col, uHue), 1.0);
  #include <colorspace_fragment>
}
`;

const mountainFragment = /* glsl */ `
uniform float uMaxH;
uniform float uSpread;
void main() {
  float x = arcX();
  float y = height();
  float n = vnoise(vec2(x * 0.012, 0.5)) * 0.6 + vnoise(vec2(x * 0.035, 3.0)) * 0.3 + vnoise(vec2(x * 0.11, 7.0)) * 0.1;
  float ridge = abs(n - 0.5) * 2.0;
  float side = 1.0 - exp(-pow(abs(x / uSpread), 2.0));
  float h = uMaxH * (0.15 + 0.85 * ridge) * (0.1 + 0.9 * side);
  if (y > h) discard;
  float rim = 1.0 - smoothstep(0.0, 1.8, h - y);
  vec3 col = mix(uBody, uRim, rim * 0.85);
  gl_FragColor = vec4(hueRotate(col, uHue), 1.0);
  #include <colorspace_fragment>
}
`;

const cloudFragment = /* glsl */ `
uniform float uTime;
uniform float uMaxH;
uniform float uSunR;
uniform float uSunY;
uniform vec3 uYellow;
uniform vec3 uOrange;
uniform vec3 uPink;
uniform vec3 uMagenta;
void main() {
  float sx = arcX();
  float x = sx + uTime * 2.0;
  float y = height();
  float t = y / uMaxH;
  // Long thin streaks: noise stretched along the horizon, thinned into slats with height.
  float n = vnoise(vec2(x * 0.004, y * 0.22)) * 0.65 + vnoise(vec2(x * 0.013, y * 0.6)) * 0.35;
  float slat = smoothstep(0.35, 0.5, vnoise(vec2(x * 0.0015, floor(y * 0.5) * 3.1)));
  float a = smoothstep(0.52, 0.62, n) * slat * smoothstep(0.0, 0.08, t) * (1.0 - smoothstep(0.55, 1.0, t));
  if (a < 0.02) discard;
  vec3 col = mix(uLit, uRim, smoothstep(0.0, 0.7, t));

  // Clouds crossing the sun are lit from behind: they take the sun's colours (brightened) and relax to their own
  // colour with distance beyond the sun's edge. The sun is fixed at the layer's azimuth zero.
  vec2 d = vec2(sx, vPos.y - uSunY);
  float dist = length(d);
  float glow = 1.0 - smoothstep(uSunR * 0.95, uSunR * 1.8, dist);
  float g = 1.0 - clamp(d.y / uSunR, -1.0, 1.0) * 0.5 - 0.5;
  vec3 sunCol = mix(uYellow, uOrange, smoothstep(0.1, 0.45, g));
  sunCol = mix(sunCol, uPink, smoothstep(0.4, 0.7, g));
  sunCol = mix(sunCol, uMagenta, smoothstep(0.65, 0.95, g));
  sunCol = mix(sunCol, vec3(1.0, 0.9, 0.7), 0.3) * 1.2;
  col = mix(col, sunCol, glow);
  a = mix(a * 0.85, min(1.0, a * 1.4), glow);
  gl_FragColor = vec4(hueRotate(col, uHue), a);
  #include <colorspace_fragment>
}
`;

interface Layer {
  radius: number;
  height: number;
  base: number;
  order: number;
  seed: number;
  fragment: string;
  transparent: boolean;
  uniforms: Record<string, THREE.IUniform>;
}

export const SUN_DISTANCE = 700;
export const SUN_RADIUS = 75;
/** How high the sun's centre sits above the horizon, in sun radii. The part below the horizon is hidden. */
export const SUN_ELEVATION = 0.55;
const SUN_CENTRE_Y = SUN_RADIUS * SUN_ELEVATION;
const CLOUD_RADIUS = 770;

const noTowers = (): THREE.Vector3[] => [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
/** Skyscrapers on the front city layer, centred on the sun and to its left: (x offset from the sun, half width, height) in metres. */
const FRONT_TOWERS = [new THREE.Vector3(-4, 4, 80), new THREE.Vector3(-34, 3, 90), new THREE.Vector3(-62, 4, 59)];

/** Far-off backdrop bands around the horizon: cloud streaks, mountain ridges, and two layers of city skyline. */
export class Skyline {
  public readonly group = Object.assign(new THREE.Group(), { name: 'skyline' });
  /** Sun radius (metres at the sun's own distance); clouds use it to glow where they cross the disc. */
  public setSunRadius(radius: number): void {
    this.sunLayerR.value = (radius * CLOUD_RADIUS) / SUN_DISTANCE;
  }

  private readonly sunLayerR = { value: (75 * CLOUD_RADIUS) / SUN_DISTANCE };
  private readonly time = { value: 0 };

  constructor() {
    const color = (c: number): THREE.IUniform => ({ value: new THREE.Color(c) });
    const layers: Layer[] = [
      {
        // Drawn after the sun so clouds pass in front of it.
        radius: CLOUD_RADIUS, height: 190, base: 8, order: -6.5, seed: 3, fragment: cloudFragment, transparent: true,
        uniforms: {
          uMaxH: { value: 190 }, uTime: this.time, uBody: color(PALETTE.darkPurple), uRim: color(PALETTE.violet), uLit: color(PALETTE.magenta),
          uSunR: this.sunLayerR, uSunY: { value: SUN_CENTRE_Y * CLOUD_RADIUS / SUN_DISTANCE },
          uYellow: color(PALETTE.yellow), uOrange: color(PALETTE.orange), uPink: color(PALETTE.pink), uMagenta: color(PALETTE.magenta),
        },
      },
      {
        radius: 740, height: 70, base: 0, order: -6, seed: 5, fragment: mountainFragment, transparent: true,
        uniforms: { uMaxH: { value: 46 }, uSpread: { value: 260 }, uBody: color(0x1c0838), uRim: color(PALETTE.magenta), uLit: color(PALETTE.pink) },
      },
      {
        radius: 690, height: 150, base: 0, order: -5, seed: 11, fragment: cityFragment, transparent: true,
        uniforms: { uSparkle: { value: 1 }, uTime: this.time, uCell: { value: 8 }, uGap: { value: 0 }, uMinH: { value: 0 }, uMaxH: { value: 46 }, uSpread: { value: 170 }, uTowers: { value: noTowers() }, uBody: color(0x2a0f5c), uRim: color(PALETTE.periwinkle), uLit: color(PALETTE.pink) },
      },
      {
        radius: 640, height: 150, base: 0, order: -4, seed: 23, fragment: cityFragment, transparent: true,
        uniforms: { uSparkle: { value: 1 }, uTime: this.time, uCell: { value: 6 }, uGap: { value: 0.9 }, uMinH: { value: 100 }, uMaxH: { value: 58 }, uSpread: { value: 110 }, uTowers: { value: FRONT_TOWERS }, uBody: color(0x120630), uRim: color(PALETTE.blue), uLit: color(PALETTE.yellow) },
      },
    ];

    for (const l of layers) {
      const geometry = new THREE.CylinderGeometry(l.radius, l.radius, l.height, 96, 1, true);
      geometry.translate(0, l.base + l.height / 2 - 12, 0);
      const mesh = new THREE.Mesh(
        geometry,
        new THREE.ShaderMaterial({
          vertexShader: vertex,
          fragmentShader: HUE_GLSL + common + l.fragment,
          uniforms: { uHue: hueShift, uRadius: { value: l.radius }, uBase: { value: l.base }, uSeed: { value: l.seed }, ...l.uniforms },
          side: THREE.DoubleSide,
          transparent: l.transparent,
          depthWrite: false,
          depthTest: true,
        }),
      );
      mesh.renderOrder = l.order;
      mesh.frustumCulled = false;
      this.group.add(mesh);
    }
  }

  /** `azimuth` is the heading of the sun, so the skyline stays centred behind and in front of it. */
  public update(azimuth: number, dt: number): void {
    this.group.rotation.y = azimuth;
    this.time.value += dt;
  }
}
