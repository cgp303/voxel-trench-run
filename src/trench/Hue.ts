/** Shared hue rotation (radians) applied by every shader, so the whole palette shifts together. */
export const hueShift = { value: 0 };

/** Rotates rgb around the grey axis, which keeps hue differences between colours constant. */
export const HUE_GLSL = /* glsl */ `
uniform float uHue;
vec3 hueRotate(vec3 c, float a) {
  float cs = cos(a);
  float sn = sin(a);
  vec3 k = vec3(0.57735);
  return c * cs + cross(k, c) * sn + k * dot(k, c) * (1.0 - cs);
}
`;
