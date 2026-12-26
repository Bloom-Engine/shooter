#!/usr/bin/env python3
"""Opens a game tree's crown up for the photographic look (after tools/blender/tree_from_scan.py).

  python tools/gen/tree_airy.py <in.glb> <out.glb> [--gap 3.0] [--deep 1.7] [--sky 1.6]

A leaf picture drawn a tenth of its size is an average: its small gaps close (the engine keeps what covers
over 39% of a texel) and its light and dark leaves blend into one flat green, so a crown looked like
folded cloth. This works against both, in the file:
  --gap   pixels taken off the leaves' outline, more where the spray is thin, so gaps stay open when small
  --deep  contrast between the leaves in front and those behind them, also at the scale of whole clumps
  --twigs 1: the photographed twigs are pale grey (island_tree_02): dark bark, and the wide ribbons,
          which are branches seen as flat strips, are cut out
  --thin  share of the leaf cards taken out, in patches: a crown of layers on layers has no holes
  --shag  metres a card may be moved, so that the outline is sprays and not the balls of the cells
  --sky   power on the crown's vertex colour (the open sky that reaches a card): darker inside
"""
import io, json, struct, sys
import numpy as np
from PIL import Image, ImageFilter

opt = lambda k, d: float(sys.argv[sys.argv.index(k) + 1]) if k in sys.argv else d
GAP, DEEP, SKY = opt("--gap", 3.0), opt("--deep", 1.7), opt("--sky", 1.6)
b = open(sys.argv[1], "rb").read()
L = struct.unpack("<I", b[12:16])[0]
j = json.loads(b[20:20 + L]); B = bytearray(b[20 + L + 8:])
views = [bytes(B[v.get("byteOffset", 0):v.get("byteOffset", 0) + v["byteLength"]]) for v in j["bufferViews"]]
mi = next(i for i, m in enumerate(j["materials"]) if m["name"].startswith("leaves"))
tex = j["textures"][j["materials"][mi]["pbrMetallicRoughness"]["baseColorTexture"]["index"]]
iv = j["images"][tex["source"]]["bufferView"]
im = Image.open(io.BytesIO(views[iv])).convert("RGBA")
p = np.asarray(im).astype(np.float32) / 255
al = p[..., 3]
blur = lambda x, r: np.asarray(Image.fromarray((np.clip(x, 0, 1) * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(r))).astype(np.float32) / 255
# distance-like field from the blurred coverage: a leaf loses GAP pixels of outline
soft = blur(al, max(GAP, 0.3))
clump = blur(al, 26)
# Each picture is a box cut out of the crown: straight edges. Wear them down, unevenly, leaf-sized.
T = al.shape[0] // 4
rs = np.random.RandomState(3)
big = lambda n: np.asarray(Image.fromarray((rs.rand(n, n) * 255).astype(np.uint8)).resize(al.shape[::-1], Image.BICUBIC)).astype(np.float32) / 255
u = (np.arange(al.shape[1]) % T + 0.5) / T - 0.5; v = (np.arange(al.shape[0]) % T + 0.5) / T - 0.5
r = np.maximum(np.abs(u)[None], np.abs(v)[:, None]) * 0.45 + np.hypot(u[None], v[:, None]) * 0.55
wear = np.clip((r + (big(72) - 0.5) * 0.30 + (big(24) - 0.5) * 0.16 - 0.36) / 0.10, 0, 1)
new_a = np.clip((soft - (0.5 + 0.11 * GAP * (1.15 - clump))) * 6 + 0.5, 0, 1) * (al > 0.02) * (wear < 0.5)
lum = p[..., :3] @ np.array([0.2126, 0.7152, 0.0722], np.float32)
seen = np.maximum(blur(al, 20), 1e-3)
mean = blur(lum * al, 20) / seen                                    # the clump's own brightness
whole = float((lum * al).sum() / al.sum())
near = blur(lum * al, 5) / np.maximum(blur(al, 5), 1e-3)
want = whole * (np.maximum(near, 1e-3) / whole) ** DEEP * (np.maximum(lum, 1e-3) / np.maximum(near, 1e-3)) ** (1 + (DEEP - 1) * 0.5)
gain = np.clip(want / np.maximum(lum, 1e-3), 0.12, 1.9)
rgb = np.clip(p[..., :3] * gain[..., None], 0, 1)
if opt("--twigs", 0) > 0:
    top3 = p[..., :3].max(-1); sat = (top3 - p[..., :3].min(-1)) / np.maximum(top3, 1e-3)
    grey = np.clip((0.42 - sat) / 0.14, 0, 1) * (al > 0.5)
    broad = np.clip((blur(grey, 7) - 0.62) / 0.1, 0, 1)             # wider than a twig: a ribbon
    broad = np.clip(blur(broad, 7) * 6, 0, 1) * grey
    bark = lum[..., None] * np.array([0.44, 0.34, 0.24], np.float32)
    rgb = rgb * (1 - grey[..., None]) + bark * grey[..., None]
    new_a = new_a * (broad < 0.3)
m = new_a > 0.5
rgb *= whole / max(float((rgb @ np.array([0.2126, 0.7152, 0.0722], np.float32))[m].mean()), 1e-3)   # as bright as before on the whole
out = Image.fromarray((np.concatenate([np.clip(rgb, 0, 1), new_a[..., None]], -1) * 255 + 0.5).astype(np.uint8))
f = io.BytesIO(); out.save(f, "PNG"); views[iv] = f.getvalue(); j["images"][tex["source"]]["mimeType"] = "image/png"
for me in j["meshes"]:
    for pr in me["primitives"]:
        if pr.get("material") != mi or "COLOR_0" not in pr["attributes"]: continue
        a = j["accessors"][pr["attributes"]["COLOR_0"]]; n = 4 if a["type"] == "VEC4" else 3
        dt, top = {5121: (np.uint8, 255), 5123: (np.uint16, 65535), 5126: (np.float32, 1)}[a["componentType"]]
        v = j["bufferViews"][a["bufferView"]]; stride = v.get("byteStride", n * np.dtype(dt).itemsize)
        assert stride == n * np.dtype(dt).itemsize
        o = a.get("byteOffset", 0); raw = bytearray(views[a["bufferView"]])
        c = np.frombuffer(bytes(raw[o:o + a["count"] * stride]), dt).reshape(-1, n).astype(np.float32) / top
        was = c[:, :3].mean()
        c[:, :3] = c[:, :3] ** SKY
        raw[o:o + a["count"] * stride] = (np.clip(c, 0, 1) * top + (0.5 if top > 1 else 0)).astype(dt).tobytes()
        views[a["bufferView"]] = bytes(raw)
        print("sky openness %.2f -> %.2f" % (was, c[:, :3].mean()))
THIN, SHAG = opt("--thin", 0.0), opt("--shag", 0.0)
if THIN > 0 or SHAG > 0:
    def acc(i):
        a = j["accessors"][i]; v = j["bufferViews"][a["bufferView"]]
        dt = {5123: np.uint16, 5125: np.uint32, 5126: np.float32}[a["componentType"]]; n = {"SCALAR": 1, "VEC3": 3}[a["type"]]
        assert v.get("byteStride", n * dt().itemsize) == n * dt().itemsize
        o = a.get("byteOffset", 0); return a, o, np.frombuffer(views[a["bufferView"]], dt, a["count"] * n, o).reshape(-1, n).copy()
    def put(a, o, x):
        raw = bytearray(views[a["bufferView"]]); d = x.tobytes(); raw[o:o + len(d)] = d; views[a["bufferView"]] = bytes(raw)
    for me in j["meshes"]:
        for pr in me["primitives"]:
            if pr.get("material") != mi: continue
            pa, po, P = acc(pr["attributes"]["POSITION"]); ia, io_, I = acc(pr["indices"]); T3 = I.reshape(-1, 3).astype(np.int64)
            # a card = the triangles that share vertices
            card = np.arange(len(P))
            while True:
                low = card[T3].min(1); new = card.copy(); np.minimum.at(new, T3.reshape(-1), np.repeat(low, 3))
                if (new == card).all(): break
                card = new
            ids, inv = np.unique(card, return_inverse=True); cnt = np.bincount(inv)
            C = np.stack([np.bincount(inv, P[:, k]) / cnt for k in range(3)], 1)
            g = rs.rand(17, 17, 17)                                       # patches about 0.8 m across
            q = C / 0.8 % 16; f0 = q.astype(int); t = q - f0; val = 0
            for dx in (0, 1):
                for dy in (0, 1):
                    for dz in (0, 1):
                        val = val + g[f0[:, 0] + dx, f0[:, 1] + dy, f0[:, 2] + dz] * np.abs(1 - dx - t[:, 0]) * np.abs(1 - dy - t[:, 1]) * np.abs(1 - dz - t[:, 2])
            val = val + rs.rand(len(ids)) * 0.25
            keep = val >= np.quantile(val, THIN)
            # a tuft with no neighbours left hangs in the air: take it too
            K = C[keep]; near3 = np.array([np.partition(((K - c) ** 2).sum(1), min(5, len(K) - 1))[min(5, len(K) - 1)] for c in C]) ** 0.5
            keep &= near3 < np.quantile(near3[keep], 0.93)
            mid = C.mean(0); out = (C - mid) / np.maximum(np.linalg.norm(C - mid, axis=1, keepdims=True), 1e-3)
            move = (rs.rand(len(ids), 3) - 0.5) * SHAG + out * (rs.rand(len(ids), 1) ** 2) * SHAG
            P2 = (P + move[inv]).astype(np.float32); put(pa, po, P2); pa["min"], pa["max"] = P2.min(0).tolist(), P2.max(0).tolist()
            kept = T3[keep[inv[T3[:, 0]]]]
            put(ia, io_, kept.reshape(-1, 1).astype(I.dtype)); ia["count"] = int(kept.size)
            print("cards %d -> %d" % (len(ids), keep.sum()))
# The engine reads one set of texture coordinates. The branches' bark asks for the second: make it the first.
for me in j["meshes"]:
    for pr in me["primitives"]:
        mt = j["materials"][pr["material"]]; pb = mt.get("pbrMetallicRoughness", {})
        maps = [t for t in (pb.get("baseColorTexture"), pb.get("metallicRoughnessTexture"), mt.get("normalTexture")) if t]
        if "TEXCOORD_1" in pr["attributes"] and maps and all(t.get("texCoord", 0) == 1 for t in maps):
            pr["attributes"]["TEXCOORD_0"] = pr["attributes"]["TEXCOORD_1"]
            for t in maps: t.pop("texCoord")
            print("second texture coordinates used for", mt["name"])
        pr["attributes"].pop("TEXCOORD_1", None)
buf = bytearray()
for v, d in zip(j["bufferViews"], views):
    buf += b"\0" * (-len(buf) % 4); v["byteOffset"] = len(buf); v["byteLength"] = len(d); buf += d
buf += b"\0" * (-len(buf) % 4); j["buffers"][0]["byteLength"] = len(buf)
js = json.dumps(j, separators=(",", ":")).encode(); js += b" " * (-len(js) % 4)
open(sys.argv[2], "wb").write(struct.pack("<4sII", b"glTF", 2, 28 + len(js) + len(buf)) + struct.pack("<I4s", len(js), b"JSON") + js + struct.pack("<I4s", len(buf), b"BIN\0") + buf)
print("coverage %.2f -> %.2f" % ((al > 0.5).mean(), m.mean()))
if "--show" in sys.argv: out.save(sys.argv[sys.argv.index("--show") + 1])
