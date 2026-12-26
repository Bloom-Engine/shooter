#!/usr/bin/env python3
"""Joins GLBs of one mesh each (tools/blender/reunwrap.py --part) into one mesh with a primitive for each.

  python tools/gen/join_parts.py <out.glb> <part0.glb> <part1.glb> ...
"""
import json, struct, sys

out = {"asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0, "name": "prop"}],
       "meshes": [{"primitives": []}], "accessors": [], "bufferViews": [], "materials": [], "textures": [], "images": [], "samplers": []}
buf = bytearray()
for path in sys.argv[2:]:
    b = open(path, "rb").read(); n = struct.unpack("<I", b[12:16])[0]; j = json.loads(b[20:20 + n]); B = b[28 + n:]
    at = {k: len(out[k]) for k in ("accessors", "bufferViews", "materials", "textures", "images", "samplers")}
    for v in j["bufferViews"]:
        o = v.get("byteOffset", 0); buf += b"\0" * (-len(buf) % 4)
        v["byteOffset"] = len(buf); buf += B[o:o + v["byteLength"]]; out["bufferViews"].append(v)
    for a in j["accessors"]: a["bufferView"] += at["bufferViews"]; out["accessors"].append(a)
    for i in j["images"]: i["bufferView"] += at["bufferViews"]; out["images"].append(i)
    out["samplers"] += j.get("samplers", [])
    for t in j["textures"]:
        t["source"] += at["images"]
        if "sampler" in t: t["sampler"] += at["samplers"]
        out["textures"].append(t)
    for m in j["materials"]:
        pb = m["pbrMetallicRoughness"]
        for t in (pb.get("baseColorTexture"), pb.get("metallicRoughnessTexture"), m.get("normalTexture"), m.get("occlusionTexture")):
            if t: t["index"] += at["textures"]
        out["materials"].append(m)
    node = next(x for x in j["nodes"] if "mesh" in x); assert not {"matrix", "rotation", "scale", "translation"} & set(node), node
    for p in j["meshes"][node["mesh"]]["primitives"]:
        p["attributes"] = {k: v + at["accessors"] for k, v in p["attributes"].items()}
        p["indices"] += at["accessors"]; p["material"] += at["materials"]; out["meshes"][0]["primitives"].append(p)
if not out["samplers"]: del out["samplers"]
buf += b"\0" * (-len(buf) % 4); out["buffers"] = [{"byteLength": len(buf)}]
js = json.dumps(out, separators=(",", ":")).encode(); js += b" " * (-len(js) % 4)
open(sys.argv[1], "wb").write(struct.pack("<4sII", b"glTF", 2, 28 + len(js) + len(buf)) + struct.pack("<I4s", len(js), b"JSON") + js
                              + struct.pack("<I4s", len(buf), b"BIN\0") + buf)
print("joined", len(sys.argv) - 2, "parts,", len(buf) >> 20, "MB")
