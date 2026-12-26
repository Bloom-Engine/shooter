// Blade grass of the desktop's photographic look: grass_instanced.wgsl's vertex stage, thin leaves
// that let the sun through (the engine's measured leaf shares), and common.wgsl's light.
#include "common/instance_lod.wgsl"

struct GrassParams {
  base: vec4<f32>,
  lod: vec4<f32>,
  lod_look: vec4<f32>,
};
@group(2) @binding(11) var<uniform> grass: GrassParams;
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
  @location(11) instance_extra:  vec3<f32>,
};

struct VsOut {
  @invariant @builtin(position) clip_pos:     vec4<f32>,
  @location(0)       world_pos:    vec3<f32>,
  @location(1)       world_normal: vec3<f32>,
  @location(2)       blade_tint:   vec3<f32>,
  @location(3)       tip_weight:   f32,
  @location(4)       curr_clip:    vec4<f32>,
  @location(5)       prev_clip:    vec4<f32>,
  @location(6)       dist_fade:    f32,
  @location(7)       seed:         vec2<f32>,   // the tuft's dryness, and a number of its own
  @location(8) cloud: f32,   // cloud shadow: far larger than a plant, so once a corner
};

@vertex
fn vs_main(in: InstancedVertexInput) -> VsOut {
  var out: VsOut;
  let d_cam = length(view.camera_pos.xz - in.instance_pos.xz);
  let fade  = smoothstep(6.0, 42.0, d_cam);
  // A blade narrower than a pixel is there in one frame and gone in the next: widen it before that.
  // Nor can one a pixel wide be seen to sway: it only blinks, so past a few metres it stands still.
  let still = 1.0 - smoothstep(3.5, 13.0, d_cam);
  let thick = smoothstep(2.5, 30.0, d_cam);
  let lod_level = instance_lod_level(distance(view.camera_pos.xyz, in.instance_pos), grass.lod,
                                     in.instance_extra.y);
  let lod_vis   = instance_lod_visible(in.instance_extra.x, lod_level, grass.lod.w);
  let lod_fill  = mix(1.0, instance_lod_fill(lod_level, grass.lod.w), grass.lod_look.x);
  let wide  = (1.0 + thick * 3.4) * lod_fill;
  let scaled = vec3<f32>(in.position.x * wide, in.position.y, in.position.z * wide)
             * (in.instance_scale * lod_vis)
             // out of the lens, as in plants.wgsl
             * mix(1.0, smoothstep(0.8, 2.0, d_cam), smoothstep(-0.25, 0.10, in.instance_pos.y + in.instance_scale - (view.camera_pos.y - 0.45)));
  let cy = cos(in.instance_rot_y);
  let sy = sin(in.instance_rot_y);
  let rotated = vec3<f32>(
     cy * scaled.x + sy * scaled.z,
     scaled.y,
    -sy * scaled.x + cy * scaled.z,
  );
  let tip   = in.color.r;
  let phase = dot(in.instance_pos.xz, frame.wind.xy * 0.6)
            + frame.time * frame.wind.w;
  let sway  = sin(phase) * frame.wind.z * 0.16 * still * tip;
  let displaced = rotated + vec3<f32>(frame.wind.x, 0.0, frame.wind.y) * sway;
  let world = displaced + in.instance_pos;
  let n_rot = vec3<f32>(
     cy * in.normal.x + sy * in.normal.z,
     in.normal.y,
    -sy * in.normal.x + cy * in.normal.z,
  );

  out.world_pos    = world;
  out.world_normal = normalize(n_rot);
  out.clip_pos     = view.view_proj * vec4<f32>(world, 1.0);
  out.tip_weight   = tip;
  out.dist_fade    = fade;
  out.blade_tint   = grass.base.rgb * in.instance_tint.rgb;
  let h = rhash(in.instance_pos.xz * 7.3);
  // the scatter's red over green says how dry the spot is (environment.ts); a few dead tufts anywhere
  let dry = clamp((in.instance_tint.r / max(in.instance_tint.g, 0.01) - 0.92) * 2.6, 0.0, 1.0);
  out.seed = vec2<f32>(clamp(dry * 0.75 + smoothstep(0.80, 1.0, h) * 0.5, 0.0, 1.0), fract(h * 57.31));
  // The motion reported is the camera's alone. With each blade's own sway in it, neighbours differ,
  // the temporal filter takes that for an edge being uncovered and drops its history: the meadow
  // then shows one raw, aliased frame after another. The sway itself is millimetres a frame.
  out.curr_clip = out.clip_pos;
  out.prev_clip = view.prev_view_proj * vec4<f32>(world, 1.0);
  out.cloud = cloud_shadow_at_weather(out.world_pos, normalize(view.sun_dir.xyz), frame.wind.xy, frame.time, frame.cloud, frame.weather.x);
  return out;
}

@fragment
fn fs_main(in: VsOut) -> OpaqueOut {
  let p = in.world_pos;
  let v = normalize(view.camera_pos.xyz - p);
  let l = normalize(view.sun_dir.xyz);
  var n = normalize(in.world_normal);
  if (dot(n, v) < 0.0) { n = -n; }
  let far = in.dist_fade;
  // Past a few metres a blade is about a pixel wide, and a bright tip over a dark foot blinks as
  // it sways: the two run together into the stand's mean colour well before that.
  let blur = smoothstep(3.0, 18.0, distance(view.camera_pos.xyz, p));
  // a stand of blades answers the light as a field does, not as single cards
  let soft = normalize(mix(n, vec3<f32>(0.0, 1.0, 0.0), 0.35 + 0.50 * blur));

  // living blade, straw: measured reflectance, both darker and greyer than one expects of a lawn
  let dry = in.seed.x;
  let green = in.blade_tint * mix(vec3<f32>(0.78, 0.80, 0.90), vec3<f32>(1.26, 1.08, 1.06), in.seed.y);
  let straw = vec3<f32>(0.190, 0.158, 0.075) * mix(0.75, 1.15, in.seed.y);
  let tip = in.tip_weight;
  // tips dry out first
  var alb = mix(green, straw, clamp(dry * (0.22 + 0.45 * tip), 0.0, 1.0));
  alb = alb * mix(mix(0.62, 1.12, tip), 0.94, blur * 0.85);
  // a blade is pale and straw-coloured where it leaves the earth: a dark foot showed its cut edge
  alb = mix(alb, vec3<f32>(0.105, 0.088, 0.050), (1.0 - smoothstep(0.0, 0.34, tip)) * 0.75 * (1.0 - blur * 0.85));

  // the foot of a tuft stands in the shade of its neighbours, for the sun as for the sky
  let open = mix(mix(0.46, 1.0, smoothstep(0.0, 0.75, tip)), 0.70, blur * 0.75);
  let sun_sh = sample_sun_shadow(p);
  let cloud  = in.cloud;
  let sun = view.sun_color.rgb * view.sun_dir.w * sun_sh * cloud;
  let share = mix(LEAF_GRASS_THROUGH, LEAF_GRASS_DRY_THROUGH, dry) * grass.base.w;
  var lit = leaf_through_light(soft, l, alb, share, sun) * open;
  // the waxy sheen of a blade, only near enough to see one
  lit += min(brdf_direct(n, v, l, vec3<f32>(0.0), 0.0, 0.48), vec3<f32>(1.0)) * sun * open * (1.0 - blur) * 0.5;

  let count = min(u32(view.point_light_count.x), 256u);
  for (var i = 0u; i < count; i = i + 1u) {
    let pos = view.point_lights[i].position;
    let d3 = pos.xyz - p; let d2 = dot(d3, d3);
    if (d2 >= pos.w * pos.w || d2 <= 0.0) { continue; }
    let d = sqrt(d2); let k = 1.0 - d / pos.w; let c = view.point_lights[i].color;
    lit += leaf_through_light(soft, d3 / d, alb, share, c.rgb * (c.w * k * k)) * open;
  }
  lit += alb * (env_irradiance(vec3<f32>(0.0, 1.0, 0.0)) * mix(0.62, 1.0, sun_sh) + view.ambient.rgb * view.ambient.a) * open;

  var out: OpaqueOut;
  out.hdr = vec4<f32>(select(vec3<f32>(0.0), lit, lit == lit), 1.0);
  out.material = vec2<f32>(0.0, 0.92);
  out.velocity = abi_motion_vector(in.curr_clip, in.prev_clip);
  out.albedo = vec4<f32>(alb, 1.0 - sun_sh);
  return out;
}
