#!/usr/bin/env python3
"""New leaf pictures for a game tree: sprays put together from single scanned leaves.

  python tools/gen/leaf_sprays.py <in.glb> <out.glb> [--more 1.8] [--side 7] [--seed 1] [--show sheet.png]

tree_from_scan.py photographs boxes cut out of the crown: up to thirty leaves deep, so a card was a slab with a
blobby outline and a few round holes, and a crown against the sky looked like torn cloth. Here every picture is a
twig with side twigs and one layer or two of whole leaves (tree_small_02's fourteen, cut along the scan's own mesh),
so the outline is leaves and the sky shows between them. Average colour stays the old picture's.
--more: how many cards there are afterwards (airy pictures need more of them); the extra ones are turned copies.
"""
import io, json, struct, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
opt = lambda k, d: type(d)(sys.argv[sys.argv.index(k) + 1]) if k in sys.argv else d
MORE, SIDE = opt("--more", 1.8), opt("--side", 7); rs = np.random.RandomState(opt("--seed", 1))
D = "tools/.cache/polyhaven/tree_small_02/"
b = open(sys.argv[1], "rb").read(); L = struct.unpack("<I", b[12:16])[0]; j = json.loads(b[20:20 + L]); B = b[28 + L:]
views = [B[v.get("byteOffset", 0):v.get("byteOffset", 0) + v["byteLength"]] for v in j["bufferViews"]]
mi = next(i for i, m in enumerate(j["materials"]) if m["name"].startswith("leaves")); mat = j["materials"][mi]
src = lambda t: j["textures"][t["index"]]["source"]
ic, inn = src(mat["pbrMetallicRoughness"]["baseColorTexture"]), src(mat["normalTexture"])
old = Image.open(io.BytesIO(views[j["images"][ic]["bufferView"]])).convert("RGBA"); N = old.size[0]
lin = lambda c: np.asarray(c, np.float32) ** 2.2

# ---- the scan's leaves: outline from the mesh, laid with the stalk at the bottom ----
g = json.load(open(D + "tree_small_02_2k.gltf")); G = open(D + "tree_small_02.bin", "rb").read()
def acc(i):
    a = g["accessors"][i]; v = g["bufferViews"][a["bufferView"]]; dt = {5123: np.uint16, 5125: np.uint32, 5126: np.float32}[a["componentType"]]
    n = {"SCALAR": 1, "VEC2": 2, "VEC3": 3}[a["type"]]
    return np.frombuffer(G, dt, a["count"] * n, v.get("byteOffset", 0) + a.get("byteOffset", 0)).reshape(-1, n)
pr = next(p for p in g["meshes"][0]["primitives"] if "leaves" in g["materials"][p["material"]]["name"])
UV, T = acc(pr["attributes"]["TEXCOORD_0"]).astype(np.float64), acc(pr["indices"]).reshape(-1, 3)
col = Image.open(D + "textures/tree_small_02_leaves_diff_2k.jpg").convert("RGB"); nor = Image.open(D + "textures/tree_small_02_leaves_nor_gl_2k.jpg").convert("RGB")
S = col.size[0]
tri = np.unique((UV[T] * S).round(1).reshape(-1, 6), axis=0).reshape(-1, 3, 2)
m = Image.new("L", (S, S), 0); d = ImageDraw.Draw(m)
for t in tri:
    if t[:, 0].max() < S * 0.88 and np.ptp(t[:, 0]) < 200 and np.ptp(t[:, 1]) < 200: d.polygon([tuple(p) for p in t], fill=255)
m = Image.fromarray(np.where(np.asarray(col).max(-1) > 46, np.asarray(m), 0).astype(np.uint8))      # the mesh is a little wider than the leaf
#        stalk (x, y), tip (x, y) in the 1932 px view of the scan
ENDS = [((697, 408), (470, 390)), ((768, 890), (470, 850)), ((795, 1107), (508, 1130)), ((805, 1350), (545, 1400)), ((418, 1443), (145, 1550)), ((350, 1715), (152, 1770)),
        ((1310, 429), (1074, 319)), ((1327, 325), (1426, 87)), ((1352, 556), (1588, 332)), ((1329, 680), (1095, 566)), ((1362, 804), (1638, 699)), ((1337, 908), (1088, 904)), ((1372, 1034), (1607, 960)), ((1333, 1115), (1115, 1066))]
LEN = 300; leaves = []
for (x0, y0), (x1, y1) in ENDS:
    k = S / 1932; x0, y0, x1, y1 = x0 * k, y0 * k, x1 * k, y1 * k; ln = np.hypot(x1 - x0, y1 - y0); ux, uy = (x1 - x0) / ln, (y1 - y0) / ln; s = ln / LEN
    # out (u, v): u across 0..LEN, v 0 at the tip and LEN at the stalk
    W = 1.12 * LEN; H = 1.10 * LEN; q = lambda im: im.transform((int(W), int(H)), Image.AFFINE, (
        -uy * s, -ux * s, x0 + ux * s * (H - 0.03 * LEN) + uy * s * W / 2, ux * s, -uy * s, y0 + uy * s * (H - 0.03 * LEN) - ux * s * W / 2), Image.BICUBIC)
    c, a, n = np.asarray(q(col)).astype(np.float32) / 255, np.asarray(q(m)).astype(np.float32) / 255, np.asarray(q(nor)).astype(np.float32) / 127.5 - 1
    # only the piece the middle belongs to
    lab = np.zeros(a.shape, bool); lab[int(H * 0.5), int(W * 0.5)] = True; on = a > 0.5
    for _ in range(600):
        g2 = lab.copy(); g2[1:] |= lab[:-1]; g2[:-1] |= lab[1:]; g2[:, 1:] |= lab[:, :-1]; g2[:, :-1] |= lab[:, 1:]; g2 &= on
        if (g2 == lab).all(): break
        lab = g2
    leaves.append((c, a * lab, n)); print("leaf fills %.2f of its box" % (lab.mean()))

# ---- sprays ----
TILE = 1024                                                   # drawn at twice the size
def spray(k):
    C = np.zeros((TILE, TILE, 3), np.float32); A = np.zeros((TILE, TILE), np.float32); Nn = np.zeros((TILE, TILE, 3), np.float32); Nn[..., 2] = 1
    parts = []
    bend = rs.uniform(-0.25, 0.25); p = np.array([0.5 - bend * 0.25, 0.95]); ang = bend * 0.6; main = [p.copy()]
    for i in range(30):
        ang += rs.normal(0, 0.05); p = p + np.array([np.sin(ang), -np.cos(ang)]) * 0.026; main.append(p.copy())
    twigs = [(np.array(main), 0.0)]; side = rs.choice([-1, 1])
    for i in range(SIDE):
        t = 4 + int(i * 21 / max(SIDE - 1, 1)); side = -side; q = main[t].copy(); a = ang * 0.3 + side * rs.uniform(0.65, 1.15); ln = rs.uniform(0.22, 0.42) * (1 - 0.35 * t / 30); w = [q.copy()]
        for _ in range(int(ln / 0.022)):
            a += rs.normal(0, 0.07) - side * 0.025; q = q + np.array([np.sin(a), -np.cos(a)]) * 0.022; w.append(q.copy())
        twigs.append((np.array(w), rs.uniform(-1, 1)))
    for w, z in twigs:
        parts.append(("twig", w, z - 0.05)); s = rs.choice([-1, 1]); first = 3 if len(w) < 31 else 9
        for i in range(first, len(w), 2):
            dr = w[i] - w[i - 1]; a = np.arctan2(dr[0], -dr[1]); s = -s
            if rs.rand() < 0.10: continue
            parts.append(("leaf", w[i], z + rs.uniform(-0.5, 0.5), a + s * rs.uniform(0.6, 1.25)))
        dr = w[-1] - w[-2]; parts.append(("leaf", w[-1], z + 0.2, np.arctan2(dr[0], -dr[1]) + rs.uniform(-0.3, 0.3)))
    for q in sorted(parts, key=lambda q: q[2]):
        dark = 0.34 + 0.80 * np.clip((q[2] + 1.3) / 2.6, 0, 1) ** 1.4 # what lies behind is in shade: it has to survive being drawn at a tenth of the size
        if q[0] == "twig":
            im = Image.new("L", (TILE, TILE), 0); dd = ImageDraw.Draw(im); w = q[1] * TILE; big = 9 if len(w) >= 31 else 5
            for i in range(len(w) - 1): dd.line([tuple(w[i]), tuple(w[i + 1])], fill=255, width=max(3, int(big * (1 - 0.6 * i / len(w)))))
            a = np.asarray(im).astype(np.float32) / 255; bark = lin([0.36, 0.30, 0.19]) * dark
            C = C * (1 - a[..., None]) + bark * a[..., None]; A = np.maximum(A, a); Nn = Nn * (1 - a[..., None]) + np.array([0, 0, 1]) * a[..., None]; continue
        c, al, n = leaves[rs.randint(len(leaves))]; size = rs.uniform(0.088, 0.128) * TILE / LEN; r = q[3]
        roll, pitch = np.clip(rs.normal(0, 0.62), -1.25, 1.25), np.clip(rs.normal(0.1, 0.5), -1.0, 1.0)      # turned about its midrib, and up or down
        sx, sy = size * np.cos(roll), size * np.cos(pitch); H, W = al.shape; R = int(LEN * size * 1.3) + 2
        cx, cy = q[1] * TILE; x0, y0 = int(cx) - R, int(cy) - R; cs, sn = np.cos(r), np.sin(r)
        # tile pixel -> leaf pixel: the stalk sits at (W/2, H - 0.03 LEN)
        ox, oy = x0 - cx, y0 - cy; M6 = (cs / sx, sn / sx, W / 2 + (ox * cs + oy * sn) / sx, -sn / sy, cs / sy, H - 0.03 * LEN + (-ox * sn + oy * cs) / sy)
        get = lambda x: np.asarray(Image.fromarray(x.astype(np.float32)).transform((2 * R, 2 * R), Image.AFFINE, M6, Image.BILINEAR))
        a = get(al); co = np.stack([get(c[..., i]) for i in range(3)], -1); nn = np.stack([get(n[..., i]) for i in range(3)], -1)
        Y0, X0 = max(0, -y0), max(0, -x0); Y1, X1 = min(2 * R, TILE - y0), min(2 * R, TILE - x0)
        if Y1 <= Y0 or X1 <= X0: continue
        a, co, nn = a[Y0:Y1, X0:X1], co[Y0:Y1, X0:X1], nn[Y0:Y1, X0:X1]; sl = (slice(y0 + Y0, y0 + Y1), slice(x0 + X0, x0 + X1))
        # the leaf's own normals (y up in the map), tilted, turned
        nx, ny, nz = nn[..., 0] * 0.8, nn[..., 1] * 0.8, np.maximum(nn[..., 2], 0.2)
        nx, nz = nx * np.cos(roll) + nz * np.sin(roll), np.maximum(-nx * np.sin(roll) + nz * np.cos(roll), 0.25)
        ny = ny + np.sin(pitch) * 0.85; vx, vy = nx * cs + ny * sn, -nx * sn + ny * cs
        nn = np.stack([vx, vy, nz], -1); nn /= np.linalg.norm(nn, axis=-1, keepdims=True)
        tone = dark * rs.uniform(0.74, 1.26) * np.array([rs.uniform(0.9, 1.2), 1.0, rs.uniform(0.8, 1.05)], np.float32)
        # a soft shadow on what lies behind
        sh = np.asarray(Image.fromarray((a * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(9))).astype(np.float32) / 255
        C[sl] *= (1 - 0.35 * sh)[..., None]; e = np.clip((a - 0.35) / 0.3, 0, 1)[..., None]
        C[sl] = C[sl] * (1 - e) + lin(np.clip(co, 0, 1)) * tone * e; Nn[sl] = Nn[sl] * (1 - e) + nn * e; A[sl] = np.maximum(A[sl], e[..., 0])
    edge = np.minimum.reduce([np.arange(TILE), TILE - 1 - np.arange(TILE)]); A *= np.minimum.outer(np.clip(edge / 12 - 1, 0, 1), np.clip(edge / 12 - 1, 0, 1))
    return C, A, Nn
F = N // 4; base = np.zeros((N, N, 3), np.float32); alp = np.zeros((N, N), np.float32); nrm = np.zeros((N, N, 3), np.float32)
for k in range(16):
    C, A, Nn = spray(k); q = TILE // F; sl = (slice(k // 4 * F, k // 4 * F + F), slice(k % 4 * F, k % 4 * F + F))
    w = A.reshape(F, q, F, q).mean((1, 3)); box = lambda x: (x * A[..., None]).reshape(F, q, F, q, 3).mean((1, 3)) / np.maximum(w, 1e-4)[..., None]
    base[sl] = box(C); nrm[sl] = box(Nn); alp[sl] = w
# colour under the gaps: the nearest leaves', or small mips draw a dark rim round every leaf
have = (alp > 0.3).astype(np.float32); fill = base * have[..., None]; wt = have.copy(); keep_c, keep_n = np.zeros_like(base), np.zeros_like(nrm); done = np.zeros((N, N), bool)
def fb(x, r):                                                # box blur, wrapping round
    for ax in (0, 1):
        c = np.cumsum(np.concatenate([np.take(x, range(-r - 1, 0), ax), x, np.take(x, range(r), ax)], ax).astype(np.float64), ax)
        x = (np.take(c, range(2 * r + 1, x.shape[ax] + 2 * r + 1), ax) - np.take(c, range(x.shape[ax]), ax)) / (2 * r + 1)
    return x
for r in (2, 5, 12, 30, 90, 260):
    ww = fb(wt, r); ok = (ww > 1e-3) & ~done
    for i in range(3): keep_c[..., i] = np.where(ok, fb(fill[..., i], r) / np.maximum(ww, 1e-3), keep_c[..., i])
    done |= ok
hv = have[..., None] > 0; base = np.where(hv, base, keep_c); nrm = np.where(hv, nrm, np.array([0, 0, 1], np.float32))
o = np.asarray(old).astype(np.float32) / 255; ma = o[..., 3] > 0.5; mb = alp > 0.5
base *= lin(o[..., :3])[ma].mean(0) / base[mb].mean(0)                                               # as bright and as green as the old picture
nrm /= np.maximum(np.linalg.norm(nrm, axis=-1, keepdims=True), 1e-4)
out = Image.fromarray((np.concatenate([np.clip(base, 0, 1) ** (1 / 2.2), alp[..., None]], -1) * 255 + 0.5).astype(np.uint8))
on = np.asarray(Image.open(io.BytesIO(views[j["images"][inn]["bufferView"]])).convert("RGB")).astype(np.float32) / 127.5 - 1
print("coverage %.2f -> %.2f; normals' mean tilt %.2f -> %.2f" % (ma.mean(), mb.mean(), np.hypot(on[..., 0], on[..., 1])[np.asarray(Image.fromarray(ma).resize(on.shape[1::-1]))].mean(), np.hypot(nrm[..., 0], nrm[..., 1])[mb].mean()))
for i, im in ((ic, out), (inn, Image.fromarray(((nrm * 0.5 + 0.5) * 255 + 0.5).astype(np.uint8)))):
    f = io.BytesIO(); im.save(f, "PNG"); views[j["images"][i]["bufferView"]] = f.getvalue(); j["images"][i]["mimeType"] = "image/png"
if "--show" in sys.argv: out.save(sys.argv[sys.argv.index("--show") + 1])

# ---- cards: any of the sixteen, either way round, and more of them ----
def rd(i):
    a = j["accessors"][i]; v = j["bufferViews"][a["bufferView"]]; dt = {5121: np.uint8, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}[a["componentType"]]
    n = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[a["type"]]; assert v.get("byteStride", n * dt().itemsize) == n * dt().itemsize
    return np.frombuffer(views[a["bufferView"]], dt, a["count"] * n, a.get("byteOffset", 0)).reshape(-1, n).copy()
def wr(i, x):
    a = j["accessors"][i]; j["bufferViews"].append({"buffer": 0}); views.append(x.tobytes()); a["bufferView"] = len(views) - 1; a.pop("byteOffset", None); a["count"] = len(x)
    if "min" in a: a["min"], a["max"] = x.min(0).tolist(), x.max(0).tolist()
for me in j["meshes"]:
    for p in me["primitives"]:
        if p["material"] != mi: continue
        at = {k: rd(i) for k, i in p["attributes"].items()}; I = rd(p["indices"]).reshape(-1, 3).astype(np.int64); nv = len(at["POSITION"]); c = np.arange(nv)
        while True:
            low = c[I].min(1); q = c.copy(); np.minimum.at(q, I.reshape(-1), np.repeat(low, 3))
            if (q == c).all(): break
            c = q
        used = np.unique(I); ids = np.unique(c[used]); vs = {i: used[c[used] == i] for i in ids}; tr = {i: I[c[I[:, 0]] == i] for i in ids}
        take = [(i, 0) for i in ids] + [(i, 1) for i in rs.permutation(ids)[:int(len(ids) * (MORE - 1))]] if MORE <= 2 else [(i, k) for k in range(int(MORE)) for i in ids]
        new = {k: [] for k in at}; NI = []; n0 = 0
        for i, copy in take:
            v = vs[i]; P = at["POSITION"][v].astype(np.float64); mid = P.mean(0); R = np.eye(3)
            if copy:
                ax = rs.normal(size=3); ax /= np.linalg.norm(ax); th = rs.uniform(0.5, 1.4); K = np.array([[0, -ax[2], ax[1]], [ax[2], 0, -ax[0]], [-ax[1], ax[0], 0]])
                R = np.eye(3) + np.sin(th) * K + (1 - np.cos(th)) * K @ K; P = (P - mid) @ R.T + mid + rs.normal(0, 0.16, 3)
            uv = at["TEXCOORD_0"][v].astype(np.float64); q = uv * 4; loc = q - np.floor(uv.mean(0) * 4); t = rs.randint(16); uv = (loc + [t % 4, t // 4]) / 4
            for k in at: new[k].append(P.astype(np.float32) if k == "POSITION" else uv.astype(np.float32) if k == "TEXCOORD_0" else
                                       np.concatenate([at[k][v][:, :3] @ R.T, at[k][v][:, 3:]], 1).astype(np.float32) if k == "TANGENT" else at[k][v])
            m2 = np.full(nv, -1); m2[v] = np.arange(len(v)); NI.append(m2[tr[i]] + n0); n0 += len(v)
        for k in at: wr(p["attributes"][k], np.concatenate(new[k]))
        x = np.concatenate(NI).reshape(-1, 1).astype(np.uint32); wr(p["indices"], x); j["accessors"][p["indices"]]["componentType"] = 5125
        print("cards %d -> %d" % (len(ids), len(take)))
live = sorted({a["bufferView"] for a in j["accessors"]} | {i["bufferView"] for i in j["images"]}); to = {o: n for n, o in enumerate(live)}
for x in j["accessors"] + j["images"]: x["bufferView"] = to[x["bufferView"]]
j["bufferViews"] = [j["bufferViews"][i] for i in live]; views = [views[i] for i in live]; buf = bytearray()
for v, d in zip(j["bufferViews"], views): buf += b"\0" * (-len(buf) % 4); v["byteOffset"] = len(buf); v["byteLength"] = len(d); buf += d
buf += b"\0" * (-len(buf) % 4); j["buffers"][0]["byteLength"] = len(buf); js = json.dumps(j, separators=(",", ":")).encode(); js += b" " * (-len(js) % 4)
open(sys.argv[2], "wb").write(struct.pack("<4sII", b"glTF", 2, 28 + len(js) + len(buf)) + struct.pack("<I4s", len(js), b"JSON") + js + struct.pack("<I4s", len(buf), b"BIN\0") + buf)
