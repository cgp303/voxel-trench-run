import * as THREE from 'three';
import { PALETTE } from '../config/palette.ts';
import { Rng } from '../util/Rng.ts';
import { HUE_GLSL, hueShift } from './Hue.ts';
import { HORIZON_GLSL, horizonDark } from './TrenchMaterial.ts';
import { SUN_DISTANCE, SUN_ELEVATION, SUN_RADIUS, Skyline } from './Skyline.ts';

const SKY_RADIUS = 800;
const GLOW_RADII = 4.5;

const quad = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const domeVertex = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const domeFragment = /* glsl */ `
uniform vec3 uHorizon;
uniform vec3 uTop;
varying vec3 vDir;
void main() {
  float t = smoothstep(0.0, 0.55, vDir.y);
  vec3 col = mix(uHorizon, uTop, t);
  // Ground beyond the rendered path: same darkening towards the horizon as the terrain fog, so they meet seamlessly.
  col = horizonFog(col, vDir.y);
  gl_FragColor = vec4(hueRotate(col, uHue), 1.0);
  #include <colorspace_fragment>
}
`;

const sunFragment = /* glsl */ `
uniform vec3 uYellow;
uniform vec3 uOrange;
uniform vec3 uPink;
uniform vec3 uMagenta;
uniform float uCut;
varying vec2 vUv;
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  float disc = 1.0 - smoothstep(0.985, 1.0, r);
  // Everything below the world horizon is hidden.
  if (p.y < uCut) discard;
  float g = 1.0 - (p.y * 0.5 + 0.5);
  vec3 col = mix(uYellow, uOrange, smoothstep(0.1, 0.45, g));
  col = mix(col, uPink, smoothstep(0.4, 0.7, g));
  col = mix(col, uMagenta, smoothstep(0.65, 0.95, g));
  // Horizontal gaps that get thicker towards the bottom of the sun.
  float k = clamp((0.15 - p.y) / 1.15, 0.0, 1.0);
  float gap = step(0.0, 0.15 - p.y) * step(fract(k * 7.0), 0.08 + 0.5 * k * k);
  gl_FragColor = vec4(hueRotate(col, uHue), disc * (1.0 - gap));
  #include <colorspace_fragment>
}
`;

// Orange-red haze around the sun, as if it were shining through mist: bright and orange at the disc's edge, deepening to
// red as it spreads, wider than it is tall, and hidden below the horizon. `uGlowRadii` is the plane's half-size in sun radii.
const glowFragment = /* glsl */ `
uniform vec3 uNear;
uniform vec3 uFar;
uniform float uCut;
uniform float uGlowRadii;
varying vec2 vUv;
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  if (p.y < uCut) discard;
  float rr = length(vec2(p.x * 0.8, p.y * 1.1)) * uGlowRadii;
  float edge = max(rr - 1.0, 0.0);
  float halo = exp(-edge * 1.1) * 0.85 + exp(-rr * 0.55) * 0.3;
  float a = halo * (1.0 - smoothstep(uGlowRadii * 0.45, uGlowRadii * 0.9, rr));
  vec3 col = mix(uNear, uFar, smoothstep(0.0, 2.5, edge));
  // Fade the haze out towards the horizon line instead of cutting it hard.
  a *= smoothstep(uCut, uCut + 0.12, p.y);
  gl_FragColor = vec4(hueRotate(col, uHue), a);
  #include <colorspace_fragment>
}
`;

/** Sky dome, stars, striped sun and glow. Follows the camera position (not orientation). */
export class Sky {
  public readonly group = Object.assign(new THREE.Group(), { name: 'sky' });
  private readonly sun: THREE.Group;
  private readonly skyline = new Skyline();
  /** Horizon line in each sun plane's local space; moves as the sun's scale changes. */
  private readonly discCut = { value: -SUN_ELEVATION };
  private readonly glowCut = { value: -SUN_ELEVATION / GLOW_RADII };

  constructor() {
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(SKY_RADIUS, 32, 16),
      new THREE.ShaderMaterial({
        vertexShader: domeVertex,
        fragmentShader: HUE_GLSL + HORIZON_GLSL + domeFragment,
        uniforms: {
          uHue: hueShift,
          uHorizon: { value: new THREE.Color(PALETTE.horizon) },
          uTop: { value: new THREE.Color(PALETTE.skyTop) },
          uDark: horizonDark,
        },
        side: THREE.BackSide,
        depthWrite: false,
        depthTest: false,
      }),
    );
    dome.renderOrder = -10;
    dome.frustumCulled = false;

    const stars = this.makeStars();

    const glow = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({
        vertexShader: quad,
        fragmentShader: HUE_GLSL + glowFragment,
        uniforms: {
          uHue: hueShift,
          uNear: { value: new THREE.Color(0xff7a1a) },
          uFar: { value: new THREE.Color(0xe01a2a) },
          uCut: this.glowCut,
          uGlowRadii: { value: GLOW_RADII },
        },
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: true,
      }),
    );
    glow.scale.setScalar(SUN_RADIUS * GLOW_RADII);
    glow.renderOrder = -8;

    const disc = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({
        vertexShader: quad,
        fragmentShader: HUE_GLSL + sunFragment,
        uniforms: {
          uHue: hueShift,
          uCut: this.discCut,
          uYellow: { value: new THREE.Color(PALETTE.yellow) },
          uOrange: { value: new THREE.Color(PALETTE.orange) },
          uPink: { value: new THREE.Color(PALETTE.pink) },
          uMagenta: { value: new THREE.Color(PALETTE.magenta) },
        },
        transparent: true,
        depthWrite: false,
        depthTest: true,
      }),
    );
    disc.scale.setScalar(SUN_RADIUS);
    disc.renderOrder = -7;

    this.sun = new THREE.Group();
    this.sun.add(glow, disc);
    this.sun.position.set(0, SUN_RADIUS * SUN_ELEVATION, -SUN_DISTANCE);
    this.group.add(dome, stars, this.sun, this.skyline.group);
  }

  /**
   * Sun sits on the world horizon, in the direction of the trench far ahead; it swells slightly as you travel. It is
   * kept square-on to the camera's heading and shrunk by the off-axis angle, so it keeps its shape across the screen.
   */
  public update(
    cameraPos: THREE.Vector3,
    travelled: number,
    lookAhead: THREE.Vector3,
    dt = 0,
    camYaw = 0,
  ): void {
    this.group.position.copy(cameraPos);
    const dx = lookAhead.x - cameraPos.x;
    const dz = lookAhead.z - cameraPos.z;
    const len = Math.hypot(dx, dz) || 1;
    this.sun.position.set((dx / len) * SUN_DISTANCE, SUN_RADIUS * SUN_ELEVATION, (dz / len) * SUN_DISTANCE);
    this.sun.rotation.set(0, camYaw, 0);
    // Camera looks along (-sin yaw, -cos yaw) in the horizontal plane.
    const cosOff = Math.max(0.25, (-Math.sin(camYaw) * dx - Math.cos(camYaw) * dz) / len);
    const scale = (1 + Math.min(travelled / 20000, 0.3)) * cosOff;
    this.sun.scale.setScalar(scale);
    this.discCut.value = -SUN_ELEVATION / scale;
    this.glowCut.value = -SUN_ELEVATION / (scale * GLOW_RADII);
    const growth = SUN_RADIUS * (1 + Math.min(travelled / 20000, 0.3));
    this.skyline.setSunRadius(growth);
    this.skyline.update(Math.atan2(-dx, -dz), dt);
  }

  private makeStars(): THREE.Points {
    const rng = new Rng(7);
    const count = 450;
    const pos = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const y = rng.range(0.05, 1);
      const a = rng.range(0, Math.PI * 2);
      const rad = Math.sqrt(1 - y * y);
      pos[i * 3] = Math.cos(a) * rad * SKY_RADIUS * 0.95;
      pos[i * 3 + 1] = y * SKY_RADIUS * 0.95;
      pos[i * 3 + 2] = Math.sin(a) * rad * SKY_RADIUS * 0.95;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const stars = new THREE.Points(
      geo,
      new THREE.PointsMaterial({ color: 0xffffff, size: 2, sizeAttenuation: false, fog: false, depthWrite: false, depthTest: false }),
    );
    stars.renderOrder = -9;
    stars.frustumCulled = false;
    return stars;
  }
}
