// The house of the desktop's photographic look: building.wgsl's materials and weathering, lit by
// common.wgsl with the scans' measured roughness and occlusion.
// Array slices — the ABI shared with tools/build-building-textures.ts. Change
// these and that tool's SLICES order together, or the house gets a concrete
// facade and plaster floors.
const SLICE_WALL: i32 = 0;
const SLICE_SLAB: i32 = 1;
const SLICE_METAL: i32 = 2;
const SLICE_BOARD: i32 = 3;     // concrete cast against boards: the guard post outside (2 m)
const SLICE_PLASTER: i32 = 4;   // old plaster: inner walls, ceilings (1 m, drawn at 1.7 m)

struct BldgParams {
  // xyz = base TINT, multiplied into the sampled albedo (the scan carries the
  // colour now; this only nudges it). w = macro tone-variation strength.
  base:   vec4<f32>,
  band:   vec4<f32>,  // xyz band colour, w band tightness (higher = sharper line)
  // x = macro noise freq, y = band_period (m),
  // z = WALL scan size (m), w = SLAB scan size (m) — real-world extents, so
  // each slice tiles at 1:1 physical scale. These two were dead fields ("roof_dim,
  // unused") before SH-050.
  knobs:  vec4<f32>,
  // x = normal-map strength (1.0 = the scan's measured relief, as authored),
  // y/z/w reserved.
  misc:   vec4<f32>,
};
@group(2) @binding(11) var<uniform> bp: BldgParams;

struct VsOut {
  @invariant @builtin(position) clip_pos:     vec4<f32>,
  @location(0)       world_pos:    vec3<f32>,
  @location(1)       world_normal: vec3<f32>,
  // EN-022 — clip positions for motion vectors.
  @location(2)       curr_clip:    vec4<f32>,
  @location(3)       prev_clip:    vec4<f32>,
  @location(4)       code:         f32,
};

@vertex
fn vs_main(in: VertexInput) -> VsOut {
  var out: VsOut;
  let world = draw.model * vec4<f32>(in.position, 1.0);
  out.world_pos    = world.xyz;
  out.world_normal = normalize((draw.model * vec4<f32>(in.normal, 0.0)).xyz);
  out.clip_pos     = view.view_proj * world;
  // EN-022 — static geometry: camera-reprojection motion vector.
  out.curr_clip    = out.clip_pos;
  out.prev_clip    = view.prev_view_proj * world;
  out.code         = in.color.r;
  return out;
}

fn hash21(p: vec2<f32>) -> f32 {
  let q = vec3<f32>(p.x * 127.1, p.y * 311.7, 0.0);
  return fract(sin(dot(q, vec3<f32>(12.9898, 78.233, 37.719))) * 43758.5453);
}
fn value_noise(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let a = hash21(i);
  let b = hash21(i + vec2<f32>(1.0, 0.0));
  let c = hash21(i + vec2<f32>(0.0, 1.0));
  let d = hash21(i + vec2<f32>(1.0, 1.0));
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

fn vfbm(p: vec2<f32>) -> f32 {
  return value_noise(p) * 0.52 + value_noise(p * 2.13 + 7.7) * 0.27 + value_noise(p * 4.7 + 3.1) * 0.14 + value_noise(p * 10.3) * 0.07;
}

/// A scan whose repeats are broken up: far off, and in broad drifting patches near by, a second copy
/// from elsewhere in the picture takes over. Not for brick, whose bond must run on.
fn scan_loose(layer: i32, uv: vec2<f32>, dx: vec2<f32>, dy: vec2<f32>) -> Surf {
  let k = smoothstep(0.40, 0.60, value_noise(uv * 0.71 + 5.3));
  if (k < 0.02) { return scan(layer, uv, dx, dy); }
  let b = scan(layer, uv + vec2<f32>(0.37, 0.61), dx, dy);
  if (k > 0.98) { return b; }
  let a = scan(layer, uv, dx, dy);
  return Surf(mix(a.alb, b.alb, k), mix(a.slope, b.slope, k), mix(a.rough, b.rough, k), mix(a.occ, b.occ, k));
}

@fragment
fn fs_main(in: VsOut) -> OpaqueOut {
  let n = normalize(in.world_normal);
  let p = in.world_pos;
  let absn = abs(n);
  let is_slab  = absn.y > absn.x && absn.y > absn.z;      // a horizontal face: floor, roof, ceiling
  let is_metal = in.code > 0.25 && in.code < 0.75;
  let is_trim  = in.code < 0.75;
  let concrete = bp.misc.z > 0.5;                         // the guard post; else the brick house
  // metres along the face, and up it (or north)
  var m = p.xy;
  if (is_slab) { m = p.xz; } else if (absn.x > absn.z) { m = p.zy; }
  let fine = exp2(lod_bias());
  let dx = dpdx(m) * fine; let dy = dpdy(m) * fine;

  // Indoors? Inside the footprint (bp.band) and under the roof (bp.misc.y). The outer walls' own faces
  // go by which way they look; anything further in is a partition, a floor or a ceiling.
  let to_c    = vec2<f32>(bp.band.x, bp.band.y) - p.xz;
  let in_foot = abs(to_c.x) < bp.band.z - 0.05 && abs(to_c.y) < bp.band.w - 0.05;
  let deep    = abs(to_c.x) < bp.band.z - 0.45 && abs(to_c.y) < bp.band.w - 0.45;
  let indoors = in_foot && p.y < bp.misc.y - 0.3 && (is_slab || deep || dot(n.xz, to_c) > 0.0);
  let is_ceiling = is_slab && n.y < -0.5 && !is_trim;
  // a storey is 3.7 m from floor to floor, and the ground floor lies at 0.2
  let above = fract((p.y - 0.2) / 3.7) * 3.7;

  var s: Surf;
  var tint = vec3<f32>(1.0);
  var bump = bp.misc.x;
  var metal = 0.0;
  if (is_metal) {
    s = scan(SLICE_METAL, m * 0.5, dx * 0.5, dy * 0.5);
    tint = vec3<f32>(0.46, 0.48, 0.48); metal = 0.7;
    s.rough = clamp(s.rough * 0.80, 0.28, 0.75);
  } else if (is_trim) {
    let k = 1.0 / bp.knobs.w;
    s = scan_loose(SLICE_SLAB, m * k, dx * k, dy * k);
    tint = vec3<f32>(1.12, 1.10, 1.04);
  } else if (is_ceiling) {
    s = scan_loose(SLICE_PLASTER, m * 0.42, dx * 0.42, dy * 0.42);
    tint = vec3<f32>(1.12, 1.09, 1.02);
    // water has come through: a ring where it dried, brown inside
    let w = vfbm(p.xz * 0.42 + 2.2);
    let ring = smoothstep(0.60, 0.635, w) * (1.0 - smoothstep(0.635, 0.70, w));
    s.alb *= mix(vec3<f32>(1.0), vec3<f32>(0.80, 0.71, 0.55), smoothstep(0.60, 0.66, w) * 0.6 + ring * 0.4);
    bump = 0.7;
  } else if (is_slab) {
    let k = 1.0 / bp.knobs.w;
    s = scan_loose(SLICE_SLAB, m * k, dx * k, dy * k);
    tint = select(vec3<f32>(0.92, 0.92, 0.90), vec3<f32>(0.80, 0.78, 0.74), indoors);
    // a screed is walked smooth where people go, and holds dust where they do not
    let walked = smoothstep(0.40, 0.66, vfbm(p.xz * 0.33 + 9.0));
    if (indoors) {
      s.rough = mix(min(s.rough * 1.1, 0.95), 0.40, walked * 0.75);
      s.alb = mix(mix(s.alb, vec3<f32>(0.20, 0.18, 0.15), 0.35), s.alb * 0.82, walked);
    } else {
      // rain stands on the roof: darker and nearly smooth in the hollows
      let pool = smoothstep(0.56, 0.64, vfbm(p.xz * 0.45));
      s.alb *= mix(1.0, 0.60, pool); s.rough = mix(s.rough, 0.22, pool);
    }
  } else {
    // ---- what the wall is built of
    if (concrete) {
      let k = 0.5;
      s = scan_loose(SLICE_BOARD, m * k, dx * k, dy * k);
      tint = vec3<f32>(1.22, 1.17, 1.06);
      bump = bp.misc.x * 1.3;
    } else {
      let k = 1.0 / bp.knobs.z;
      s = scan(SLICE_WALL, m * k, dx * k, dy * k);
      tint = bp.base.rgb;
      bump = bp.misc.x * 1.6;
      // decades: soot, stretches of newer pointing, lime blooming low down
      let soot    = smoothstep(0.50, 0.74, vfbm(m * 0.23 + vec2<f32>(3.7, 9.2)));
      let repoint = smoothstep(0.54, 0.62, vfbm(m * 0.41 + vec2<f32>(11.3, 2.1))) * (1.0 - soot);
      let grey    = dot(s.alb, vec3<f32>(0.33));
      s.alb = mix(s.alb, s.alb * vec3<f32>(0.52, 0.50, 0.52), soot * 0.8);
      s.alb = mix(s.alb, mix(s.alb, vec3<f32>(grey), 0.55) * 1.12, repoint * 0.7);
    }
    if (indoors) {
      // ---- plastered once, and coming off: from the foot, where the damp is, and in patches
      // (turned: the noise's own grid lines up with nothing, or the rim breaks along level steps)
      let turned = vec2<f32>(m.x * 0.829 + m.y * 0.559, m.y * 0.829 - m.x * 0.559);
      let q = vfbm(turned * 0.62 + vec2<f32>(1.3, 6.1)) + 0.030 * (value_noise(turned * 13.0) - 0.5) + 0.016 * (value_noise(turned * 37.0) - 0.5);
      let low = 1.0 - smoothstep(0.05, 0.75, above);
      let edge = 0.665 - 0.20 * low * value_noise(vec2<f32>(m.x * 0.8, 2.0));
      let bare = smoothstep(edge, edge + 0.012, q);
      let near_edge = smoothstep(edge - 0.045, edge, q) * (1.0 - bare);
      var pl = scan_loose(SLICE_PLASTER, m * 0.58, dx * 0.58, dy * 0.58);
      pl.alb *= vec3<f32>(1.06, 1.02, 0.93);
      // Gloss paint to the height of a shoulder, a thin dark line over it: every barracks and factory.
      let hand = 1.32 + 0.004 * (value_noise(vec2<f32>(m.x * 6.0, 1.0)) - 0.5);
      let worn = smoothstep(0.56, 0.60, vfbm(turned * 1.7 + 4.0) + 0.02 * (value_noise(turned * 31.0) - 0.5));
      let paint = (1.0 - smoothstep(hand - 0.004, hand + 0.004, above)) * (1.0 - worn);
      let line  = (1.0 - smoothstep(0.012, 0.018, abs(above - hand - 0.02))) * (1.0 - worn);
      let coat = select(vec3<f32>(0.115, 0.150, 0.118), vec3<f32>(0.128, 0.150, 0.142), concrete);
      let tone = dot(pl.alb, vec3<f32>(0.33)) * 2.0;
      pl.alb = mix(pl.alb, coat * (0.70 + 0.45 * tone), paint);
      pl.alb = mix(pl.alb, vec3<f32>(0.05), line * 0.8);
      pl.rough = mix(pl.rough, 0.34 + 0.18 * value_noise(m * 1.9), paint);
      pl.slope *= mix(1.0, 0.45, paint);
      // the broken rim: dirt gathers there, and the plaster is a centimetre proud of the wall
      pl.alb *= 1.0 - 0.28 * near_edge;
      let rim = smoothstep(edge, edge + 0.010, q) * (1.0 - smoothstep(edge + 0.012, edge + 0.055, q));
      s.alb = mix(s.alb * tint, pl.alb, 1.0 - bare) * (1.0 - 0.50 * rim);
      s.slope = mix(s.slope * bump, pl.slope * 0.8, 1.0 - bare);
      s.rough = mix(s.rough, pl.rough, 1.0 - bare);
      s.occ = mix(s.occ * (1.0 - 0.35 * rim), pl.occ, 1.0 - bare);
      tint = vec3<f32>(1.0); bump = 1.0;
      // rising damp, and what brooms and boots leave
      s.alb *= mix(vec3<f32>(0.60, 0.56, 0.48), vec3<f32>(1.0), smoothstep(0.0, 0.22 + 0.35 * value_noise(vec2<f32>(m.x * 0.7, 5.0)), above));
    } else {
      // ---- weather: splashed earth and moss at the foot, water running down from every edge
      let foot = 1.0 - smoothstep(0.05, 0.75 + 0.7 * value_noise(vec2<f32>(m.x * 0.9, 1.7)), p.y - 0.2);
      s.alb = mix(s.alb, s.alb * vec3<f32>(0.52, 0.50, 0.40), foot * 0.85);
      s.rough = mix(s.rough, s.rough * 0.72, foot);
      let run = value_noise(vec2<f32>(m.x * 6.5, p.y * 0.20)) * value_noise(vec2<f32>(m.x * 1.3 + 7.1, p.y * 0.08));
      let streak = smoothstep(0.24, 0.52, run) * smoothstep(0.9, 3.6, above);
      s.alb *= 1.0 - streak * select(0.34, 0.52, concrete);
      s.alb *= 1.0 - 0.3 * smoothstep(3.62, 3.70, above);
    }
  }
  let macro_v = 1.0 + bp.base.w * 0.30 * (vfbm(m * bp.knobs.x) - 0.5);
  let albedo = clamp(s.alb * tint * macro_v, vec3<f32>(0.0), vec3<f32>(0.9));

  // ---- relief, occlusion, light
  let sl = s.slope * bump;
  var nw = vec3<f32>(sl.x, -sl.y, 0.0);
  if (is_slab) { nw = vec3<f32>(sl.x, 0.0, -sl.y); }
  else if (absn.x > absn.z) { nw = vec3<f32>(0.0, -sl.y, sl.x); }
  let nrm = normalize(n + nw);
  var occ = s.occ;
  // corners and wall feet gather shade
  if (!is_slab && !is_trim) { occ *= mix(0.55, 1.0, smoothstep(0.0, 0.60, min(above, 3.7 - above))); }
  if (indoors && is_slab) {
    let wall = min(bp.band.z - 0.25 - abs(to_c.x), bp.band.w - 0.25 - abs(to_c.y));
    occ *= mix(0.50, 1.0, smoothstep(0.0, 0.9, wall));
  }
  room = select(0.0, 1.0, indoors);
  let li = light_surface(p, n, nrm, albedo, s.rough, metal, occ, select(1.0, 0.36, indoors));
  var out: OpaqueOut;
  out.hdr      = vec4<f32>(li.hdr, 1.0);
  out.material = vec2<f32>(metal, clamp(s.rough, 0.15, 1.0));
  out.velocity = abi_motion_vector(in.curr_clip, in.prev_clip);
  out.albedo   = vec4<f32>(albedo, li.shade);
  return out;
}
