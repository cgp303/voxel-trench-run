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
void main() {
  float x = arcX();
  float y = height();
  float cell = floor(x / uCell);
  float f = fract(x / uCell);
  float r = hash(cell);
  float envelope = exp(-pow(abs(x / uSpread), 2.0));
  float h = uMaxH * (0.12 + 0.88 * pow(r, 2.4)) * envelope;
  float spire = step(0.95, hash(cell + 91.0)) * exp(-pow(abs(x / uSpread), 2.0));
  float inSpire = step(0.3, f) * step(f, 0.7);
  h = mix(h, uMaxH * 1.5, spire * inSpire);
  float width = step(0.1, f) * step(f, 0.9);
  float setback = step(0.8, hash(cell + 17.0)) * step(0.5, f);
  h *= 1.0 - 0.18 * setback;
  float solid = width * step(y, h) * step(1.0, h) * step(0.0, y + 20.0);
  if (solid < 0.5) discard;

  vec3 col = uBody;
  // Lit windows on a coarse grid.
  vec2 w = vec2(x * 1.1, y * 0.55);
  vec2 wi = floor(w);
  vec2 wf = fract(w);
  float on = step(0.72, hash2(wi + cell * 3.7)) * step(0.25, wf.x) * step(wf.x, 0.75) * step(0.3, wf.y) * step(wf.y, 0.7);
  col = mix(col, uLit, on * step(2.0, y) * 0.9);
  // Glowing roofline and a faint edge on each tower.
  float roof = 1.0 - smoothstep(0.0, 1.4, h - y);
  float edge = (1.0 - smoothstep(0.0, 0.5, min(f - 0.1, 0.9 - f)));
  col = mix(col, uRim, clamp(roof * 0.9 + edge * 0.35, 0.0, 1.0));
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
void main() {
  float x = arcX() + uTime * 2.0;
  float y = height();
  float t = y / uMaxH;
  // Long thin streaks: noise stretched along the horizon, thinned into slats with height.
  float n = vnoise(vec2(x * 0.004, y * 0.22)) * 0.65 + vnoise(vec2(x * 0.013, y * 0.6)) * 0.35;
  float slat = smoothstep(0.35, 0.5, vnoise(vec2(x * 0.0015, floor(y * 0.5) * 3.1)));
  float a = smoothstep(0.52, 0.62, n) * slat * smoothstep(0.0, 0.08, t) * (1.0 - smoothstep(0.55, 1.0, t));
  if (a < 0.02) discard;
  vec3 col = mix(uLit, uRim, smoothstep(0.0, 0.7, t));
  gl_FragColor = vec4(hueRotate(col, uHue), a * 0.85);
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

/** Far-off backdrop bands around the horizon: cloud streaks, mountain ridges, and two layers of city skyline. */
export class Skyline {
  public readonly group = new THREE.Group();
  private readonly time = { value: 0 };

  constructor() {
    const color = (c: number): THREE.IUniform => ({ value: new THREE.Color(c) });
    const layers: Layer[] = [
      {
        radius: 770, height: 190, base: 8, order: -9, seed: 3, fragment: cloudFragment, transparent: true,
        uniforms: { uMaxH: { value: 190 }, uTime: this.time, uBody: color(PALETTE.darkPurple), uRim: color(PALETTE.violet), uLit: color(PALETTE.magenta) },
      },
      {
        radius: 740, height: 70, base: 0, order: -6, seed: 5, fragment: mountainFragment, transparent: true,
        uniforms: { uMaxH: { value: 46 }, uSpread: { value: 260 }, uBody: color(0x1c0838), uRim: color(PALETTE.magenta), uLit: color(PALETTE.pink) },
      },
      {
        radius: 690, height: 150, base: 0, order: -5, seed: 11, fragment: cityFragment, transparent: true,
        uniforms: { uCell: { value: 8 }, uMaxH: { value: 46 }, uSpread: { value: 170 }, uBody: color(0x2a0f5c), uRim: color(PALETTE.periwinkle), uLit: color(PALETTE.pink) },
      },
      {
        radius: 640, height: 150, base: 0, order: -4, seed: 23, fragment: cityFragment, transparent: true,
        uniforms: { uCell: { value: 6 }, uMaxH: { value: 58 }, uSpread: { value: 110 }, uBody: color(0x120630), uRim: color(PALETTE.blue), uLit: color(PALETTE.yellow) },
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
