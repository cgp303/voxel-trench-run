import * as THREE from 'three';

/** Objects on this layer glow: they are also drawn in the separate bloom pass. */
export const BLOOM_LAYER = 1;

/** Puts an object (and, if `deep`, everything under it) on the bloom layer while keeping it on the normal layer. */
export function glows<T extends THREE.Object3D>(object: T, deep = true): T {
  if (deep) object.traverse((o) => o.layers.enable(BLOOM_LAYER));
  else object.layers.enable(BLOOM_LAYER);
  return object;
}
