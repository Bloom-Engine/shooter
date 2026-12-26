// Puts a scan's measured roughness and occlusion into its normal slice (2026-12, the desktop's
// physically based ground and house): x and y stay in red and green, blue carries roughness and
// alpha occlusion. The shaders rebuild z. A missing 'arm' map gives 0.9 / 1, a plain matt surface.
import { existsSync } from 'fs';
import { loadRgbaExact } from './imgutil';

export function packArm(normal: Uint8Array, id: string, size: number): Uint8Array {
  const p = `assets/textures/external/${id}/${id}_arm_2k.jpg`;
  const arm = existsSync(p) ? loadRgbaExact(p, size).rgba : null;
  const out = new Uint8Array(normal);
  for (let i = 0; i < size * size; i++) {
    out[i * 4 + 2] = arm ? arm[i * 4 + 1] : 230;
    // never 0: an image tool that drops the colour under full transparency would lose the normal
    out[i * 4 + 3] = arm ? Math.max(8, arm[i * 4]) : 255;
  }
  return out;
}
