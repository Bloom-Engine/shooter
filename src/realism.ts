// The desktop's photographic look (2026-12, taken over from Home Stretch's src/realism.ts).
//
// What it changes: the ground, the house, the grass and the plants get shaders that light them the
// way the engine lights the Trooper and the creatures (assets/materials/real/*.wgsl: one sun with
// its real strength, measured roughness and occlusion, the same lamps); the sky is a photograph
// (assets/env/real/<arena>.hdr, tools/gen/photo_sky.py) and the only fill light; and the lens
// loses its film grain and most of its sharpening.
//
// Phones, the TVs and the browser keep the lighter shaders in assets/materials, and so does a
// desktop started with `--classic 1`, which is the A/B.
//
// Per arena, from the world's `look` entity (tools/gen/set_look.py): real_sun (the sun against a
// sky of 1), real_env, real_key (auto exposure), real_fog, real_shafts, real_sat, real_vignette, real_leaf_*.
//
// Perry rules: no engine calls at module scope, state in the const object.
import {
  readFile, fileExists, setEnvClearFromHdr, setEnvIntensity, setAutoExposureKey, setColorGrade, setFilmGrain,
  setVignette, setSunShaftReach, setTaaOutlineHistory, setCasStrength, setCutoutReconstruction, setSunAngularDiameter, setLeafTransmission,
  setShadowCascadeStaggerPeriod, setBloomIntensity, setSsrViewFix, setTonemap, setColorSaturation,
} from 'bloom/core';
import {
  setAmbientLight, setDirectionalLight, setCutoutEnvSpecular, setCutoutEdgeFade, setTextureArrayAnisotropy,
} from 'bloom/models';
import * as W from './world-runtime';

export const REAL = { on: false, common: '' };

function skyPath(): string { return 'assets/env/real/' + W.WORLD_ID + '.hdr'; }

/// Once, after initWindow and before any material is compiled.
export function initRealism(wanted: boolean): void {
  REAL.on = wanted && fileExists('assets/materials/real/common.wgsl') && fileExists(skyPath());
  if (!REAL.on) return;
  REAL.common = readFile('assets/materials/real/common.wgsl') + '\n';
  setTextureArrayAnisotropy(4);
  console.log('[real] photographic look on');
}

/// A shader of the look, with the shared light in front of it.
export function realSource(name: string): string {
  return REAL.common + readFile('assets/materials/real/' + name + '.wgsl');
}

/// Sky, sun, exposure and lens: after main.ts's own settings for the arena, which it replaces.
export function realLook(): void {
  if (!REAL.on) return;
  setEnvClearFromHdr(skyPath());
  setEnvIntensity(W.lookNum('real_env', 1.0));
  setAmbientLight({ r: 170, g: 190, b: 225, a: 255 }, W.lookNum('real_ambient', 0.03));
  setDirectionalLight({ x: W.ENV_SUN_DIR_X, y: W.ENV_SUN_DIR_Y, z: W.ENV_SUN_DIR_Z },
    { r: Math.floor(W.ENV_SUN_R * 255), g: Math.floor(W.ENV_SUN_G * 255), b: Math.floor(W.ENV_SUN_B * 255), a: 255 },
    W.lookNum('real_sun', 9.0));
  // 0: plain four-tap shadows. A sun of its real size (0.53) costs twenty taps a pixel, a third of the
  // frame on an integrated GPU, and its random turn per shadow texel crawls in grass.
  const sunSize = W.lookNum('real_sun_size', 0);
  setSunAngularDiameter(sunSize);
  setAutoExposureKey(W.lookNum('real_key', 0.14));
  setTonemap(1);
  setColorSaturation(W.lookNum('real_sat', 1.0));
  setColorGrade('assets/env/real/grade.png', W.lookNum('real_grade', 1.0));
  setBloomIntensity(0.05);
  // The sun's rays are lit air: thick over the tree line, thin over a figure three metres away.
  setSunShaftReach(W.lookNum('real_shaft_reach', 30));
  setTaaOutlineHistory(true);   // grass and leaf edges stay whole while the camera walks
  setCasStrength(0.4);
  setShadowCascadeStaggerPeriod(3);
  setSsrViewFix(true);
}

/// After the trees are loaded: leaves let light through, and a leaf in a crown mirrors other
/// leaves, not the whole sky.
export function realFoliage(): void {
  if (!REAL.on) return;
  // Measured leaves pass on about as much red as green and some blue; the engine's thin-leaf default
  // and the 0.34 / 0.40 / 0.08 used here first lit every crown neon.
  setLeafTransmission('leaves', W.lookNum('real_leaf_r', 0.20), W.lookNum('real_leaf_g', 0.23), W.lookNum('real_leaf_b', 0.10));
  setCutoutEnvSpecular(0.12);
  setCutoutReconstruction(W.lookNum('real_leaf_recon', 1));
  // A card seen edge on is a long smear of leaves. One threshold for every pixel: the classic look's
  // checkerboard between two thresholds crawled as the crown swayed.
  const edge = W.lookNum('real_leaf_edge', 0.30);
  setCutoutEdgeFade(edge, edge);
}

/// The lens, after main.ts has set its own.
export function realLens(): void {
  if (!REAL.on) return;
  setFilmGrain(0);
  setVignette(W.lookNum('real_vignette', 0.18), 0.7);
}
