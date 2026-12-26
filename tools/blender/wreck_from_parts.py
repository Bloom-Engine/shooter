"""Builds the lorry wreck from its three dense Tripo parts (cab, bed, one wheel). Two steps:

  blender -b -P tools/blender/wreck_from_parts.py -- part cab|bed|wheel <in_hd.glb> <out.blend>
  blender -b -P tools/blender/wreck_from_parts.py -- join <cab.blend> <bed.blend> <wheel.blend> <out.glb>

part: decimates, unwraps (cab and bed get two textures each, cut along the length) and bakes colour,
normal, roughness and metal from the dense mesh, in the part's own space.
join: sets the parts up as one lorry (glTF +X is forward, 6.5 m), takes the generator's perspective
out of the bed, places the wheel six times, and bakes how open every place is to the sky, ground
included, into the red channel of the roughness map, which the material uses as its occlusion.
"""
import bpy, bmesh, math, os, sys
import numpy as np
from mathutils import Matrix, Vector
a = sys.argv[sys.argv.index("--") + 1:]
#        triangles, slices, texture
SPEC = {"cab": (44000, 2, 2048), "bed": (38000, 2, 2048), "wheel": (3600, 1, 1024)}
OCC = 0.55                                           # occlusion of an open place (sky_occlusion.py's flat value)


def only(active, *sel):
    bpy.ops.object.select_all(action="DESELECT")
    for o in (active,) + sel:
        o.select_set(True)
    bpy.context.view_layer.objects.active = active


def cycles(samples):
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"; sc.cycles.samples = samples; sc.cycles.device = "CPU"
    sc.render.bake.margin = 6
    return sc


def image(name, res, colour):
    im = bpy.data.images.new(name, res, res, alpha=False)
    if not colour:
        im.colorspace_settings.name = "Non-Color"
    return im


def pixels(im):
    b = np.empty(im.size[0] * im.size[1] * 4, np.float32); im.pixels.foreach_get(b); return b


def part(kind, src, dst):
    tris, slices, res = SPEC[kind]
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=os.path.abspath(src))
    hi = next(o for o in bpy.context.scene.objects if o.type == "MESH" and len(o.data.polygons) > 100000)
    only(hi); bpy.ops.object.parent_clear(type="CLEAR_KEEP_TRANSFORM")
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    lo = hi.copy(); lo.data = hi.data.copy(); lo.name = kind; bpy.context.scene.collection.objects.link(lo)
    only(lo)
    lo.data.materials.clear()
    for uv in list(lo.data.uv_layers):
        lo.data.uv_layers.remove(uv)
    if lo.data.has_custom_normals:
        bpy.ops.mesh.customdata_custom_splitnormals_clear()
    bm = bmesh.new(); bm.from_mesh(lo.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)       # the export is split along its texture seams
    if kind == "cab":                                             # the chassis rails: only a stub is needed, the bed brings its own
        bmesh.ops.delete(bm, geom=[v for v in bm.verts if v.co.y > 0.24], context="VERTS")
    bm.to_mesh(lo.data); bm.free()
    m = lo.modifiers.new("dec", "DECIMATE"); m.ratio = tris / len(lo.data.polygons); m.use_collapse_triangulate = True
    bpy.ops.object.modifier_apply(modifier="dec")
    bm = bmesh.new(); bm.from_mesh(lo.data)
    if kind == "cab":                                             # nobody sees the plate under the cab
        bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.normal.z < -0.8 and f.calc_center_median().z < 0.10
                                   and abs(f.calc_center_median().x) < 0.19], context="FACES")
    fs = sorted(bm.faces, key=lambda f: f.calc_center_median().y); tot = sum(f.calc_area() for f in fs); s = 0
    for f in fs:
        s += f.calc_area(); f.material_index = min(int((s - 1e-9) / tot * slices), slices - 1); f.smooth = True
    bm.to_mesh(lo.data); bm.free()
    lo.data.set_sharp_from_angle(angle=math.radians(38))          # smooth over an edge looks melted, whatever the normal map says
    print("PART", kind, "tris", len(lo.data.polygons))
    lo.data.uv_layers.new(name="UVMap")
    maps = {}
    for i in range(slices):
        mat = bpy.data.materials.new(f"wreck_{kind}{i}"); mat.use_nodes = True; lo.data.materials.append(mat)
        for k in ("normal", "base", "rough", "metal"):
            maps[k, i] = image(f"{kind}{i}_{k}", res, k == "base")
            n = mat.node_tree.nodes.new("ShaderNodeTexImage"); n.image = maps[k, i]; n.name = k
    # the materials were made after the indices: write them again, an empty slot list clamps them
    bpy.ops.object.mode_set(mode="EDIT")
    for i in range(slices):
        bpy.ops.mesh.select_all(action="DESELECT")
        lo.active_material_index = i; bpy.ops.object.material_slot_select()
        bpy.ops.uv.smart_project(angle_limit=math.radians(72), island_margin=0.0, area_weight=0.5)
        bpy.ops.uv.select_all(action="SELECT"); bpy.ops.uv.average_islands_scale()
        bpy.ops.uv.pack_islands(rotate=True, margin_method="FRACTION", margin=2.5 / res)
    bpy.ops.object.mode_set(mode="OBJECT")
    sc = cycles(16); bk = sc.render.bake
    bk.use_selected_to_active = True; bk.use_cage = True; bk.cage_extrusion = 0.006; bk.max_ray_distance = 0.02

    def bake(k, **kw):
        for mt in lo.data.materials:
            mt.node_tree.nodes.active = mt.node_tree.nodes[k]
        only(lo, hi); bpy.ops.object.bake(**kw)
    bake("normal", type="NORMAL", normal_space="TANGENT")
    for k, sock in (("base", "Base Color"), ("rough", "Roughness"), ("metal", "Metallic")):
        undo = []
        for mt in hi.data.materials:
            nt = mt.node_tree; p = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"); out = next(n for n in nt.nodes if n.type == "OUTPUT_MATERIAL")
            em = nt.nodes.new("ShaderNodeEmission"); inp = p.inputs[sock]
            if inp.links:
                nt.links.new(inp.links[0].from_socket, em.inputs["Color"])
            else:
                v = inp.default_value; em.inputs["Color"].default_value = tuple(v) if hasattr(v, "__len__") else (v, v, v, 1)
            nt.links.new(em.outputs[0], out.inputs["Surface"]); undo.append((nt, em, p, out))
        bake(k, type="EMIT")
        for nt, em, p, out in undo:
            nt.links.new(p.outputs[0], out.inputs["Surface"]); nt.nodes.remove(em)
    for im in maps.values():
        im.pack()
    me = hi.data; bpy.data.objects.remove(hi); bpy.data.meshes.remove(me)
    for _ in range(3):
        bpy.ops.outliner.orphans_purge(do_recursive=True)
    bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(dst), compress=True)
    print("PART ok", dst)


def join(cab_f, bed_f, wheel_f, dst):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene; ob = {}
    for k, f in (("cab", cab_f), ("bed", bed_f), ("wheel", wheel_f)):
        with bpy.data.libraries.load(os.path.abspath(f)) as (s, d):
            d.objects = [k]
        ob[k] = d.objects[0]; sc.collection.objects.link(ob[k])
    get = lambda o: np.array([v.co for v in o.data.vertices], np.float64)

    def put(o, p):
        o.data.vertices.foreach_set("co", p.astype(np.float32).ravel()); o.data.update()
    turn = lambda p: np.stack([-p[:, 1], p[:, 0], p[:, 2]], 1)                   # the parts look along -Y, the lorry along +X
    c = get(ob["cab"]); c *= 4.5; c = turn(c); c[:, 0] += 3.27 - c[:, 0].max(); c[:, 2] += 0.19
    put(ob["cab"], c)
    cab_back = 3.27 - 0.645 * 4.5
    # the bed: its body narrows towards the front and leans, the chassis under it does not
    b = get(ob["bed"]); y, z = b[:, 1], b[:, 2]
    w = np.clip((z - 0.175) / 0.03, 0, 1); w = w * w * (3 - 2 * w)
    edge = {}
    body = z > 0.24
    ys = np.linspace(-0.44, 0.44, 23)
    lr = np.array([[np.percentile(b[body & (abs(y - v) < 0.02), 0], q) for q in (3, 97)] for v in ys])
    L, R = np.polyfit(ys, lr[:, 0], 1), np.polyfit(ys, lr[:, 1], 1)
    half = 0.25; l, r = np.polyval(L, y), np.polyval(R, y)
    x2 = (b[:, 0] - (l + r) / 2) / (r - l) * 2 * half
    print("BED edges at the ends", np.polyval(L, [-.45, .45]).round(3), np.polyval(R, [-.45, .45]).round(3))
    b[:, 0] = b[:, 0] * (1 - w) + x2 * w; b[:, 2] = z - w * 0.045 * y
    b *= np.array([4.35, 3.55, 3.65]); hub = 0.36 - 0.057 * 3.65
    b = turn(b); b[:, 0] += cab_back - 0.10 - b[:, 0].max(); b[:, 2] += hub
    put(ob["bed"], b)
    bed_mid = b[:, 0].min() / 2 + b[:, 0].max() / 2
    axle = [3.27 - (0.5 - 0.265) * 4.5, bed_mid + 0.100 * 3.55, bed_mid - 0.176 * 3.55]
    wheel = ob["wheel"]; p = get(wheel); p[:, 2] -= 0.5; p *= 0.74; put(wheel, p)
    # openness: the wheel by itself (all six share its map), the rest as one body standing on the ground
    sc = cycles(96); sc.render.bake.use_selected_to_active = False
    if not sc.world:
        sc.world = bpy.data.worlds.new("w")
    sc.world.light_settings.distance = 1.6

    def openness(o):
        for mt in o.data.materials:
            n = mt.node_tree.nodes.new("ShaderNodeTexImage"); n.name = "ao"
            n.image = image(mt.name + "_ao", mt.node_tree.nodes["base"].image.size[0], False); mt.node_tree.nodes.active = n
        only(o); bpy.ops.object.bake(type="AO")
    openness(wheel)
    wheels = []
    spin = [20, 215, 100, 290, 160, 60]
    for i, x in enumerate(axle):
        for side in (0, 1):
            o = wheel.copy(); o.data = wheel.data.copy(); sc.collection.objects.link(o); wheels.append(o)
            out_y = -(1.00 if i == 0 else 1.06)                                  # the outer face looks along -Y
            M = Matrix.Translation((0, out_y + 0.245 * 0.74, 0)) @ Matrix.Rotation(math.radians(spin[i * 2 + side]), 4, "Y")
            if side:
                M = Matrix.Rotation(math.pi, 4, "Z") @ M
            o.data.transform(Matrix.Translation((x, 0, 0.365 - (0.02 if i == 0 else 0))) @ M)
    bpy.data.objects.remove(wheel)
    bpy.ops.mesh.primitive_plane_add(size=40, location=(0, 0, 0)); ground = bpy.context.active_object
    only(ob["cab"], ob["bed"]); bpy.ops.object.join(); body = ob["cab"]
    openness(body)
    bpy.data.objects.remove(ground)
    only(body, *wheels); bpy.ops.object.join(); body.name = "prop"
    p = get(body); p[:, 0] -= (p[:, 0].min() + p[:, 0].max()) / 2; p[:, 2] -= p[:, 2].min(); put(body, p)
    done = set(); body.data.materials
    for mt in body.data.materials:
        if mt.name in done:
            continue
        done.add(mt.name); t = mt.node_tree; N = t.nodes; res = N["base"].image.size[0]
        ao, ro, me = (pixels(N[k].image)[0::4] for k in ("ao", "rough", "metal"))
        rm = np.ones(res * res * 4, np.float32); rm[0::4] = OCC * np.clip(ao, 0, 1) ** 1.1; rm[1::4] = ro; rm[2::4] = me
        im = image(mt.name + "_orm", res, False); im.pixels.foreach_set(rm)
        q = N["Principled BSDF"]; link = t.links.new
        o = N.new("ShaderNodeTexImage"); o.image = im
        sep = N.new("ShaderNodeSeparateColor"); link(o.outputs[0], sep.inputs[0]); link(sep.outputs[1], q.inputs["Roughness"]); link(sep.outputs[2], q.inputs["Metallic"])
        link(N["base"].outputs[0], q.inputs["Base Color"])
        nm = N.new("ShaderNodeNormalMap"); link(N["normal"].outputs[0], nm.inputs["Color"]); link(nm.outputs[0], q.inputs["Normal"])
        g = bpy.data.node_groups.get("glTF Material Output")
        if not g:
            g = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree"); g.interface.new_socket("Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
        gn = N.new("ShaderNodeGroup"); gn.node_tree = g; link(sep.outputs[0], gn.inputs["Occlusion"])
        for k in ("ao", "rough", "metal"):
            N.remove(N[k])
        q.inputs["Specular IOR Level"].default_value = 0.5
    only(body)
    bpy.ops.export_scene.gltf(filepath=os.path.abspath(dst), export_format="GLB", use_selection=True, export_yup=True, export_image_format="JPEG",
                              export_jpeg_quality=93, export_vertex_color="NONE")
    print("JOIN ok", dst, "tris", len(body.data.polygons), "size", p.max(0).round(2), p.min(0).round(2), "axles", np.round(axle, 2))


part(*a[1:4]) if a[0] == "part" else join(*a[1:5])
