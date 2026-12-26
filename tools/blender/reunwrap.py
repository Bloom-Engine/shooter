"""Gives a finished static model a new unwrap that uses its texture, and carries its maps over.

  blender -b -P tools/blender/reunwrap.py -- <in.glb> <out.glb> [--bake 4096] [--part 0/3]

process_static.py's unwrap left thousands of tiny islands a fixed margin apart: the lorry wreck used 5%
of its 4K texture, two centimetres of lorry to a texel. The islands here are larger and packed two texels
apart. --part i/n keeps only the i-th of n slices along the model's length (equal in surface), so that a big
model gets a texture for each; tools/gen/join_parts.py puts them together. What the old maps had already lost does not come back: tools/gen/detail_bake.py adds surface.
"""
import bpy, math, sys, os
a = sys.argv[sys.argv.index("--") + 1:]
src, dst = a[0], a[1]; bake = int(a[a.index("--bake") + 1]) if "--bake" in a else 4096
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=os.path.abspath(src))
hi = next(o for o in bpy.context.scene.objects if o.type == "MESH")
def only(active, *sel):
    bpy.ops.object.select_all(action="DESELECT")
    for o in (active,) + sel: o.select_set(True)
    bpy.context.view_layer.objects.active = active
if "--part" in a:
    import bmesh
    k, n = map(int, a[a.index("--part") + 1].split("/"))
    bm = bmesh.new(); bm.from_mesh(hi.data)
    ax = max(range(3), key=lambda i: hi.dimensions[i])
    fs = sorted(bm.faces, key=lambda f: f.calc_center_median()[ax]); tot = sum(f.calc_area() for f in fs); s = 0; drop = []
    for f in fs:
        s += f.calc_area()
        if min(int((s - 1e-9) / tot * n), n - 1) != k: drop.append(f)
    bmesh.ops.delete(bm, geom=drop, context="FACES"); bm.to_mesh(hi.data); bm.free()
only(hi); bpy.ops.object.duplicate(); lo = bpy.context.view_layer.objects.active
only(lo)
old = lo.data.uv_layers[0]; old.name = "old"
lo.data.uv_layers.new(name="UVMap"); lo.data.uv_layers.active = lo.data.uv_layers["UVMap"]
bpy.ops.object.mode_set(mode="EDIT"); bpy.ops.mesh.select_all(action="SELECT")
bpy.ops.mesh.remove_doubles(threshold=0.0002)
bpy.ops.uv.smart_project(angle_limit=math.radians(80), island_margin=0.0, area_weight=0.6)
bpy.ops.uv.select_all(action="SELECT"); bpy.ops.uv.average_islands_scale()
bpy.ops.uv.pack_islands(rotate=True, margin_method="FRACTION", margin=2.0 / bake)
bpy.ops.object.mode_set(mode="OBJECT")
mat = hi.data.materials[0].copy(); lo.data.materials.clear(); lo.data.materials.append(mat)
nt = mat.node_tree; bsdf = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"); out = next(n for n in nt.nodes if n.type == "OUTPUT_MATERIAL")
uvn = nt.nodes.new("ShaderNodeUVMap"); uvn.uv_map = "old"
for n in [n for n in nt.nodes if n.type == "TEX_IMAGE"]: nt.links.new(uvn.outputs["UV"], n.inputs["Vector"])
for n in [n for n in nt.nodes if n.type == "NORMAL_MAP"]: n.uv_map = "old"
sc = bpy.context.scene; sc.render.engine = "CYCLES"; sc.cycles.samples = 1; sc.cycles.device = "CPU"
sc.render.bake.margin = 4; sc.render.bake.use_selected_to_active = False
imgs = {}
def target(name, colour):
    im = bpy.data.images.new(name, bake, bake, alpha=False)
    if not colour: im.colorspace_settings.name = "Non-Color"
    n = nt.nodes.new("ShaderNodeTexImage"); n.image = im; imgs[name] = im; nt.nodes.active = n
    return n
only(lo)
target("normal", False); bpy.ops.object.bake(type="NORMAL", normal_space="TANGENT")
shader = out.inputs["Surface"].links[0].from_socket; em = nt.nodes.new("ShaderNodeEmission"); nt.links.new(em.outputs[0], out.inputs["Surface"])
def emit(name, sock, colour):
    for l in list(em.inputs["Color"].links): nt.links.remove(l)
    nt.links.new(bsdf.inputs[sock].links[0].from_socket, em.inputs["Color"]); target(name, colour); bpy.ops.object.bake(type="EMIT")
emit("base", "Base Color", True); emit("rough", "Roughness", False); emit("metal", "Metallic", False)
import numpy as np
buf = {k: np.empty(bake * bake * 4, np.float32) for k in ("rough", "metal")}
for k in buf: imgs[k].pixels.foreach_get(buf[k])
rm = np.ones(bake * bake * 4, np.float32); rm[1::4] = buf["rough"][0::4]; rm[2::4] = buf["metal"][0::4]
rmi = bpy.data.images.new("rm", bake, bake, alpha=False); rmi.colorspace_settings.name = "Non-Color"; rmi.pixels.foreach_set(rm)
new = bpy.data.materials.new(hi.data.materials[0].name); new.use_nodes = True; t = new.node_tree; p = t.nodes["Principled BSDF"]
def tex(im): n = t.nodes.new("ShaderNodeTexImage"); n.image = im; return n
t.links.new(tex(imgs["base"]).outputs[0], p.inputs["Base Color"])
sep = t.nodes.new("ShaderNodeSeparateColor"); t.links.new(tex(rmi).outputs[0], sep.inputs[0]); t.links.new(sep.outputs[1], p.inputs["Roughness"]); t.links.new(sep.outputs[2], p.inputs["Metallic"])
nm = t.nodes.new("ShaderNodeNormalMap"); t.links.new(tex(imgs["normal"]).outputs[0], nm.inputs["Color"]); t.links.new(nm.outputs[0], p.inputs["Normal"])
lo.data.materials.clear(); lo.data.materials.append(new); lo.data.uv_layers.remove(lo.data.uv_layers["old"])
only(lo); bpy.data.objects.remove(hi)
bpy.ops.export_scene.gltf(filepath=os.path.abspath(dst), export_format="GLB", use_selection=True, export_yup=True, export_image_format="AUTO")
print("REUNWRAP ok", dst)
