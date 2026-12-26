// The river of the photographic look (src/realism.ts): a slow lowland stream. The geometry, the flow
// field and the refraction are assets/materials/water.wgsl; what differs is the light. The body
// colour is what the water scatters back of the light that reaches it, not a fixed teal; the
// surface mirrors the sky and the trees by Fresnel alone, and there is no painted foam but a thin
// broken line where the current drags on a bank or a stone. common.wgsl is joined in front.
struct WaterParams {
  // Tier 4 layout: separate Beer-Lambert absorption coefficient
  // from the deep-water colour. Red absorbs fastest, blue slowest
  // → typical absorption is something like (0.55, 0.10, 0.05).
  // `deep_tint` is the asymptotic colour at full extinction
  // (greenish-blue for natural water).
  absorption: vec4<f32>,  // xyz extinction per metre, w unused
  deep_tint:  vec4<f32>,  // xyz deep colour, w unused
  knobs:      vec4<f32>,  // x = foam, y = rim, z = sky LOD, w = micro_normal_strength
};
@group(2) @binding(11) var<uniform> water_params: WaterParams;

struct VsOut {
  @invariant @builtin(position) clip_pos: vec4<f32>,
  @location(0) world_pos:    vec3<f32>,
  @location(1) world_normal: vec3<f32>,
  // Phase 3.3: xy = unit flow direction in world XZ (from the mesh's vertex colour, so one shader
  // serves a river along X and one along Z), z = 0 at the bank edge of the mesh .. 1 mid-channel.
  @location(2) flow_bank:    vec3<f32>,
};

// Flow frame: x = metres downstream, y = metres across.
fn to_flow(p: vec2<f32>, f: vec2<f32>) -> vec2<f32> {
  return vec2<f32>(p.x * f.x + p.y * f.y, -p.x * f.y + p.y * f.x);
}
fn from_flow(q: vec2<f32>, f: vec2<f32>) -> vec2<f32> {
  return vec2<f32>(q.x * f.x - q.y * f.y, q.x * f.y + q.y * f.x);
}

// Round-9 — shared value noise. Used by the vertex stage (wave-amplitude
// patches) and the fragment stage (flow-advected micro detail).
fn hash21(p: vec2<f32>) -> f32 {
  return fract(sin(dot(p, vec2<f32>(127.1, 311.7))) * 43758.5453);
}
fn vnoise(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = hash21(i);
  let b = hash21(i + vec2<f32>(1.0, 0.0));
  let c = hash21(i + vec2<f32>(0.0, 1.0));
  let d = hash21(i + vec2<f32>(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
fn vnoise_grad(p: vec2<f32>) -> vec2<f32> {
  let e = 0.30;
  let n0 = vnoise(p);
  return vec2<f32>(vnoise(p + vec2<f32>(e, 0.0)) - n0,
                   vnoise(p + vec2<f32>(0.0, e)) - n0) / e;
}

fn gerstner(
  pos: vec2<f32>, dir: vec2<f32>, wavelength: f32,
  steepness: f32, time: f32,
  tangent_accum:  ptr<function, vec3<f32>>,
  binormal_accum: ptr<function, vec3<f32>>,
) -> vec3<f32> {
  let k = 6.28318 / wavelength;
  let c = sqrt(9.81 / k);
  let f = k * (dot(dir, pos) - c * time);
  let a = steepness / k;
  let cos_f = cos(f);
  let sin_f = sin(f);
  (*tangent_accum) = (*tangent_accum) + vec3<f32>(
    -dir.x * dir.x * steepness * sin_f,
     dir.x * steepness * cos_f,
    -dir.x * dir.y * steepness * sin_f,
  );
  (*binormal_accum) = (*binormal_accum) + vec3<f32>(
    -dir.x * dir.y * steepness * sin_f,
     dir.y * steepness * cos_f,
    -dir.y * dir.y * steepness * sin_f,
  );
  return vec3<f32>(dir.x * a * cos_f, a * sin_f, dir.y * a * cos_f);
}

@vertex
fn vs_main(in: VertexInput) -> VsOut {
  var out: VsOut;
  var local = in.position;
  let fdir = normalize(in.color.gb * 2.0 - vec2<f32>(1.0));
  let bank = in.color.r;
  // Everything below runs in the flow frame (x downstream), then turns back to world.
  let world_xz = to_flow((draw.model * vec4<f32>(local, 1.0)).xz, fdir);
  // Round-9 — river-flow rework. The old three-wave set was open-ocean
  // styled: mixed directions, full gravity-dispersion speed, perfectly
  // periodic — on a 5 m river it read as a fast train of stripes marching
  // on rails. Three changes:
  //   (1) waves run mostly DOWNSTREAM (+X, the river axis) with small
  //       cross components, like current-driven chop;
  //   (2) the wave clock runs at 0.55× — river chop doesn't travel at
  //       ocean-swell dispersion speed;
  //   (3) a slow drifting value-noise field modulates amplitude, so
  //       crests swell and die in patches instead of a fixed train.
  let t = frame.time * 0.55;
  // Phase 3.3: the swell dies toward the banks and is lower overall. At full height a crest
  // stood 0.28 m proud of a 5 m river and cut the bank in a sawtooth along the mesh edge.
  let amp_field = (0.45 + 1.0 * vnoise(world_xz * vec2<f32>(0.10, 0.28)
                                       + vec2<f32>(-t * 0.22, 0.0))) * 0.22 * bank;
  var tangent  = vec3<f32>(1.0, 0.0, 0.0);
  var binormal = vec3<f32>(0.0, 0.0, 1.0);
  var disp = gerstner(world_xz, normalize(vec2<f32>( 1.0,  0.18)), 6.0, 0.20 * amp_field, t, &tangent, &binormal);
  disp = disp + gerstner(world_xz, normalize(vec2<f32>( 1.0, -0.42)), 3.2, 0.16 * amp_field, t, &tangent, &binormal);
  disp = disp + gerstner(world_xz, normalize(vec2<f32>( 0.55, 0.85)), 1.9, 0.10 * amp_field, t, &tangent, &binormal);
  let nf = normalize(cross(binormal, tangent));
  let dxz = from_flow(disp.xz, fdir);
  let nxz = from_flow(nf.xz, fdir);
  local = local + vec3<f32>(dxz.x, disp.y, dxz.y);
  let normal = vec3<f32>(nxz.x, nf.y, nxz.y);
  out.flow_bank = vec3<f32>(fdir, bank);
  let world  = draw.model * vec4<f32>(local, 1.0);
  out.world_pos    = world.xyz;
  out.world_normal = normalize((draw.model * vec4<f32>(normal, 0.0)).xyz);
  out.clip_pos     = view.view_proj * world;
  return out;
}

// Tier 4 — sub-metre normal perturbation in the FRAGMENT, not
// the vertex. Lets the surface read as crinkled at close range
// without needing dense tessellation.
// Round-9 — the old version was three fixed sin lobes: a perfectly
// periodic interference grid and the biggest "predictable" tell at
// close range. Replaced with value-noise gradients advected DOWNSTREAM
// with the current, sampled at two phases half a cycle apart and
// cross-faded (flow-map trick) so the advection never visibly stretches
// or snaps back. Anisotropic frequencies — lower along X than Z — make
// the detail read as elongated current streaks, not isotropic dimples.
fn micro_normal(world_xz: vec2<f32>, t: f32) -> vec3<f32> {   // in and out in the flow frame
  let flow  = vec2<f32>(1.35, 0.10);   // surface current, m/s (+X downstream)
  let cyc   = 2.6;                      // seconds per advection cycle
  let ph_a  = fract(t / cyc);
  let ph_b  = fract(t / cyc + 0.5);
  let blend = abs(ph_a * 2.0 - 1.0);    // 1 exactly when phase A resets
  let uv_a  = world_xz - flow * (ph_a * cyc);
  let uv_b  = world_xz - flow * (ph_b * cyc) + vec2<f32>(19.7, 7.3);
  let aniso = vec2<f32>(1.1, 3.0);      // stretch features along the flow
  let g_a = vnoise_grad(uv_a * aniso) * 0.7
          + vnoise_grad(uv_a * aniso * 2.6 + vec2<f32>(5.2, 1.3)) * 0.3;
  let g_b = vnoise_grad(uv_b * aniso) * 0.7
          + vnoise_grad(uv_b * aniso * 2.6 + vec2<f32>(5.2, 1.3)) * 0.3;
  let g = mix(g_a, g_b, blend);
  return normalize(vec3<f32>(-g.x, 4.0, -g.y));  // bias toward +Y
}

// Round-3 — bilinear sample of the impulse field. The field is a
// non-filterable R32Float at 0.5 m/texel; the nearest-neighbour
// textureLoad the shader used before rendered every splat as hard
// half-metre squares (the "pixelated fading" while wading). wgpu
// won't filter R32Float, so the 2×2 lerp is done by hand.
fn sample_impulse(world_xz: vec2<f32>) -> f32 {
  let dims = vec2<f32>(textureDimensions(impulse_tex));
  let uv   = clamp(world_xz / 128.0 + vec2<f32>(0.5), vec2<f32>(0.0), vec2<f32>(1.0));
  let p    = uv * dims - vec2<f32>(0.5);
  let base = vec2<i32>(floor(p));
  let f    = p - floor(p);
  let hi   = vec2<i32>(dims) - vec2<i32>(1);
  let lo   = vec2<i32>(0);
  let v00  = textureLoad(impulse_tex, clamp(base,                    lo, hi), 0).r;
  let v10  = textureLoad(impulse_tex, clamp(base + vec2<i32>(1, 0),  lo, hi), 0).r;
  let v01  = textureLoad(impulse_tex, clamp(base + vec2<i32>(0, 1),  lo, hi), 0).r;
  let v11  = textureLoad(impulse_tex, clamp(base + vec2<i32>(1, 1),  lo, hi), 0).r;
  return mix(mix(v00, v10, f.x), mix(v01, v11, f.x), f.y);
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  // Round-3 — impulse splashes agitate the surface: they boost the
  // micro-normal weight locally (chop where something disturbed the
  // water) instead of painting flat white (the old 85% white mix).
  let imp      = clamp(sample_impulse(in.world_pos.xz), 0.0, 1.0);

  // Tier 4 — perturb the per-vertex normal with a fragment-level
  // micro-normal so close-range water reads as crinkled.
  let fdir     = normalize(in.flow_bank.xy);
  let q        = to_flow(in.world_pos.xz, fdir);
  let micro_f  = micro_normal(q, frame.time);
  let micro_xz = from_flow(micro_f.xz, fdir);
  let micro    = vec3<f32>(micro_xz.x, micro_f.y, micro_xz.y);
  let n_base   = normalize(in.world_normal);
  let micro_w  = clamp(water_params.knobs.w + imp * 0.45, 0.0, 0.8);
  let n        = normalize(mix(n_base, micro, micro_w));
  let v        = normalize(view.camera_pos.xyz - in.world_pos);

  // Round-2 fix: derive screen UV from the fragment position instead of
  // a per-vertex perspective-divided varying — the varying interpolates
  // linearly across the 1 m grid cells and lands on the wrong snapshot
  // texel at grazing distances, exactly where the look was worst.
  // @builtin(position) in the fragment stage is window pixels at the
  // render extent, which is also the snapshot resolution.
  let scr_dims  = vec2<f32>(textureDimensions(scene_color_tex));
  let screen_uv = in.clip_pos.xy / scr_dims;

  // Phase 4c — shoreline fade. Compute depth + water column FIRST
  // so Tier 4's Beer-Lambert absorption can use it.
  //
  // Round-3 fix: do NOT unproject through view.inv_proj — the engine's
  // perspective is GL-convention and mat4_invert of it produces garbage
  // unprojections (the same failure that collapsed the shadow cascades;
  // see docs/shadow-cascade-and-ssao-fixes.md). The column this block
  // used to compute was ~0 everywhere, which silently zeroed the
  // absorption, caustics, shore fade AND the old rim — a root cause of
  // the uniform "milk film" look. Instead linearize the two depths
  // straight from the projection constants:
  //   z_clip = A·z_view + B·w,  w_clip = -z_view
  //   → z_view = -B / (d + A),  A = proj[2][2], B = proj[3][2]
  // (The ABI's linearize_depth helper remaps d*2-1 first, which is
  // wrong for this engine's depth range — don't use it here.)
  let depth_ix   = vec2<i32>(in.clip_pos.xy);
  let scene_d    = textureLoad(scene_depth_tex, depth_ix, 0);
  let proj_a     = view.proj[2][2];
  let proj_b     = view.proj[3][2];
  let floor_z    = -proj_b / (scene_d + proj_a);
  let surf_z     = -proj_b / (in.clip_pos.z + proj_a);
  // Both z are negative (camera looks down -Z); bed is farther → more
  // negative → column = surf - floor > 0 metres of water along the ray.
  let column     = max(surf_z - floor_z, 0.0);

  // Refraction — perturb screen UV by wave normal xz; the offset
  // scales with column so deep water bends light more.
  let refr_offset = clamp(column * 0.05, 0.0, 0.06);
  let refract_uv  = clamp(screen_uv + n.xz * refr_offset, vec2<f32>(0.001), vec2<f32>(0.999));
  var refracted   = textureSampleLevel(scene_color_tex, scene_color_samp, refract_uv, 0.0).rgb;

  // Caustics — sun-rays focused on the river bed by the wavy water
  // surface above. Three sin lobes at different angles + speeds
  // combine into a moving interference pattern; max() creates
  // sharp bright lines instead of soft blobs. Modulated by column
  // so dry land never gets caustics, and faded at extreme depth
  // where in real water diffraction would scatter them.
  // Round-9: the pattern drifts downstream with the current and its
  // internal clock runs slower — matches the calmer wave system.
  let cp = q - vec2<f32>(frame.time * 0.9, 0.0);
  let ct = frame.time * 0.6;
  let s1 = sin((cp.x + cp.y) * 3.7 + ct * 1.2);
  let s2 = sin((cp.x - cp.y) * 5.1 + ct * 0.9);
  let s3 = sin( cp.x          * 4.3 + ct * 1.5);
  let caustic   = max(s1, max(s2, s3)) * 0.5 + 0.5;       // 0..1
  let caustic_t = smoothstep(0.0, 0.05, column) * (1.0 - smoothstep(0.6, 1.5, column));
  // Round-3: gain 1.4 → 0.5 — at 1.4 the caustics brightened the bed up
  // to 2.4× and were a big part of the milky wash.
  refracted = refracted * mix(1.0, 1.0 + caustic * 0.5, caustic_t);

  // Tier 4 — Beer-Lambert absorption. Refracted scene colour fades
  // exponentially through the water column, replaced by the tint
  // colour (interpreted as the asymptotic deep-water colour). Red
  // dies fast, blue persists → physically the look of greenish-
  // blue depth.
  // Light that comes back out of the water itself: silt and algae lit by the sun and the sky.
  let l       = normalize(view.sun_dir.xyz);
  let sun_sh  = sample_sun_shadow_n(in.world_pos, vec3<f32>(0.0, 1.0, 0.0));
  let up_light = env_irradiance(vec3<f32>(0.0, 1.0, 0.0))
               + view.sun_color.rgb * view.sun_dir.w * max(l.y, 0.0) * sun_sh * 0.3183;
  let trans      = exp(-water_params.absorption.rgb * column);
  let absorbed   = refracted * trans + water_params.deep_tint.rgb * up_light * (1.0 - trans);

  // Sky reflection from the engine env — with two round-2 grazing-angle
  // fixes (audit F2: the river measured 16-23% BRIGHTER than the sky):
  // (1) lift the reflected ray off the horizon before sampling; the
  //     GGX-prefiltered mip around v≈0.5 is a flat pale wash that does
  //     not exist in the actual sky above the horizon;
  // (2) cap Schlick at 0.60 — re-lands the 2026-06-20 calibration lost
  //     in the round-1 merge, so grazing water keeps body colour
  //     instead of going over-unity mirror.
  let r_raw = reflect(-v, n);
  let r     = normalize(vec3<f32>(r_raw.x, max(r_raw.y, 0.02), r_raw.z));
  // The photograph's sky is ten times brighter round the sun than overhead: mirrored whole, a river
  // looking that way was a white sheet. It keeps its colour and gives up what is past a bright cloud.
  var sky   = sample_env(r, water_params.knobs.z);
  let up_y  = dot(env_irradiance(vec3<f32>(0.0, 1.0, 0.0)), vec3<f32>(0.2126, 0.7152, 0.0722));
  let sky_y = max(dot(sky, vec3<f32>(0.2126, 0.7152, 0.0722)), 1e-4);
  sky = sky * (min(sky_y, up_y * 1.0 + 0.15 * max(sky_y - up_y * 1.0, 0.0) / (1.0 + sky_y / max(up_y * 6.0, 1e-3))) / sky_y);

  // The probe does not draw the far tree line, and a low ray meets it long before it meets the sky:
  // without this a river seen along its length mirrored bare sky where a wood stands behind it.
  let az    = atan2(r_raw.z, r_raw.x);
  let crest = 0.17 + 0.09 * vnoise(vec2<f32>(az * 9.0, 3.0)) + 0.05 * vnoise(vec2<f32>(az * 31.0, 8.0));
  let wood  = 1.0 - smoothstep(crest - 0.05, crest + 0.16, r_raw.y);
  sky = mix(sky, vec3<f32>(0.060, 0.072, 0.040) * up_light, wood * 0.92);

  // Round-3 — planar reflections (EN-011). The probe mirror-renders the
  // cached-model world (trees / house / banks) across the water plane
  // each frame; alpha 0 where no geometry was written, so the sky env
  // shows through the gaps. Without this the water only ever reflected
  // the featureless prefiltered sky — nothing anchored it to the scene.
  let refl_uv = clamp(screen_uv + n.xz * 0.08, vec2<f32>(0.001), vec2<f32>(0.999));
  let planar  = textureSampleLevel(planar_reflection_tex, planar_reflection_samp, refl_uv, 0.0);
  let refl    = mix(sky, planar.rgb, planar.a);

  // Schlick Fresnel — F0 ≈ 0.02 for water, capped (see above).
  let cos_theta = max(dot(n, v), 0.0);
  let fresnel   = min(0.02 + (1.0 - 0.02) * pow(1.0 - cos_theta, 5.0), 0.92);
  var water     = mix(absorbed, refl, fresnel);

  // Foam is a lit surface, not white paint.
  let foam_col  = vec3<f32>(0.62, 0.62, 0.57) * up_light;

  // Phase 3.3 - shore foam. Wherever the water column is thin (the banks, and around any rock or
  // log standing in the river) a broken lace of foam drifts with the current: two noise octaves
  // advected downstream, thresholded harder the deeper the water, so it is dense at the contact
  // line and breaks into streaks within 35 cm of depth. knobs.y is its strength.
  let shore_t = smoothstep(0.0, 0.15, column);
  let shallow = 1.0 - smoothstep(0.01, 0.12, column);
  let fq      = q - vec2<f32>(frame.time * 0.55, 0.0);
  let lace_n  = vnoise(fq * vec2<f32>(2.2, 5.5)) * 0.6 + vnoise(fq * vec2<f32>(6.0, 13.0) + vec2<f32>(3.1, 7.7)) * 0.4;
  let lace    = smoothstep(0.62 - shallow * 0.42, 0.78 - shallow * 0.30, lace_n) * shallow;
  water = mix(water, foam_col, clamp(lace * water_params.knobs.y, 0.0, 0.85));

  // Phase 7 / Round-3 — impulse wake foam. The normal agitation above
  // carries most of the effect; this is just a soft churned-water
  // brightening, capped well below white so it never reads as paint.
  water = mix(water, foam_col, imp * 0.12);

  // The sun in the ripples: a glitter, on the few facets that happen to face it, not a sheen.
  let gq = q * vec2<f32>(7.0, 15.0) - vec2<f32>(frame.time * 3.1, 0.0);
  let facet = smoothstep(0.66, 0.90, vnoise(gq) * 0.6 + vnoise(gq * 2.3 + 5.1) * 0.4);
  let glint = min(brdf_direct(n, v, l, vec3<f32>(0.0), 0.0, 0.09), vec3<f32>(1.6));
  water = water + glint * (0.035 + 0.75 * facet) * view.sun_color.rgb * view.sun_dir.w * sun_sh;

  // Round-3 — the shader already composites the refracted scene colour
  // itself, so hardware alpha-blending the same background in AGAIN
  // just washes the surface out (the milky-film look). Own the pixel
  // (alpha ≈ 1) and only fade alpha over the first 15 cm of water
  // column so the shoreline still dissolves smoothly into the bank.
  let alpha = 0.97 * shore_t;
  return vec4<f32>(water, alpha);
}
