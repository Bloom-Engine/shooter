#!/usr/bin/env python3
"""A photographed sky for an arena (the desktop's photographic look, src/realism.ts).

  python tools/gen/photo_sky.py <arena_id> <folder with the .hdr sources>

SKIES names each arena's Poly Haven "puresky" panorama (CC0, 4K Radiance .hdr, from
dl.polyhaven.org/file/ph-assets/HDRIs/hdr/4k/<name>_puresky_4k.hdr). Written to
assets/env/real/<arena_id>.hdr:
- turned about the vertical so the sun in the picture stands over the arena's sun;
- the sun's disc held to CAP times the mean sky: the game's directional light is the sun, and
  a disc of 10,000 in the reflections would be counted twice and sparkle;
- scaled so that flat open ground receives exactly 1 from the sky (irradiance / pi), so an
  arena's `real_sun` is the sun against the sky and nothing else;
- below the horizon the colour of the ground, not the mirrored sky these files carry: it is what
  lights the underside of things.
Needs numpy and ffmpeg.
"""
import json, math, subprocess, sys
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
SKIES = {   # source, saturation, cap, ground colour
    "arena_02": ("table_mountain_2",     0.90, 30, (0.16, 0.17, 0.10)),
    "arena_03": ("kloofendal_28d_misty", 0.75, 25, (0.15, 0.16, 0.12)),
    "arena_04": ("wasteland_clouds",     0.95, 25, (0.15, 0.13, 0.11)),
    "arena_05": ("overcast_soil",        0.80, 12, (0.20, 0.18, 0.15)),
    "arena_06": ("kloppenheim_02",       1.15, 20, (0.07, 0.08, 0.08)),
}
# The night photograph's stars are streaks several texels long (a long exposure), which read as rain
# at a texel per two or three pixels: they are taken out and points drawn in their place.
NIGHT = {"arena_06"}
LUM = np.array([0.2126, 0.7152, 0.0722], np.float32)


def blur(a, n, axis, wrap):
    """Box of 2n+1 along one axis; three in a row are close to a Gaussian."""
    pad = [(0, 0)] * a.ndim
    pad[axis] = (n + 1, n)
    c = np.cumsum(np.pad(a, pad, mode="wrap" if wrap else "edge").astype(np.float64), axis=axis)
    size = 2 * n + 1
    hi = np.take(c, np.arange(size, c.shape[axis]), axis=axis)
    lo = np.take(c, np.arange(0, c.shape[axis] - size), axis=axis)
    return ((hi - lo) / size).astype(np.float32)


def clean_night(sky):
    """The sky without its stars, smooth: an opening along the vertical (a streak is stretched
    sideways toward the zenith, never tall), then a blur."""
    def along(a, f, n=8):
        out = a.copy()
        for k in range(1, n + 1):
            out[k:] = f(out[k:], a[:-k])
            out[:-k] = f(out[:-k], a[k:])
        return out
    out = along(along(sky, np.minimum), np.maximum)
    for _ in range(3):
        out = blur(blur(out, 6, 0, False), 6, 1, True)
    return out


def add_stars(sky, count=1500):
    rng = np.random.default_rng(6)
    h, w, _ = sky.shape
    base = float(np.median(sky @ LUM))
    y = np.minimum((np.arccos(rng.random(count)) / (math.pi / 2) * h).astype(int), h - 1)   # even over the dome
    x = rng.integers(0, w, count)
    mag = base * np.minimum(0.25 * rng.random(count) ** -0.6, 4.0)
    tint = np.stack([1 + 0.15 * rng.standard_normal(count), np.ones(count), 1 + 0.15 * rng.standard_normal(count)], -1)
    # haze hides the ones near the horizon
    mag = mag * np.clip((h - y) / h * 3 - 0.3, 0, 1)
    sky = sky.copy()
    np.add.at(sky, (y, x), (mag[:, None] * np.clip(tint, 0.6, 1.4)).astype(np.float32))
    return sky


def main():
    arena, src = sys.argv[1], Path(sys.argv[2])
    name, sat, cap, ground = SKIES[arena]
    w, h = 4096, 2048
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(src / f"{name}.hdr"), "-f", "rawvideo",
                          "-pix_fmt", "gbrpf32le", "-"], capture_output=True, check=True).stdout
    g, b, r = np.frombuffer(raw, np.float32).reshape(3, h, w)
    im = np.stack([r, g, b], -1).copy()
    im = np.nan_to_num(im, nan=0, posinf=60000)
    half = h // 2
    sky = im[:half]
    theta = (np.arange(half) + 0.5) / h * math.pi
    area = (np.sin(theta) * (math.pi / h) * (2 * math.pi / w))[:, None]
    lum = sky @ LUM
    # the sun: the middle of the brightest light in the upper half
    hot = np.where(lum > np.quantile(lum, 0.9997), lum, 0) * area
    ang = (np.arange(w) + 0.5) / w * 2 * math.pi
    az = math.atan2((hot * np.sin(ang)).sum(), (hot * np.cos(ang)).sum())
    alt = 90 - math.degrees((hot.sum(1) * theta).sum() / hot.sum())
    world = json.loads((ROOT / "assets/worlds" / f"{arena}.world.json").read_text(encoding="utf8"))
    sx, sy, sz = world["environment"]["sunDirection"]
    want = math.atan2(sz, sx)              # the engine's u = atan2(z, x) / 2 pi
    im = np.roll(im, int(round((want - az) / (2 * math.pi) * w)), axis=1)
    sky = im[:half]; lum = sky @ LUM
    mean = float((lum * area).sum() / (area.sum() * w))
    # soft shoulder toward the cap, hue kept
    lim = cap * float(np.median(lum))
    out = np.where(lum > lim * 0.5, lim * (1 - 0.5 * np.exp(-(lum / lim - 0.5) * 2)), lum)
    sky = sky * (out / np.maximum(lum, 1e-9))[..., None]
    sky = np.maximum(0, (sky @ LUM)[..., None] * (1 - sat) + sky * sat)
    if arena in NIGHT:
        sky = clean_night(sky)
    e = float(((sky @ LUM) * area * np.cos(theta)[:, None]).sum()) / math.pi
    sky = sky / e
    if arena in NIGHT:
        sky = add_stars(sky)
        # an .hdr holds eight bits a channel: noise of one step keeps the moon's glow from banding
        step = np.exp2(np.ceil(np.log2(np.maximum(sky.max(-1, keepdims=True), 1e-9)))) / 256
        sky = np.maximum(0, sky + (np.random.default_rng(7).random(sky.shape, np.float32) - 0.5) * step)
    low = np.broadcast_to(np.array(ground, np.float32), sky.shape).copy()
    k = np.clip(np.arange(half) / 40, 0, 1)[:, None, None]          # three degrees of haze under the horizon
    low = sky[-1:] * (1 - k) * 0.7 + low * k * 1.0
    full = np.concatenate([sky, low]).astype(np.float32)
    dst = ROOT / "assets/env/real" / f"{arena}.hdr"
    planes = np.stack([full[..., 1], full[..., 2], full[..., 0]]).tobytes()
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "gbrpf32le", "-s", f"{w}x{h}",
                    "-i", "-", "-frames:v", "1", "-update", "1", str(dst)], input=planes, check=True)
    print(f"{arena}: {name}, sun {alt:.0f} deg up in the picture, {math.degrees(math.asin(sy / math.hypot(sx, sy, sz))):.0f} in the arena; "
          f"mean {mean:.3g}, {dst.stat().st_size / 1e6:.1f} MB")


main()
