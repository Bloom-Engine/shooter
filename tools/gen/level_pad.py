#!/usr/bin/env python3
"""Levels the ground under large props that hang over a slope, and sinks logs, stumps and rocks into it.

  python tools/gen/level_pad.py <arena_id> [--over 0.12] [--dry 1]
  bun tools/build-terrain.ts assets/worlds/<id>.world.json assets/models/<the arena's terrain>.glb

A prop is drawn level, turned about the vertical only, so on a slope one end hangs in the air. Every hardware
prop with more than --over metres of air under a corner gets a pad: the mean height under it, 0.8 m past it all
round, easing into the slope over 2.5 m (the drawn ground has a point every 1.1 m, so less would not show). What
stands on the changed ground moves with it. Props on a floor or on another prop, and stones in a river, are left.
Work lights only sink a
little: a pad cut into a steep bank threw a hard shadow. Run it after dress_arena.py. A second run changes next to nothing.
"""
import json, math, os, struct, sys
import worldio
opt = lambda k, d: type(d)(sys.argv[sys.argv.index(k) + 1]) if k in sys.argv else d
arena, OVER, DRY = sys.argv[1], opt("--over", 0.12), opt("--dry", 0)
HARD = ("prop_wreck", "prop_generator", "prop_barrier", "prop_sandbags")
SOFT = ("log_fallen", "stump", "rock_boulder", "rock_outcrop", "rock_stone", "prop_worklight")
w = worldio.load(arena); t = w["terrain"]; c, W, D, o, H = t["cellSize"], t["width"], t["depth"], t["origin"], t["heights"]
boxes = {}


def box(m):
    if m not in boxes:
        b = open(m, "rb").read(); j = json.loads(b[20:20 + struct.unpack("<I", b[12:16])[0]])
        a = [j["accessors"][p["attributes"]["POSITION"]] for q in j["meshes"] for p in q["primitives"]]
        boxes[m] = [max(max(abs(x["min"][k]), abs(x["max"][k])) for x in a) for k in (0, 2)]
    return boxes[m]


def height(x, z):
    fx, fz = min(max((x - o[0]) / c, 0), W - 1.001), min(max((z - o[2]) / c, 0), D - 1.001); i, k = int(fx), int(fz); u, v = fx - i, fz - k
    g = lambda i, k: H[k * W + i]
    return (g(i, k) * (1 - u) + g(i + 1, k) * u) * (1 - v) + (g(i, k + 1) * (1 - u) + g(i + 1, k + 1) * u) * v


class Prop:
    def __init__(s, e):
        s.e, s.P = e, e["transform"]["position"]; k = e["transform"]["scale"][0]; s.hx, s.hz = (v * k for v in box(e["modelRef"]))
        a = math.radians(float(e["userData"].get("yaw", 0))); s.c, s.s = math.cos(a), math.sin(a)

    def world(s, x, z): return s.P[0] + x * s.c + z * s.s, s.P[2] - x * s.s + z * s.c

    def out(s, x, z):                                       # metres outside the footprint
        x, z = x - s.P[0], z - s.P[2]; a, b = x * s.c - z * s.s, x * s.s + z * s.c
        return math.hypot(max(abs(a) - s.hx, 0), max(abs(b) - s.hz, 0))

    def gaps(s): return [s.P[1] - height(*s.world(a * s.hx * 0.85, b * s.hz * 0.85)) for a in (-1, 1) for b in (-1, 1)]

    def ground(s): return [height(*s.world(a / 3 * s.hx, b / 3 * s.hz)) for a in range(-3, 4) for b in range(-3, 4)]


def named(e, names): return any("/" + n + ".glb" in e["modelRef"] for n in names) and e["userData"].get("kind") == "static_mesh"


props = [Prop(e) for e in w["entities"] if os.path.exists(e["modelRef"]) and named(e, HARD + SOFT)]
pads = 0
for p in sorted(props, key=lambda p: p.hx * p.hz):          # the largest last: its pad is the one left whole
    g = p.gaps(); lean = max(g) - min(g)
    if max(g) < OVER or abs(p.P[1] - height(p.P[0], p.P[2])) > 0.5 or lean < 0.1: continue    # on a floor, on a prop, in the river
    if named(p.e, SOFT):
        d = min(max(g) - 0.03, 0.12 if named(p.e, ("prop_worklight",)) else 0.28); p.P[1] = round(p.P[1] - d, 3); print("  sunk  %-28s %.2f" % (p.e["id"], d)); continue
    gr = p.ground(); level = sum(gr) / len(gr)

    def moved(x, z, h, p=p, level=level):
        s = min(max(p.out(x, z) - 0.8, 0) / 2.5, 1); s = s * s * (3 - 2 * s); return level * (1 - s) + h * s
    for e in w["entities"] + w.get("lights", []):
        q = (e.get("transform") or e)["position"]
        if e is p.e or "terrain" in (e.get("modelRef") or "") or p.out(q[0], q[2]) > 3.3: continue
        h = height(q[0], q[2])
        if (e.get("userData") or {}).get("kind") in ("collider_box", "building_trim") or q[1] - h > 4: continue
        d = moved(q[0], q[2], h) - h
        if abs(d) > 0.005: q[1] = round(q[1] + d, 3)
    H[:] = [round(moved(o[0] + i * c, o[2] + k * c, H[k * W + i]), 4) for k in range(D) for i in range(W)]
    print("  pad   %-28s %.2f, the ground was %.2f to %.2f" % (p.e["id"], level, min(gr), max(gr))); p.P[1] = round(level - 0.02, 3); pads += 1
left = [(p.e["id"], round(max(p.gaps()), 2)) for p in props if named(p.e, HARD) and max(p.gaps()) > OVER and abs(p.P[1] - height(p.P[0], p.P[2])) < 0.5]
print(arena, pads, "pads; still over:", left)
if not DRY: worldio.save(arena, w)
