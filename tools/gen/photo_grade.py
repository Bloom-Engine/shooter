#!/usr/bin/env python3
"""The colour grade of the desktop's photographic look: assets/env/real/grade.png (a 32-cube strip).

  python tools/gen/photo_grade.py [--sat 0.50] [--contrast 0.5]

The engine applies it after the tonemap, sRGB in and out (setColorGrade). Contrast is put on the
brightness, not on each channel: a curve per channel takes the blue out of every dark green, which is
what made the woods look painted. Then foliage hues (yellow-green to green) are held to what a camera
records of leaves: saturation bends over toward --sat instead of running to 1. Reds, oranges and blues
(barrels, flowers, lamps, sky) are left nearly alone.
"""
import os, sys
import numpy as np
from PIL import Image

opt = lambda k, d: float(sys.argv[sys.argv.index(k) + 1]) if k in sys.argv else d
SAT, CONTRAST = opt("--sat", 0.50), opt("--contrast", 0.5)
N = 32
v = np.linspace(0, 1, N)
b, g, r = np.meshgrid(v, v, v, indexing="ij")            # tile = blue, row = green, column = red
c = np.stack([r, g, b], -1)
luma = c @ np.array([0.2126, 0.7152, 0.0722])
s_curve = luma * luma * (3 - 2 * luma)
want = luma + (s_curve - luma) * CONTRAST
out = c * (want / np.maximum(luma, 1e-4))[..., None]
# greens past 95 degrees (mint) come back toward the olive of leaves in daylight: red joins the green
mx, mn = out.max(-1), out.min(-1)
sat = (mx - mn) / np.maximum(mx, 1e-4)
# hue in degrees, and how much of a leaf colour it is (full from 60 to 150)
d = np.maximum(mx - mn, 1e-6)
R, G, B = out[..., 0], out[..., 1], out[..., 2]
hue = np.where(mx == R, ((G - B) / d) % 6, np.where(mx == G, (B - R) / d + 2, (R - G) / d + 4)) * 60
step = lambda a, z, x: (lambda t: t * t * (3 - 2 * t))(np.clip((x - a) / (z - a), 0, 1))
leaf = step(38, 62, hue) * (1 - step(150, 185, hue))
knee = SAT * 0.55
bent = np.where(sat > knee, knee + (SAT - knee) * (1 - np.exp(-(sat - knee) / (SAT - knee))), sat)
to = sat + (np.minimum(bent, sat) - sat) * leaf
to = to * (1 - 0.10 * (1 - leaf) * step(0.5, 1.0, sat))   # the rest: only the loudest colours give a little
k = to / np.maximum(sat, 1e-4)
grey = out @ np.array([0.2126, 0.7152, 0.0722])
new = mx[..., None] - (mx[..., None] - out) * k[..., None]
new *= (grey / np.maximum(new @ np.array([0.2126, 0.7152, 0.0722]), 1e-4))[..., None]   # same brightness
mint = step(84, 125, hue) * (1 - step(150, 180, hue)) * step(0.08, 0.25, sat)
new[..., 0] += (new[..., 1] * 0.95 - new[..., 0]) * 0.65 * mint * (new[..., 1] > new[..., 0])
new = np.clip(new, 0, 1)
dst = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "assets", "env", "real", "grade.png")
strip = np.concatenate(list(new), 1)
Image.fromarray((strip * 255 + 0.5).astype(np.uint8)).save(dst)
for name, p in (("leaf", (66, 90, 33)), ("dark leaf", (49, 66, 16)), ("lime", (120, 160, 20)), ("brick", (170, 100, 70)), ("sky", (150, 180, 220)), ("grey", (128, 128, 128))):
    i = [round(x * 31 / 255) for x in p]
    print("%-10s %s -> %s" % (name, p, tuple(int(x * 255 + .5) for x in new[i[2], i[1], i[0]])))
