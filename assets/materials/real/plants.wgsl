// Plant cards and the far trees of the desktop's photographic look: card_instanced.wgsl's vertex
// stage with common.wgsl's light. A far tree is one flat picture; it is lit as the round crown it
// shows, in clumps of leaves (Home Stretch's flora.wgsl).
struct CardParams {
  tint:  vec4<f32>,   // rgb multiplies the texture, w = backlit transmission strength
  knobs: vec4<f32>,   // x = alpha cutoff, y = wind scale, z = distance (m) where cards start to
                      // flatten toward their mean colour (0 = never), w = self-shadow depth
};
@group(2) @binding(11) var<uniform> card: CardParams;

struct InstancedVertexInput {
  @location(0)  position:        vec3<f32>,
  @location(1)  normal:          vec3<f32>,
  @location(2)  color:           vec4<f32>,
  @location(3)  uv:              vec2<f32>,
  @location(4)  joints:          vec4<f32>,
  @location(5)  weights:         vec4<f32>,
  @location(6)  tangent:         vec4<f32>,
  @location(7)  instance_pos:    vec3<f32>,
  @location(8)  instance_rot_y:  f32,
  @location(9)  instance_scale:  f32,
  @location(10) instance_tint:   vec4<f32>,
};

struct VsOut {
  @invariant @builtin(position) clip_pos: vec4<f32>,
  @location(0) world_pos:    vec3<f32>,
  @location(1) world_normal: vec3<f32>,
  @location(2) tint:         vec3<f32>,
  @location(3) uv_slice:     vec3<f32>,
  @location(4) curr_clip:    vec4<f32>,
  @location(5) prev_clip:    vec4<f32>,
  @location(6) height01:     f32,
  @location(7) seed:         f32,
  @location(8) cloud: f32,   // cloud shadow: far larger than a plant, so once a corner
  @location(9) @interpolate(flat) tile: f32,   // far trees: the picture in the atlas
};

/// Which of the far trees' four pictures this one shows (tools/gen/far_trees.py): 0 and 1 broadleaf,
/// 2 and 3 firs. They stand in stands, a few strays among each other.
fn tree_tile(at: vec2<f32>, seed: f32) -> f32 {
  let stand = rnoise(at * 0.031 + 4.7) + (seed - 0.5) * 0.34;
  return select(0.0, 2.0, stand > 0.47) + step(0.5, fract(seed * 7.31));
}

fn sway_at(ipos: vec3<f32>, t: f32, w: f32) -> vec3<f32> {
  let phase = dot(ipos.xz, frame.wind.xy * 0.6) + t * frame.wind.w;
  let gust  = sin(phase) + 0.35 * sin(phase * 2.3 + ipos.x);
  // A far plant's leaves are pixels wide: they would blink, not sway.
  let still = 1.0 - smoothstep(5.0, 18.0, distance(view.camera_pos.xz, ipos.xz));
  return vec3<f32>(frame.wind.x, 0.0, frame.wind.y) * (gust * frame.wind.z * 0.2 * still * w * card.knobs.y);
}

@vertex
fn vs_main(in: InstancedVertexInput) -> VsOut {
  var out: VsOut;
  var scaled = in.position * in.instance_scale;
  if (in.color.b > 0.45 && in.color.b < 0.55) {
    let h1 = rhash(in.instance_pos.xz * 3.7); let h2 = rhash(in.instance_pos.zx * 2.9 + 4.0);
    scaled = scaled * vec3<f32>(mix(0.80, 1.28, h2), mix(0.76, 1.36, h1), mix(0.80, 1.28, fract(h1 + h2)));
    let fir = tree_tile(in.instance_pos.xz, rhash(in.instance_pos.xz * 5.1)) > 1.5;
    if (fir) { scaled *= vec3<f32>(1.15, 1.22, 1.15); } else { scaled.x += scaled.y * (h2 - 0.5) * 0.14; }
  }
  // A plant tall enough to stand in the lens gets out of the way: the camera follows a few metres
  // behind the player, and one fern at arm's length hid them and half the field.
  let reach = in.instance_pos.y + in.instance_scale - (view.camera_pos.y - 0.45);
  scaled *= mix(1.0, smoothstep(0.9, 2.3, distance(view.camera_pos.xz, in.instance_pos.xz)), smoothstep(-0.25, 0.10, reach));
  let cy = cos(in.instance_rot_y);
  let sy = sin(in.instance_rot_y);
  var rotated = vec3<f32>(cy * scaled.x + sy * scaled.z, scaled.y, -sy * scaled.x + cy * scaled.z);
  if (in.color.b > 0.45 && in.color.b < 0.55) {
    // A far tree turns to the camera, give or take twenty degrees: on a card that stands still and is seen
    // at a slant the crown is squeezed into upright streaks, and the wood looked melted.
    let to = normalize(view.camera_pos.xz - in.instance_pos.xz + vec2<f32>(1e-4, 0.0));
    let q = (rhash(in.instance_pos.zx * 1.7) - 0.5) * 0.7;
    let right = vec2<f32>(to.y * cos(q) + to.x * sin(q), -to.x * cos(q) + to.y * sin(q));
    let h2 = rhash(in.instance_pos.zx * 2.9 + 4.0);
    let fir = tree_tile(in.instance_pos.xz, rhash(in.instance_pos.xz * 5.1)) > 1.5;
    let off = (in.uv.x - 0.5) * in.instance_scale * mix(0.80, 1.28, h2) * select(1.0, 1.15, fir)
      * select(-1.0, 1.0, fract(h2 * 9.7) > 0.5) + select(scaled.y * (h2 - 0.5) * 0.14, 0.0, fir);
    rotated = vec3<f32>(right.x * off, scaled.y, right.y * off);
  }
  // a bush is stiffer than a stalk of grass
  let w = in.color.r * in.instance_scale * select(1.0, 0.45, in.color.b > 0.05 && in.color.b < 0.15);
  // plants follow the ground they stand on: its slope is packed in the tint's alpha (src/flora.ts)
  if (in.instance_tint.a > 1.5 && (in.color.b < 0.45 || in.color.b > 0.55)) {
    let k = in.instance_tint.a - 2.0; let a = floor(k / 1024.0);
    let slope = (vec2<f32>(a, k - a * 1024.0) / 1000.0 - 0.5) * 2.0;
    rotated.y += dot(slope, rotated.xz);
  }
  var n_in = in.normal;
  if (in.color.b > 0.05 && in.color.b < 0.15) {
    // a sprig of the bush: its card turns round its own stem to the camera (buildSprigs in src/flora.ts)
    let stem = vec3<f32>(cy * n_in.x + sy * n_in.z, n_in.y, -sy * n_in.x + cy * n_in.z);
    let across = cross(stem, view.camera_pos.xyz - in.instance_pos - rotated);
    rotated += across / max(length(across), 1e-4) * (in.color.a - 0.5) * in.instance_scale;
    n_in = vec3<f32>(n_in.x * 0.8, 0.85, n_in.z * 0.8);
  }
  if (in.color.b > 0.55 && in.color.b < 0.65) {
    // A low tuft seen from above is seen along its card and lies there flat: its tips lean away from the eye.
    let to = in.instance_pos - view.camera_pos.xyz; let flat_d = max(length(to.xz), 0.1);
    let steep = clamp(-to.y / flat_d, 0.0, 1.0);
    let lean = to.xz / flat_d * (in.color.r * in.instance_scale * 0.26 * steep);
    rotated += vec3<f32>(lean.x, 0.0, lean.y);
  }
  let world = rotated + in.instance_pos + sway_at(in.instance_pos, frame.time, w);
  let n_rot = vec3<f32>(cy * n_in.x + sy * n_in.z, n_in.y, -sy * n_in.x + cy * n_in.z);
  out.world_pos    = world;
  out.world_normal = normalize(n_rot);
  out.clip_pos     = view.view_proj * vec4<f32>(world, 1.0);
  out.tint         = card.tint.rgb * in.instance_tint.rgb * in.color.g;   // green: a sprig's own shade
  out.uv_slice     = vec3<f32>(in.uv, in.color.b * 10.0);
  out.height01     = in.color.r;
  out.seed = rhash(in.instance_pos.xz * 5.1);
  out.tile = tree_tile(in.instance_pos.xz, out.seed);
  // Bushes and ferns report their sway: told that they stood still, the temporal filter smeared their
  // leaves into level streaks. Grass and stalks report the camera's motion alone, as in grass.wgsl:
  // a clump is thin, its neighbours sway differently, and with its own motion in it the meadow flickered.
  var before = world;
  if (in.color.b < 0.15) {
    before += sway_at(in.instance_pos, frame.time - clamp(frame.delta_time, 0.0, 0.1), w) - sway_at(in.instance_pos, frame.time, w);
  }
  out.curr_clip = out.clip_pos;
  out.prev_clip = view.prev_view_proj * vec4<f32>(before, 1.0);
  out.cloud = cloud_shadow_at_weather(out.world_pos, normalize(view.sun_dir.xyz), frame.wind.xy, frame.time, frame.cloud, frame.weather.x);
  return out;
}

@fragment
fn fs_main(in: VsOut) -> OpaqueOut {
  let slice = i32(in.uv_slice.z + 0.5);
  let uv = in.uv_slice.xy;
  let is_tree = slice == 5;
  // a far tree reads its own quarter, half a texel inside it
  let quarter = (vec2<f32>(in.tile % 2.0, floor(in.tile * 0.5)) + clamp(uv, vec2<f32>(0.002), vec2<f32>(0.998))) * 0.5;
  let tex = textureSampleBias(albedo_array, albedo_array_samp, select(uv, quarter, is_tree), slice, lod_bias());
  let side = sign(dpdx(uv.x) + 1e-9);
  let px = max(length(dpdx(uv)), length(dpdy(uv))) * select(1024.0, 512.0, is_tree) * exp2(lod_bias());
  let face = cross(dpdx(in.world_pos), dpdy(in.world_pos));
  let tree = select(0.0, 1.0, is_tree);
  // the smaller mips average the gaps between leaves away: ask for less there, or a far plant thins out
  var cut = mix(card.knobs.x, 0.20, clamp(log2(max(px, 1.0)) * 0.22, 0.0, 1.0));
  if (slice == 1) {
    // a sprig seen along its card is a smear of leaves; the others round it show the bush
    let see = abs(dot(normalize(face + vec3<f32>(1e-12)), normalize(view.camera_pos.xyz - in.world_pos)));
    cut = select(max(cut, 0.34), 2.0, see < 0.24);
  }
  if (tree > 0.5) {
    // seen edge on a tree's card is a dark strip in the middle of its crown; the one across it shows the tree
    let to = normalize((view.camera_pos.xyz - in.world_pos).xz + vec2<f32>(1e-4, 0.0));
    cut = mix(1.01, cut, smoothstep(0.18, 0.45, abs(dot(normalize(face.xz + vec2<f32>(1e-9, 0.0)), to))));
    // the smallest mips blend the picture's edges into its neighbours': a row of dots above the crowns
    let m = clamp(px / 512.0 * 1.5, 0.004, 0.06);
    if (min(uv.y, min(uv.x, 1.0 - uv.x)) < m) { cut = 2.0; }
  }
  // `discard` alone only hides the pixel: the light, the shadows and the lamps below would still
  // be worked out for it, and most of a card is empty.
  var none: OpaqueOut;
  // A card meets the ground in a ruled line, and a clump looked cut out and set down. Single stalks
  // reach down to different depths instead, so the edge is ragged and earth shows between them.
  if (slice == 0 || slice == 3 || slice == 4 || (slice >= 6 && slice <= 8)) {
    let stalk = rhash(vec2<f32>(floor(uv.x * 70.0), in.seed * 91.0)) * 0.6 + rnoise(vec2<f32>(uv.x * 11.0, in.seed * 57.0)) * 0.4;
    if (in.height01 < stalk * 0.24) { discard; return none; }
  }
  // a far trunk ends in roots and litter, not in a saw cut
  if (tree > 0.5 && 1.0 - uv.y < 0.004 + 0.030 * rnoise(vec2<f32>(uv.x * 60.0, in.seed * 77.0))) { discard; return none; }
  if (tex.a < cut) { discard; return none; }

  let p = in.world_pos;
  let v = normalize(view.camera_pos.xyz - p);
  let l = normalize(view.sun_dir.xyz);
  let h = in.height01;
  var alb = tex.rgb * in.tint;
  // no two plants the same green: some blue-grey and dark, some yellowed
  alb *= mix(vec3<f32>(0.72, 0.80, 0.86), vec3<f32>(1.22, 1.06, 0.90), in.seed);
  if (slice == 1) { alb *= vec3<f32>(0.62, 0.56, 0.66); }   // the bush: its tint was made for the classic light
  // The scanned lawn grass is darker and bluer than the blades it stands among: small dark plants lying about.
  if (slice == 6) {
    alb = mix(alb * vec3<f32>(1.50, 1.36, 1.22), vec3<f32>(0.105, 0.088, 0.050), (1.0 - smoothstep(0.0, 0.40, h)) * 0.6);
  }
  // the reed's picture is far yellower than a living reed bed
  if (slice == 2) { alb = mix(vec3<f32>(dot(alb, vec3<f32>(0.21, 0.72, 0.07))), alb, 0.6) * vec3<f32>(0.62, 0.74, 0.66); }
  var n = normalize(in.world_normal);
  if (tree > 0.5) {
    let seed = in.seed * 57.0;
    let c1 = rnoise(vec2<f32>(uv.x * 9.0, (1.0 - uv.y) * 11.0) + seed);
    let c2 = rnoise(vec2<f32>(uv.x * 21.0, (1.0 - uv.y) * 25.0) + seed * 1.7);
    let right = normalize(cross(-v, vec3<f32>(0.0, 1.0, 0.0)) + vec3<f32>(1e-4, 0.0, 0.0));
    let ch = 1.0 - uv.y;
    let nx = clamp((uv.x * 2.0 - 1.0) * side * 1.15 + (c1 - 0.5) * 0.9, -1.0, 1.0);
    let ny = clamp((ch - 0.55) * 1.9 + (c2 - 0.5) * 0.9, -0.8, 1.0);
    n = normalize(right * nx + vec3<f32>(0.0, ny, 0.0) + v * sqrt(max(1.0 - nx * nx, 0.08)) * 0.8);
    alb *= mix(1.0, 0.62 + 0.76 * (c1 * 0.55 + c2 * 0.45), smoothstep(0.25, 0.45, ch));
  }
  // the foot of a plant stands in its own shade; from afar that would dot the ground with dark spots
  let lift = smoothstep(14.0, 48.0, distance(view.camera_pos.xyz, p)) * 0.8;
  let foot = mix(mix(1.0 - card.knobs.w * select(1.25, 0.95, slice == 6), 1.0, smoothstep(0.0, 0.65, h)), 1.0, lift);
  let open = mix(foot, mix(0.62, 1.0, 1.0 - uv.y), tree);

  let sun_sh = sample_sun_shadow(p);
  let cloud  = in.cloud;
  let sun = view.sun_color.rgb * view.sun_dir.w * sun_sh * cloud;
  let wrap = mix(0.45, 0.25, tree);
  let direct = max((dot(n, l) + wrap) / ((1.0 + wrap) * (1.0 + wrap)), 0.0);
  let through = pow(max(dot(v, -l), 0.0), 3.0) * 0.9 + 0.18;
  var lit = alb * sun * (direct * 0.3183 * open);
  lit += alb * vec3<f32>(1.02, 1.05, 0.74) * sun * (through * card.tint.w * 0.3183 * open);

  let count = min(u32(view.point_light_count.x), 256u);
  for (var i = 0u; i < count; i = i + 1u) {
    let pos = view.point_lights[i].position;
    let d3 = pos.xyz - p; let d2 = dot(d3, d3);
    if (d2 >= pos.w * pos.w || d2 <= 0.0) { continue; }
    let k = 1.0 - sqrt(d2) / pos.w; let c = view.point_lights[i].color;
    lit += alb * c.rgb * (c.w * k * k * 0.3183 * 0.6 * open);
  }
  lit += alb * open * (env_irradiance(normalize(n + vec3<f32>(0.0, 0.8, 0.0))) * mix(0.62, 1.0, sun_sh)
                       + view.ambient.rgb * view.ambient.a);

  var out: OpaqueOut;
  out.hdr = vec4<f32>(select(vec3<f32>(0.0), lit, lit == lit), 1.0);
  out.material = vec2<f32>(0.0, 0.92);
  out.velocity = abi_motion_vector(in.curr_clip, in.prev_clip);
  out.albedo = vec4<f32>(alb, 1.0 - sun_sh);
  return out;
}
