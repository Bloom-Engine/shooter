#!/usr/bin/env python3
"""The Trooper's materials: matte cloth, satin plates, no stray metal, and dried mud from the boots up.

  python tools/gen/gear_wear.py <in.glb> <out.glb> [--mud 0.55] [--sky 1] [--show sheet.png] [--creature]

The generated maps give cloth and plates one roughness (0.65) and a sixth of a metal. In full sun the
near-black cloth mirrored as much light as it scattered and came out pale lavender. Run it once, on the
model as build_cast.sh leaves it (before any texture compression). Geometry, skin and clips are untouched.
--creature: the same for the aliens, whose pale hide bleached to pink in the sun: a dull hide, a shell with
some gloss to it, dirt on the feet.
"""
import sys, json, struct, io
import numpy as np
from PIL import Image

src, dst = sys.argv[1:3]
opt = lambda k, d: type(d)(sys.argv[sys.argv.index(k) + 1]) if k in sys.argv else d
BEAST = "--creature" in sys.argv
MUD, SKY, SHOW = opt("--mud", 0.55), opt("--sky", 1.0), opt("--show", "")
raw = open(src, "rb").read()
n = struct.unpack("<I", raw[12:16])[0]
g = json.loads(raw[20:20 + n]); blob = raw[28 + n:]
views = [blob[v.get("byteOffset", 0):v.get("byteOffset", 0) + v["byteLength"]] for v in g["bufferViews"]]


def acc(i):
    a = g["accessors"][i]; v = g["bufferViews"][a["bufferView"]]
    ty = {5121: np.uint8, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}[a["componentType"]]
    c = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[a["type"]]; sz = np.dtype(ty).itemsize * c
    st = v.get("byteStride", sz); o = a.get("byteOffset", 0)
    b = np.frombuffer(views[a["bufferView"]], np.uint8)
    ix = o + np.arange(a["count"])[:, None] * st + np.arange(sz)[None]
    return np.frombuffer(b[ix].tobytes(), ty).reshape(a["count"], c)


# where on the body every texel lies
R = 1024
pos, nor, hit = np.zeros((R, R, 3), np.float32), np.zeros((R, R, 3), np.float32), np.zeros((R, R), bool)
prims = [p for m in g["meshes"] for p in m["primitives"]]
for p in prims:
    P, N, T = (acc(p["attributes"][k]).astype(np.float64) for k in ("POSITION", "NORMAL", "TEXCOORD_0"))
    for t in acc(p["indices"]).reshape(-1, 3):
        q = T[t] * R - 0.5
        x0, y0 = np.maximum(np.floor(q.min(0)).astype(int) - 1, 0); x1, y1 = np.minimum(np.ceil(q.max(0)).astype(int) + 2, R)
        if x1 <= x0 or y1 <= y0: continue
        e1, e2 = q[1] - q[0], q[2] - q[0]; d = e1[0] * e2[1] - e1[1] * e2[0]
        if abs(d) < 1e-9: continue
        X, Y = np.meshgrid(np.arange(x0, x1) - q[0, 0], np.arange(y0, y1) - q[0, 1])
        u = (X * e2[1] - Y * e2[0]) / d; v = (Y * e1[0] - X * e1[1]) / d
        s = 1.0 / max(abs(d) ** 0.5, 1.0) + 0.02      # a little past the edge: the seams need it
        k = (u >= -s) & (v >= -s) & (u + v <= 1 + s)
        w = np.stack([1 - u - v, u, v], -1)[k]
        pos[y0:y1, x0:x1][k] = w @ P[t]; nor[y0:y1, x0:x1][k] = w @ N[t]; hit[y0:y1, x0:x1] |= k
print("texels on the body %.2f, height %.2f to %.2f" % (hit.mean(), pos[hit][:, 1].min(), pos[hit][:, 1].max()))


def noise(p, f, seed):
    """Value noise in space, so a stain runs on over the seams of the unwrap."""
    q = p * f + 100.0; i = np.floor(q).astype(np.int64); t = q - i; t = t * t * (3 - 2 * t)
    L = np.random.RandomState(seed).rand(65536).astype(np.float32); o = 0
    for c in range(8):
        d = [(c >> a) & 1 for a in range(3)]
        h = ((i[..., 0] + d[0]) * 73 + (i[..., 1] + d[1]) * 5039 + (i[..., 2] + d[2]) * 21283) % 65536
        o = o + L[h] * np.prod([t[..., a] if d[a] else 1 - t[..., a] for a in range(3)], 0)
    return o


def step(a, b, x): x = np.clip((x - a) / (b - a), 0, 1); return x * x * (3 - 2 * x)


big = noise(pos, 7, 1) * 0.6 + noise(pos, 19, 2) * 0.4
fine = noise(pos, 60, 3) * 0.5 + noise(pos, 150, 4) * 0.5
h = pos[..., 1] - pos[hit][:, 1].min()
tall = pos[hit][:, 1].max() - pos[hit][:, 1].min() if BEAST else 1.85
h = h * 1.85 / tall * (1.6 if BEAST else 1.0)                                    # a creature walks in the dirt, it does not kneel
low = 1 - step(0.06, 0.62, h + (big - 0.5) * 0.45)                              # soles to the knee
spots = step(0.60, 0.72, big * 0.55 + fine * 0.45) * (1 - step(0.5, 1.15, h))    # splashes on the thighs
dust = step(0.35, 0.95, nor[..., 1]) * step(0.35, 0.65, big) * 0.30              # what settles on shoulders
mud = np.where(hit, np.clip(low * (0.45 + 0.9 * fine) + spots * 0.5, 0, 1) * MUD, 0)
dust = np.where(hit, dust * MUD, 0)

mat = g["materials"][0]; pbr = mat["pbrMetallicRoughness"]
im_of = lambda t: g["textures"][t["index"]]["source"]
load = lambda i: Image.open(io.BytesIO(views[g["images"][i]["bufferView"]])).convert("RGB")
ib, ir = im_of(pbr["baseColorTexture"]), im_of(pbr["metallicRoughnessTexture"])
B = load(ib); W = B.width
up = lambda a: np.asarray(Image.fromarray(a.astype(np.float32)).resize((W, W), Image.BICUBIC))
b = (np.asarray(B).astype(np.float32) / 255) ** 2.2
rm = np.asarray(load(ir).resize((W, W), Image.BICUBIC)).astype(np.float32) / 255
lum = b @ np.array([0.21, 0.72, 0.07], np.float32)
# the plates are olive, the cloth is grey: blue against green tells them apart; orange marks are left alone
soft = np.asarray(B.resize((R, R), Image.BOX)).astype(np.float32) / 255
plate = up(step(0.10, 0.22, 1 - soft[..., 2] / np.maximum(soft[..., 1], 0.03)))
if BEAST:    # the shell is the dark part
    tone = np.asarray(Image.fromarray((soft @ np.array([0.3, 0.6, 0.1])).astype(np.float32)).resize((R // 4, R // 4), Image.BOX).resize((R, R), Image.BICUBIC))
    plate = up(1 - step(0.24, 0.36, tone))
cloth = np.clip(1 - plate, 0, 1)
fade = up(0.82 + 0.40 * big)
b = b * (fade * ((0.58 - 0.18 * cloth) if BEAST else (0.38 - 0.11 * cloth)))[..., None]                                # what black cloth and olive paint measure in the sun
b = b * (1 + cloth[..., None] * np.array([-0.06, 0.02, -0.06] if BEAST else [0.05, 0.00, -0.12], np.float32))       # charcoal, not violet
if BEAST:    # eyes and acid glands keep their colour
    c = np.asarray(B).astype(np.float32) / 255
    vivid = step(0.62, 0.80, 1 - c.min(-1) / np.maximum(c.max(-1), 0.05)) * step(0.35, 0.55, c.max(-1))
    b = b * (1 - vivid[..., None]) + c ** 2.2 * vivid[..., None]
earth = np.array([0.042, 0.028, 0.017], np.float32)
m, du = np.clip(up(mud), 0, 1), np.clip(up(dust), 0, 1)
grain = np.clip(0.75 + lum / np.maximum(lum.mean() * 2, 1e-3) * 0.25, 0.7, 1.4)  # folds still show through
b = b * (1 - m[..., None]) + earth * (m * grain)[..., None]
b = b * (1 - du[..., None]) + np.array([0.040, 0.033, 0.024], np.float32) * du[..., None]
rough = plate * np.clip(rm[..., 1] - 0.06, 0.45, 0.75) + cloth * np.clip(rm[..., 1] + 0.26, 0.86, 0.96)
if BEAST: rough = np.clip(rm[..., 1] + 0.10 * cloth - 0.06 * plate, 0.42, 0.92)
rough = np.maximum(rough, np.clip(m + du, 0, 1) * 0.95)
metal = np.where(rm[..., 2] > 0.6, rm[..., 2], 0) * (1 - m)
rm = np.stack([rm[..., 0], rough, metal], -1)
to8 = lambda a: Image.fromarray((np.clip(a, 0, 1) * 255 + 0.5).astype(np.uint8))
new = {ib: to8(np.clip(b, 0, 1) ** (1 / 2.2))}
# With the gloss gone the figure can have its sky back (the engine lets this map dim the sun as well, so the
# colours above and this number belong together): 0.4 of it made shade black against a pale sunlit side.
if "occlusionTexture" in mat:
    io_ = im_of(mat["occlusionTexture"]); f = io.BytesIO()
    Image.new("RGB", load(io_).size, (round(255 * SKY),) * 3).save(f, "PNG")
    views[g["images"][io_]["bufferView"]] = f.getvalue(); g["images"][io_]["mimeType"] = "image/png"
# Cloth has no surface to speak of: its reflection is a third of a paint's. The plain material always
# reflects 4 %, more than black cloth scatters, and in the sun everything on the figure was one flat grey.
# So the model carries the specular / glossiness form, which has a reflection of its own (F0 and gloss per texel).
f0 = plate * 0.032 + cloth * (0.020 if BEAST else 0.011)
f0 = f0 * (1 - m) + 0.008 * m
f0 = f0[..., None] * (1 - metal[..., None]) + 0.45 * metal[..., None] * np.ones(3, np.float32)
sg = np.concatenate([np.clip(f0, 0, 1) ** (1 / 2.2), 1 - rough[..., None]], -1)
sg = Image.fromarray((np.clip(sg, 0, 1) * 255 + 0.5).astype(np.uint8), "RGBA").resize((W // 2, W // 2), Image.BOX)
f = io.BytesIO(); sg.save(f, "PNG", optimize=True); views.append(f.getvalue())
g["bufferViews"].append({"buffer": 0, "byteLength": 0})
g["images"].append({"name": "gear_specgloss", "mimeType": "image/png", "bufferView": len(views) - 1})
t = dict(g["textures"][pbr["baseColorTexture"]["index"]]); t["source"] = len(g["images"]) - 1; g["textures"].append(t)
mat.setdefault("extensions", {})["KHR_materials_pbrSpecularGlossiness"] = {
    "diffuseTexture": dict(pbr["baseColorTexture"]), "specularGlossinessTexture": {"index": len(g["textures"]) - 1}}
# (the engine reads that form only when the plain one names no colour texture)
mat["pbrMetallicRoughness"] = {"metallicFactor": 0.0, "roughnessFactor": 0.9}
f = io.BytesIO(); Image.new("RGB", (4, 4), (255, 230, 0)).save(f, "PNG")
views[g["images"][ir]["bufferView"]] = f.getvalue(); g["images"][ir]["mimeType"] = "image/png"
g["extensionsUsed"] = sorted(set(g.get("extensionsUsed", [])) | {"KHR_materials_pbrSpecularGlossiness"})
for i, im in new.items():
    f = io.BytesIO(); im.save(f, "JPEG", quality=93, subsampling=0); views[g["images"][i]["bufferView"]] = f.getvalue(); g["images"][i]["mimeType"] = "image/jpeg"
out = b""
for v, d in zip(g["bufferViews"], views):
    out += b"\0" * (-len(out) % 4); v["byteOffset"] = len(out); v["byteLength"] = len(d); out += d
out += b"\0" * (-len(out) % 4); g["buffers"][0]["byteLength"] = len(out)
j = json.dumps(g, separators=(",", ":")).encode(); j += b" " * (-len(j) % 4)
open(dst, "wb").write(struct.pack("<4sII", b"glTF", 2, 28 + len(j) + len(out)) + struct.pack("<I4s", len(j), b"JSON") + j + struct.pack("<I4s", len(out), b"BIN\0") + out)
print("plates %.2f, mud %.2f, roughness %.2f, metal %.3f" % (plate[up(hit) > 0.5].mean(), m[up(hit) > 0.5].mean(), rough.mean(), metal.mean()))
if SHOW:
    o = Image.new("RGB", (2400, 800)); [o.paste(x.convert("RGB").resize((800, 800)), (800 * i, 0)) for i, x in enumerate((new[ib], to8(np.stack([plate] * 3, -1)) if BEAST else to8(rm), to8(up(mud))))]; o.save(SHOW)
