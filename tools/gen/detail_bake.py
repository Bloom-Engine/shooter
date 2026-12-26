#!/usr/bin/env python3
"""Puts scanned rust and flaked paint into the soft textures of a generated metal prop.

  python tools/gen/detail_bake.py <in.glb> <out.glb> [--tile 0.7] [--wear 0]

--scan <id>: another scan under assets/textures/external. --cloth 1: a weave over the whole model, no rust (bark and stone too;
--relief 4 makes it stand out four times as far).
--crisp 1: the paint is sorted into its few colours with flaked borders; the source's run into each other.
--save 2048: the size the maps are written at (default: as they came).
--wear: more (+) or less (-) bare rust; -0.2 is a prop still in use.
Run tools/blender/reunwrap.py first on a model that wastes its texture, and sky_occlusion.py after.

A generated model's texture has the big colours right and nothing below a hand's breadth: close up the
lorry wreck looked melted. Every texel's place on the model is worked out from the mesh, a rust scan
(Poly Haven rust_coarse_01, CC0) is laid over it from three sides at life size, and its colour, relief
and roughness are added: in full where the paint is gone, and as chips and grime where it is not.
"""
import io, json, struct, sys
import numpy as np
from PIL import Image, ImageFilter
Image.MAX_IMAGE_PIXELS = None
WEAR = float(sys.argv[sys.argv.index("--wear") + 1]) if "--wear" in sys.argv else 0.0
TILE = float(sys.argv[sys.argv.index("--tile") + 1]) if "--tile" in sys.argv else 0.7
b = open(sys.argv[1], "rb").read(); L = struct.unpack("<I", b[12:16])[0]
j = json.loads(b[20:20 + L]); B = b[20 + L + 8:]
views = [B[v.get("byteOffset", 0):v.get("byteOffset", 0) + v["byteLength"]] for v in j["bufferViews"]]
def acc(i):
    a = j["accessors"][i]; dt = {5121: np.uint8, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}[a["componentType"]]
    n = {"SCALAR": 1, "VEC2": 2, "VEC3": 3}[a["type"]]; st = j["bufferViews"][a["bufferView"]].get("byteStride", 0)
    assert st in (0, n * dt().itemsize)
    return np.frombuffer(views[a["bufferView"]], dt, a["count"] * n, a.get("byteOffset", 0)).reshape(-1, n)
pr = j["meshes"][0]["primitives"][0]; mat = j["materials"][pr["material"]]
P, UV, T = acc(pr["attributes"]["POSITION"]).astype(np.float64), acc(pr["attributes"]["TEXCOORD_0"]).astype(np.float64), acc(pr["indices"]).reshape(-1, 3)
slot = {"base": mat["pbrMetallicRoughness"]["baseColorTexture"], "mr": mat["pbrMetallicRoughness"]["metallicRoughnessTexture"], "normal": mat["normalTexture"]}
iv = {k: j["images"][j["textures"][t["index"]]["source"]]["bufferView"] for k, t in slot.items()}
img = {k: np.asarray(Image.open(io.BytesIO(views[v])).convert("RGB")).astype(np.float32) / 255 for k, v in iv.items()}
N = img["base"].shape[0]; W = N                               # a place for every texel
pos = np.zeros((W, W, 3), np.float32); nor = np.zeros((W, W, 3), np.float32); hit = np.zeros((W, W), bool)
for t in T:
    uv = UV[t] * W - 0.5; p = P[t]; n = np.cross(p[1] - p[0], p[2] - p[0]); n = n / max(np.linalg.norm(n), 1e-12)
    x0, y0 = np.maximum(np.floor(uv.min(0) - 1.5).astype(int), 0); x1, y1 = np.minimum(np.ceil(uv.max(0) + 1.5).astype(int), W - 1)
    if x1 < x0 or y1 < y0: continue
    gx, gy = np.meshgrid(np.arange(x0, x1 + 1), np.arange(y0, y1 + 1))
    e1, e2 = uv[1] - uv[0], uv[2] - uv[0]; d = e1[0] * e2[1] - e1[1] * e2[0]
    if abs(d) < 1e-9: continue
    qx, qy = gx - uv[0, 0], gy - uv[0, 1]
    s, r = (qx * e2[1] - qy * e2[0]) / d, (qy * e1[0] - qx * e1[1]) / d
    pad = 1.6 / max(np.sqrt(abs(d)), 1.0)
    m = (s > -pad) & (r > -pad) & (s + r < 1 + pad)
    old = hit[gy, gx]; core = (s >= 0) & (r >= 0) & (s + r <= 1); m &= core | ~old
    q = p[0] + s[..., None] * (p[1] - p[0]) + r[..., None] * (p[2] - p[0])
    pos[gy[m], gx[m]] = q[m]; nor[gy[m], gx[m]] = n; hit[gy[m], gx[m]] = True
print("texels on the model %.0f%%" % (hit.mean() * 100))
up = lambda a: np.stack([np.asarray(Image.fromarray(a[..., k]).resize((N, N), Image.BILINEAR)) for k in range(a.shape[-1])], -1)
pos, nor = up(pos), up(nor); on = np.asarray(Image.fromarray(hit).resize((N, N)))
SCAN = sys.argv[sys.argv.index("--scan") + 1] if "--scan" in sys.argv else "rust_coarse_01"
CLOTH = "--cloth" in sys.argv
src = "assets/textures/external/" + SCAN + "/" + SCAN + "_%s_2k.jpg"
def scan(k):
    import os
    # a scan without a height: what is dark lies deep. Without a roughness map: the packed one's green.
    if k == "disp" and not os.path.exists(src % k):
        a = scan("diff"); return np.repeat(a.mean(-1, keepdims=True), 3, -1)
    if k == "rough" and not os.path.exists(src % k): return np.repeat(scan("arm")[..., 1:2], 3, -1)
    a = np.asarray(Image.open(src % k).convert("RGB")).astype(np.float32) / 255
    return a
R, H, G = scan("diff"), scan("disp")[..., 0], scan("rough")[..., 0]; M = R.shape[0]
wt = np.abs(nor) ** 4; wt /= np.maximum(wt.sum(-1, keepdims=True), 1e-6)
def lay(a, tile):
    out = 0
    for k, (u, v) in enumerate(((2, 1), (0, 2), (0, 1))):
        x = (pos[..., u] / tile * M).astype(np.int64) % M; y = (-pos[..., v] / tile * M).astype(np.int64) % M
        s = a[y, x]; out = out + s * (wt[..., k, None] if s.ndim == 3 else wt[..., k])
    return out
blur = lambda a, r: np.asarray(Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(r))).astype(np.float32) / 255
lin = lambda c: c ** 2.2
rust, h, rg = lay(lin(R), TILE), lay(H, TILE), lay(G, TILE); big = lay(H, TILE * 4.3)
h = (h - h[on].mean()) / h[on].std(); big = (big - big[on].mean()) / big[on].std()
base = lin(img["base"]); lum = base @ np.array([.2126, .7152, .0722], np.float32)
warm = np.clip((base[..., 0] - base[..., 1] * 1.12) / np.maximum(base[..., 0], 1e-3) / 0.22, 0, 1)   # orange: bare already
bare = np.clip(warm * 1.0 + (big * 0.22 + h * 0.13 - 0.16 + WEAR), 0, 1); bare = np.clip((bare - 0.42) / 0.16, 0, 1)
if CLOTH: bare = bare * 0
weave = np.clip((rust @ np.array([.2126, .7152, .0722], np.float32)) / float((rust[on] @ np.array([.2126, .7152, .0722], np.float32)).mean()), 0.4, 1.7)
rust = rust / rust[on].mean((0)) * np.array([0.115, 0.052, 0.026], np.float32)
want = rust * np.clip(lum / max(float(np.median(lum[on])), 1e-3), 0.35, 1.7)[..., None]
grime = np.clip(1 + h * 0.13 + big * 0.12, 0.45, 1.5)[..., None]
edge = np.clip(blur(bare, 3) * (1 - bare) * 3, 0, 1)[..., None]                                      # rust bleeds into the paint
if CLOTH: grime = grime * weave[..., None]
if "--crisp" in sys.argv:
    # the few paints the model has, found among its unrusted texels; the scan's relief decides who wins a border
    # by hue more than by brightness, or an army green goes in with the greys
    def lg(c):
        c = np.log(np.maximum(c, 0.004)); return np.stack([c[..., 1] * 0.7, (c[..., 0] - c[..., 1]) * 3, (c[..., 2] - c[..., 1]) * 3], -1)
    pick = np.random.default_rng(5).choice(np.flatnonzero(on & (warm < 0.4)), 40000)
    X = lg(base.reshape(-1, 3)[pick]); C = X[np.random.default_rng(1).choice(len(X), 7, replace=False)]
    for _ in range(40):
        who = ((X[:, None] - C[None]) ** 2).sum(-1).argmin(1)
        C = np.stack([X[who == i].mean(0) if (who == i).any() else C[i] for i in range(len(C))])
    K = np.stack([np.median(base.reshape(-1, 3)[pick][who == i], 0) if (who == i).any() else np.full(3, .02) for i in range(len(C))])
    print("paints", (K ** (1 / 2.2) * 255).round().astype(int).tolist())
    Y = lg(base); Y[..., 0] += h * 0.10 + big * 0.16; Y[..., 1] += h * 0.05 + big * 0.05
    best = np.full(on.shape, 1e9, np.float32); flat = np.zeros_like(base)
    for c, k in zip(C, K):
        d = ((Y - c) ** 2).sum(-1); m = d < best; best[m] = d[m]; flat[m] = k
    base = flat ** 0.72 * np.maximum(base, 0.002) ** 0.28
paint = base * grime * (1 - edge * np.array([0.25, 0.5, 0.6], np.float32))
new = paint * (1 - bare[..., None]) + (want * 0.8 + base * 0.2) * bare[..., None]
new = np.where(on[..., None], new, base)
img["base"] = np.clip(new, 0, 1) ** (1 / 2.2)
# relief: the scan's height, and the paint standing a little proud of the rust. Metres per texel from the mesh.
area3 = np.linalg.norm(np.cross(P[T[:, 1]] - P[T[:, 0]], P[T[:, 2]] - P[T[:, 0]]), axis=1).sum()
e1, e2 = UV[T[:, 1]] - UV[T[:, 0]], UV[T[:, 2]] - UV[T[:, 0]]; mpt = np.sqrt(area3 / np.abs(e1[:, 0] * e2[:, 1] - e1[:, 1] * e2[:, 0]).sum()) / N
print("mm per texel %.1f, bare %.0f%%" % (mpt * 1000, bare[on].mean() * 100))
RELIEF = float(sys.argv[sys.argv.index("--relief") + 1]) if "--relief" in sys.argv else 1.0
z = h * (0.0006 * RELIEF + 0.0014 * bare) + blur(1 - bare, 1.2) * 0.0014
gx = np.zeros_like(z); gy = np.zeros_like(z)
gx[:, 1:-1] = (z[:, 2:] - z[:, :-2]) / (2 * mpt); gy[1:-1] = (z[2:] - z[:-2]) / (2 * mpt)
ok = on & np.roll(on, 2, 0) & np.roll(on, -2, 0) & np.roll(on, 2, 1) & np.roll(on, -2, 1)
gx = np.clip(gx, -0.7, 0.7) * ok; gy = np.clip(gy, -0.7, 0.7) * ok
n = img["normal"] * 2 - 1; n[..., 0] -= gx; n[..., 1] += gy
n /= np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-4); img["normal"] = n * 0.5 + 0.5
mr = img["mr"].copy(); mr[..., 1] = np.clip(mr[..., 1] * (1 - bare) + (0.72 + 0.25 * rg) * bare + h * 0.05 * (1 - bare), 0.3, 1); mr[..., 2] *= 1 - 0.85 * bare
img["mr"] = np.where(on[..., None], mr, img["mr"])
for k, v in iv.items():
    f = io.BytesIO(); im = Image.fromarray((np.clip(img[k], 0, 1) * 255 + 0.5).astype(np.uint8))
    if "--save" in sys.argv: im = im.resize((int(sys.argv[sys.argv.index("--save") + 1]),) * 2, Image.BOX)
    im.save(f, "JPEG", quality=93, subsampling=0)
    views[v] = f.getvalue(); j["images"][j["textures"][slot[k]["index"]]["source"]]["mimeType"] = "image/jpeg"
buf = bytearray()
for v, d in zip(j["bufferViews"], views):
    buf += b"\0" * (-len(buf) % 4); v["byteOffset"] = len(buf); v["byteLength"] = len(d); buf += d
buf += b"\0" * (-len(buf) % 4); j["buffers"][0]["byteLength"] = len(buf)
js = json.dumps(j, separators=(",", ":")).encode(); js += b" " * (-len(js) % 4)
open(sys.argv[2], "wb").write(struct.pack("<4sII", b"glTF", 2, 28 + len(js) + len(buf)) + struct.pack("<I4s", len(js), b"JSON") + js + struct.pack("<I4s", len(buf), b"BIN\0") + buf)
