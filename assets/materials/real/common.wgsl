// The desktop's physically based light, shared by the ground, the house and the plants
// (src/realism.ts joins this file in front of each shader). It is the engine's own model for
// scene nodes, so the Trooper, the creatures and what they stand on see one sun, one sky and
// the same lamps. Taken over from Home Stretch (assets/shaders/real/common.wgsl).
#include "material_abi.wgsl"
#include "common/pbr.wgsl"
#include "common/shadows.wgsl"
#include "common/local_shadows.wgsl"
#include "common/clouds.wgsl"

// ---- noise (no sin: the sin hash breaks up into bands on some GPUs)
fn rhash(p: vec2<f32>) -> f32 {
  var q = fract(vec3<f32>(p.xyx) * 0.1031);
  q = q + dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
fn rnoise(p: vec2<f32>) -> f32 {
  let i = floor(p); let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(rhash(i), rhash(i + vec2<f32>(1.0, 0.0)), u.x),
             mix(rhash(i + vec2<f32>(0.0, 1.0)), rhash(i + vec2<f32>(1.0, 1.0)), u.x), u.y);
}
fn rfbm(p: vec2<f32>) -> f32 {
  let r = mat2x2<f32>(0.80, 0.60, -0.60, 0.80);
  let p2 = r * p * 2.13 + 17.3; let p3 = r * p2 * 2.07 + 5.1;
  return rnoise(p) * 0.55 + rnoise(p2) * 0.29 + rnoise(p3) * 0.16;
}

// ---- one scanned surface. n.xy: along u, and along MINUS v (the scans' green points up the picture).
// The normal slice carries roughness in blue and occlusion in alpha (tools/pack-arm.ts).
struct Surf { alb: vec3<f32>, slope: vec2<f32>, rough: f32, occ: f32 };

fn scan(layer: i32, uv: vec2<f32>, dx: vec2<f32>, dy: vec2<f32>) -> Surf {
  var s: Surf;
  s.alb = textureSampleGrad(albedo_array, albedo_array_samp, uv, layer, dx, dy).rgb;
  let t = textureSampleGrad(normal_array, albedo_array_samp, uv, layer, dx, dy);
  let xy = t.xy * 2.0 - 1.0;
  s.slope = xy / sqrt(max(1.0 - dot(xy, xy), 0.09));
  s.rough = t.b; s.occ = t.a;
  return s;
}

// The picture is drawn small and rebuilt larger by the temporal filter, so a texture must be read as
// sharp as the LARGE picture needs: the engine's own models are, and without this the ground, the
// house and the plants were a whole mip softer than what stands on them.
fn lod_bias() -> f32 { return clamp(view.shadow_splits.w, -2.0, 0.0); }

// ---- light
struct Lit { hdr: vec3<f32>, shade: f32 };

fn env_irradiance(n: vec3<f32>) -> vec3<f32> {
  let k = select(view.point_light_count.z, view.camera_pos.w, view.point_light_count.z < 0.0);
  return textureSampleLevel(env_diffuse_tex, env_samp, dir_to_equirect_uv(n), 0.0).rgb * k;
}

/// 1 in a room (house.wgsl sets it): what comes in through the windows has been round the room, so it
/// is one soft, nearly neutral light. By its direction alone each wall took the colour of a piece of
/// sky it cannot see, blue here and orange there, and the floor mirrored the zenith.
var<private> room: f32 = 0.0;
fn room_light(n: vec3<f32>) -> vec3<f32> {
  let e = (env_irradiance(vec3<f32>(0.0, 1.0, 0.0)) + env_irradiance(vec3<f32>(1.0, 0.0, 0.0)) + env_irradiance(vec3<f32>(-1.0, 0.0, 0.0))
         + env_irradiance(vec3<f32>(0.0, 0.0, 1.0)) + env_irradiance(vec3<f32>(0.0, 0.0, -1.0))) * 0.2;
  let y = dot(e, vec3<f32>(0.2126, 0.7152, 0.0722));
  return mix(e, vec3<f32>(y), 0.70) * vec3<f32>(1.04, 1.0, 0.93) * (0.92 + 0.14 * n.y);
}

/// 1 on dry earth (ground.wgsl sets it). The model above is for a plate with fine scratches: seen at a
/// shallow angle even a rough black one mirrors the horizon, and every far slope lay there like snow.
/// Earth is grains, litter and stalks that hide each other at that angle, and its horizon is a wood.
var<private> matte: f32 = 0.0;

/// The clouds' shadow, where the vertex shader has worked it out (ground.wgsl): it changes over tens of
/// metres and costs five octaves of noise. Below zero: work it out here.
var<private> clouded: f32 = -1.0;

/// `open` is how much of the sky reaches the place at all: 1 outdoors, a third in a room.
fn light_surface(p: vec3<f32>, ng: vec3<f32>, n: vec3<f32>, alb: vec3<f32>, rough_in: f32,
                 metal: f32, occ: f32, open: f32) -> Lit {
  let v = normalize(view.camera_pos.xyz - p);
  let l = normalize(view.sun_dir.xyz);
  let rough = clamp(rough_in, 0.08, 1.0);
  let sun_sh = sample_sun_shadow_n(p, ng);
  var cloud = clouded;
  if (cloud < 0.0) { cloud = cloud_shadow_at_weather(p, l, frame.wind.xy, frame.time, frame.cloud, frame.weather.x); }
  var lit = view.ambient.rgb * view.ambient.a * alb * occ * open;
  let plain = alb * max(dot(n, l), 0.0) * 0.3183;
  lit += mix(min(brdf_direct(n, v, l, alb, metal, rough), vec3<f32>(6.0)), plain, matte * 0.85)
       * view.sun_color.rgb * view.sun_dir.w * sun_sh * cloud;

  let count = min(u32(view.point_light_count.x), 256u);
  for (var i = 0u; i < count; i = i + 1u) {
    let pos = view.point_lights[i].position;
    let d3 = pos.xyz - p;
    let d2 = dot(d3, d3);
    if (d2 >= pos.w * pos.w || d2 <= 0.0) { continue; }
    let d = sqrt(d2);
    let k = 1.0 - d / pos.w;
    let c = view.point_lights[i].color;
    var e = c.w * k * k;
    if (dot(n, d3) <= 0.0 || e < 0.01) { continue; }
    e = e * local_light_shadow(i, p, ng);
    lit += min(brdf_direct(n, v, d3 / d, alb, metal, rough), vec3<f32>(4.0)) * c.rgb * e;
  }

  let ndv = max(dot(n, v), 0.0);
  let f0 = mix(vec3<f32>(0.04), alb, metal);
  let f = f_schlick_roughness(ndv, f0, rough);
  let mips = f32(textureNumLevels(env_tex));
  var r = reflect(-v, n);
  r.y = max(r.y, 0.02);                 // the ground never mirrors what is under it
  var env = sample_env(normalize(r), rough * max(mips - 1.0, 0.0));
  var irr = env_irradiance(n);
  if (room > 0.0) { let rl = room_light(n); irr = mix(irr, rl, room); env = mix(env, rl * 0.8, room); }
  let ab = textureSampleLevel(brdf_lut_tex, brdf_lut_samp, vec2<f32>(ndv, rough), 0.0).rg;
  let spec = env * (f0 * ab.x + ab.y) * mix(1.0, 0.12 + 0.88 * smoothstep(0.05, 0.75, r.y), matte);
  let indirect = (irr * alb * (vec3<f32>(1.0) - f) * (1.0 - metal) + spec * occ) * occ * open;
  // what keeps the sun off a place keeps some of the sky off it too
  lit += indirect * mix(0.62, 1.0, sun_sh);

  var o: Lit;
  o.hdr = select(vec3<f32>(0.0), lit, lit == lit);
  o.shade = 1.0 - sun_sh;
  return o;
}
