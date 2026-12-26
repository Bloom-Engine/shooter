#!/usr/bin/env python3
"""The far tree line's picture for the desktop's photographic look: assets/textures/flora_tree_real.png.

  python tools/gen/far_trees.py

Four trees in a 2 x 2 atlas of 512 px tiles, which plants.wgsl chooses between per tree: two of the
arena's own broadleaves, two firs. The broadleaves are unlit side views of the game's models:
  blender -b --factory-startup -P tools/blender/tree_impostor.py -- <abs prop_tree.glb> <abs arena_tree_a.png> --albedo
  (arena_tree_b: prop_tree3.glb with --turn 100)
The firs are side views of game trees made from Poly Haven scans (CC0; fir_tree_01) by Home Stretch's
tools/blender/tree_set.py. Sources: art/source/far_trees.
"""
import os
import numpy as np
from PIL import Image

R = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")
T, PAD = 512, 6


def side(name, half):
    im = Image.open(os.path.join(R, "art", "source", "far_trees", name + ".png")).convert("RGBA")
    return im.crop((im.width // 2 * half, 0, im.width // 2 * (half + 1), im.height))


def tile(im):
    """The tree, root on the tile's lower edge, as tall as the tile allows; its colour spread under the gaps."""
    a = np.asarray(im)[..., 3] > 100
    ys, xs = np.where(a)
    im = im.crop((xs.min(), ys.min(), xs.max() + 1, ys.max() + 1))
    k = min((T - PAD) / im.height, (T - 2 * PAD) / im.width)
    # colour times coverage while it shrinks, or the picture's empty pixels bleed into the leaves
    p = np.asarray(im).astype(np.float32) / 255
    p[..., :3] *= p[..., 3:]
    size = (round(im.width * k), round(im.height * k))
    ch = [np.asarray(Image.fromarray(p[..., i]).resize(size, Image.LANCZOS)) for i in range(4)]
    p = np.clip(np.stack(ch, -1), 0, 1)
    mean = p[..., :3].sum((0, 1)) / p[..., 3].sum()
    rgb = np.where(p[..., 3:] > 0.03, p[..., :3] / np.maximum(p[..., 3:], 0.03), mean)
    out = np.zeros((T, T, 4), np.float32); out[..., :3] = mean
    x = (T - size[0]) // 2
    out[T - size[1]:, x:x + size[0], :3] = rgb
    out[T - size[1]:, x:x + size[0], 3] = p[..., 3]
    return out


def whole(name):
    return Image.open(os.path.join(R, "art", "source", "far_trees", name + ".png")).convert("RGBA")


def lifted(t):
    """The crown's inside is nearly black in the model; so few pixels across it reads as holes."""
    t[..., :3] = np.clip(t[..., :3] ** 0.78 * np.array([1.0, 1.02, 0.92], np.float32), 0, 1)
    return t


def lighter(t):
    """The firs' pictures carry their own deep shade; lit again they came out black."""
    t[..., :3] = np.clip(t[..., :3] ** 0.80 * np.array([1.22, 1.30, 1.16], np.float32), 0, 1)
    return t


t = [lifted(tile(whole("arena_tree_a"))), lifted(tile(whole("arena_tree_b"))), lighter(tile(side("real_fir_a", 0))), lighter(tile(side("real_fir_c", 0)))]
atlas = np.concatenate([np.concatenate(t[:2], 1), np.concatenate(t[2:], 1)], 0)
atlas = np.clip(atlas, 0, 1)
Image.fromarray((atlas * 255 + 0.5).astype(np.uint8)).save(os.path.join(R, "assets", "textures", "flora_tree_real.png"))
for i, x in enumerate(t):
    m = x[..., 3] > 0.5
    print("tile", i, "covers %.2f" % m.mean(), "mean", (x[m][:, :3].mean(0) * 255).round())
