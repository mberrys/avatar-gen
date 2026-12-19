"""Claymation avatar style example.

Builds one avatar from an avatar-gen AvatarSpec (a bare spec, or the
`persona.avatar` object of a persona version file), renders two angles, exports
a .glb with a 5 s idle loop at 30 fps, and renders idle preview frames.

    blender --background --factory-startup --python build_avatar.py -- <spec.json> <out_dir> [samples] [#skin] [sheet]

`#skin` overrides the spec's skin tone. `sheet` renders one 512 px front view
and stops (used for the skin-tone contact sheet). See README.md.

Style rules this script encodes (the part to port to the Three.js kit):
  * everything is a sphere, capsule, torus or bevelled box; no sharp edges
  * big head (about 45% of height), no neck, stubby limbs
  * clay lumps are real geometry (a small cloud displacement), so they survive glTF
  * materials are base colour + high roughness only; anything else is render-only
"""
import json
import math
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

argv = sys.argv[sys.argv.index("--") + 1:]
SPEC_PATH, OUT_DIR = argv[0], argv[1]
SAMPLES = int(argv[2]) if len(argv) > 2 else 96
SKIN_OVERRIDE = argv[3] if len(argv) > 3 and argv[3].startswith("#") else None
SHEET = len(argv) > 4 and argv[4] == "sheet"  # one small front render, nothing else

import os  # noqa: E402

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from face_colors import face_colors  # noqa: E402

doc = json.load(open(SPEC_PATH, encoding="utf-8"))
spec = doc.get("persona", doc).get("avatar", doc)

# Anything listed here shows in the Blender render but is NOT in the .glb.
RENDER_ONLY = [
    "fine bump noise on every material (fingerprint grain)",
    "subsurface scattering weight 0.08 (soft light bleed)",
    "area lights, curved backdrop and contact shadows",
]

# ---------------------------------------------------------------- tables
BODY = {  # half-extents x, y, z and a top taper (1 = none)
    "bean": ((0.55, 0.45, 0.62), 0.82),
    "round": ((0.62, 0.55, 0.60), 1.0),
    "pear": ((0.60, 0.50, 0.62), 0.65),
    "tall": ((0.46, 0.40, 0.75), 0.9),
    "chunky": ((0.68, 0.55, 0.62), 0.95),
}
HEAD = {
    "round": (0.62, 0.60, 0.59),
    "oval": (0.56, 0.56, 0.66),
    "square": (0.62, 0.58, 0.58),
    "egg": (0.58, 0.58, 0.66),
}
ROUGHNESS = {"clay": 0.88, "plasticine": 0.7, "soft-vinyl": 0.45}
LUMPS = {"clay": 0.03, "plasticine": 0.015, "soft-vinyl": 0.0}


def unsupported(kind, value, done):
    raise SystemExit(f"{kind} '{value}' is not built in this example (built: {', '.join(done)})")


# ---------------------------------------------------------------- helpers
def srgb(hexcol):
    h = hexcol.lstrip("#")
    out = []
    for i in (0, 2, 4):
        c = int(h[i:i + 2], 16) / 255
        out.append(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4)
    return (*out, 1.0)


def shade(hexcol, f):
    h = hexcol.lstrip("#")
    rgb = [max(0, min(255, round(int(h[i:i + 2], 16) * f))) for i in (0, 2, 4)]
    return "#%02x%02x%02x" % tuple(rgb)


_mats = {}


def mat(hexcol, rough=None):
    rough = ROUGHNESS[spec["material"]] if rough is None else rough
    key = (hexcol.lower(), rough)
    if key in _mats:
        return _mats[key]
    m = bpy.data.materials.new(f"clay_{hexcol.lstrip('#')}_{int(rough * 100)}")
    m.use_nodes = True
    nt = m.node_tree
    bsdf = next(n for n in nt.nodes if n.bl_idname == "ShaderNodeBsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = srgb(hexcol)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = 0.0
    # render-only extras (not exported)
    bsdf.inputs["Subsurface Weight"].default_value = 0.08
    bsdf.inputs["Subsurface Radius"].default_value = (0.1, 0.06, 0.04)
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 55.0
    noise.inputs["Detail"].default_value = 6.0
    bump = nt.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.35
    nt.links.new(noise.outputs[0], bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    _mats[key] = m
    return m


_lump_tex = bpy.data.textures.new("clay_lumps", "CLOUDS")
_lump_tex.noise_scale = 0.1
_dent_tex = bpy.data.textures.new("clay_dents", "CLOUDS")
_dent_tex.noise_scale = 0.55
PARTS = []


def finish(o, name, hexcol, lumps=1.0, rough=None):
    o.name = name
    for p in o.data.polygons:
        p.use_smooth = True
    o.data.materials.append(mat(hexcol, rough))
    strength = LUMPS[spec["material"]] * lumps
    if strength > 0:
        d = o.modifiers.new("lumps", "DISPLACE")
        d.texture = _lump_tex
        d.texture_coords = "GLOBAL"
        d.strength = strength
        d.mid_level = 0.5
        if lumps >= 0.5:  # broad thumb dents on the big shapes
            d2 = o.modifiers.new("dents", "DISPLACE")
            d2.texture = _dent_tex
            d2.texture_coords = "GLOBAL"
            d2.strength = strength * 3.0
            d2.mid_level = 0.5
    PARTS.append(o)
    return o


def blob(name, loc, scale, hexcol, rot=(0, 0, 0), lumps=1.0, rough=None, seg=48):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=seg, ring_count=seg // 2, radius=1, location=loc, rotation=rot)
    o = bpy.context.object
    o.data.transform(Matrix.Diagonal((*scale, 1.0)))
    return finish(o, name, hexcol, lumps, rough)


def aim(o, direction):
    o.rotation_mode = "QUATERNION"
    o.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(Vector(direction).normalized())


def capsule(name, p1, p2, r, hexcol, lumps=1.0, rough=None):
    p1, p2 = Vector(p1), Vector(p2)
    length = (p2 - p1).length
    bpy.ops.mesh.primitive_uv_sphere_add(segments=32, ring_count=16, radius=r, location=(p1 + p2) / 2)
    o = bpy.context.object
    for v in o.data.vertices:
        v.co.z += length / 2 if v.co.z > -1e-6 else -length / 2
    aim(o, p2 - p1)
    return finish(o, name, hexcol, lumps, rough)


def torus(name, loc, major, minor, hexcol, rot=(0, 0, 0), scale=(1, 1, 1), lumps=0.0, rough=None, half=False):
    bpy.ops.mesh.primitive_torus_add(major_radius=major, minor_radius=minor, major_segments=64, minor_segments=16,
                                     location=loc, rotation=rot)
    o = bpy.context.object
    if half:  # keep the local +Y half
        bm = bmesh.new()
        bm.from_mesh(o.data)
        bmesh.ops.delete(bm, geom=[v for v in bm.verts if v.co.y < -1e-4], context="VERTS")
        bm.to_mesh(o.data)
        bm.free()
    o.data.transform(Matrix.Diagonal((*scale, 1.0)))
    return finish(o, name, hexcol, lumps, rough)


def box(name, loc, dims, hexcol, rot=(0, 0, 0), bevel=0.03, lumps=0.0, rough=None):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc, rotation=rot)
    o = bpy.context.object
    o.data.transform(Matrix.Diagonal((*dims, 1.0)))
    b = o.modifiers.new("bevel", "BEVEL")
    b.width = min(bevel, min(dims) * 0.49)
    b.segments = 5
    return finish(o, name, hexcol, lumps, rough)


# ---------------------------------------------------------------- build
bpy.ops.object.select_all(action="SELECT")
bpy.ops.object.delete()

pal = spec["palette"]
skin, hair_col = SKIN_OVERRIDE or spec["skinTone"], spec["hair"]["color"]
FACE = face_colors(skin, hair_col, pal)  # eye, eye_ring, brow, mouth, cheek and glasses follow the skin tone
top_col = spec["outfit"]["color"]
dark = "#2d2d3a"

# legs and shoes
for s in (-1, 1):
    capsule(f"leg_{s}", (0.2 * s, 0, 0.32), (0.2 * s, 0, 0.14), 0.15, shade(top_col, 0.45))
    blob(f"shoe_{s}", (0.2 * s, -0.07, 0.10), (0.17, 0.25, 0.11), pal["secondary"])

# body
(bx, by, bz), taper = BODY[spec["bodyShape"]]
BODY_Z = 0.75
body = blob("body", (0, 0, BODY_Z), (bx, by, bz), top_col)
for v in body.data.vertices:  # taper towards the shoulders
    t = (v.co.z / bz + 1) / 2
    k = 1 + (taper - 1) * t
    v.co.x *= k
    v.co.y *= k


def body_r(z, axis):  # body half-width at height z
    t = (z - BODY_Z) / bz
    k = 1 + (taper - 1) * (t + 1) / 2
    return (bx if axis == "x" else by) * k * math.sqrt(max(0.0, 1 - t * t))


top = spec["outfit"]["top"]
if top == "hoodie":
    torus("hood_collar", (0, 0.07, BODY_Z + 0.47), 0.31, 0.13, top_col, rot=(math.radians(-12), 0, 0),
          scale=(1, 1, 0.85), lumps=1.0)
    torus("hem", (0, 0, BODY_Z - 0.44), body_r(BODY_Z - 0.44, "x") - 0.01, 0.07, shade(top_col, 0.85),
          scale=(1, by / bx, 1), lumps=0.6)
    # the hood itself, hanging at the back
    blob("hood_back", (0, body_r(BODY_Z + 0.34, "y") + 0.03, BODY_Z + 0.34), (0.33, 0.17, 0.25), top_col)
else:
    unsupported("top", top, ["hoodie"])
if spec["outfit"]["pattern"] != "plain":
    unsupported("pattern", spec["outfit"]["pattern"], ["plain"])

# head
hx, hy, hz = HEAD[spec["headShape"]]
HEAD_Z = BODY_Z + bz + hz * 0.62
head = blob("head", (0, 0, HEAD_Z), (hx, hy, hz), skin, seg=64, lumps=0.6)


def face(x, dz, out=0.0):  # a point on the front of the head
    q = max(0.0, 1 - (x / hx) ** 2 - (dz / hz) ** 2)
    n = Vector((x / hx ** 2, -math.sqrt(q) / hy, dz / hz ** 2)).normalized()
    return Vector((x, -hy * math.sqrt(q), HEAD_Z + dz)) + n * out


def face_normal(x, dz):
    q = max(0.0, 1 - (x / hx) ** 2 - (dz / hz) ** 2)
    return Vector((x / hx ** 2, -math.sqrt(q) / hy, dz / hz ** 2)).normalized()


def temple(deg, s, dz, out):  # a point round the side of the head, deg from straight ahead
    c = math.sqrt(max(0.0, 1 - (dz / hz) ** 2))
    a = math.radians(deg)
    p = Vector((hx * c * math.sin(a) * s, -hy * c * math.cos(a), HEAD_Z + dz))
    n = Vector((p.x / hx ** 2, p.y / hy ** 2, dz / hz ** 2)).normalized()
    return p + n * out


# hair
style = spec["hair"]["style"]
if style == "short":
    # A solid cap sunk into the scalp (no hollow shell, so nothing shows underneath),
    # with a ring of clumps hiding the hairline cut.
    CUT_Z, SLOPE = 0.14, 0.62
    bpy.ops.mesh.primitive_uv_sphere_add(segments=64, ring_count=32, radius=1, location=(0, 0.02, HEAD_Z + 0.01))
    hair = bpy.context.object
    hair.data.transform(Matrix.Diagonal((hx * 1.075, hy * 1.085, hz * 1.085, 1.0)))
    bm = bmesh.new()
    bm.from_mesh(hair.data)
    bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, 0, CUT_Z - 0.01),
                           plane_no=Vector((0, SLOPE, 1)).normalized(), clear_inner=True)
    bmesh.ops.holes_fill(bm, edges=[e for e in bm.edges if e.is_boundary], sides=0)
    bm.to_mesh(hair.data)
    bm.free()
    finish(hair, "hair", hair_col, lumps=1.0)
    CLUMPS = 18
    for i in range(CLUMPS):
        a = 2 * math.pi * i / CLUMPS
        dz = 0.0
        for _ in range(30):  # where the cut plane meets the head, in this direction
            c = math.sqrt(max(0.0, 1 - (dz / hz) ** 2))
            dz = CUT_Z - SLOPE * (-hy * c * math.cos(a) - 0.02)
        c = math.sqrt(max(0.0, 1 - (dz / hz) ** 2))
        x, y = hx * c * math.sin(a), -hy * c * math.cos(a)
        nrm = Vector((x / hx ** 2, y / hy ** 2, dz / hz ** 2)).normalized()
        r = 0.105 + 0.02 * math.sin(i * 2.4)
        blob(f"hair_clump_{i}", Vector((x, y, HEAD_Z + dz + 0.02)) + nrm * 0.015, (r, r, r * 0.78), hair_col, lumps=1.0)
    for i, (x, y, z, r) in enumerate([(-0.2, -0.3, 0.52, 0.17), (0.08, -0.36, 0.53, 0.19), (0.3, -0.24, 0.47, 0.15)]):
        blob(f"hair_tuft_{i}", (x, y, HEAD_Z + z), (r, r * 0.9, r * 0.6), hair_col, lumps=1.0)
elif style != "bald":
    unsupported("hair", style, ["short", "bald"])

# face
EYE_X, EYE_DZ = 0.23, 0.0
for s in (-1, 1):
    p = face(EYE_X * s, EYE_DZ, 0.02)
    blob(f"eye_{s}", p, (0.062, 0.035, 0.075), FACE["eye"], lumps=0, rough=0.35)
    blob(f"eye_glint_{s}", p + Vector((0.022, -0.03, 0.03)), (0.02, 0.012, 0.02), FACE["glint"], lumps=0, rough=0.3)
    if FACE["eye_ring"]:  # deep skin: a light ring just behind the eye so it still reads
        blob(f"eye_ring_{s}", face(EYE_X * s, EYE_DZ, 0.004), (0.062 * 1.25, 0.024, 0.075 * 1.25), FACE["eye_ring"],
             lumps=0)
    cheek = blob(f"cheek_{s}", face(0.37 * s, -0.17, 0.004), (0.085, 0.055, 0.014), FACE["cheek"], lumps=0)
    aim(cheek, face_normal(0.37 * s, -0.17))  # a flat patch lying on the skin
blob("nose", face(0, -0.09, 0.01), (0.055, 0.05, 0.045), FACE["nose"], lumps=0)

expr = spec["expression"]
if expr == "curious":  # one raised brow, a small round mouth set off-centre
    capsule("brow_-1", face(-0.32, 0.225, 0.012), face(-0.13, 0.24, 0.012), 0.026, FACE["brow"], lumps=0)
    capsule("brow_1", face(0.12, 0.265, 0.012), face(0.3, 0.295, 0.012), 0.026, FACE["brow"], lumps=0)
    blob("mouth", face(0.04, -0.26, 0.004), (0.05, 0.018, 0.04), FACE["mouth"], lumps=0, rough=0.5)
else:
    unsupported("expression", expr, ["curious"])

eyes = spec["eyes"]
if eyes == "glasses":
    rim = FACE["glasses"]
    for s in (-1, 1):
        torus(f"glasses_rim_{s}", face(EYE_X * s, EYE_DZ, 0.075), 0.155, 0.022, rim,
              rot=(math.radians(90), 0, math.radians(14 * s)), rough=0.4)
        # the arm follows the curve of the head back to the ear instead of cutting through it
        start = math.degrees(math.asin((EYE_X + 0.15) / hx))
        pts = [face((EYE_X + 0.15) * s, EYE_DZ, 0.07)] + [temple(start + (82 - start) * k / 3, s, EYE_DZ, 0.045)
                                                         for k in (1, 2, 3)]
        for k in range(3):
            capsule(f"glasses_arm_{s}_{k}", pts[k], pts[k + 1], 0.016, rim, lumps=0, rough=0.4)
    capsule("glasses_bridge", face(-0.075, EYE_DZ + 0.02, 0.085), face(0.075, EYE_DZ + 0.02, 0.085), 0.018, rim,
            lumps=0, rough=0.4)
elif eyes != "dots":
    unsupported("eyes", eyes, ["glasses", "dots"])

# arms: shoulder -> elbow -> hand
pose = spec["pose"]
if pose != "holding-prop":
    unsupported("pose", pose, ["holding-prop"])
PROP_Z = 0.63
hands = {}
for s in (-1, 1):
    sh = Vector(((body_r(BODY_Z + 0.27, "x") + 0.02) * s, -0.04, BODY_Z + 0.27))
    ctl = Vector((0.64 * s, -0.2, BODY_Z - 0.02))  # pulls the bend out and down; the arm never reaches it
    ha = Vector((0.36 * s, -0.55, PROP_Z - 0.02))

    def arm(t):  # a smooth quadratic bend from shoulder to hand, no elbow joint
        return sh * (1 - t) ** 2 + ctl * 2 * t * (1 - t) + ha * t ** 2

    N = 6
    for i in range(N):
        capsule(f"arm_{s}_{i}", arm(i / N), arm((i + 1) / N), 0.13 - 0.018 * (i / (N - 1)), top_col)
    tip = (arm(1.0) - arm(0.9)).normalized()
    cuff = torus(f"cuff_{s}", arm(0.9), 0.1, 0.04, shade(top_col, 0.85))
    aim(cuff, tip)
    blob(f"hand_{s}", ha + tip * 0.07, (0.12, 0.12, 0.11), skin)
    hands[s] = (arm(0.72), arm(0.78), arm(0.84), 0.13 - 0.018 * 0.78)

# prop
prop = spec["prop"]
if prop["kind"] == "laptop":
    depth, width, lid_h, tilt = 0.34, 0.6, 0.3, math.radians(20)
    y0 = -body_r(PROP_Z, "y") + 0.02
    box("laptop_base", (0, y0 - depth / 2, PROP_Z), (width, depth, 0.05), prop["color"], bevel=0.022, rough=0.55)
    hinge = Vector((0, y0 - depth, PROP_Z))
    up = Vector((0, -math.sin(tilt), math.cos(tilt)))
    box("laptop_lid", hinge + up * (lid_h / 2), (width, 0.04, lid_h), prop["color"], rot=(tilt, 0, 0), bevel=0.018,
        rough=0.55)
    out = Vector((0, -math.cos(tilt), -math.sin(tilt)))
    blob("laptop_logo", hinge + up * (lid_h / 2) + out * 0.02, (0.06, 0.012, 0.06), pal["secondary"],
         rot=(tilt, 0, 0), lumps=0)
elif prop["kind"] != "none":
    unsupported("prop", prop["kind"], ["laptop", "none"])

# accessories
for acc in spec["accessories"]:
    if acc == "headphones":
        # the band rests on the hair: semi-axes sit just outside the hair mass
        r = hz * 1.085 + 0.05
        torus("headphone_band", (0, 0.02, HEAD_Z + 0.01), r, 0.04, pal["secondary"], rot=(math.radians(90), 0, 0),
              scale=((hx * 1.075 + 0.045) / r, 1, 1.5), half=True)
        for s in (-1, 1):
            blob(f"headphone_pad_{s}", ((hx + 0.0) * s, 0.03, HEAD_Z - 0.02), (0.07, 0.17, 0.2), dark, lumps=0.5)
            blob(f"headphone_cup_{s}", ((hx + 0.07) * s, 0.03, HEAD_Z - 0.02), (0.075, 0.15, 0.18), pal["secondary"],
                 lumps=0.5)
    elif acc == "lanyard":
        def chest(x, z, out=0.03):  # a point on the front of the body
            rx, ry = body_r(z, "x"), body_r(z, "y")
            return Vector((x, -ry * math.sqrt(max(0.0, 1 - (x / rx) ** 2)) - out, z))

        path = [(0.26, BODY_Z + 0.5), (0.24, BODY_Z + 0.41), (0.19, BODY_Z + 0.34), (0.11, BODY_Z + 0.28), (0.0, BODY_Z + 0.25)]
        for s in (-1, 1):
            for i in range(len(path) - 1):
                capsule(f"lanyard_strap_{s}_{i}", chest(path[i][0] * s, path[i][1], -0.07 if i == 0 else 0.03), chest(path[i + 1][0] * s, path[i + 1][1]),
                        0.02, pal["secondary"], lumps=0)
        low = chest(0, BODY_Z + 0.25, 0.02)
        box("lanyard_badge", low + Vector((0, -0.02, -0.075)), (0.13, 0.025, 0.16), "#ffffff", rot=(math.radians(-12), 0, 0),
            bevel=0.02)
        blob("badge_photo", low + Vector((0, -0.035, -0.07)), (0.035, 0.01, 0.035), pal["primary"], lumps=0)
    elif acc == "watch":
        # worn over the sleeve just above the cuff, wrapped square to the arm, dial facing up and out
        before, at, after, arm_r = hands[1]
        along = (after - before).normalized()
        w = torus("watch_band", at, arm_r + 0.006, 0.02, pal["accent"], scale=(1, 1, 2.2))  # a flat, snug strap
        aim(w, along)
        upw = Vector((0.8, -0.45, 0.5))
        upw = (upw - along * upw.dot(along)).normalized()
        dial = blob("watch_face", at + upw * (arm_r + 0.012), (0.06, 0.06, 0.03), "#ffffff", lumps=0, rough=0.4)
        aim(dial, upw)
    elif acc != "none":
        unsupported("accessory", acc, ["headphones", "lanyard", "watch"])

# ---------------------------------------------------------------- idle loop
# Object transforms only (no skeleton), so it exports as plain glTF node animation.
#   body group: breathing (scale + everything above rides up)
#   head group: slow tilt and nod, child of the body group
#   eyes: two blinks; one hand: a double tap on the laptop
FPS, LOOP = 30, 150
scene = bpy.context.scene
scene.name = "idle"
scene.render.fps = FPS
scene.frame_start, scene.frame_end = 1, LOOP
HEAD_PREFIXES = ("head", "hair", "eye", "cheek", "nose", "brow", "mouth", "glasses", "headphone")
STATIC_PREFIXES = ("leg", "shoe")


def group(name, loc, parent=None):
    e = bpy.data.objects.new(name, None)
    e.empty_display_size = 0.2
    e.location = loc
    bpy.context.collection.objects.link(e)
    if parent:
        e.parent = parent
        e.matrix_parent_inverse = Matrix.Translation(-parent.location)
    return e


body_grp = group("body_group", (0, 0, BODY_Z - bz * 0.75))
head_grp = group("head_group", (0, 0, HEAD_Z - hz * 0.8), body_grp)
for o in list(PARTS):
    if o.name.startswith(STATIC_PREFIXES):
        continue
    g = head_grp if o.name.startswith(HEAD_PREFIXES) else body_grp
    o.parent = g
    o.matrix_parent_inverse = Matrix.Translation(-(Vector(g.location) if g is body_grp else Vector(g.location)))
head_grp.matrix_parent_inverse = Matrix.Translation(-Vector(body_grp.location))
RIG = [body_grp, head_grp]

for f in range(1, LOOP + 2, 5):
    t = 2 * math.pi * (f - 1) / LOOP
    breath = (1 - math.cos(2 * t)) / 2  # two breaths per loop
    body_grp.scale = (1 + 0.012 * breath, 1 + 0.012 * breath, 1 + 0.022 * breath)
    body_grp.keyframe_insert("scale", frame=f)
    head_grp.rotation_euler = (0.035 * math.sin(t + 0.4), 0.06 * math.sin(t), 0.09 * math.sin(t + 1.1))
    head_grp.keyframe_insert("rotation_euler", frame=f)

for blink in (48, 122):
    for o in PARTS:
        if o.name.startswith("eye"):
            for f, z in ((blink - 4, 1.0), (blink, 0.1), (blink + 4, 1.0)):
                o.scale = (1, 1, z)
                o.keyframe_insert("scale", frame=f)
            o.scale = (1, 1, 1)

tapper = bpy.data.objects.get("hand_1")
if tapper is not None:
    base = tapper.location.copy()
    for f, dz in ((75, 0), (79, 0.04), (83, 0), (87, 0.04), (91, 0)):
        tapper.location = base + Vector((0, 0, dz))
        tapper.keyframe_insert("location", frame=f)
    tapper.location = base
scene.frame_set(1)

# ---------------------------------------------------------------- export
bpy.ops.object.select_all(action="DESELECT")
for o in PARTS + RIG:
    o.select_set(True)
bpy.context.view_layer.objects.active = PARTS[0]
glb = f"{OUT_DIR}/avatar.glb"
try:
    bpy.ops.export_scene.gltf(filepath=glb, export_format="GLB", use_selection=True, export_apply=True,
                              export_animations=True, export_animation_mode="SCENE")
except TypeError as e:
    print("GLTF fallback", e)
    bpy.ops.export_scene.gltf(filepath=glb, export_format="GLB", use_selection=True, export_apply=True)

# ---------------------------------------------------------------- stage
bg = pal["background"]
prof = [(-9, 0)] + [(5 + 2 * math.sin(t), 2 - 2 * math.cos(t)) for t in [i * math.pi / 2 / 12 for i in range(13)]] + [(7, 12)]
verts = [(x, y, z) for y, z in prof for x in (-30, 30)]
faces = [(2 * i, 2 * i + 1, 2 * i + 3, 2 * i + 2) for i in range(len(prof) - 1)]
me = bpy.data.meshes.new("backdrop")
me.from_pydata(verts, [], faces)
back = bpy.data.objects.new("backdrop", me)
bpy.context.collection.objects.link(back)
for p in me.polygons:
    p.use_smooth = True
me.materials.append(mat(bg, 0.95))

world = bpy.data.worlds.new("w")
bpy.context.scene.world = world
world.use_nodes = True
wb = next(n for n in world.node_tree.nodes if n.bl_idname == "ShaderNodeBackground")
wb.inputs["Color"].default_value = srgb(bg)
wb.inputs["Strength"].default_value = 0.3

TARGET = Vector((0, 0, 1.0))


def look(o, at=TARGET):
    o.rotation_euler = (at - o.location).to_track_quat("-Z", "Y").to_euler()


for name, loc, size, watts in [("key", (3.2, -4.5, 5.0), 5.0, 360), ("fill", (-4.5, -3.0, 2.2), 6.0, 110),
                               ("rim", (-2.0, 3.2, 4.2), 3.0, 220)]:
    ld = bpy.data.lights.new(name, "AREA")
    ld.size, ld.energy = size, watts
    lo = bpy.data.objects.new(name, ld)
    lo.location = loc
    bpy.context.collection.objects.link(lo)
    look(lo)

scene = bpy.context.scene
cd = bpy.data.cameras.new("cam")
cd.lens = 70
cam = bpy.data.objects.new("cam", cd)
bpy.context.collection.objects.link(cam)
scene.camera = cam

try:
    scene.render.engine = "CYCLES"
    scene.cycles.samples = SAMPLES
    scene.cycles.use_denoising = True
except Exception as e:  # noqa: BLE001
    print("CYCLES unavailable, using", scene.render.engine, e)
for vt in ("Khronos PBR Neutral", "Standard"):  # neutral keeps hues true and stops pale skin clipping to white
    try:
        scene.view_settings.view_transform = vt
        print("VIEW", vt)
        break
    except Exception as e:  # noqa: BLE001
        print("view transform", e)
scene.render.resolution_x = scene.render.resolution_y = 512 if SHEET else 1200
scene.render.image_settings.file_format = "PNG"

for view, loc in [("front34", (2.3, -6.6, 2.1)), ("side34", (-4.4, -5.3, 1.7))][:1 if SHEET else 2]:
    cam.location = loc
    look(cam, Vector((0, -0.05, 1.08)))
    scene.render.filepath = f"{OUT_DIR}/avatar_{view}.png"
    bpy.ops.render.render(write_still=True)
if SHEET:
    print("SHEET done", skin, json.dumps(FACE))
    raise SystemExit(0)

# idle preview: quick EEVEE frames, assembled into a clip outside Blender
try:
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = scene.render.resolution_y = 640
    cam.location = (2.3, -6.6, 2.1)
    look(cam, Vector((0, -0.05, 1.08)))
    for f in range(1, LOOP + 1):
        scene.frame_set(f)
        scene.render.filepath = f"{OUT_DIR}/idle_frames/f{f:03d}.png"
        bpy.ops.render.render(write_still=True)
    scene.frame_set(1)
    print("IDLE frames ok")
except Exception as e:  # noqa: BLE001
    print("IDLE preview failed", e)

bpy.ops.wm.save_as_mainfile(filepath=f"{OUT_DIR}/avatar.blend")
json.dump({"engine": scene.render.engine, "parts": len(PARTS), "renderOnly": RENDER_ONLY,
           "materials": sorted(m.name for m in _mats.values())},
          open(f"{OUT_DIR}/build_report.json", "w"), indent=2)
print("DONE", len(PARTS), "parts", scene.render.engine)
