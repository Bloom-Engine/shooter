// The ground of the desktop's photographic look (src/realism.ts): terrain.wgsl's layer weights,
// with measured roughness, occlusion and relief, blended by height, and lit by common.wgsl.
// Keep the parameters and the weights in step with terrain.wgsl: flora and footsteps follow them.
struct TerrainParams {
  tint_lush: vec4<f32>,
  tint_dry:  vec4<f32>,
  tint_dirt: vec4<f32>,
  tint_rock: vec4<f32>,
  knobs:     vec4<f32>,
  river:     vec4<f32>,
  scales:    vec4<f32>,
  splat_uv:  vec4<f32>,
  shade_uv:  vec4<f32>,             // src/shade.ts: slice 1 of the splat array
  people:    array<vec4<f32>, 7>,   // x, z, radius, strength: the soft shade under whoever stands here
};
@group(2) @binding(11) var<uniform> tp: TerrainParams;

struct VsOut {
  @invariant @builtin(position) clip_pos:     vec4<f32>,
  @location(0)       world_pos:    vec3<f32>,
  @location(1)       world_normal: vec3<f32>,
  @location(2)       curr_clip:    vec4<f32>,
  @location(3)       prev_clip:    vec4<f32>,
  @location(4)       cloud:        f32,
};

@vertex
fn vs_main(in: VertexInput) -> VsOut {
  var out: VsOut;
  let world = draw.model * vec4<f32>(in.position, 1.0);
  out.world_pos    = world.xyz;
  out.world_normal = normalize((draw.model * vec4<f32>(in.normal, 0.0)).xyz);
  out.clip_pos     = view.view_proj * world;
  // EN-022 — static geometry: previous world == current world, so the motion
  // vector is pure camera reprojection.
  out.curr_clip    = out.clip_pos;
  out.prev_clip    = view.prev_view_proj * world;
  out.cloud = cloud_shadow_at_weather(world.xyz, normalize(view.sun_dir.xyz), frame.wind.xy, frame.time, frame.cloud, frame.weather.x);
  return out;
}


// the weights' own noise, as terrain.wgsl has it: another noise would move every patch of dirt
fn hash21(p: vec2<f32>) -> f32 {
  let q = vec3<f32>(p.x * 127.1, p.y * 311.7, 0.0);
  return fract(sin(dot(q, vec3<f32>(12.9898, 78.233, 37.719))) * 43758.5453);
}
fn value_noise(p: vec2<f32>) -> f32 {
  let i = floor(p); let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2<f32>(1.0, 0.0)), u.x),
             mix(hash21(i + vec2<f32>(0.0, 1.0)), hash21(i + vec2<f32>(1.0, 1.0)), u.x), u.y);
}
fn wfbm(p: vec2<f32>) -> f32 {
  return value_noise(p) * 0.6 + value_noise(p * 2.7) * 0.3 + value_noise(p * 6.1) * 0.1;
}

const GRAVEL: i32 = 4;            // albedo slice; its normals are slice 5, after the detail normal
const GRAVEL_M: f32 = 3.0;        // the scan's size in metres
const CLIFF_M: f32 = 2.7;
fn scan_level(layer: i32, uv: vec2<f32>, dx: vec2<f32>, dy: vec2<f32>) -> Surf {
  if (layer != GRAVEL) { return scan(layer, uv, dx, dy); }
  var s = scan(layer + 1, uv, dx, dy);
  s.alb = textureSampleGrad(albedo_array, albedo_array_samp, uv, GRAVEL, dx, dy).rgb;
  return s;
}

struct Ground { alb: vec3<f32>, bump: vec3<f32>, rough: f32, occ: f32 };   // bump: world space

/// One layer. Flat ground reads one plane; only a slope pays for the others. `far` 0..1 hands over
/// to a turned copy 2.7 times larger, pushed about by slow noise so its repeats never line up.
fn layer_at(layer: i32, size: f32, p: vec3<f32>, w: vec3<f32>, dpx: vec3<f32>, dpy: vec3<f32>, far: f32) -> Ground {
  let k = tp.scales.x / max(select(size, CLIFF_M, layer == 3), 0.01);
  // level rock is gravel, steep rock the broken face
  let flat_layer = select(layer, GRAVEL, layer == 3);
  let kf = select(k, tp.scales.x / GRAVEL_M, layer == 3);
  var g = Ground(vec3<f32>(0.0), vec3<f32>(0.0), 0.0, 0.0);
  var sum = 0.0;
  if (w.y > 0.03) {
    var s = Surf(vec3<f32>(0.0), vec2<f32>(0.0), 0.92, 0.85);
    if (far < 0.985) { s = scan_level(flat_layer, p.xz * kf, dpx.xz * kf, dpy.xz * kf); }
    if (far > 0.01) {
      let r = mat2x2<f32>(0.7986, 0.6018, -0.6018, 0.7986) * (0.37 * kf);
      let q = p.xz * 0.043;
      let wp = p.xz + (vec2<f32>(rnoise(q), rnoise(q + 31.7)) - 0.5) * 12.0;
      let b = textureSampleGrad(albedo_array, albedo_array_samp, r * wp, flat_layer,
                                r * dpx.xz * 7.0, r * dpy.xz * 7.0).rgb;
      s.alb = mix(s.alb, b, far); s.slope = s.slope * (1.0 - far);
      s.rough = mix(s.rough, 0.92, far); s.occ = mix(s.occ, 0.85, far);
    }
    g.alb += s.alb * w.y; g.bump += vec3<f32>(s.slope.x, 0.0, -s.slope.y) * w.y;
    g.rough += s.rough * w.y; g.occ += s.occ * w.y; sum += w.y;
  }
  if (w.x > 0.03) {
    let s = scan(layer, p.zy * k, dpx.zy * k, dpy.zy * k);
    g.alb += s.alb * w.x; g.bump += vec3<f32>(0.0, -s.slope.y, s.slope.x) * w.x;
    g.rough += s.rough * w.x; g.occ += s.occ * w.x; sum += w.x;
  }
  if (w.z > 0.03) {
    let s = scan(layer, p.xy * k, dpx.xy * k, dpy.xy * k);
    g.alb += s.alb * w.z; g.bump += vec3<f32>(s.slope.x, -s.slope.y, 0.0) * w.z;
    g.rough += s.rough * w.z; g.occ += s.occ * w.z; sum += w.z;
  }
  let i = 1.0 / max(sum, 0.001);
  return Ground(g.alb * i, g.bump * i, g.rough * i, g.occ * i);
}

fn wooded_at(p: vec3<f32>) -> f32 { return smoothstep(38.0, 50.0, max(abs(p.x), abs(p.z))); }

@fragment
fn fs_main(in: VsOut) -> OpaqueOut {
  let n = normalize(in.world_normal);
  let p = in.world_pos;
  let fine = exp2(lod_bias());
  let dpx = dpdx(p) * fine; let dpy = dpdy(p) * fine;
  var w = pow(abs(n), vec3<f32>(6.0));
  w = w / (w.x + w.y + w.z);
  // ---- layer weights ------------------------------------------------------
  // Same masks the colour-stop version used; they just drive textures now.
  let nz    = wfbm(p.xz * tp.knobs.x);
  let up    = clamp(n.y, 0.0, 1.0);
  // Rock takes over on anything steep. This is the mask triplanar exists for.
  let rock_w = 1.0 - smoothstep(tp.knobs.y, tp.knobs.y + 0.18, up);

  // Dry/lush grass split by a macro moisture field (~45 m), so the field stops
  // reading as one uniform lawn.
  let moisture = wfbm(p.xz * 0.022);
  let dry_w    = smoothstep(0.45, 0.75, moisture);

  // Dirt in the riverbed and up the damp bank, gated on height so only the
  // carved channel takes it.
  // Phase 3.3: the band is measured across whichever way the river runs, its edge wanders with
  // a noise (it was a ruled stripe), and inside it the ground is sorted by height: mud at and
  // below the waterline, a pebble line just above it, then grass.
  let across = select(p.z, p.x, tp.river.y < 0.0);
  let half_w = abs(tp.river.y);
  // (Each noise below costs a dozen hashes a pixel: it is only worked out where it can show. The
  // wander is at most 1.1 m, so further from the river than that the bed is zero without it.)
  let off_river = abs(across - tp.river.x);
  var bed_x = 0.0;
  if (off_river < half_w + tp.river.z + 1.1) {
    let dzr = off_river + (wfbm(p.xz * 0.45) - 0.5) * 2.2;
    bed_x = 1.0 - smoothstep(half_w, half_w + tp.river.z, dzr);
  }
  let bed_y = 1.0 - smoothstep(tp.river.w + 0.05, tp.river.w + 0.45, p.y + (nz - 0.5) * 0.25);
  let dirt_w = clamp(bed_x * bed_y + smoothstep(0.62, 0.85, nz) * 0.35, 0.0, 1.0);
  var shingle = bed_x * smoothstep(tp.river.w - 0.30, tp.river.w + 0.02, p.y)
              * (1.0 - smoothstep(tp.river.w + 0.10, tp.river.w + 0.34, p.y));
  if (shingle > 0.0) { shingle *= smoothstep(0.35, 0.60, wfbm(p.xz * 1.7)); }
  // Wet: under the water and the hand's breadth above it that the swell reaches.
  var wet = bed_x * (1.0 - smoothstep(tp.river.w + 0.02, tp.river.w + 0.20, p.y));

  // Composite. Order matters: grass is the base, dirt paints over it, rock wins
  // outright on steep faces.
  var w_lush = (1.0 - dry_w);
  var w_dry  = dry_w;
  var w_dirt = dirt_w;
  var w_rock = clamp(rock_w + shingle * 0.85, 0.0, 1.0);
  let grass_left = max(0.0, 1.0 - w_dirt - w_rock);
  w_lush = w_lush * grass_left;
  w_dry  = w_dry  * grass_left;
  w_dirt = w_dirt * max(0.0, 1.0 - w_rock);
  let wsum = max(w_lush + w_dry + w_dirt + w_rock, 0.0001);
  w_lush /= wsum; w_dry /= wsum; w_dirt /= wsum; w_rock /= wsum;

  // ---- authored splat, over the top ---------------------------------------
  // The editor's paint brush writes a weight per layer per terrain cell; those
  // four weights arrive as one RGBA texel. Their SUM is the cell's coverage: a
  // cell nobody painted sums to zero and keeps the procedural blend above,
  // untouched, which is why turning this on changed neither shipped arena.
  //
  // Erasing in the editor drives a layer to zero WITHOUT pushing the others up,
  // so coverage falls and the ground fades back to the procedural mix rather
  // than to a bald patch. That is the whole reason coverage is a sum and not a
  // flag.
  let suv = vec2<f32>(p.x * tp.splat_uv.x + tp.splat_uv.y,
                      p.z * tp.splat_uv.z + tp.splat_uv.w);
  let sp = textureSample(mr_array, albedo_array_samp, suv, 0);
  let cov = clamp(sp.r + sp.g + sp.b + sp.a, 0.0, 1.0);
  if (cov > 0.0) {
    let ssum = max(sp.r + sp.g + sp.b + sp.a, 0.0001);
    w_lush = mix(w_lush, sp.r / ssum, cov);
    w_dry  = mix(w_dry,  sp.g / ssum, cov);
    w_dirt = mix(w_dirt, sp.b / ssum, cov);
    w_rock = mix(w_rock, sp.a / ssum, cov);
  }


  let dist = distance(view.camera_pos.xyz, p);
  let far = smoothstep(9.0, 48.0, dist) * 0.92;

  // ---- the layers, each read only where it lies, blended by height: grit stands up through
  // mud and grass closes over it, instead of two pictures laid over each other half and half.
  let share = vec4<f32>(w_lush, w_dry, w_dirt, w_rock);
  var alb = vec3<f32>(0.0); var bump = vec3<f32>(0.0);
  var rough = 0.0; var occ = 0.0; var total = 0.0;
  for (var i = 0; i < 4; i = i + 1) {
    if (share[i] < 0.02) { continue; }
    var tint = tp.tint_lush;
    if (i == 1) { tint = tp.tint_dry; } else if (i == 2) { tint = tp.tint_dirt; } else if (i == 3) { tint = tp.tint_rock; }
    let g = layer_at(i, tint.w, p, w, dpx, dpy, far);
    let high = dot(g.alb, vec3<f32>(0.6)) + g.occ * 0.6;
    let s = share[i];
    let k = pow(s, 1.5) * mix(1.0, exp2((high - 0.7) * 3.5), 4.0 * s * (1.0 - s));
    alb += g.alb * tint.rgb * k; bump += g.bump * k; rough += g.rough * k; occ += g.occ * k; total += k;
  }
  let inv = 1.0 / max(total, 0.0001);
  alb *= inv; bump *= inv; rough *= inv; occ *= inv;

  // ---- the lie of the land at the scale of metres: no meadow is one colour
  let broad = rfbm(p.xz * 0.055 + 3.0);
  let mid   = rfbm(p.xz * 0.37 + 11.0);
  let green = w_lush + w_dry;
  alb *= 0.74 + 0.52 * mix(broad, mid, 0.4);
  alb = mix(alb, alb * vec3<f32>(1.18, 1.02, 0.80), green * smoothstep(0.50, 0.72, mid) * 0.6);

  // Between the tufts lies thatch and moist earth, in the shade of the blades: darker than they are.
  // (Lit as open lawn it shone through every gap as pale flagstones.)
  let under = green * (1.0 - smoothstep(14.0, 40.0, dist)) * (1.0 - wooded_at(p));
  alb = mix(alb, mix(alb * vec3<f32>(0.56, 0.55, 0.52), vec3<f32>(0.048, 0.038, 0.022) * (0.6 + 0.8 * mid), 0.45), under * 0.85);

  // Past the scattered grass the bare scan stands in for a meadow; the hills outside the arena
  // are wooded, dark ground under trees.
  alb = mix(alb, alb * vec3<f32>(0.74, 0.86, 0.60), smoothstep(18.0, 60.0, dist) * green);
  let wooded = wooded_at(p);
  if (wooded > 0.0) {
  alb = mix(alb, alb * mix(vec3<f32>(0.34, 0.42, 0.30), vec3<f32>(0.62, 0.66, 0.46), rfbm(p.xz * 0.035 + 9.1)), wooded);
  // whatever is painted at the arena's edge runs on outside it (the river's pale mud, up a hill side):
  // under the trees it is leaf mould and moss
  let mould = mix(vec3<f32>(0.050, 0.041, 0.026), vec3<f32>(0.052, 0.060, 0.026), smoothstep(0.38, 0.62, rfbm(p.xz * 0.21 + 2.0)));
  alb = mix(alb, mould * (0.70 + 0.60 * mid), wooded * 0.80);
  }

  // Cut rock and gravel seen from across the pit: the beds lie level through the benches, rain has cut
  // darker runnels straight down them. Without it a far slope is one grey.
  let cut_rock = w_rock * (1.0 - bed_x) * (1.0 - wooded);
  if (cut_rock > 0.02) {
    let tilt = smoothstep(0.995, 0.93, up);
    let bed = rnoise(vec2<f32>(p.y * 5.5 + rfbm(p.xz * 0.12) * 2.6, 3.0));
    alb *= mix(vec3<f32>(1.0), mix(vec3<f32>(0.60, 0.58, 0.57), vec3<f32>(1.26, 1.15, 0.98), smoothstep(0.30, 0.70, bed)), tilt * cut_rock * 0.75);
    let down = n.xz / max(length(n.xz), 1e-3);
    let rill = rnoise(vec2<f32>(dot(p.xz, vec2<f32>(-down.y, down.x)) * 1.2 + (mid - 0.5) * 3.0, 9.0));
    alb *= 1.0 - 0.30 * smoothstep(0.50, 0.85, rill) * smoothstep(0.35, 0.60, broad) * tilt * cut_rock;
  }

  // An open floor of gravel (the quarry) is worked ground, not one grey: pale clay trodden through it,
  // two lorry tracks winding across, and rain standing where it is level.
  let pit = w_rock * smoothstep(0.90, 0.97, up) * (1.0 - bed_x) * (1.0 - wooded);
  if (pit > 0.02) {
    let clay = smoothstep(0.46, 0.64, rfbm(p.xz * 0.10 + 21.0) * 0.7 + mid * 0.3);
    alb = mix(alb, alb * vec3<f32>(1.42, 1.20, 0.90), clay * pit * 0.75);
    let t1 = p.z - 6.0 - 9.0 * (rnoise(vec2<f32>(p.x * 0.045, 2.0)) - 0.5) - p.x * 0.22;
    let t2 = p.x + 9.0 - 11.0 * (rnoise(vec2<f32>(p.z * 0.040, 7.0)) - 0.5) + p.z * 0.30;
    let worn = (rfbm(p.xz * 0.6 + 5.0) - 0.5) * 0.35;
    let rut = max(1.0 - smoothstep(0.18, 0.42, abs(abs(t1) - 0.95) + worn), 1.0 - smoothstep(0.18, 0.42, abs(abs(t2) - 0.95) + worn)) * pit;
    alb *= 1.0 - 0.34 * rut;
    occ *= 1.0 - 0.25 * rut; bump *= 1.0 - 0.45 * rut;
    let low = rfbm(p.xz * 0.16 + 33.0) + rut * 0.10 + (mid - 0.5) * 0.12;
    wet = max(wet, smoothstep(0.55, 0.66, low) * pit * 0.80);
    let pool = smoothstep(0.675, 0.70, low) * smoothstep(0.985, 0.996, up) * pit;
    alb *= 1.0 - 0.45 * pool; rough = mix(rough, 0.05, pool); bump *= 1.0 - 0.97 * pool; occ = mix(occ, 1.0, pool);
    wet *= 1.0 - pool;
  }

  // The river's bed runs on under the far wood, below the water's level but dry.
  wet *= 1.0 - wooded;
  rough = mix(rough, 0.95, wooded);

  // Wet ground: the pores fill, so it is darker, smoother and its relief is softened.
  alb = alb * mix(1.0, 0.50, wet);
  rough = mix(rough, 0.24, wet * 0.85);
  occ = mix(occ, 1.0, wet * 0.5);
  bump = bump * mix(1.0, 0.45, wet);

  // grit below the scans' own resolution, close to the camera only
  let near = 1.0 - smoothstep(2.0, 9.0, dist);
  if (near > 0.01) {
    let ds = tp.scales.y;
    let dt = textureSampleGrad(normal_array, albedo_array_samp, p.xz * ds, 4, dpx.xz * ds, dpy.xz * ds).rg * 2.0 - 1.0;
    bump += vec3<f32>(dt.x, 0.0, -dt.y) * tp.scales.z * near;
  }
  // relief smaller than a pixel turns into roughness, not into sparkle
  rough = clamp(rough + far * 0.05, 0.2, 1.0);
  bump = bump - n * dot(bump, n);
  let nrm = normalize(n + bump * tp.scales.w);

  // what stands on the ground and over it keeps the sky off: props, walls, trunks, crowns, people
  let suv1 = vec2<f32>(p.x * tp.shade_uv.x + tp.shade_uv.y, p.z * tp.shade_uv.z + tp.shade_uv.w);
  let shade = textureSampleLevel(mr_array, albedo_array_samp, clamp(suv1, vec2<f32>(0.001), vec2<f32>(0.999)), 1, 0.0).rg;
  let inside = step(max(abs(suv1.x - 0.5), abs(suv1.y - 0.5)), 0.499);
  var open = (1.0 - 0.84 * shade.r * inside) * (1.0 - 0.60 * shade.g * inside);
  for (var i = 0; i < 7; i = i + 1) {
    let q = tp.people[i];
    if (q.w <= 0.0) { continue; }
    let d = (p.xz - q.xy) / q.z;
    if (dot(d, d) > 6.0) { continue; }
    open *= 1.0 - q.w * exp(-dot(d, d) * 1.4);
  }
  matte = smoothstep(0.35, 0.70, rough);
  clouded = in.cloud;
  // The far wood's trees are cards and throw no shadow: its floor is shade with flecks of sun.
  var crowns = 1.0;
  if (wooded > 0.0) {   // far off the flecks draw out into dashes: their mean instead
    let fleck = mix(smoothstep(0.58, 0.74, rfbm(p.xz * 0.42 + 13.0)), 0.18, smoothstep(35.0, 70.0, dist));
    crowns = mix(1.0, 0.26 + 0.50 * fleck, wooded);
  }
  var li = light_surface(p, n, nrm, alb, rough, 0.0, mix(1.0, occ, 0.9), open);
  li.hdr *= crowns;
  var out: OpaqueOut;
  out.hdr      = vec4<f32>(li.hdr, 1.0);
  out.material = vec2<f32>(0.0, rough);
  out.velocity = abi_motion_vector(in.curr_clip, in.prev_clip);
  out.albedo   = vec4<f32>(alb, li.shade);
  return out;
}
