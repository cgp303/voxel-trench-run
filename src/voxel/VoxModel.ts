import * as THREE from 'three';

/** A MagicaVoxel model: a dense grid of palette indices (0 = empty), indexed x + sx * (y + sy * z). */
export interface VoxModel {
  sx: number;
  sy: number;
  sz: number;
  cells: Uint8Array;
  /** Palette indexed by colour index (1-255); entry 0 is unused. Components are 0-255 sRGB. */
  palette: Array<[number, number, number]>;
  count: number;
}

export async function loadVox(url: string): Promise<VoxModel> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load ${url}: ${res.status}`);
  return parseVox(await res.arrayBuffer());
}

export function parseVox(buffer: ArrayBuffer): VoxModel {
  const dv = new DataView(buffer);
  const tag = (p: number): string => String.fromCharCode(dv.getUint8(p), dv.getUint8(p + 1), dv.getUint8(p + 2), dv.getUint8(p + 3));
  if (tag(0) !== 'VOX ') throw new Error('Not a .vox file');

  let sx = 0, sy = 0, sz = 0;
  let voxels: Uint8Array | null = null;
  const palette: Array<[number, number, number]> = [[0, 0, 0]];
  for (let i = 1; i < 256; i++) palette.push([200, 200, 200]);

  // The first chunk is MAIN (12 byte header, children follow); every other chunk is skipped by its own length.
  let p = 20;
  while (p + 12 <= buffer.byteLength) {
    const id = tag(p);
    const size = dv.getUint32(p + 4, true);
    const body = p + 12;
    if (id === 'SIZE' && sx === 0) {
      sx = dv.getInt32(body, true);
      sy = dv.getInt32(body + 4, true);
      sz = dv.getInt32(body + 8, true);
    } else if (id === 'XYZI' && !voxels) {
      const n = dv.getUint32(body, true);
      voxels = new Uint8Array(buffer, body + 4, n * 4);
    } else if (id === 'RGBA') {
      // Palette entry i holds colour index i + 1.
      for (let i = 0; i < 255; i++) palette[i + 1] = [dv.getUint8(body + i * 4), dv.getUint8(body + i * 4 + 1), dv.getUint8(body + i * 4 + 2)];
    }
    p = body + size + dv.getUint32(p + 8, true);
  }
  if (!voxels || sx === 0) throw new Error('.vox file has no model');

  const cells = new Uint8Array(sx * sy * sz);
  let count = 0;
  for (let i = 0; i < voxels.length; i += 4) {
    const x = voxels[i], y = voxels[i + 1], z = voxels[i + 2];
    if (x >= sx || y >= sy || z >= sz) continue;
    cells[x + sx * (y + sy * z)] = voxels[i + 3];
    count++;
  }
  return { sx, sy, sz, cells, palette, count };
}

/** Where model axes land in game space: width (vox y) is x, up (vox z) is y, and the model's length axis (vox x) is z. */
export interface VoxOrientation {
  /** True if the nose is at the highest vox x; it is placed towards -z, the direction of flight. */
  noseAtHighX: boolean;
}

const LIGHT = new THREE.Vector3(0.35, 0.8, 0.5).normalize();

/** Palette colour (sRGB) that marks gun muzzles in a model. */
export const MUZZLE_COLOUR: [number, number, number] = [255, 0, 255];

/**
 * Finds the muzzle markers (voxels of MUZZLE_COLOUR), removes them from the model so they are not drawn, and returns each
 * connected group's centre in game space (same scale and orientation as meshVox). Call it before meshVox.
 */
export function extractMuzzles(
  model: VoxModel,
  voxelSize: number,
  orient: VoxOrientation,
  colour: [number, number, number] = MUZZLE_COLOUR,
  remove = true,
): THREE.Vector3[] {
  const marker = new Set<number>();
  model.palette.forEach(([r, g, b], i) => {
    if (i > 0 && r === colour[0] && g === colour[1] && b === colour[2]) marker.add(i);
  });
  const flip = orient.noseAtHighX ? 1 : -1;
  const out: THREE.Vector3[] = [];
  if (marker.size === 0) return out;

  const seen = new Uint8Array(model.cells.length);
  const index = (x: number, y: number, z: number): number => x + model.sx * (y + model.sy * z);
  for (let z0 = 0; z0 < model.sz; z0++) {
    for (let y0 = 0; y0 < model.sy; y0++) {
      for (let x0 = 0; x0 < model.sx; x0++) {
        const start = index(x0, y0, z0);
        if (seen[start] || !marker.has(model.cells[start])) continue;
        // Flood fill over face-adjacent marker voxels, averaging their centres.
        let sum = [0, 0, 0];
        let n = 0;
        const stack = [[x0, y0, z0]];
        seen[start] = 1;
        while (stack.length > 0) {
          const [x, y, z] = stack.pop()!;
          sum = [sum[0] + x + 0.5, sum[1] + y + 0.5, sum[2] + z + 0.5];
          n++;
          if (remove) model.cells[index(x, y, z)] = 0;
          for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
            const nx = x + dx, ny = y + dy, nz = z + dz;
            if (nx < 0 || ny < 0 || nz < 0 || nx >= model.sx || ny >= model.sy || nz >= model.sz) continue;
            const k = index(nx, ny, nz);
            if (seen[k] || !marker.has(model.cells[k])) continue;
            seen[k] = 1;
            stack.push([nx, ny, nz]);
          }
        }
        const [cx, cy, cz] = sum.map((v) => v / n);
        out.push(new THREE.Vector3((cy - model.sy / 2) * voxelSize, (cz - model.sz / 2) * voxelSize, -flip * (cx - model.sx / 2) * voxelSize));
      }
    }
  }
  return out;
}

/**
 * Greedy-meshed geometry of the model, centred on its bounding box and scaled by `voxelSize` metres per voxel. Faces get a
 * fixed directional shade baked into the vertex colour because the scene has no lights.
 */
export function meshVox(model: VoxModel, voxelSize: number, orient: VoxOrientation): THREE.BufferGeometry {
  const dims = [model.sx, model.sy, model.sz];
  const flip = orient.noseAtHighX ? 1 : -1;
  // Voxel-space point -> game space (see VoxOrientation).
  const map = (x: number, y: number, z: number, out: THREE.Vector3): THREE.Vector3 =>
    out.set(
      (y - model.sy / 2) * voxelSize,
      (z - model.sz / 2) * voxelSize,
      -flip * (x - model.sx / 2) * voxelSize,
    );

  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const col = new THREE.Color();
  const pts = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const nrm = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();

  const at = (c: number[]): number =>
    c[0] < 0 || c[1] < 0 || c[2] < 0 || c[0] >= dims[0] || c[1] >= dims[1] || c[2] >= dims[2]
      ? 0
      : model.cells[c[0] + dims[0] * (c[1] + dims[1] * c[2])];

  for (let d = 0; d < 3; d++) {
    const a = (d + 1) % 3;
    const b = (d + 2) % 3;
    const mask = new Uint8Array(dims[a] * dims[b]);
    for (const dir of [1, -1]) {
      for (let slice = 0; slice < dims[d]; slice++) {
        mask.fill(0);
        const c = [0, 0, 0];
        for (let j = 0; j < dims[b]; j++) {
          for (let i = 0; i < dims[a]; i++) {
            c[d] = slice; c[a] = i; c[b] = j;
            const colour = at(c);
            if (!colour) continue;
            c[d] = slice + dir;
            if (at(c) === 0) mask[i + dims[a] * j] = colour;
          }
        }

        for (let j = 0; j < dims[b]; j++) {
          for (let i = 0; i < dims[a]; i++) {
            const colour = mask[i + dims[a] * j];
            if (!colour) continue;
            let w = 1;
            while (i + w < dims[a] && mask[i + w + dims[a] * j] === colour) w++;
            let h = 1;
            grow: while (j + h < dims[b]) {
              for (let k = 0; k < w; k++) if (mask[i + k + dims[a] * (j + h)] !== colour) break grow;
              h++;
            }
            for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) mask[i + x + dims[a] * (j + y)] = 0;

            const plane = dir > 0 ? slice + 1 : slice;
            const corners = [[i, j], [i + w, j], [i + w, j + h], [i, j + h]];
            corners.forEach(([ca, cb], n) => {
              const v = [0, 0, 0];
              v[d] = plane; v[a] = ca; v[b] = cb;
              map(v[0], v[1], v[2], pts[n]);
            });
            // Face normal: the unit axis step, mapped like a direction.
            nrm.set(d === 1 ? dir : 0, d === 2 ? dir : 0, d === 0 ? -flip * dir : 0);

            const shade = 0.55 + 0.45 * Math.max(0, nrm.dot(LIGHT));
            const [r, g, bl] = model.palette[colour];
            col.setRGB(r / 255, g / 255, bl / 255, THREE.SRGBColorSpace);

            const base = positions.length / 3;
            for (let n = 0; n < 4; n++) {
              positions.push(pts[n].x, pts[n].y, pts[n].z);
              normals.push(nrm.x, nrm.y, nrm.z);
              colors.push(col.r * shade, col.g * shade, col.b * shade);
            }
            e1.subVectors(pts[1], pts[0]);
            e2.subVectors(pts[3], pts[0]);
            if (e1.cross(e2).dot(nrm) > 0) indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
            else indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
          }
        }
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();
  return geometry;
}
