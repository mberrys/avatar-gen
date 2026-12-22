"""Bakes the clay parts library. Offline only: nothing at runtime needs Blender.

    pip install "bpy==5.2.*"        # Python 3.13; or run inside Blender 5.2
    python kit/bake.py out/kit-raw [only-this-file ...]
    npm run kit:pack                # quantize into assets/kit and write the manifest

One .glb per option (`hair-short.glb`). Inside it, one top-level node per fit
(`hair/short@round`), whose children are named after RIG NODES (`head`, `hand_R`...).
A part never knows about other parts: the assembler (src/avatar/assemble.ts) moves each
child's meshes under the rig node of that name.

  socket_<node>   rest position of a rig node, relative to its parent
  anchor_<name>   a point hands can reach, relative to the rig node it sits under

Materials are colour slots (`skin`, `top`, `accent`...), not colours. src/avatar/colors.ts
maps slots to a persona's palette, so one part serves every persona.

A node called `torso~bag` is kept only when a backpack is worn, and `torso~!bag` only when
not (src/avatar/assemble.ts lists the conditions): pieces that must change shape to make room.

Shapes and proportions come from the approved style (style-reference/build_avatar.py).
Blender axes here: Z up, the avatar faces -Y, so its LEFT is +X.
"""
import math
import os
import sys

import bpy  # first: the pip build of Blender registers bmesh and mathutils
import bmesh
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:]
OUT = os.path.abspath(args[0] if args else "out/kit-raw")
ONLY = set(args[1:])

# ---------------------------------------------------------------- tables
FLOOR_GAP = 0.13
BODY = {  # half-extents x, y, z; top taper (1 = none); arm thickness
    "bean": (0.55, 0.45, 0.62, 0.82, 1.0),
    "round": (0.60, 0.54, 0.57, 0.94, 1.0),
    "pear": (0.60, 0.51, 0.59, 0.68, 1.0),
    "tall": (0.49, 0.42, 0.69, 0.86, 0.97),
    "stocky": (0.61, 0.50, 0.56, 0.92, 1.08),
    "broad": (0.59, 0.47, 0.62, 1.04, 1.08),
    "fat": (0.73, 0.66, 0.60, 0.84, 1.12),
}
HEAD = {
    "round": (0.62, 0.60, 0.59),
    "oval": (0.59, 0.575, 0.63),
    "square": (0.62, 0.58, 0.58),
    "egg": (0.61, 0.59, 0.62),
}
EXPRESSIONS = ("smile", "grin", "focused", "curious", "calm", "determined", "surprised")
CANE = 0.64  # height of a cane's handle
UPPER, FORE = 0.36, 0.38  # shoulder to elbow, elbow to hand centre
ROUND = 56  # segments of the big shapes; shells laid over them must match
LUMP = 0.03  # clay; softer materials are flattened at runtime by roughness only
SIDES = ((1, "L"), (-1, "R"))

# ---------------------------------------------------------------- mesh helpers
_lump = bpy.data.textures.new("clay_lumps", "CLOUDS")
_lump.noise_scale = 0.1
_dent = bpy.data.textures.new("clay_dents", "CLOUDS")
_dent.noise_scale = 0.55


def slot(name):
    m = bpy.data.materials.get(name)
    if m is None:
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        m.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.88
    return m


class Part:
    """Collects finished pieces per rig node, then writes them relative to that node."""

    def __init__(self, pid):
        self.id, self.nodes, self.points = pid, {}, []

    def add(self, node, obj, pivot):
        self.nodes.setdefault((node, tuple(pivot)), []).append(obj)

    def socket(self, node, pos):
        self.points.append((None, f"socket_{node}", Vector(pos)))

    def anchor(self, node, name, pos, pivot=(0, 0, 0), scale=1.0):
        self.points.append((node, f"anchor_{name}", Vector(pos) - Vector(pivot), scale))


PART, NODE, PIVOT = None, None, Vector()


def on(node, pivot=(0, 0, 0)):
    """Everything built after this belongs to `node`, whose origin is at `pivot`."""
    global NODE, PIVOT
    NODE, PIVOT = node, Vector(pivot)


def finish(o, color, lumps=1.0, keep=0.5):
    for p in o.data.polygons:
        p.use_smooth = True
    o.data.materials.clear()
    o.data.materials.append(slot(color))
    if lumps > 0:
        d = o.modifiers.new("lumps", "DISPLACE")
        d.texture, d.texture_coords, d.strength, d.mid_level = _lump, "GLOBAL", LUMP * lumps, 0.5
        if lumps >= 0.5:  # broad thumb dents on the big shapes
            d = o.modifiers.new("dents", "DISPLACE")
            d.texture, d.texture_coords, d.strength, d.mid_level = _dent, "GLOBAL", LUMP * lumps * 3, 0.5
    if keep < 1:
        o.modifiers.new("decimate", "DECIMATE").ratio = keep
    PART.add(NODE, o, PIVOT)
    return o


def aim(o, direction):
    o.rotation_mode = "QUATERNION"
    o.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(Vector(direction).normalized())


def blob(loc, scale, color, rot=(0, 0, 0), lumps=1.0, seg=32, normal=None, keep=0.6):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=seg, ring_count=seg // 2, radius=1, location=loc, rotation=rot)
    o = bpy.context.object
    o.data.transform(Matrix.Diagonal((*scale, 1.0)))
    if normal is not None:
        aim(o, normal)
    return finish(o, color, lumps, keep)


def torus(loc, major, minor, color, rot=(0, 0, 0), scale=(1, 1, 1), lumps=0.0, half=False, seg=48, normal=None):
    bpy.ops.mesh.primitive_torus_add(major_radius=major, minor_radius=minor, major_segments=seg, minor_segments=12,
                                     location=loc, rotation=rot)
    o = bpy.context.object
    if half:  # keep the local +Y half
        bm = bmesh.new()
        bm.from_mesh(o.data)
        bmesh.ops.delete(bm, geom=[v for v in bm.verts if v.co.y < -1e-4], context="VERTS")
        bm.to_mesh(o.data)
        bm.free()
    o.data.transform(Matrix.Diagonal((*scale, 1.0)))
    if normal is not None:
        aim(o, normal)
    return finish(o, color, lumps, 1.0)


def box(loc, dims, color, rot=(0, 0, 0), bevel=0.03, lumps=0.0):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc, rotation=rot)
    o = bpy.context.object
    o.data.transform(Matrix.Diagonal((*dims, 1.0)))
    b = o.modifiers.new("bevel", "BEVEL")
    b.width, b.segments = min(bevel, min(dims) * 0.49), 4
    return finish(o, color, lumps, 1.0)


def smooth_path(points, steps):
    """Catmull-Rom through the points."""
    p = [Vector(q) for q in points]
    p = [p[0] * 2 - p[1]] + p + [p[-1] * 2 - p[-2]]
    out = []
    for i in range(1, len(p) - 2):
        for k in range(steps):
            t = k / steps
            a, b, c, d = p[i - 1:i + 3]
            out.append(0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3))
    return out + [p[-2]]


def tube(points, r, color, lumps=0.0, sides=10, steps=5, keep=1.0):
    """One rounded strand through the points, so nothing reads as stacked segments. `r` may be a list."""
    path = smooth_path(points, steps)
    radii = r if isinstance(r, (list, tuple)) else [r] * len(points)
    n = len(path)

    def rad(i):
        x = i / (n - 1) * (len(radii) - 1)
        k = min(int(x), len(radii) - 2)
        return radii[k] + (radii[k + 1] - radii[k]) * (x - k)

    rings = []
    first, last = (path[1] - path[0]).normalized(), (path[-1] - path[-2]).normalized()
    for a in (80, 55, 25):  # rounded start
        a = math.radians(a)
        rings.append((path[0] - first * rad(0) * math.sin(a), rad(0) * math.cos(a), first))
    for i in range(n):
        d = (path[min(i + 1, n - 1)] - path[max(i - 1, 0)]).normalized()
        rings.append((path[i], rad(i), d))
    for a in (25, 55, 80):
        a = math.radians(a)
        rings.append((path[-1] + last * rad(n - 1) * math.sin(a), rad(n - 1) * math.cos(a), last))
    side = first.orthogonal().normalized()
    verts, faces = [], []
    for c, rr, d in rings:
        side = (side - d * side.dot(d)).normalized()
        up = d.cross(side)
        for k in range(sides):
            a = 2 * math.pi * k / sides
            verts.append(c + (side * math.cos(a) + up * math.sin(a)) * rr)
    for i in range(len(rings) - 1):
        for k in range(sides):
            k2 = (k + 1) % sides
            faces.append((i * sides + k, i * sides + k2, (i + 1) * sides + k2, (i + 1) * sides + k))
    faces += [tuple(reversed(range(sides))), tuple((len(rings) - 1) * sides + k for k in range(sides))]
    me = bpy.data.meshes.new("tube")
    me.from_pydata(verts, [], faces)
    o = bpy.data.objects.new("tube", me)
    bpy.context.collection.objects.link(o)
    return finish(o, color, lumps, keep)


def evaluated(o):
    dg = bpy.context.evaluated_depsgraph_get()
    dg.update()
    me = bpy.data.meshes.new_from_object(o.evaluated_get(dg), depsgraph=dg)
    me.transform(o.matrix_world)
    return me


# ---------------------------------------------------------------- the body: torso, arms, legs
class Body:
    def __init__(self, shape):
        self.bx, self.by, self.bz, self.taper, self.arm = BODY[shape]
        self.z = self.bz + FLOOR_GAP
        self.pivot = Vector((0, 0, self.z - self.bz * 0.75))
        self.neck = Vector((0, 0, self.z + self.bz))
        sh = self.z + 0.27 * self.bz / 0.62
        out = 0.02 if shape == "bean" else -0.065  # set into the wider bodies, or it stands out like a knob
        self.shoulder = {s: Vector(((self.r(sh, "x") + out) * s, -0.04, sh)) for s in (1, -1)}
        self.leg_x = 0.2 * self.bx / 0.55

    def r(self, z, axis):  # half-width at height z
        t = max(-1.0, min(1.0, (z - self.z) / self.bz))
        k = 1 + (self.taper - 1) * (t + 1) / 2
        return (self.bx if axis == "x" else self.by) * k * math.sqrt(max(0.0, 1 - t * t))

    def front(self, x, z, out=0.0):  # a point on the front of the body
        rx, ry = self.r(z, "x"), self.r(z, "y")
        return Vector((x, -ry * math.sqrt(max(0.0, 1 - (x / rx) ** 2)) - out, z))


def taper(o, b):  # towards the shoulders
    for v in o.data.vertices:
        k = 1 + (b.taper - 1) * (v.co.z / b.bz + 1) / 2
        v.co.x *= k
        v.co.y *= k


def shell(b, grow, co, no, color, top=None, clip=None):
    """The body again, a touch larger, keeping only the side of a plane that `no` points to."""
    bpy.ops.mesh.primitive_uv_sphere_add(segments=ROUND, ring_count=ROUND // 2, radius=1, location=(0, 0, b.z))
    o = bpy.context.object
    o.data.transform(Matrix.Diagonal((b.bx, b.by, b.bz, 1)))
    taper(o, b)
    for v in o.data.vertices:
        # a shirt hangs loose at the hem and joins the body higher up
        k = grow if top is None else 1 + (grow - 1) * max(0.0, min(1.0, (top - b.z - v.co.z) / (top - co.z)))
        v.co.x *= k
        v.co.y *= k
    bm = bmesh.new()
    bm.from_mesh(o.data)
    bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=co - Vector((0, 0, b.z)),
                           plane_no=no.normalized(), clear_inner=True)
    if clip:
        bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=clip[0] - Vector((0, 0, b.z)),
                               plane_no=clip[1].normalized(), clear_inner=True)
    bmesh.ops.holes_fill(bm, edges=[e for e in bm.edges if e.is_boundary], sides=0)
    bm.to_mesh(o.data)
    bm.free()
    return finish(o, color, 0.7, 1.0)


def ring_around(b, height, r, color, out):
    """A rolled edge that follows the body at height(y)."""
    pts = []
    for i in range(29):
        a = 2 * math.pi * i / 28 + math.pi / 2
        y, zz = 0.0, height(0.0)
        for _ in range(25):
            y = b.r(zz, "y") * math.sin(a)
            zz = height(y)
        pts.append(Vector(((b.r(zz, "x") + out) * math.cos(a), (b.r(zz, "y") + out) * math.sin(a), zz)))
    tube(pts, r, color, lumps=0.4, sides=12, steps=3)


def patch(b, outline, color, out=0.012, thick=0.03):
    """A soft slab of cloth laid on the front of the body; `outline` is its half-width at each height, top to bottom."""
    rows, cols = len(outline), 13
    verts, faces = [], []
    for layer in (out + thick, -0.03):
        for x0, w, zz in outline:
            for c in range(cols):
                x = x0 + w * (2 * c / (cols - 1) - 1)
                edge = layer if layer < 0 else out + thick * (1 - abs(2 * c / (cols - 1) - 1) ** 6)
                verts.append(b.front(x, zz, edge))
    n = rows * cols
    for i in range(rows - 1):
        for c in range(cols - 1):
            q = (i * cols + c, i * cols + c + 1, (i + 1) * cols + c + 1, (i + 1) * cols + c)
            faces += [tuple(reversed(q)), tuple(k + n for k in q)]
    rim = [c for c in range(cols)] + [i * cols + cols - 1 for i in range(1, rows)]
    rim += [(rows - 1) * cols + c for c in range(cols - 2, -1, -1)] + [i * cols for i in range(rows - 2, 0, -1)]
    faces += [(rim[i], rim[(i + 1) % len(rim)], rim[(i + 1) % len(rim)] + n, rim[i] + n) for i in range(len(rim))]
    me = bpy.data.meshes.new("patch")
    me.from_pydata(verts, [], faces)
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new("patch", me)
    bpy.context.collection.objects.link(o)
    return finish(o, color, 0.0, 1.0)


def kangaroo_pocket(b):
    top, low = b.z - b.bz * 0.10, b.z - b.bz * 0.56
    w = b.bx * 0.52
    rows = [(0.0, w * (0.62 + 0.38 * min(1.0, k * 1.7)), top + (low - top) * k) for k in (0, 0.1, 0.25, 0.4, 0.6, 0.8, 1)]
    patch(b, rows, "top85", 0.02)


def chest_pocket(b):
    top = b.z + b.bz * 0.26
    x = 0.2 * b.bx / 0.55
    patch(b, [(x, 0.082, top), (x, 0.082, top - 0.05), (x, 0.082, top - 0.11), (x, 0.066, top - 0.145), (x, 0.03, top - 0.165)],
          "top85", 0.012, 0.022)


def outfit(top, shape):
    b = Body(shape)
    P, r = PART, b.r
    z = b.z

    on("torso", b.pivot)
    taper(blob((0, 0, z), (b.bx, b.by, b.bz), "top", seg=ROUND, lumps=0.7, keep=1.0), b)
    ring_z = z + b.bz * 0.76
    ring = r(ring_z, "x") * 1.02
    hem_z = z - b.bz * 0.71
    if top == "hoodie":
        torus((0, 0.07, ring_z), ring, 0.13, "top", rot=(math.radians(-12), 0, 0), scale=(1, 1, 0.85), lumps=1.0)
        torus((0, 0, hem_z), r(hem_z, "x") - 0.01, 0.07, "top85", scale=(1, b.by / b.bx, 1), lumps=0.6)
        hz = z + b.bz * 0.55
        blob((0, r(hz, "y") + 0.03, hz), (0.33, 0.17, 0.25), "top")
        kangaroo_pocket(b)
        for s in (1, -1):  # drawstrings; the assembler leaves them off under a lanyard
            pts = [b.front(x * s, z + b.bz * k, 0.03) for x, k in ((0.085, 0.62), (0.10, 0.5), (0.095, 0.36), (0.105, 0.26))]
            tube(pts, 0.017, "cord", sides=8)
            blob(pts[-1] - Vector((0, 0, 0.012)), (0.026, 0.026, 0.034), "cord", lumps=0, seg=12)
    elif top == "jacket":  # zipped, with a stand-up collar
        neck_z = lambda y: z + b.bz * 0.82 + 0.26 * y  # noqa: E731
        shell(b, 1.03, Vector((0, 0, neck_z(0))), Vector((0, -0.26, 1)), "skin")
        ring_around(b, neck_z, 0.062, "top85", 0.012)
        torus((0, 0, hem_z), r(hem_z, "x") - 0.01, 0.06, "top85", scale=(1, b.by / b.bx, 1), lumps=0.6)
        yoke = z + b.bz * 0.42
        shell(b, 1.035, Vector((0, 0, yoke)), Vector((0, 0, 1)), "top85", clip=(Vector((0, 0, neck_z(0))), Vector((0, 0.26, -1))))
        ring_around(b, lambda y: yoke, 0.018, "top85", 0.016)
        front_z = neck_z(-b.r(neck_z(-0.3), "y"))
        zs = [front_z + (hem_z - front_z) * k / 6 for k in range(7)]
        tube([b.front(0, q, 0.012) for q in zs], 0.034, "top85", sides=10)
        tube([b.front(0, q, 0.040) for q in zs], 0.013, "zip", sides=8)
        box(b.front(0, front_z - 0.06, 0.055), (0.03, 0.02, 0.07), "zip", bevel=0.009)
        for s in (1, -1):
            x = b.bx / 0.55
            tube([b.front(0.21 * x * s, z - 0.02, 0.012), b.front(0.27 * x * s, z - b.bz * 0.36, 0.012)], 0.022, "top45", sides=8)
    else:  # tee: an open crew neck, a shirt that stops above the hips, trousers below
        neck_z = lambda y: z + b.bz * 0.80 + 0.30 * y  # noqa: E731  lower in front
        shell(b, 1.03, Vector((0, 0, neck_z(0))), Vector((0, -0.30, 1)), "skin")
        ring_around(b, neck_z, 0.036, "top85", 0.01)
        waist = z - b.bz * 0.50
        shell(b, 1.03, Vector((0, 0, waist)), Vector((0, 0, -1)), "pants")
        shell(b, 1.065, Vector((0, 0, waist - 0.02)), Vector((0, 0, 1)), "top", top=z + b.bz * 0.25)
        ring_around(b, lambda y: waist - 0.02, 0.034, "top85", 0.03)
        chest_pocket(b)

    sleeved = top != "tee"
    for s, S in SIDES:
        sh, a = b.shoulder[s], b.arm
        # Two rigid segments that meet inside one round elbow. Baked hanging straight down from their joint.
        el, ha = sh - Vector((0, 0, UPPER)), sh - Vector((0, 0, UPPER + FORE))
        up_r, el_r, wr_r = 0.135 * a, 0.122 * a, 0.112 * a
        on("torso", b.pivot)  # flesh between neck and arm, so the arm grows out of the body
        blob(sh + Vector((-0.09 * s, 0.01, -0.015)), (0.17 * a, 0.15 * a, 0.15 * a), "top", lumps=0.4, seg=28, keep=1.0)
        on(f"upperarm_{S}", sh)
        P.socket(f"upperarm_{S}", sh - b.pivot)
        if sleeved:
            tube([sh, sh.lerp(el, 0.5), el], [up_r, up_r * 0.98, el_r], "top", lumps=0.5, sides=20, steps=5)
        else:
            tube([sh, sh.lerp(el, 0.4), sh.lerp(el, 0.62)], [up_r, up_r * 1.0, up_r * 0.98], "top", lumps=0.5,
                 sides=20, steps=5)
            torus(sh.lerp(el, 0.80), up_r * 0.86, 0.034, "top85", lumps=0.3, seg=28)
            tube([sh.lerp(el, 0.5), el], [0.105 * a, 0.1 * a], "skin", lumps=0.4, sides=18, steps=5)
        on(f"forearm_{S}", el)
        if sleeved:
            tube([el, el.lerp(ha, 0.4), el.lerp(ha, 0.72)], [el_r, el_r * 0.97, wr_r], "top", lumps=0.5, sides=20,
                 steps=5)
            torus(el.lerp(ha, 0.76), 0.098 * a, 0.04, "top85", lumps=0.3, seg=28)
        else:
            tube([el, el.lerp(ha, 0.5), el.lerp(ha, 0.9)], [0.1 * a, 0.097 * a, 0.088 * a], "skin", lumps=0.4, sides=18,
                 steps=5)
        wrist = 0.56 if sleeved else 0.62
        P.anchor(f"forearm_{S}", f"wrist_{S}", el.lerp(ha, wrist), el, (wr_r if sleeved else 0.093 * a) * 1.02)
        on(f"hand_{S}", ha)
        blob(ha, (0.12 * a, 0.12 * a, 0.11 * a), "skin")

        on(f"leg_{S}", (b.leg_x * s, 0, 0.32))
        P.socket(f"leg_{S}", (b.leg_x * s, 0, 0.32))
        tube([(b.leg_x * s, 0, 0.34), (b.leg_x * s, 0, 0.14)], 0.15 * a, "top45" if top == "hoodie" else "pants", lumps=0.8, sides=18, keep=0.7)
        heel = Vector((b.leg_x * s, 0.12, 0.03))
        on(f"foot_{S}", heel)
        P.socket(f"foot_{S}", heel - Vector((b.leg_x * s, 0, 0.32)))
        blob((b.leg_x * s, -0.07, 0.10), (0.17 * a, 0.25, 0.11), "secondary")
        if top != "hoodie":  # trainers: a pale sole and toe cap
            blob((b.leg_x * s, -0.075, 0.045), (0.182 * a, 0.265, 0.05), "sole", lumps=0.3)
            tube([(b.leg_x * s + dx * a, y, zz) for dx, y, zz in ((-0.07, -0.13, 0.196), (0, -0.14, 0.212), (0.07, -0.13, 0.196))],
                 0.014, "sole", sides=8)

        # Where hands go. Hand centres, clear of this body, in torso space.
        side_z = z - b.bz * 0.42
        T = lambda name, p: P.anchor("torso", f"{name}_{S}", p, b.pivot)  # noqa: E731
        hang_z = sh.z - 0.69
        T("hang", (max(r(hang_z, "x") + 0.16, sh.x * s + 0.12) * s, -0.12, hang_z))
        T("hips", ((r(z - 0.1, "x") + 0.05) * s, -0.16, z - 0.14))
        T("front", b.front(0.27 * s, z + b.bz * 0.1, 0.17))
        T("carry", (max(r(side_z, "x") + 0.23, sh.x * s + 0.17) * s, -0.24, max(sh.z - 0.42, 0.63)))
        T("view", b.front(0.24 * s, z + b.bz * 0.5, 0.27))  # hold up a wrist or a prop to look at it
        T("text", b.front(0.115 * s, z + b.bz * 0.16, 0.20))  # both hands round a phone
        T("book", b.front(0.2 * s, z + b.bz * 0.10, 0.19))  # both edges of a notebook
        T("board", b.front(0.31 * s, z - b.bz * 0.02, 0.25))  # both edges of a chart board
        T("collar", b.front(0.1 * s, z + b.bz * 0.62, 0.13))
        T("chest", b.front(0.13 * s, z + b.bz * 0.33, 0.13))
        T("up", (sh.x + 0.34 * s, -0.16, sh.z + 0.42))
    # A cane stands beside the left foot; its handle is where that hand rests.
    cane = Vector((max(b.r(CANE, "x") + 0.17, b.shoulder[1].x + 0.13), -0.2, CANE))
    P.anchor("torso", "cane_L", cane, b.pivot)
    P.socket("cane", cane)
    P.socket("torso", b.pivot)
    P.socket("head", b.neck - b.pivot)
    lap_z = z - b.bz * 0.19
    P.socket("prop_lap", Vector((0, -r(lap_z, "y") + 0.02, lap_z)) - b.pivot)


# ---------------------------------------------------------------- the head and everything on it
NECK = Vector((0, 0, 1.37))  # where the head node sits while baking (the bean body's neck)
_heads = {}


class Head:
    def __init__(self, shape):
        self.shape = shape
        self.hx, self.hy, self.hz = HEAD[shape]
        self.c = NECK + Vector((0, 0, self.hz * 0.62))
        self.tree = None

    def normal(self, x, dz):
        q = max(0.0, 1 - (x / self.hx) ** 2 - (dz / self.hz) ** 2)
        return Vector((x / self.hx ** 2, -math.sqrt(q) / self.hy, dz / self.hz ** 2)).normalized()

    def swing(self):  # where hanging hair pivots
        return self.c + Vector((0, 0, 0.15))

    def drop(self, p, n, out):  # onto the real, lumpy surface, so nothing floats or sinks
        hit = self.tree.ray_cast(p + n * 0.4, -n)[0]
        return (hit if hit is not None else p) + n * out

    def face(self, x, dz, out=0.0):  # a point on the front of the head
        q = max(0.0, 1 - (x / self.hx) ** 2 - (dz / self.hz) ** 2)
        return self.drop(self.c + Vector((x, -self.hy * math.sqrt(q), dz)), self.normal(x, dz), out)

    def around(self, deg, s, dz, out):  # a point round the head, deg from straight ahead
        c = math.sqrt(max(0.0, 1 - (dz / self.hz) ** 2))
        a = math.radians(deg)
        p = Vector((self.hx * c * math.sin(a) * s, -self.hy * c * math.cos(a), dz))
        n = Vector((p.x / self.hx ** 2, p.y / self.hy ** 2, dz / self.hz ** 2)).normalized()
        return self.drop(self.c + p, n, out)


def square_off(o, h, amount=0.12):
    """Push a sphere towards a soft box, for the square head and what sits on it."""
    if h.shape != "square":
        return
    for v in o.data.vertices:
        n = v.co.normalized()
        v.co *= 1 + amount * (1 - max(abs(n.x), abs(n.z), abs(n.y))) * 1.6


def egg(o, h):
    if h.shape != "egg":
        return
    for v in o.data.vertices:  # narrower at the top
        t = max(-1.0, min(1.0, v.co.z / h.hz))
        k = 1 - 0.09 * t
        v.co.x *= k
        v.co.y *= k


def skull(h):
    o = blob(h.c, (h.hx, h.hy, h.hz), "skin", seg=64, lumps=0.2, keep=1.0)
    square_off(o, h)
    egg(o, h)
    return o


def get_head(shape):
    if shape not in _heads:
        global PART
        keep, PART = PART, Part("tmp")
        on("head", NECK)
        h = Head(shape)
        me = evaluated(skull(h))
        bm = bmesh.new()
        bm.from_mesh(me)
        h.tree = BVHTree.FromBMesh(bm)
        PART = keep
        _heads[shape] = h
    return _heads[shape]


def head(_, shape):
    h, P = get_head(shape), PART
    on("head", NECK)
    skull(h)
    for s, _S in SIDES:
        blob(h.face(0.37 * s, -0.17, 0.004), (0.085, 0.055, 0.014), "cheek", lumps=0, normal=h.normal(0.37 * s, -0.17), seg=20)
    blob(h.face(0, -0.09, 0.01), (0.055, 0.05, 0.045), "nose", lumps=0, seg=20)
    for s, _S in SIDES:  # left off under headphones
        p = h.around(88, s, -0.05, -0.005)
        on(f"ear_{_S}", p)
        P.socket(f"ear_{_S}", p - NECK)
        blob(p, (0.055, 0.085, 0.115), "ear", rot=(0, 0, math.radians(24 * s)), lumps=0.3, seg=24)
        blob(p + Vector((0.034 * s, -0.052, 0.005)), (0.026, 0.038, 0.06), "ear_in", rot=(0, 0, math.radians(24 * s)), lumps=0, seg=16)
    on("head", NECK)
    for n in ("eyes", "brows"):
        P.socket(n, h.c - NECK)
    P.socket("hair_dangle", h.swing() - NECK)
    A = lambda name, p: P.anchor("head", name, p, NECK)  # noqa: E731
    A("bridge_L", h.face(0.12, -0.13, 0.22))
    A("bridge_R", h.face(-0.12, -0.13, 0.22))
    A("chin_L", h.face(0.1, -h.hz * 0.72, 0.13))
    A("chin_R", h.face(-0.1, -h.hz * 0.72, 0.13))
    A("mouth_L", h.face(0.06, -0.27, 0.15))
    A("mouth_R", h.face(-0.06, -0.27, 0.15))
    for s, S in SIDES:
        A(f"crown_{S}", h.around(62, s, h.hz * 0.42, 0.18))
        A(f"ear_{S}", h.around(84, s, -0.02, 0.16))


EYE_X = 0.23


def eyes(style, shape):
    h, P = get_head(shape), PART
    big = 1.34 if style == "round" else 1.0
    ex, ey, ez = 0.062 * big, 0.035, 0.075 * (1.26 if style == "round" else 1.0)
    for s, S in SIDES:
        p = h.face(EYE_X * s, 0, 0.02)
        on(f"eye_{S}", p)
        P.socket(f"eye_{S}", p - h.c)
        blob(p, (ex, ey, ez), "eye", lumps=0, seg=24)
        blob(p + Vector((0.022, -0.03, 0.03)), (0.02 * big, 0.012, 0.02 * big), "glint", lumps=0, seg=14)
        if style == "round":
            blob(p + Vector((-0.02, -0.032, -0.03)), (0.01, 0.007, 0.01), "glint", lumps=0, seg=10)
        blob(h.face(EYE_X * s, 0, 0.004), (ex * 1.15, 0.022, ez * 1.14), "eye_ring", lumps=0, seg=24)
    if style != "glasses":
        return
    on("head", NECK)
    for s, _S in SIDES:
        torus(h.face(EYE_X * s, 0, 0.075), 0.155, 0.022, "glasses", rot=(math.radians(90), 0, math.radians(14 * s)))
        start = math.degrees(math.asin((EYE_X + 0.15) / h.hx))
        tube([h.face((EYE_X + 0.15) * s, 0, 0.07)] + [h.around(start + (82 - start) * k / 3, s, 0, 0.045) for k in (1, 2, 3)],
             0.016, "glasses", sides=8)
    tube([h.face(-0.075, 0.02, 0.085), h.face(0, 0.02, 0.09), h.face(0.075, 0.02, 0.085)], 0.018, "glasses", sides=8)


BROWS = {  # height of the inner and outer end, for the left then the right brow
    "curious": ((0.265, 0.295), (0.24, 0.225)),
    "smile": ((0.265, 0.25), (0.265, 0.25)),
    "grin": ((0.29, 0.265), (0.29, 0.265)),
    "calm": ((0.24, 0.225), (0.24, 0.225)),
    "focused": ((0.236, 0.238), (0.25, 0.252)),
    "determined": ((0.232, 0.256), (0.232, 0.256)),
    "surprised": ((0.33, 0.31), (0.33, 0.31)),
}


def expression(expr, shape):
    h, P = get_head(shape), PART
    for (s, S), (inner, outer) in zip(SIDES, BROWS[expr]):
        a, b = (h.face(0.13 * s, inner, 0.012), h.face(0.31 * s, outer, 0.012))
        mid = h.face(0.22 * s, (inner + outer) / 2 + (0.0 if expr in ("focused", "determined") else 0.012), 0.014)
        c = (a + b) / 2
        on(f"brow_{S}", c)
        P.socket(f"brow_{S}", c - h.c)
        tube([a, mid, b], 0.026, "brow", sides=10)

    x0 = 0.04 if expr == "curious" else 0.0
    m = h.face(x0, -0.26, 0.004)
    on("mouth", m)
    P.socket("mouth", m - NECK)

    def line(w, bow, r, dz=-0.26):  # bow > 0 smiles
        tube([h.face(w * k, dz + bow * (k * k - 0.5), 0.004) for k in (-1, -0.55, 0, 0.55, 1)], r, "mouth", sides=8, steps=4)

    if expr == "curious":
        blob(m, (0.05, 0.018, 0.04), "mouth", lumps=0, seg=20)
    elif expr == "surprised":
        blob(m, (0.055, 0.02, 0.07), "mouth", lumps=0, seg=20)
    elif expr == "smile":
        line(0.13, 0.062, 0.019)
    elif expr == "calm":
        line(0.075, 0.025, 0.015)
    elif expr == "focused":
        line(0.07, 0.018, 0.017)
    elif expr == "determined":
        line(0.10, 0.026, 0.019)
    else:  # grin: an open half-moon with a row of teeth
        for color, zs, dy, cut in (("mouth", 1.0, 0.0, 0.0), ("white", 0.32, -0.006, 0.0)):
            bpy.ops.mesh.primitive_uv_sphere_add(segments=28, ring_count=14, radius=1, location=m + Vector((0, dy, 0.03)))
            o = bpy.context.object
            o.data.transform(Matrix.Diagonal((0.125 if color == "mouth" else 0.1, 0.024, 0.11 * zs, 1)))
            bm = bmesh.new()
            bm.from_mesh(o.data)
            bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, 0, cut),
                                   plane_no=(0, 0, 1), clear_outer=True)
            bmesh.ops.holes_fill(bm, edges=[e for e in bm.edges if e.is_boundary], sides=0)
            bm.to_mesh(o.data)
            bm.free()
            n = h.normal(0, -0.24)
            o.rotation_euler = (math.atan2(n.z, -n.y), 0, 0)
            finish(o, color, 0, 1.0)


def layer(h, node, color, planes, thick, roll=0.05, lumps=0.25):
    """Something worn on the scalp: the head's own surface, raised by `thick` (a number, or a function of the
    direction from the head's centre) on the side of each plane its normal points to. The rim rolls down into the skin."""
    on(node, NECK)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=72, ring_count=36, radius=1, location=h.c)
    o = bpy.context.object
    o.data.transform(Matrix.Diagonal((h.hx, h.hy, h.hz, 1)))
    bm = bmesh.new()
    bm.from_mesh(o.data)
    planes = [(Vector(co), Vector(no).normalized()) for co, no in planes]
    for co, no in planes:
        for k in (0.0, 0.05, 0.2, 0.5, 1.0):  # edge loops close together where it rolls
            bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=co + no * roll * k, plane_no=no, clear_inner=k == 0)
    for v in bm.verts:
        d = v.co.normalized()
        hit = h.tree.ray_cast(h.c + d * 2, -d)[0] - h.c
        n = Vector((d.x / h.hx, d.y / h.hy, d.z / h.hz)).normalized()
        rise = 1.0
        for co, no in planes:
            t = min(1.0, max(0.0, (v.co - co).dot(no) / roll))
            rise *= math.sqrt(1 - (1 - t) ** 2)
        up = thick(d) if callable(thick) else thick
        v.co = hit + n * ((up + 0.015) * rise - 0.015)
    bm.to_mesh(o.data)
    bm.free()
    return finish(o, color, lumps, 1.0)


def cap_mass(h, node, grow, cut_z, slope, color="hair", lumps=0.4):
    """A close layer of hair or cloth over the crown, cut by a plane that drops towards the nape."""
    thick = 0.01 + 0.6 * (grow - 1)
    return layer(h, node, color, [((0, 0, cut_z), (0, slope, 1))], thick, roll=max(0.03, thick * 0.9), lumps=min(lumps, 0.45))


CAP_LINE = 0.16  # curls above this would poke through a cap


def hairline(h, cut_z, slope, count):
    """Points where the cut plane meets the head, all the way round."""
    for i in range(count):
        a = 2 * math.pi * i / count
        dz = 0.0
        for _ in range(30):
            c = math.sqrt(max(0.0, 1 - (dz / h.hz) ** 2))
            dz = (dz + cut_z - slope * (-h.hy * c * math.cos(a) - 0.02)) / 2  # half steps, or a steep forehead never settles
        yield i, math.degrees(a), dz


def beside_ear(deg):
    """Hair lies flatter beside the ears, so headphones sit over it."""
    off = min(abs(deg - 90), abs(deg - 270))
    return 0.25 + 0.75 * min(1.0, off / 30)


def strands(P, h):  # a lock beside the face, for a hand to play with
    for s, S in SIDES:
        P.anchor("head", f"strand_{S}", h.around(72, s, -h.hz * 0.55, 0.20), NECK)


# Pieces on `hair_top` are left out when headwear covers the crown.
def hair(style, shape):
    h, P = get_head(shape), PART
    if style == "short":
        cap_mass(h, "hair_top", 1.075, 0.14, 0.62)
        on("head", NECK)
        for i, a, dz in hairline(h, 0.14, 0.62, 18):
            on("hair_top" if dz > CAP_LINE else "head", NECK)
            r = 0.105 + 0.02 * math.sin(i * 2.4)
            blob(h.around(a, 1, dz, 0.015) + Vector((0, 0, 0.02)), (r, r, r * 0.78), "hair", seg=20)
        on("hair_top", NECK)
        for x, y, z, r in [(-0.2, -0.3, 0.52, 0.17), (0.08, -0.36, 0.53, 0.19), (0.3, -0.24, 0.47, 0.15)]:
            blob(h.c + Vector((x, y, z * h.hz / 0.59)), (r, r * 0.9, r * 0.6), "hair")
    elif style == "mohawk":
        cap_mass(h, "head", 1.022, 0.10, 0.55, color="hair_fade", lumps=0)  # close-cropped sides
        on("hair_top", NECK)
        for row, side in ((0, 0.0), (1, 1.0), (1, -1.0)):  # thick swept-back locks from forehead to nape
            for i in range(9 - row):
                t = (i + row * 0.5) / 8
                e = math.radians(50 + 142 * t)
                up = Vector((0, -math.cos(e), math.sin(e)))
                back = Vector((0, math.sin(e), math.cos(e)))
                p = h.c + Vector((side * 0.085, up.y * h.hy, up.z * h.hz))
                tall = (0.15 + 0.17 * math.sin(math.pi * min(1, 0.22 + t * 0.85))) * (1 - 0.22 * row)
                lean = Vector((side * 0.03, 0, 0))
                tube([p - up * 0.05, p + up * tall * 0.45 + back * 0.02 + lean, p + up * tall * 0.85 + back * 0.09 + lean * 1.6,
                      p + up * tall + back * 0.17 + lean * 1.4], [0.115, 0.125, 0.095, 0.045], "hair", lumps=0.6, sides=14, keep=0.6)
    elif style == "bob":
        # Thick locks from a side part to the jaw, over a solid mass.
        cap_mass(h, "hair_top", 1.12, 0.07, 0.66, lumps=0.8)
        cap_mass(h, "head", 1.07, -0.22, 1.5, lumps=0.6)
        on("head", NECK)
        low = -h.hz * 0.60
        for i in range(17):
            deg = 62 + (360 - 124) * i / 16
            c = lambda dz, out: h.around(deg, 1, dz, out)  # noqa: E731
            thin = 0.35 + 0.65 * (beside_ear(deg) - 0.25) / 0.75
            mid = c(-0.02, 0.075 * thin)
            end = Vector((mid.x, mid.y, 0)) * 0.95 + Vector((0, 0, h.c.z + low - 0.02 * (i % 2)))
            tube([c(h.hz * 0.62, 0.0), c(h.hz * 0.34, 0.05 * thin), mid, mid.lerp(end, 0.62) + Vector((mid.x, mid.y, 0)) * 0.05, end],
                 [0.05, 0.095, 0.09 + 0.025 * thin, 0.112, 0.075], "hair", lumps=0.35, sides=14, keep=0.75)
        on("hair_top", NECK)
        k = h.hz / 0.59
        part = h.c + Vector((0.17, -h.hy * 0.62, h.hz * 0.93))
        for x, dz, r in ((0.53, 0.10, 0.10), (0.40, 0.29, 0.115), (0.27, 0.38, 0.11),  # short side of the part
                         (-0.54, 0.12, 0.11), (-0.44, 0.27, 0.12), (-0.31, 0.36, 0.125), (-0.15, 0.40, 0.125), (0.02, 0.42, 0.115)):
            end = h.face(x, dz * k, 0.05)
            mid = part.lerp(end, 0.55)
            mid = h.drop(mid, (mid - h.c).normalized(), 0.055)
            tube([part, mid, end], [r * 0.8, r, r * 0.72], "hair", lumps=0.5, sides=16, steps=7, keep=0.6)
    elif style == "puffs":
        cap_mass(h, "head", 1.055, 0.08, 0.60, lumps=0.7)
        for s, S in SIDES:
            c = h.c + Vector((h.hx * 0.80 * s, 0.05, h.hz * 0.66))
            n = Vector((0.82 * s, 0.05, 0.57)).normalized()
            on("head", NECK)
            torus(c - n * 0.10, 0.13, 0.05, "accent", normal=n, seg=24)
            m = c + n * 0.15
            blob(m, (0.235, 0.235, 0.225), "hair", seg=32)
            for i in range(22):  # tight curls all over the puff
                y = 1 - 2 * (i + 0.5) / 22
                q = math.sqrt(1 - y * y)
                d = Vector((math.cos(i * 2.4) * q, math.sin(i * 2.4) * q, y))
                blob(m + d * 0.20, (0.088, 0.088, 0.084), "hair", seg=16)
            P.anchor("head", f"puff_{S}", c + Vector((0.13 * s, -0.24, -0.13)), NECK)
        on("head", NECK)
        for i, a, dz in hairline(h, 0.08, 0.60, 22):
            on("hair_top" if dz > CAP_LINE else "head", NECK)
            r = 0.082 + 0.014 * math.sin(i * 2.4)
            blob(h.around(a, 1, dz, 0.008) + Vector((0, 0, 0.02)), (r, r, r * 0.8), "hair", seg=16)
    elif style == "long":
        cap_mass(h, "hair_top", 1.09, 0.07, 0.66, lumps=0.7)
        cap_mass(h, "head", 1.06, -0.22, 1.5, lumps=0.6)
        for i in range(21):
            deg = 60 + 240 * i / 20
            c = lambda dz, out: h.around(deg, 1, dz, out)  # noqa: E731
            thin = beside_ear(deg)
            mid = c(-0.04, 0.065 * thin)
            flat = Vector((mid.x, mid.y, 0))
            top = [c(h.hz * 0.62, 0.0), c(h.hz * 0.34, 0.045 * thin), mid]
            # It rests on the shoulders at the sides and falls down the back, unless a bag is there.
            rest = NECK.z - 0.10 + 0.02 * (i % 2)
            back = min(1.0, max(0.0, (85 - abs(deg - 180)) / 50))
            for node, low in (("~!bag", rest - 0.27 * back - 0.03 * (i % 3) * back), ("~bag", rest)) if back else (("", rest),):
                on("hair_dangle" + node, h.swing())
                jaw = flat * 1.0 + Vector((0, 0, max(h.c.z - h.hz * 0.60, low + 0.14)))
                end = flat * (0.94 - 0.04 * back) + Vector((0, 0, low))
                tube(top + [jaw, jaw.lerp(end, 0.55) + flat * 0.02, end],
                     [0.05, 0.09 * thin, 0.105 * max(thin, 0.6), 0.105, 0.095, 0.05], "hair", lumps=0.35, sides=12, steps=4, keep=0.75)
        on("hair_top", NECK)
        k = h.hz / 0.59
        part = h.c + Vector((0, -h.hy * 0.60, h.hz * 0.92))
        for s in (1, -1):  # curtains from a centre part
            for x, dz, r in ((0.555, -0.02, 0.095), (0.50, 0.17, 0.12), (0.36, 0.31, 0.12), (0.19, 0.40, 0.10)):
                end = h.face(x * s, dz * k, 0.045) if x < h.hx * 0.93 else h.around(76, s, dz * k, 0.05)
                start = part + Vector((0.035 * s, 0, 0))
                mid = start.lerp(end, 0.55)
                mid = h.drop(mid, (mid - h.c).normalized(), 0.045)
                tube([start, mid, end], [r * 0.7, r, r * 0.7], "hair", lumps=0.5, sides=14, steps=6, keep=0.6)
        strands(P, h)
    elif style == "locs":
        cap_mass(h, "hair_top", 1.045, 0.07, 0.66, lumps=0.7)
        cap_mass(h, "head", 1.045, -0.22, 1.5, lumps=0.6)
        crown = h.c + Vector((0, 0.06, h.hz * 1.02))

        def loc(points, r, steps=3):  # a rope, a little uneven like rolled clay
            path = smooth_path(points, steps)
            tube(path, [r * (0.90 if k % 2 else 1.10) for k in range(len(path) - 1)] + [r * 0.8], "hair", lumps=0.25, sides=8, steps=2)

        for i in range(21):
            deg = 63 + 234 * i / 20
            c = lambda dz, out: h.around(deg, 1, dz, out)  # noqa: E731
            thin = beside_ear(deg)
            mid = c(-0.06, 0.05 * thin)
            flat = Vector((mid.x, mid.y, 0))
            low = NECK.z - 0.08 + 0.04 * math.sin(min(i, 20 - i) * 2.1)
            path = smooth_path([crown.lerp(c(h.hz * 0.86, 0.02), 0.6), c(h.hz * 0.78, 0.035), c(h.hz * 0.52, 0.045), c(h.hz * 0.22, 0.045 * thin), mid,
                                flat * 1.01 + Vector((0, 0, h.c.z - h.hz * 0.42)), flat * 0.98 + Vector((0, 0, low))], 3)
            radii = [0.074 * (0.93 if q % 2 else 1.07) for q in range(len(path) - 1)] + [0.058]
            cut = max(q for q, at in enumerate(path) if at.z - h.c.z > CAP_LINE + 0.10)  # both halves follow the same rope here, so no seam shows
            on("hair_top", NECK)
            tube(path[:cut + 2], radii[:cut + 2], "hair", lumps=0, sides=9, steps=2)
            on("hair_dangle", h.swing())
            tube(path[cut:], radii[cut:], "hair", lumps=0, sides=9, steps=2)
        on("hair_top", NECK)
        k = h.hz / 0.59
        for s in (1, -1):  # swept to the temples, off the face
            for x, dz, up in ((0.52, 0.10, 0.42), (0.46, 0.22, 0.30), (0.36, 0.31, 0.18), (0.20, 0.39, 0.06)):
                end = h.face(x * s, dz * k, 0.035)
                start = crown + Vector((up * 0.5 * s, -0.10, -0.02))
                a, d = start.lerp(end, 0.38), start.lerp(end, 0.72)
                a, d = (h.drop(q, (q - h.c).normalized(), 0.035) for q in (a, d))
                loc([start, a, d, end], 0.068)
        strands(P, h)
    elif style == "cornrows":
        cap_mass(h, "head", 1.012, 0.04, 0.72, color="hair_fade", lumps=0)
        for j in range(9):
            u = math.sin(math.radians(-64 + 128 * j / 8))
            w = math.sqrt(1 - u * u)
            pts = []
            for i in range(160):
                e = math.radians(20 + 190 * i / 159)
                n = Vector((u, -w * math.cos(e), w * math.sin(e)))
                dz, y = n.z * h.hz, n.y * h.hy
                if dz > 0.045 - 0.72 * y:
                    p = h.drop(h.c + Vector((n.x * h.hx, y, dz)), Vector((n.x / h.hx, n.y / h.hy, n.z / h.hz)).normalized(), 0.022)
                    if not pts or (p - pts[-1]).length > 0.042:  # evenly spaced beads, however short the row
                        pts.append(p)
            q = pts[-1]
            pts += [q + Vector((0, 0.022, -0.045)), q + Vector((0, 0.03, -0.09)), q + Vector((0, 0.025, -0.13))]  # the free end
            radii = [0.030] + [0.050 if k % 2 else 0.038 for k in range(1, len(pts) - 1)] + [0.026]
            split = next((k for k, p in enumerate(pts) if k > 3 and p.y > h.c.y and p.z - h.c.z < CAP_LINE + 0.03), len(pts) - 4)
            on("hair_top", NECK)
            tube(pts[:split + 2], radii[:split + 2], "hair", lumps=0, sides=9, steps=2)
            on("head", NECK)
            tube(pts[split:], radii[split:], "hair", lumps=0, sides=9, steps=2)
    elif style == "high-top-fade":
        cap_mass(h, "head", 1.02, 0.06, 0.66, color="hair_fade", lumps=0)
        on("hair_top", NECK)
        bpy.ops.mesh.primitive_uv_sphere_add(segments=48, ring_count=28, radius=1, location=h.c + Vector((0, 0.02, h.hz * 0.86)))
        o = bpy.context.object
        for v in o.data.vertices:  # a soft, flat-topped block, a little wider at the top
            p = v.co
            f = (abs(p.x) ** 4 + abs(p.y) ** 4 + abs(p.z) ** 5) ** 0.22
            q = p / max(f, 1e-6)
            wide = 1 + 0.06 * q.z
            v.co = Vector((q.x * h.hx * 0.80 * wide, q.y * h.hy * 0.80 * wide, q.z * 0.34))
        finish(o, "hair", 1.0, 0.5)
        for i in range(46):  # tight curls over the top and round its edge
            t = (i + 0.5) / 46
            a, rr = i * 2.39996, math.sqrt(t)
            sq = (abs(math.cos(a)) ** 4 + abs(math.sin(a)) ** 4) ** -0.25
            c = h.c + Vector((math.cos(a) * rr * sq * h.hx * 0.80, 0.02 + math.sin(a) * rr * sq * h.hy * 0.80, h.hz * 0.86 + 0.32 - 0.05 * t ** 4))
            blob(c, (0.085, 0.085, 0.07), "hair", seg=12)
        for i in range(66):  # and down its sides
            row, a = i % 3, i * math.pi / 33
            sq = (abs(math.cos(a)) ** 4 + abs(math.sin(a)) ** 4) ** -0.25
            wide = 0.80 * (1 + 0.02 * (2 - row)) * sq
            c = h.c + Vector((math.cos(a) * wide * h.hx, 0.02 + math.sin(a) * wide * h.hy, h.hz * 0.86 + 0.20 - 0.13 * row))
            blob(c, (0.075, 0.075, 0.075), "hair", seg=10)
    # bald: an empty part, so "bald" is a built option and not a missing one


# ---------------------------------------------------------------- accessories
def headphones(_, shape):
    h, P = get_head(shape), PART
    on("head", NECK)
    r = h.hz * 1.085 + 0.05
    torus(h.c + Vector((0, 0.02, 0.01)), r, 0.04, "secondary", rot=(math.radians(90), 0, 0),
          scale=((h.hx * 1.075 + 0.045) / r, 1, 1.5), half=True, seg=64)
    for s, S in SIDES:
        x = abs(h.around(90, s, -0.02, 0).x)
        c = h.c + Vector((0, 0.03, -0.02))
        for node, out in (("head~!overhair", 0.0), ("head~overhair", 0.05)):
            on(node, NECK)
            blob(c + Vector(((x + out) * s, 0, 0)), (0.07, 0.17, 0.2), "dark", lumps=0.3)
            blob(c + Vector(((x + 0.07 + out) * s, 0, 0)), (0.075, 0.15, 0.18), "secondary", lumps=0.3)
        P.anchor("head", f"cup_{S}", c + Vector(((x + 0.21) * s, -0.04, 0)), NECK)


def cap(_, shape):
    h, P = get_head(shape), PART
    cut, slope = 0.285, 0.20
    crown = layer(h, "head", "secondary", [((0, 0, cut), (0, slope, 1))],
                  lambda d: 0.062 + 0.09 * max(0.0, min(1.0, (d.z - 0.45) / 0.5)), roll=0.05, lumps=0.2)
    bm = bmesh.new()
    bm.from_mesh(evaluated(crown))
    cloth = BVHTree.FromBMesh(bm)
    bm.free()

    def over(d, out=0.0):  # a point on the cloth, in direction d from the head's centre
        d = Vector(d).normalized()
        return cloth.ray_cast(h.c + d * 2, -d)[0] + d * out

    def rim(a, up=0.0):  # just above the edge of the crown, `a` degrees from straight ahead
        dz = 0.4
        for _i in range(30):
            c = math.sqrt(max(0.0, 1 - (dz / h.hz) ** 2))
            dz = cut + up + slope * h.hy * c * math.cos(math.radians(a))
        return Vector((h.hx * c * math.sin(math.radians(a)), -h.hy * c * math.cos(math.radians(a)), dz))

    band = [over(rim(180 + 360 * i / 40, 0.035), -0.012) for i in range(40)]
    tube(band + band[:3], 0.030, "secondary85", lumps=0, sides=12, steps=2)
    top = over((0, -0.02, 1))
    blob(top, (0.055, 0.055, 0.03), "secondary85", lumps=0, seg=20, keep=1.0)
    for deg in (0, 60, 120):  # the seams between the panels
        a = math.radians(deg)
        pts = []
        for i in range(21):
            e = math.radians(20 + 140 * i / 20)
            d = Vector((math.cos(e) * math.sin(a), -math.cos(e) * math.cos(a), math.sin(e)))
            if d.z * h.hz > cut + 0.08 - slope * d.y * h.hy:
                pts.append(over(d, 0.001))
        tube(pts, 0.010, "secondary85", sides=6, steps=2)
    # the bill: a curved plate that grows out of the band and dips at its sides
    span, reach, rows, cols = 64, 0.42, 11, 33
    verts, faces = [], []
    for k in (0.026, -0.026):
        for i in range(rows):
            t = i / (rows - 1)
            for c in range(cols):
                u = 2 * c / (cols - 1) - 1
                root = rim(span * u, 0.03)
                far = reach * max(0.0, 1 - abs(u) ** 2.4) ** 0.62
                y = root.y * 0.98 - far * t
                thin = math.sqrt(max(0.02, 1 - max(t, abs(u)) ** 8))
                verts.append(h.c + Vector((root.x * (1 + 0.02 * t), y, root.z + 0.015 - 0.08 * t * t * (0.4 + 0.6 * (1 - u * u)) - 0.05 * u * u * t + k * thin)))
    n = rows * cols
    for i in range(rows - 1):
        for c in range(cols - 1):
            q = (i * cols + c, i * cols + c + 1, (i + 1) * cols + c + 1, (i + 1) * cols + c)
            faces += [tuple(reversed(q)), tuple(v + n for v in q)]
    loop = list(range(cols)) + [i * cols + cols - 1 for i in range(1, rows)]
    loop += [(rows - 1) * cols + c for c in range(cols - 2, -1, -1)] + [i * cols for i in range(rows - 2, 0, -1)]
    faces += [(loop[i], loop[(i + 1) % len(loop)], loop[(i + 1) % len(loop)] + n, loop[i] + n) for i in range(len(loop))]
    me = bpy.data.meshes.new("bill")
    me.from_pydata(verts, [], faces)
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-4)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new("bill", me)
    bpy.context.collection.objects.link(o)
    finish(o, "secondary85", 0.0, 1.0)
    e = math.radians(56)
    d = Vector((0, -math.cos(e), math.sin(e)))
    a, b = over(d + Vector((0, 0, 0.09))), over(d - Vector((0, 0, 0.09)))  # lie the badge flat on the slope there
    n = Vector((0, -(a - b).z, (a - b).y)).normalized()
    blob(over(d, 0.012), (0.098, 0.098, 0.028), "white", lumps=0, normal=n, seg=28, keep=1.0)
    front = rim(0)
    P.anchor("head", "brim_R", h.c + Vector((-0.44, front.y - 0.10, front.z - 0.10)), NECK)
    P.anchor("head", "brim_L", h.c + Vector((0.44, front.y - 0.10, front.z - 0.10)), NECK)


def headwrap(_, shape):
    h, P = get_head(shape), PART
    layer(h, "head", "covering", [((0, 0, 0.06), (0, 0.68, 1))], lambda d: 0.05 + 0.03 * max(0.0, d.z), roll=0.06, lumps=0.2)
    for lift, r, color in ((0.03, 0.074, "covering"), (0.145, 0.072, "covering85"), (0.255, 0.068, "covering")):  # folds of cloth, side by side
        pts = [h.around(a, 1, dz, 0.030) for _, a, dz in hairline(h, 0.06 + lift, 0.68, 32)]
        pts = pts[16:] + pts[:16]  # the ends meet at the nape
        tube(pts + pts[:3], r, color, lumps=0, sides=14, steps=2)
    # tied above the forehead: two plump loops and a knot
    front = max((dz for _, a, dz in hairline(h, 0.06 + 0.33, 0.68, 32) if a == 0))
    k = h.face(0, min(front, h.hz * 0.93), 0.085)
    for s in (1, -1):
        blob(k + Vector((0.145 * s, 0.015, 0.045)), (0.135, 0.072, 0.092), "covering", rot=(0, math.radians(-22 * s), math.radians(10 * s)), lumps=0.2, seg=28, keep=1.0)
    blob(k + Vector((0, -0.03, 0.02)), (0.066, 0.070, 0.080), "covering85", lumps=0.2, seg=24, keep=1.0)
    for s, S in SIDES:
        P.anchor("head", f"covering_edge_{S}", h.around(62, s, h.hz * 0.36, 0.21), NECK)


def beard(_, shape):
    h = get_head(shape)
    # a layer under the jaw, open around the mouth, then rolled clumps along its edges
    edge = lambda y: -0.10 + 0.44 * y  # noqa: E731  high at the ears, below the mouth in front
    layer(h, "head", "beard", [((0, 0, edge(0)), (0, 0.44, -1)), ((0, 0.05, 0), (0, -1, 0)), ((0, 0.05, -0.16), (0, -1, 0.75))],
          0.045, roll=0.05, lumps=0.4)
    for s in (1, -1):
        def clump(a, dz, i, r=0.066):
            r += 0.010 * math.sin(i * 2.4)
            blob(h.around(a, s, dz, 0.008), (r, r * 0.8, r), "beard", lumps=0.4, seg=18, keep=1.0)

        for i in range(10):
            a = 86 * i / 9
            dz = 0.0
            for _i in range(30):
                c = math.sqrt(max(0.0, 1 - (dz / h.hz) ** 2))
                dz = edge(-h.hy * c * math.cos(math.radians(a)))
            if i or s > 0:
                clump(a, dz - 0.03, i)
        for i in range(1, 5):  # and along the jaw, down to the neck
            clump(88 - 2.6 * i * i, edge(0) - 0.03 - 0.075 * i, i + 3, 0.060)
        tube([h.face(0.012 * s, -0.178, 0.022), h.face(0.085 * s, -0.190, 0.024), h.face(0.165 * s, -0.232, 0.014)],
             [0.034, 0.036, 0.018], "beard", lumps=0.2, sides=12)  # moustache


def hearing_aids(_, shape):
    h = get_head(shape)
    for s, S in SIDES:
        ear = h.around(88, s, -0.05, -0.005)
        on(f"ear_{S}", ear)  # moves out with the ear when hair is tucked behind it
        # the body sits behind and over the ear; a clear tube runs to a mould in the canal
        tube([ear + Vector((0.045 * s, 0.075, -0.055)), ear + Vector((0.052 * s, 0.085, 0.03)), ear + Vector((0.050 * s, 0.045, 0.110))],
             [0.030, 0.034, 0.025], "aid", sides=12)
        tube([ear + Vector((0.050 * s, 0.045, 0.112)), ear + Vector((0.055 * s, -0.02, 0.125)), ear + Vector((0.062 * s, -0.075, 0.06)),
              ear + Vector((0.052 * s, -0.068, 0.0))], 0.011, "white", sides=8)
        blob(ear + Vector((0.046 * s, -0.066, -0.005)), (0.024, 0.024, 0.028), "aid", lumps=0, seg=14)


# ---------------------------------------------------------------- body-worn and mobility
def prosthetic_arm(_, shape):
    """Replaces the right forearm and hand: a socket at the elbow, a slim shaft, a wrist joint and a moulded hand."""
    b = Body(shape)
    a, sh = b.arm, b.shoulder[-1]
    el, ha = sh - Vector((0, 0, UPPER)), sh - Vector((0, 0, UPPER + FORE))
    on("forearm_R", el)
    tube([el + Vector((0, 0, 0.05)), el - Vector((0, 0, 0.07)), el.lerp(ha, 0.40)], [0.118 * a, 0.122 * a, 0.096 * a], "accent", lumps=0.3, sides=18, steps=5)
    torus(el.lerp(ha, 0.40), 0.088 * a, 0.02, "limb_dark", seg=24)
    tube([el.lerp(ha, 0.36), el.lerp(ha, 0.6), el.lerp(ha, 0.78)], [0.074 * a, 0.066 * a, 0.066 * a], "limb", sides=16, steps=5)
    torus(el.lerp(ha, 0.74), 0.066 * a, 0.026, "limb_dark", seg=24)
    on("hand_R", ha)
    blob(ha, (0.115 * a, 0.115 * a, 0.108 * a), "limb", lumps=0.2)
    torus(ha + Vector((0, 0, 0.075)), 0.07 * a, 0.022, "limb_dark", seg=20)


def backpack(_, shape):
    b, P = Body(shape), PART
    back = b.by * (0.94 + 0.06 * b.taper) + 0.13
    w = min(0.36, b.bx * 0.62)
    f = b.bz / 0.62
    tall = 0.37 * f  # its top stays below the hair and the hood

    def bag(c):
        o = blob(c, (w, 0.24, tall), "secondary", seg=56, lumps=0.3, keep=1.0)
        for v in o.data.vertices:  # boxier than a ball
            n = Vector((v.co.x / w, v.co.y / 0.24, v.co.z / tall))
            v.co *= (abs(n.x) ** 3 + abs(n.y) ** 3 + abs(n.z) ** 3) ** (-1 / 3)
        blob(c + Vector((0, 0.195, -0.13 * f)), (w * 0.74, 0.11, 0.17 * f), "secondary85", seg=32, lumps=0.2, keep=1.0)
        tube([c + Vector((x * w, 0.246 - 0.05 * abs(x) ** 2, 0.085 * f)) for x in (-0.62, -0.3, 0, 0.3, 0.62)], 0.014, "zip", sides=8)
        tube([c + Vector((x, -0.02, tall - 0.03 + q)) for x, q in ((-0.08, 0), (-0.05, 0.08), (0.05, 0.08), (0.08, 0))], 0.022, "secondary85")

    on("torso~!seated", b.pivot)
    bag(Vector((0, back, b.z - b.bz * 0.02)))
    for s, S in SIDES:
        x = b.shoulder[1].x * 0.60

        def round_side(a, z):  # on the clothes, `a` round from the front
            return Vector(((b.r(z, "x") * 1.05 + 0.02) * math.sin(a) * s, -(b.r(z, "y") * 1.05 + 0.02) * math.cos(a), z))

        over = Vector((x * s, 0.02, b.z + b.bz * 0.86 * (1 - 0.12 * (b.bx > 0.7))))
        pts = [Vector((x * s, back - 0.10, b.z + b.bz * 0.30)), Vector((x * s, b.by * 0.72, b.z + b.bz * 0.62)), over, b.front(x * 1.0 * s, b.z + b.bz * 0.52, 0.035),
               b.front(x * 1.06 * s, b.z + b.bz * 0.16, 0.035), b.front(x * 1.28 * s, b.z - b.bz * 0.18, 0.03),
               *(round_side(math.radians(t), b.z - b.bz * (0.18 + 0.18 * (t - 40) / 100)) for t in (62, 84, 106, 128)),
               Vector((w * 0.9 * s, back - 0.05, b.z - b.bz * 0.36))]
        for k in (-0.024, 0.024):  # two rolls side by side read as one flat strap
            tube([q + Vector((k * s, 0, 0)) for q in pts], 0.036, "secondary85", lumps=0, sides=10, steps=6)
        box(b.front(x * 1.06 * s, b.z + b.bz * 0.2, 0.078), (0.10, 0.025, 0.045), "dark", bevel=0.01)
        P.anchor("torso", f"strap_{S}", b.front(x * s, b.z + b.bz * 0.3, 0.14), b.pivot)
    on("root~seated", (0, 0, 0))  # hung on the push handles of the wheelchair
    behind = b.by * 0.98 + 0.40
    c = Vector((0, behind, 0.40 + 0.75 - 0.08 - tall))
    bag(c)
    for s in (1, -1):
        hook = Vector((b.bx * 0.70 * s, b.by * 0.98 + 0.21, 0.40 + 0.75))
        tube([c + Vector((w * 0.7 * s, -0.14, tall * 0.72)), hook + Vector((-0.02 * s, 0, 0.055)), hook + Vector((0.05 * s, 0, 0.01)), c + Vector((w * 0.86 * s, -0.12, tall * 0.2))],
             0.028, "secondary85", sides=10, steps=6)


LIFT, WHEEL = 0.27, 0.42  # how much higher a seated body sits; radius of the big wheels


def wheelchair(_, shape):
    """An everyday active chair fitted to the body, with the legs seated in it. Replaces the standing legs."""
    b, P = Body(shape), PART
    pivot = b.pivot + Vector((0, 0, LIFT))
    wx = max(b.r(q / 20 - LIFT, "x") for q in range(2, 20)) + 0.10
    seat = 0.40
    on("root", (0, 0, 0))
    box((0, 0.0, seat - 0.05), (b.bx * 1.55, b.by * 1.7, 0.09), "dark", bevel=0.04, lumps=0.3)
    by = b.by * 0.98
    box((0, by + 0.05, seat + 0.36), (b.bx * 1.45, 0.08, 0.62), "chair", bevel=0.04, lumps=0.3)
    P.socket("torso", pivot)
    tube([(-wx, 0.08, WHEEL), (0, 0.08, WHEEL - 0.12), (wx, 0.08, WHEEL)], 0.03, "limb_dark")
    for s, S in SIDES:
        x = b.bx * 0.70 * s
        tube([(x, by + 0.05, seat + 0.1), (x, by + 0.07, seat + 0.62), (x, by + 0.12, seat + 0.74), (x, by + 0.30, seat + 0.75)], 0.03, "chair", sides=10)
        tube([(x, by + 0.17, seat + 0.75), (x, by + 0.31, seat + 0.75)], 0.045, "dark", sides=12)
        fx = b.leg_x * s
        tube([(x, by + 0.02, seat - 0.05), (x, -b.by * 0.7, seat - 0.05), (x * 0.92, -b.by - 0.06, seat - 0.12), (fx * 1.35, -b.by - 0.16, 0.10)],
             0.032, "chair", sides=10)
        box((fx, -b.by - 0.24, 0.085), (0.30, 0.42, 0.035), "limb_dark", bevel=0.015)
        cy = -b.by * 0.62
        torus((x * 1.08, cy, 0.10), 0.07, 0.032, "tire", rot=(0, math.radians(90), 0), seg=24)
        blob((x * 1.08, cy, 0.10), (0.03, 0.05, 0.05), "metal", lumps=0, seg=14)
        tube([(x * 1.08, cy, 0.18), (x * 1.0, cy, seat - 0.06)], 0.026, "chair", sides=8)
        # skirt guard between clothes and wheel
        box(((wx - 0.065) * s, 0.10, seat + 0.13), (0.025, 0.46, 0.28), "chair", bevel=0.012)

        hub = Vector((wx * s, 0.08, WHEEL))
        on(f"wheel_{S}", hub)
        P.socket(f"wheel_{S}", hub)
        side = (0, math.radians(90), 0)
        torus(hub, WHEEL - 0.038, 0.038, "tire", rot=side, seg=56)
        torus(hub, WHEEL - 0.085, 0.016, "metal", rot=side, seg=48)
        torus(hub + Vector((0.055 * s, 0, 0)), WHEEL - 0.075, 0.015, "metal", rot=side, seg=48)  # the rim hands push
        for k in range(7):
            q = 2 * math.pi * k / 7
            d = Vector((0, math.cos(q), math.sin(q)))
            tube([hub, hub + d * (WHEEL - 0.085)], 0.013, "metal", sides=6, steps=2)
        blob(hub, (0.055, 0.065, 0.065), "chair", lumps=0, seg=18)

        a = b.arm
        hip = Vector((fx, -b.by * 0.45, seat + 0.09))
        on(f"leg_{S}", hip)
        P.socket(f"leg_{S}", hip)
        tube([hip, (fx, -b.by - 0.04, seat + 0.09), (fx, -b.by - 0.12, seat - 0.02), (fx, -b.by - 0.13, 0.24)],
             [0.15 * a, 0.15 * a, 0.142 * a, 0.12 * a], "legwear", lumps=0.6, sides=18, steps=6, keep=0.7)
        heel = Vector((fx, -b.by - 0.03, 0.135))
        on(f"foot_{S}", heel)
        P.socket(f"foot_{S}", heel - hip)
        blob(heel + Vector((0, -0.19, 0.07)), (0.17 * a, 0.25, 0.11), "secondary")
        blob(heel + Vector((0, -0.195, 0.015)), (0.182 * a, 0.265, 0.05), "sole", lumps=0.3)

        top = Vector(((wx + 0.03) * s, -0.26, 0.84))
        for name in ("hang", "hips", "rim"):  # idle hands rest on the front of the wheels, however the body sways
            P.anchor("root", f"{name}_{S}", top)
        P.anchor("torso", f"carry_{S}", Vector(((wx + 0.27) * s, -0.12, 0.78)), pivot)
    # A cane rides in a clip behind the backrest.
    P.socket("cane", (b.bx * 0.70 + 0.085, by + 0.13, seat + 0.60))


def cane(_, __):
    on("cane", (0, 0, 0))
    tube([(0, 0.075, 0.0), (0, 0.02, 0.012), (0, -0.10, 0.012), (0, -0.17, -0.02)], [0.036, 0.034, 0.036, 0.04], "accent", lumps=0.2, sides=12)
    tube([(0, 0.0, 0.0), (0, 0.0, -0.3), (0, 0, 0.055 - CANE)], [0.030, 0.027, 0.024], "wood", lumps=0.2, sides=12)
    torus((0, 0, -0.05), 0.028, 0.012, "metal", seg=20)
    tube([(0, 0, 0.075 - CANE), (0, 0, 0.025 - CANE)], [0.034, 0.040], "tire", sides=12)


def lanyard(_, shape):
    b, P = Body(shape), PART
    on("torso", b.pivot)
    f = b.bz / 0.62
    path = [(0.26, 0.5, -0.07), (0.24, 0.41, 0.03), (0.19, 0.34, 0.03), (0.11, 0.28, 0.03), (0.0, 0.245, 0.03)]
    left = [b.front(x, b.z + dz * f, out) for x, dz, out in path]
    right = [Vector((-p.x, p.y, p.z)) for p in reversed(left[:-1])]
    tube(left + right, 0.02, "secondary", sides=10, steps=4)
    low = b.front(0, b.z + 0.25 * f, 0.02)
    on("badge", low)
    P.socket("badge", low - b.pivot)
    box(low + Vector((0, -0.02, -0.075)), (0.13, 0.025, 0.16), "white", rot=(math.radians(-12), 0, 0), bevel=0.02)
    blob(low + Vector((0, -0.035, -0.07)), (0.035, 0.01, 0.035), "primary", lumps=0, seg=16)
    P.anchor("torso", "badge_L", low + Vector((0.08, -0.18, -0.13)), b.pivot)
    P.anchor("torso", "badge_R", low + Vector((-0.08, -0.18, -0.13)), b.pivot)


def watch(_, __):
    # Baked around an arm of radius 1/8, along Z; the wrist anchor's scale is the real radius.
    on("watch", (0, 0, 0))
    R = 0.125
    torus((0, 0, 0), R + 0.006, 0.02, "accent", scale=(1, 1, 2.2), seg=32)
    n = Vector((0, -1, 0))  # dial on the front of a hanging arm: up and out once the elbow bends
    blob(n * (R + 0.014), (0.062, 0.062, 0.03), "white", lumps=0, normal=n, seg=24)
    blob(n * (R + 0.034), (0.045, 0.045, 0.014), "dark", lumps=0, normal=n, seg=20)


# ---------------------------------------------------------------- props
def laptop(_, __):
    P = PART
    on("prop_lap", (0, 0, 0))
    depth, width, lid_h, tilt = 0.34, 0.6, 0.3, math.radians(20)
    box((0, -depth / 2, 0), (width, depth, 0.05), "prop", bevel=0.022)
    hinge = Vector((0, -depth, 0))
    up = Vector((0, -math.sin(tilt), math.cos(tilt)))
    box(hinge + up * (lid_h / 2), (width, 0.04, lid_h), "prop", rot=(tilt, 0, 0), bevel=0.018)
    out = Vector((0, -math.cos(tilt), -math.sin(tilt)))
    blob(hinge + up * (lid_h / 2) + out * 0.02, (0.06, 0.012, 0.06), "secondary", rot=(tilt, 0, 0), lumps=0, seg=20)
    for s, S in SIDES:
        P.anchor("prop_lap", f"hold_{S}", (0.345 * s, -0.19, -0.03))
        P.anchor("prop_lap", f"keys_{S}", (0.15 * s, -0.13, 0.10))


def phone(_, __):
    on("hand_R", (0, 0, 0))
    rot = (math.radians(-20), 0, math.radians(4))
    M = Matrix.Rotation(rot[2], 3, "Z") @ Matrix.Rotation(rot[0], 3, "X")
    c = Vector((0.10, -0.085, 0.12))
    box(c, (0.21, 0.036, 0.36), "prop", rot=rot, bevel=0.03)
    box(c + M @ Vector((0, 0.016, 0)), (0.18, 0.012, 0.32), "screen", rot=rot, bevel=0.02)
    blob(c + M @ Vector((0.05, -0.018, 0.115)), (0.022, 0.022, 0.01), "dark", lumps=0, normal=M @ Vector((0, -1, 0)), seg=14)
    blob(c + M @ Vector((0, -0.018, -0.01)), (0.032, 0.032, 0.008), "secondary", lumps=0, normal=M @ Vector((0, -1, 0)), seg=18)
    # a thumb over the edge, so the phone is held and not stuck on
    for dz in (-0.10, -0.035):
        tube([c + M @ Vector((-0.12, 0.0, dz)), c + M @ Vector((-0.11, -0.035, dz + 0.01)), c + M @ Vector((-0.055, -0.043, dz + 0.02))],
             0.032, "grip", sides=10)


def shopping_bag(_, __):
    on("dangle_hand_R", (0, 0, 0))  # swings from the hand
    top, w, d, tall = -0.2, 0.42, 0.22, 0.36
    bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, top - tall / 2))
    o = bpy.context.object
    o.data.transform(Matrix.Diagonal((w, d, tall, 1.0)))
    for v in o.data.vertices:
        if v.co.z < 0:
            v.co.x *= 0.88
            v.co.y *= 0.9
    b = o.modifiers.new("bevel", "BEVEL")
    b.width, b.segments = 0.035, 4
    finish(o, "prop", 0.0, 1.0)
    box((0, 0, top - 0.025), (w + 0.018, d + 0.018, 0.06), "prop85", bevel=0.02)  # folded lip
    for x, y, lean, r in ((-0.12, 0.01, -0.3, 0.085), (0.0, 0.03, 0.05, 0.1), (0.12, 0.0, 0.32, 0.085), (0.05, -0.035, 0.1, 0.075), (-0.06, -0.035, -0.12, 0.08)):
        blob((x, y, top + 0.02), (r, 0.045, 0.1), "white", rot=(0, lean, x * 3), lumps=0.8, seg=16)  # tissue paper
    for y in (-0.095, 0.095):
        tube([(-0.11, y, top - 0.05), (-0.085, y * 0.8, top + 0.11), (0, y * 0.25, top + 0.21), (0.085, y * 0.8, top + 0.11),
              (0.11, y, top - 0.05)], 0.017, "white", sides=8)
    blob((0, -d / 2 - 0.0, top - 0.21), (0.075, 0.014, 0.075), "white", lumps=0, seg=20)
    blob((0, -d / 2 - 0.012, top - 0.21), (0.036, 0.012, 0.036), "primary", lumps=0, seg=16)


def notebook(_, __):
    """Open in both hands with the cover to the viewer; the right hand holds its edge."""
    on("hand_R", (0, 0, 0))
    lean = math.radians(-22)
    spine = Vector((0.2, -0.12, 0.10))
    for s in (1, -1):
        rot = (lean, 0, math.radians(13 * s))
        M = Matrix.Rotation(rot[2], 3, "Z") @ Matrix.Rotation(rot[0], 3, "X")
        at = lambda x, y, zz: spine + M @ Vector((x * s, y, zz))  # noqa: E731,B023
        box(at(0.115, 0, 0), (0.235, 0.026, 0.36), "prop", rot=rot, bevel=0.012)
        box(at(0.110, 0.030, 0), (0.205, 0.040, 0.325), "white", rot=rot, bevel=0.012)
        if s < 0:
            box(at(0.105, -0.016, 0.05), (0.13, 0.008, 0.085), "white", rot=rot, bevel=0.003)
            for k in (0.07, 0.045):
                box(at(0.105, -0.021, k), (0.085, 0.005, 0.011), "prop85", rot=rot, bevel=0.002)
        else:
            box(at(0.19, 0, 0), (0.022, 0.036, 0.368), "accent", rot=rot, bevel=0.008)  # elastic
    up = Matrix.Rotation(lean, 3, "X") @ Vector((0, 0, 1))
    tube([spine + up * -0.17, spine + up * 0.17], 0.026, "prop85", sides=10)
    tube([spine + up * 0.10 + Vector((0, -0.035, 0)), spine + up * 0.24 + Vector((0, -0.03, 0))], [0.017, 0.017], "pencil", sides=8)
    for q in (-0.035, 0.03):
        tube([(-0.05, -0.05, q), (-0.045, -0.12, q + 0.01), (0.03, -0.145, q + 0.02)], 0.034, "grip", sides=10)


def chart_board(_, __):
    """A board with a rising chart, held by both edges."""
    on("hand_R", (0, 0, 0))
    lean = math.radians(-9)
    M = Matrix.Rotation(lean, 3, "X")
    c = Vector((0.31, -0.06, 0.05))
    at = lambda x, y, zz: c + M @ Vector((x, y, zz))  # noqa: E731
    rot = (lean, 0, 0)
    box(c, (0.64, 0.045, 0.48), "prop", rot=rot, bevel=0.022)
    box(at(0, -0.017, 0), (0.56, 0.02, 0.40), "white", rot=rot, bevel=0.012)
    for i, (tall, color) in enumerate(((0.09, "primary"), (0.14, "primary"), (0.12, "primary"), (0.21, "secondary"))):
        box(at(-0.18 + 0.12 * i, -0.034, -0.15 + tall / 2), (0.075, 0.022, tall), color, rot=rot, bevel=0.009)
    pts = [at(x, -0.040, zz) for x, zz in ((-0.20, -0.01), (-0.07, 0.045), (0.05, 0.035), (0.17, 0.13))]
    for p, q in zip(pts, pts[1:]):
        tube([p, q], 0.010, "dark", sides=8, steps=2)
    for p in pts:
        blob(p, (0.021, 0.014, 0.021), "dark", lumps=0, seg=12)
    for q in (-0.055, 0.0, 0.055):
        tube([(-0.06, -0.02, q), (-0.045, -0.10, q + 0.005), (0.035, -0.115, q + 0.01)], 0.031, "grip", sides=10)


def thumb(_, __):
    on("hand_R", (0, 0, 0))
    # Short, wide and off to the side, over curled fingers: it must never read as another gesture.
    tube([(0.075, 0.0, 0.05), (0.085, 0.005, 0.1), (0.1, 0.01, 0.145)], [0.07, 0.066, 0.062], "grip", lumps=0.3, sides=16)
    for z in (0.045, -0.005, -0.055):
        tube([(-0.075, -0.085, z), (0.0, -0.115, z), (0.075, -0.09, z)], 0.032, "grip", lumps=0.2, sides=10)


# ---------------------------------------------------------------- what to bake
HEADS, BODIES, ANY = tuple(HEAD), tuple(BODY), ("any",)
JOBS = (
    [("outfit", t, outfit, BODIES) for t in ("hoodie", "tee", "jacket")]
    + [("head", "base", head, HEADS)]
    + [("hair", s, hair, HEADS) for s in ("bald", "short", "mohawk", "bob", "puffs", "long", "locs", "cornrows", "high-top-fade")]
    + [("covering", "headwrap", headwrap, HEADS), ("facial-hair", "beard", beard, HEADS)]
    + [("eyes", s, eyes, HEADS) for s in ("dots", "round", "glasses")]
    + [("expression", e, expression, HEADS) for e in EXPRESSIONS]
    + [("accessory", "headphones", headphones, HEADS), ("accessory", "cap", cap, HEADS),
       ("accessory", "lanyard", lanyard, BODIES), ("accessory", "watch", watch, ANY), ("accessory", "backpack", backpack, BODIES)]
    + [("assistive", "cane", cane, ANY), ("assistive", "hearing-aids", hearing_aids, HEADS),
       ("assistive", "prosthetic-arm", prosthetic_arm, BODIES), ("mobility", "wheelchair", wheelchair, BODIES)]
    + [("prop", "laptop", laptop, ANY), ("prop", "phone", phone, ANY), ("prop", "shopping-bag", shopping_bag, ANY),
       ("prop", "notebook", notebook, ANY), ("prop", "chart-board", chart_board, ANY)]
    + [("pose", "thumbs-up", thumb, ANY)]
)


def empty(name, parent=None, loc=(0, 0, 0), scale=1.0):
    e = bpy.data.objects.new(name, None)
    e.location, e.scale, e.parent = loc, (scale,) * 3, parent
    bpy.context.collection.objects.link(e)
    return e


def write(part):
    """Joins each node's pieces into one mesh (one primitive per colour slot) under its rig node."""
    root = empty(part.id)
    root["id"] = part.id  # Blender may rename duplicates; the id survives as an extra
    kept, nodes = [root], {}

    def node(name):
        if name not in nodes:
            nodes[name] = empty(f"{part.id}|{name}", root)
            nodes[name]["node"] = name
            kept.append(nodes[name])
        return nodes[name]

    for (name, pivot), objs in part.nodes.items():
        bm, slots = bmesh.new(), []
        for o in objs:
            me = evaluated(o)
            color = o.data.materials[0].name
            if color not in slots:
                slots.append(color)
            for p in me.polygons:
                p.material_index, p.use_smooth = slots.index(color), True
            bm.from_mesh(me)
            bpy.data.meshes.remove(me)
        me = bpy.data.meshes.new(f"{part.id}|{name}")
        bmesh.ops.translate(bm, verts=bm.verts[:], vec=-Vector(pivot))
        bm.to_mesh(me)
        bm.free()
        for s in slots:
            me.materials.append(slot(s))
        o = bpy.data.objects.new(me.name, me)
        o.parent = node(name)
        bpy.context.collection.objects.link(o)
        kept.append(o)
    for on_node, name, pos, *scale in part.points:
        e = empty(f"{part.id}|{on_node}|{name}", node(on_node) if on_node else root, pos, scale[0] if scale else 1.0)
        e["point"] = name
        kept.append(e)
    return kept


def main():
    global PART
    os.makedirs(OUT, exist_ok=True)
    for slot_name, option, build, fits in JOBS:
        file = f"{slot_name}-{option}"
        if ONLY and file not in ONLY:
            continue
        for o in list(bpy.data.objects):
            bpy.data.objects.remove(o)
        kept = []
        for fit in fits:
            PART = Part(f"{slot_name}/{option}@{fit}")
            build(option, fit)
            kept += write(PART)
        bpy.context.view_layer.update()
        for o in bpy.context.scene.objects:
            o.select_set(o in kept)
        bpy.ops.export_scene.gltf(filepath=f"{OUT}/{file}.glb", export_format="GLB", use_selection=True, export_apply=False,
                                  export_animations=False, export_extras=True, export_texcoords=False, export_yup=True)
        tris = sum(len(p.vertices) - 2 for o in kept if o.type == "MESH" for p in o.data.polygons)
        print(f"BAKED {file}: {len(fits)} fit(s), {tris // len(fits)} triangles each", flush=True)


main()
