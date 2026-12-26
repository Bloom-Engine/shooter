// Contact shade (2026-12, the desktop's photographic look): how much of the sky the ground sees next
// to things. The sun's shadow maps say nothing about an overcast sky or about the shaded side of a
// crate, and without this every prop looked set down on a photograph of the ground.
//
// One 512 x 512 map over the terrain, built at load from the world data: red is the contact shade of
// props, walls and trunks, green the shade of the tree crowns. ground.wgsl reads it as slice 1 of the
// splat array; the grass and the plants take shadeAt() into their tint when they are scattered.
// People move, so theirs is a list of soft discs in the ground's parameters (shadePeople).
//
// Perry rules: no engine calls at module scope, flat arrays written by index.
import * as W from './world-runtime';
import { terrainHeightAt } from './terrain';
import { CANOPY_R_REAL } from './camera';

export const SHADE_N = 512;
const TEX = new Array<number>(SHADE_N * SHADE_N * 2);        // slice 0: the splat map enlarged, slice 1: shade
const CONTACT = new Array<number>(SHADE_N * SHADE_N);
const CROWN = new Array<number>(SHADE_N * SHADE_N);
const READY = [0];

function span(): number { return W.TERRAIN_CELL_SIZE * W.TERRAIN_SAMPLE_COUNT; }
function left(): number { return W.TERRAIN_ORIGIN_X - W.TERRAIN_CELL_SIZE * 0.5; }
function top(): number { return W.TERRAIN_ORIGIN_Z - W.TERRAIN_CELL_SIZE * 0.5; }

function stampBox(cx: number, cz: number, hx: number, hz: number, yaw: number, reach: number, power: number): void {
  const px = span() / SHADE_N, r = Math.sqrt(hx * hx + hz * hz) + reach * 3;
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const x0 = Math.max(0, Math.floor((cx - r - left()) / px)), x1 = Math.min(SHADE_N - 1, Math.ceil((cx + r - left()) / px));
  const z0 = Math.max(0, Math.floor((cz - r - top()) / px)), z1 = Math.min(SHADE_N - 1, Math.ceil((cz + r - top()) / px));
  for (let z = z0; z <= z1; z++) {
    for (let x = x0; x <= x1; x++) {
      const wx = left() + (x + 0.5) * px - cx, wz = top() + (z + 0.5) * px - cz;
      const lx = Math.abs(c * wx - s * wz) - hx, lz = Math.abs(s * wx + c * wz) - hz;
      const ox = lx > 0 ? lx : 0, oz = lz > 0 ? lz : 0;
      const a = power * Math.exp(-Math.sqrt(ox * ox + oz * oz) / reach);
      const i = z * SHADE_N + x;
      CONTACT[i] = 1 - (1 - CONTACT[i]) * (1 - a);
    }
  }
}

function stampCrown(cx: number, cz: number, r: number): void {
  const px = span() / SHADE_N;
  const x0 = Math.max(0, Math.floor((cx - r * 1.2 - left()) / px)), x1 = Math.min(SHADE_N - 1, Math.ceil((cx + r * 1.2 - left()) / px));
  const z0 = Math.max(0, Math.floor((cz - r * 1.2 - top()) / px)), z1 = Math.min(SHADE_N - 1, Math.ceil((cz + r * 1.2 - top()) / px));
  for (let z = z0; z <= z1; z++) {
    for (let x = x0; x <= x1; x++) {
      const wx = left() + (x + 0.5) * px - cx, wz = top() + (z + 0.5) * px - cz;
      let t = (1.2 - Math.sqrt(wx * wx + wz * wz) / r) / 0.8;
      if (t <= 0) continue;
      if (t > 1) t = 1;
      const i = z * SHADE_N + x;
      CROWN[i] = 1 - (1 - CROWN[i]) * (1 - 0.62 * t * t * (3 - 2 * t));
    }
  }
}

/// Builds the map and returns the texels of both slices (packed r | g << 8 | b << 16 | a << 24).
export function buildShade(): number[] {
  const n2 = SHADE_N * SHADE_N;
  for (let i = 0; i < n2; i++) { CONTACT[i] = 0; CROWN[i] = 0; }
  for (let i = 0; i < W.MESH_COUNT; i++) {
    if (W.MESH_COLLIDER[i] !== 1) continue;
    const hy = W.MESH_COLLIDER_HY[i];
    const base = W.MESH_Y[i] - (W.MODEL_IS_BOX[W.MESH_MODEL_IDX[i]] === 1 ? hy : 0);
    const lift = base - terrainHeightAt(W.MESH_X[i], W.MESH_Z[i]);
    if (lift > 0.45) continue;                                  // an upper floor, a crate on a crate
    let reach = hy * 0.42;
    if (reach < 0.10) reach = 0.10;
    if (reach > 0.62) reach = 0.62;
    const yaw = W.MESH_YAW[i] > -999 ? W.MESH_YAW[i] * Math.PI / 180 : 0;
    stampBox(W.MESH_X[i], W.MESH_Z[i], W.MESH_COLLIDER_HX[i] * 0.94, W.MESH_COLLIDER_HZ[i] * 0.94, yaw, reach, 0.82);
  }
  for (let i = 0; i < W.FOREST_COUNT; i++) {
    const r = (W.FOREST_VAR[i] === 1 ? 0.55 : 0.24) * W.FOREST_SCALE[i];
    stampBox(W.FOREST_X[i], W.FOREST_Z[i], r, r, 0.8, 0.42, 0.72);
    stampCrown(W.FOREST_X[i], W.FOREST_Z[i], CANOPY_R_REAL[W.FOREST_VAR[i]] * W.FOREST_SCALE[i]);
  }
  READY[0] = 1;
  const sw = W.TERRAIN_SPLAT_COUNT > 0 ? W.TERRAIN_SPLAT_W : 0;
  for (let z = 0; z < SHADE_N; z++) {
    for (let x = 0; x < SHADE_N; x++) {
      const i = z * SHADE_N + x;
      TEX[n2 + i] = Math.floor(CONTACT[i] * 255) + Math.floor(CROWN[i] * 255) * 256 + 255 * 16777216;
      if (sw === 0) { TEX[i] = 0; continue; }
      let u = (x + 0.5) / SHADE_N * sw - 0.5, v = (z + 0.5) / SHADE_N * sw - 0.5;
      if (u < 0) u = 0;
      if (v < 0) v = 0;
      if (u > sw - 1.001) u = sw - 1.001;
      if (v > sw - 1.001) v = sw - 1.001;
      const u0 = Math.floor(u), v0 = Math.floor(v), tu = u - u0, tv = v - v0;
      const a = W.TERRAIN_SPLAT_DATA[v0 * sw + u0], b = W.TERRAIN_SPLAT_DATA[v0 * sw + u0 + 1];
      const c = W.TERRAIN_SPLAT_DATA[(v0 + 1) * sw + u0], d = W.TERRAIN_SPLAT_DATA[(v0 + 1) * sw + u0 + 1];
      let out = 0, k = 1;
      for (let q = 0; q < 4; q++) {
        const p = (Math.floor(a / k) % 256) * (1 - tu) * (1 - tv) + (Math.floor(b / k) % 256) * tu * (1 - tv)
                + (Math.floor(c / k) % 256) * (1 - tu) * tv + (Math.floor(d / k) % 256) * tu * tv;
        out += Math.floor(p + 0.5) * k;
        k = k * 256;
      }
      TEX[i] = out;
    }
  }
  return TEX;
}

/// What a plant at this place keeps of the light: 1 in the open (and always on the classic look).
export function shadeAt(x: number, z: number): number {
  if (READY[0] === 0) return 1;
  const px = span() / SHADE_N;
  const u = Math.floor((x - left()) / px), v = Math.floor((z - top()) / px);
  if (u < 0 || v < 0 || u >= SHADE_N || v >= SHADE_N) return 1;
  const i = v * SHADE_N + u;
  return (1 - 0.45 * CONTACT[i]) * (1 - 0.34 * CROWN[i]);
}
