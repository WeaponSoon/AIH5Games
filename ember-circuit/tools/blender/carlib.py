"""
carlib.py — shared procedural-modelling helpers for the Ember Circuit car assets.

Runs inside Blender (bpy).  Conventions:
  * Blender world == car-local space: X right, Y forward (nose at +Y), Z up, ground at Z = 0.
  * Everything is modelled in metres.
  * Export maps to the game frame with a proper rotation: (x, y, z)_game = (-x, z, y)_blender.
"""
import bpy
import bmesh
import math
import struct
import base64
import os
from mathutils import Vector, Matrix, Euler

PI = math.pi


# ----------------------------------------------------------------------------
# scene / material helpers
# ----------------------------------------------------------------------------
def reset_scene():
    for ob in list(bpy.data.objects):
        bpy.data.objects.remove(ob, do_unlink=True)
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.curves, bpy.data.lights, bpy.data.cameras):
        for d in list(coll):
            if d.users == 0:
                coll.remove(d)


# Game-material look-alikes used for Cycles previews (export only uses the slot name).
PREVIEW_MATS = {
    'paint':     dict(color=(0.72, 0.085, 0.02), metallic=0.45, roughness=0.3),
    'accent':    dict(color=(0.88, 0.86, 0.80), metallic=0.15, roughness=0.3),
    'carbon':    dict(color=(0.025, 0.026, 0.03), metallic=0.4, roughness=0.35),
    'glass':     dict(color=(0.012, 0.018, 0.024), metallic=0.5, roughness=0.05),
    'chrome':    dict(color=(0.75, 0.76, 0.8), metallic=1.0, roughness=0.12),
    'dark':      dict(color=(0.012, 0.012, 0.013), metallic=0.0, roughness=0.75),
    'headlight': dict(color=(0.9, 0.95, 1.0), metallic=0.0, roughness=0.2, emission=(0.85, 0.92, 1.0), emission_strength=14.0),
    'taillight': dict(color=(0.9, 0.05, 0.02), metallic=0.0, roughness=0.3, emission=(1.0, 0.06, 0.03), emission_strength=18.0),
    'nitro':     dict(color=(0.05, 0.2, 0.8), metallic=0.0, roughness=0.3, emission=(0.25, 0.55, 1.0), emission_strength=10.0),
    'tire':      dict(color=(0.03, 0.03, 0.033), metallic=0.0, roughness=0.85),
    'rim':       dict(color=(0.55, 0.56, 0.6), metallic=1.0, roughness=0.25),
    'barrel':    dict(color=(0.06, 0.06, 0.07), metallic=0.8, roughness=0.45),
    'disc':      dict(color=(0.3, 0.3, 0.32), metallic=1.0, roughness=0.45),
    'caliper':   dict(color=(0.8, 0.1, 0.02), metallic=0.6, roughness=0.3),
}


def mat(name):
    m = bpy.data.materials.get(name)
    if m is None:
        m = bpy.data.materials.new(name)
        spec = PREVIEW_MATS.get(name, dict(color=(0.5, 0.5, 0.5), metallic=0.0, roughness=0.5))
        m.use_nodes = True
        bsdf = m.node_tree.nodes.get('Principled BSDF')
        bsdf.inputs['Base Color'].default_value = (*spec['color'], 1.0)
        bsdf.inputs['Metallic'].default_value = spec.get('metallic', 0.0)
        bsdf.inputs['Roughness'].default_value = spec.get('roughness', 0.5)
        if 'emission' in spec:
            bsdf.inputs['Emission Color'].default_value = (*spec['emission'], 1.0)
            bsdf.inputs['Emission Strength'].default_value = spec.get('emission_strength', 5.0)
        m.diffuse_color = (*spec['color'], 1.0)
    return m


# ----------------------------------------------------------------------------
# math helpers
# ----------------------------------------------------------------------------
def smoothstep(a, b, x):
    if a == b:
        return 0.0 if x < a else 1.0
    t = max(0.0, min(1.0, (x - a) / (b - a)))
    return t * t * (3.0 - 2.0 * t)


def clamp(x, a=0.0, b=1.0):
    return max(a, min(b, x))


def lerp(a, b, t):
    return a + (b - a) * t


class Curve:
    """Shape-preserving cubic Hermite (PCHIP) through (y, value) keys, y strictly increasing."""

    def __init__(self, keys):
        keys = sorted(keys, key=lambda k: k[0])
        self.xs = [k[0] for k in keys]
        self.ys = [float(k[1]) for k in keys]
        n = len(keys)
        h = [self.xs[i + 1] - self.xs[i] for i in range(n - 1)]
        d = [(self.ys[i + 1] - self.ys[i]) / h[i] for i in range(n - 1)]
        m = [0.0] * n
        if n == 2:
            m[0] = d[0]
            m[1] = d[0]
        else:
            m[0] = d[0]
            m[-1] = d[-1]
            for i in range(1, n - 1):
                if d[i - 1] * d[i] <= 0:
                    m[i] = 0.0
                else:
                    w1 = 2 * h[i] + h[i - 1]
                    w2 = h[i] + 2 * h[i - 1]
                    m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i])
        self.h = h
        self.m = m

    def __call__(self, x):
        xs = self.xs
        if x <= xs[0]:
            return self.ys[0]
        if x >= xs[-1]:
            return self.ys[-1]
        lo, hi = 0, len(xs) - 1
        while hi - lo > 1:
            mid = (lo + hi) // 2
            if xs[mid] <= x:
                lo = mid
            else:
                hi = mid
        h = self.h[lo]
        t = (x - xs[lo]) / h
        t2 = t * t
        t3 = t2 * t
        h00 = 2 * t3 - 3 * t2 + 1
        h10 = t3 - 2 * t2 + t
        h01 = -2 * t3 + 3 * t2
        h11 = t3 - t2
        return h00 * self.ys[lo] + h10 * h * self.m[lo] + h01 * self.ys[lo + 1] + h11 * h * self.m[lo + 1]


def rot_matrix(rot):
    """Euler XYZ in degrees -> 3x3 Matrix."""
    return Euler((math.radians(rot[0]), math.radians(rot[1]), math.radians(rot[2])), 'XYZ').to_matrix()


# ----------------------------------------------------------------------------
# object creation / modifiers
# ----------------------------------------------------------------------------
def _finish_mesh(name, bm, material, smooth=True, sharp_angle=38.0):
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    if material:
        mesh.materials.append(mat(material))
    if smooth:
        for p in mesh.polygons:
            p.use_smooth = True
        set_sharp(ob, sharp_angle)
    return ob


def set_sharp(ob, angle_deg=38.0):
    bpy.context.view_layer.objects.active = ob
    for o in bpy.context.selected_objects:
        o.select_set(False)
    ob.select_set(True)
    try:
        bpy.ops.object.shade_smooth_by_angle(angle=math.radians(angle_deg))
    except Exception:
        pass
    ob.select_set(False)


def apply_mods(ob):
    bpy.context.view_layer.objects.active = ob
    for o in bpy.context.selected_objects:
        o.select_set(False)
    ob.select_set(True)
    for m in list(ob.modifiers):
        bpy.ops.object.modifier_apply(modifier=m.name)
    ob.select_set(False)


def add_subsurf(ob, levels=1):
    m = ob.modifiers.new('subsurf', 'SUBSURF')
    m.levels = levels
    m.render_levels = levels
    m.quality = 2
    apply_mods(ob)
    return ob


def add_bevel(ob, width=0.01, segments=2, angle=35.0):
    m = ob.modifiers.new('bevel', 'BEVEL')
    m.width = width
    m.segments = segments
    m.limit_method = 'ANGLE'
    m.angle_limit = math.radians(angle)
    m.miter_outer = 'MITER_ARC'
    apply_mods(ob)
    return ob


def boolean_cut(target, cutter, delete_cutter=True):
    m = target.modifiers.new('bool', 'BOOLEAN')
    m.operation = 'DIFFERENCE'
    m.solver = 'EXACT'
    m.object = cutter
    try:
        m.material_mode = 'TRANSFER'
    except Exception:
        pass
    apply_mods(target)
    if delete_cutter:
        bpy.data.objects.remove(cutter, do_unlink=True)
    return target


# ----------------------------------------------------------------------------
# primitives (all return objects, geometry already in car-local coords)
# ----------------------------------------------------------------------------
def add_mesh(name, verts, faces, material, smooth=True, sharp=38.0, recalc=True):
    bm = bmesh.new()
    bv = [bm.verts.new(v) for v in verts]
    for f in faces:
        try:
            bm.faces.new([bv[i] for i in f])
        except ValueError:
            pass
    if recalc:
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    return _finish_mesh(name, bm, material, smooth, sharp)


def box(name, center, size, material, rot=(0, 0, 0), bevel=0.0, segs=2, smooth=True):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    sx, sy, sz = size
    for v in bm.verts:
        v.co.x *= sx
        v.co.y *= sy
        v.co.z *= sz
    R = rot_matrix(rot)
    c = Vector(center)
    for v in bm.verts:
        v.co = R @ v.co + c
    ob = _finish_mesh(name, bm, material, smooth, 35.0)
    if bevel > 0:
        add_bevel(ob, bevel, segs)
    return ob


def prism(name, pts2d, a0, a1, to3d, material, bevel=0.0, segs=2, smooth=True, sharp=35.0):
    """Extrude a closed 2D polygon between parameters a0..a1 using to3d(pt, a) -> (x, y, z)."""
    bm = bmesh.new()
    v0 = [bm.verts.new(to3d(p, a0)) for p in pts2d]
    v1 = [bm.verts.new(to3d(p, a1)) for p in pts2d]
    n = len(pts2d)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((v0[i], v0[j], v1[j], v1[i]))
    bm.faces.new(v0)
    bm.faces.new(v1)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    ob = _finish_mesh(name, bm, material, smooth, sharp)
    if bevel > 0:
        add_bevel(ob, bevel, segs)
    return ob


def prism_z(name, pts_xy, z0, z1, material, bevel=0.0, segs=2):
    return prism(name, pts_xy, z0, z1, lambda p, a: (p[0], p[1], a), material, bevel, segs)


def prism_x(name, pts_yz, x0, x1, material, bevel=0.0, segs=2):
    return prism(name, pts_yz, x0, x1, lambda p, a: (a, p[0], p[1]), material, bevel, segs)


def prism_y(name, pts_xz, y0, y1, material, bevel=0.0, segs=2):
    return prism(name, pts_xz, y0, y1, lambda p, a: (p[0], a, p[1]), material, bevel, segs)


def mirror_x(pts):
    return [(-x, *rest) for (x, *rest) in pts]


def lathe_x(name, profile, segs, material, smooth=True, sharp=40.0, caps=True):
    """Revolve a profile [(x, r), ...] around the X axis.  r == 0 collapses to a pole.
    caps=False: do not close the far ends of the swept profile (needed for symmetric open wheels)."""
    bm = bmesh.new()
    rings = []
    for (x, r) in profile:
        if r < 1e-6:
            rings.append([bm.verts.new((x, 0.0, 0.0))])
        else:
            ring = []
            for i in range(segs):
                a = 2 * PI * i / segs
                ring.append(bm.verts.new((x, r * math.cos(a), r * math.sin(a))))
            rings.append(ring)
    for k in range(len(rings) - 1):
        a, b = rings[k], rings[k + 1]
        if len(a) == 1 and len(b) == 1:
            continue
        for i in range(segs):
            j = (i + 1) % segs
            if len(a) == 1:
                bm.faces.new((a[0], b[i], b[j]))
            elif len(b) == 1:
                bm.faces.new((a[i], a[j], b[0]))
            else:
                bm.faces.new((a[i], a[j], b[j], b[i]))
    if caps:
        if len(rings[0]) > 1:
            bm.faces.new(list(reversed(rings[0])))
        if len(rings[-1]) > 1:
            bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    return _finish_mesh(name, bm, material, smooth, sharp)


def lathe_z(name, profile, segs, material, smooth=True, sharp=40.0):
    """Revolve [(r, z), ...] around the Z axis (exhausts, lamps standing upright)."""
    bm = bmesh.new()
    rings = []
    for (r, z) in profile:
        if r < 1e-6:
            rings.append([bm.verts.new((0.0, 0.0, z))])
        else:
            rings.append([bm.verts.new((r * math.cos(2 * PI * i / segs), r * math.sin(2 * PI * i / segs), z)) for i in range(segs)])
    for k in range(len(rings) - 1):
        a, b = rings[k], rings[k + 1]
        if len(a) == 1 and len(b) == 1:
            continue
        for i in range(segs):
            j = (i + 1) % segs
            if len(a) == 1:
                bm.faces.new((a[0], b[j], b[i]))
            elif len(b) == 1:
                bm.faces.new((a[i], a[j], b[0]))
            else:
                bm.faces.new((a[i], a[j], b[j], b[i]))
    if len(rings[0]) > 1:
        bm.faces.new(rings[0])
    if len(rings[-1]) > 1:
        bm.faces.new(list(reversed(rings[-1])))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    return _finish_mesh(name, bm, material, smooth, sharp)


def lathe_y(name, profile, segs, material, smooth=True, sharp=40.0):
    """Revolve [(y, r), ...] around the Y axis (exhaust tips, fuel caps)."""
    bm = bmesh.new()
    rings = []
    for (y, r) in profile:
        if r < 1e-6:
            rings.append([bm.verts.new((0.0, y, 0.0))])
        else:
            rings.append([bm.verts.new((r * math.cos(2 * PI * i / segs), y, r * math.sin(2 * PI * i / segs))) for i in range(segs)])
    for k in range(len(rings) - 1):
        a, b = rings[k], rings[k + 1]
        if len(a) == 1 and len(b) == 1:
            continue
        for i in range(segs):
            j = (i + 1) % segs
            if len(a) == 1:
                bm.faces.new((a[0], b[j], b[i]))
            elif len(b) == 1:
                bm.faces.new((a[i], a[j], b[0]))
            else:
                bm.faces.new((a[i], a[j], b[j], b[i]))
    if len(rings[0]) > 1:
        bm.faces.new(rings[0])
    if len(rings[-1]) > 1:
        bm.faces.new(list(reversed(rings[-1])))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    return _finish_mesh(name, bm, material, smooth, sharp)


def stripe_faces(ob, pred, mat_name, offset=0.004):
    """Duplicate the faces selected by pred(center, normal) as a thin raised skin in another material (livery stripes)."""
    me = ob.data
    idx = add_material_slot(ob, mat_name)
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.normal_update()
    sel = [f for f in bm.faces if pred(f.calc_center_median(), f.normal)]
    if not sel:
        bm.free()
        return 0
    ret = bmesh.ops.duplicate(bm, geom=sel)
    new_faces = [g for g in ret['geom'] if isinstance(g, bmesh.types.BMFace)]
    new_verts = [g for g in ret['geom'] if isinstance(g, bmesh.types.BMVert)]
    for f in new_faces:
        f.material_index = idx
    for v in new_verts:
        v.co += v.normal * offset
    bm.to_mesh(me)
    bm.free()
    me.update()
    return len(new_faces)


def sphere_ellipsoid(name, center, radii, material, segs=16, rings=10, rot=(0, 0, 0)):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=segs, v_segments=rings, radius=1.0)
    R = rot_matrix(rot)
    c = Vector(center)
    for v in bm.verts:
        v.co = Vector((v.co.x * radii[0], v.co.y * radii[1], v.co.z * radii[2]))
        v.co = R @ v.co + c
    return _finish_mesh(name, bm, material, True, 60.0)


def sweep_rings(name, rings, material, closed_profile=True, cap_start=True, cap_end=True, smooth=True, sharp=40.0):
    """rings: list of lists of 3D points (same count). Bridges consecutive rings with quads."""
    bm = bmesh.new()
    vr = [[bm.verts.new(p) for p in ring] for ring in rings]
    m = len(vr[0])
    for k in range(len(vr) - 1):
        a, b = vr[k], vr[k + 1]
        lim = m if closed_profile else m - 1
        for i in range(lim):
            j = (i + 1) % m
            bm.faces.new((a[i], a[j], b[j], b[i]))
    if cap_start and closed_profile:
        bm.faces.new(list(reversed(vr[0])))
    if cap_end and closed_profile:
        bm.faces.new(vr[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    return _finish_mesh(name, bm, material, smooth, sharp)


def join_meshes(objs, name):
    """Merge several mesh objects of identical material into one (returns first)."""
    objs = [o for o in objs if o is not None]
    if not objs:
        return None
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1:
        bpy.ops.object.join()
    objs[0].name = name
    objs[0].select_set(False)
    return objs[0]


# ----------------------------------------------------------------------------
# body lofting (the heart of every car shell)
# ----------------------------------------------------------------------------
def loft_body(name, ys, profiles, K=15, L=9, mat_fn=None, cap_mat='carbon', crease=0.55, fe=0.0, u_pow=1.0):
    """
    ys       : list of station y values (ascending, tail -> nose)
    profiles : dict of Curve objects: w, zb, zm, zt, nu, nd, tb, tk (+ optional 'fe' fender elevation, 'fp' fender peak)
    K        : upper-lobe ring samples (odd), L : lower-lobe ring samples
    mat_fn(cx, cy, cz, nx, ny, nz, col, row, upper) -> material name or None
               col is signed column relative to top centre (0 = centre line)
    crease   : crease weight on the shoulder (belt line) edge loops
    """
    M = K + L - 2
    top_center = (K - 1) // 2
    has_fe = 'fe' in profiles
    fp = profiles['fp'](0.0) if 'fp' in profiles else 0.55
    rings = []
    for y in ys:
        w = profiles['w'](y)
        zb = profiles['zb'](y)
        zm = profiles['zm'](y)
        zt = profiles['zt'](y)
        nu = profiles['nu'](y)
        nd = profiles['nd'](y)
        tb = profiles['tb'](y)
        tk = profiles['tk'](y)
        fe_y = profiles['fe'](y) if has_fe else 0.0
        ring = []
        for i in range(K):
            ub = -math.cos(PI * i / (K - 1))
            u = math.copysign(abs(ub) ** u_pow, ub) if u_pow != 1.0 else ub
            au = abs(u)
            h = max(0.0, 1.0 - au ** nu)
            z = zm + (zt - zm) * h
            if fe_y != 0.0:
                t = clamp((au - 0.06) / (fp - 0.06)) if au <= fp else clamp((1.0 - au) / (1.0 - fp))
                z += fe_y * (math.sin(PI * 0.5 * t) ** 2)
            pinch = tb * smoothstep(0.16, 0.92, h)
            x = w * u * (1.0 - pinch)
            ring.append([x, y, z])
        for i in range(1, L - 1):
            u = math.cos(PI * i / (L - 1))
            au = abs(u)
            h = max(0.0, 1.0 - au ** nd)
            z = zm - (zm - zb) * h
            pinch = tk * smoothstep(0.25, 0.95, h)
            x = w * u * (1.0 - pinch)
            ring.append([x, y, z])
        rings.append(ring)

    verts = [tuple(p) for ring in rings for p in ring]
    faces = []
    mat_names = [cap_mat]  # slot 0 = caps (often the same as 'paint')
    mat_lookup = {cap_mat: 0}

    def midx(m):
        if m not in mat_lookup:
            mat_lookup[m] = len(mat_names)
            mat_names.append(m)
        return mat_lookup[m]

    # centre cap points
    n_st = len(rings)
    cf = (0.0, ys[0], 0.5 * (profiles['zb'](ys[0]) + profiles['zt'](ys[0])))
    cb = (0.0, ys[-1], 0.5 * (profiles['zb'](ys[-1]) + profiles['zt'](ys[-1])))
    verts.append(cf)
    verts.append(cb)
    idx_f = n_st * M
    idx_b = n_st * M + 1

    face_mats = []
    # side quads
    for i in range(n_st - 1):
        ym = 0.5 * (ys[i] + ys[i + 1])
        for j in range(M):
            a = i * M + j
            b = i * M + (j + 1) % M
            c = (i + 1) * M + (j + 1) % M
            d = (i + 1) * M + j
            faces.append((a, b, c, d))
            pts = [verts[a], verts[b], verts[c], verts[d]]
            cx = sum(p[0] for p in pts) / 4.0
            cy = sum(p[1] for p in pts) / 4.0
            cz = sum(p[2] for p in pts) / 4.0
            # rough outward normal from face centre relative to the ring centre
            wref = profiles['w'](ym)
            zm = profiles['zm'](ym)
            nx = cx / max(wref, 1e-5)
            nz = (cz - zm) / max(0.1, profiles['zt'](ym) - profiles['zb'](ym) + 0.05)
            upper = j < K - 1
            # column index in the upper lobe: signed distance from the top centre
            col = (j - top_center) if upper else None
            m = mat_fn(cx, cy, cz, nx, 0.0, nz, col, i, upper) if mat_fn else None
            face_mats.append(midx(m or 'paint'))
    # caps
    for j in range(M):
        faces.append((idx_f, j, (j + 1) % M))
        face_mats.append(0)
        base = (n_st - 1) * M
        faces.append((idx_b, base + (j + 1) % M, base + j))
        face_mats.append(0)

    bm = bmesh.new()
    bv = [bm.verts.new(v) for v in verts]
    for k, f in enumerate(faces):
        bf = bm.faces.new([bv[i] for i in f])
        bf.material_index = face_mats[k]
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    if crease > 0.0:
        lay = bm.edges.layers.float.new('crease_edge')
        for e in bm.edges:
            a, b = e.verts[0].index, e.verts[1].index
            if a >= n_st * M or b >= n_st * M:
                continue
            ja, jb = a % M, b % M
            ia, ib = a // M, b // M
            if abs(ia - ib) == 1 and ja == jb and (ja == 0 or ja == K - 1):
                e[lay] = crease
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    for mn in mat_names:
        mesh.materials.append(mat(mn))
    for p in mesh.polygons:
        p.use_smooth = True
    return ob


def add_material_slot(ob, mname):
    mesh = ob.data
    names = [m.name for m in mesh.materials]
    if mname in names:
        return names.index(mname)
    mesh.materials.append(mat(mname))
    return len(mesh.materials) - 1


def assign_faces(ob, pred, mname):
    """Set material slot mname on every polygon for which pred(cx, cy, cz, nx, ny, nz) is True."""
    idx = add_material_slot(ob, mname)
    me = ob.data
    for p in me.polygons:
        c = p.center
        n = p.normal
        if pred(c.x, c.y, c.z, n.x, n.y, n.z):
            p.material_index = idx


def wheel_arch_cutters(axle_y, axle_z, radius, half_track, depth=0.62, mat_name='dark'):
    """Two cylinders (one per side) that carve wheel wells through the body sides."""
    cutters = []
    for sx in (-1, 1):
        bm = bmesh.new()
        bmesh.ops.create_cone(bm, cap_ends=True, segments=28, radius1=radius, radius2=radius, depth=depth)
        # cone is along Z -> rotate so the axis is along X
        R = Matrix.Rotation(math.radians(90), 4, 'Y')
        T = Matrix.Translation((sx * (half_track - depth * 0.5 + 0.30), axle_y, axle_z))
        for v in bm.verts:
            v.co = T @ (R @ v.co)
        mesh = bpy.data.meshes.new('cutter')
        bm.to_mesh(mesh)
        bm.free()
        ob = bpy.data.objects.new('cutter', mesh)
        bpy.context.scene.collection.objects.link(ob)
        mesh.materials.append(mat(mat_name))
        cutters.append(ob)
    return cutters


# ----------------------------------------------------------------------------
# exporter: objects in the scene -> compact binary parts (base64)
# ----------------------------------------------------------------------------
GAME_PARTS = ('paint', 'accent', 'carbon', 'glass', 'chrome', 'dark', 'headlight', 'taillight', 'nitro',
              'tire', 'rim', 'disc', 'caliper', 'barrel')


def _to_game(p):
    return (-p[0], p[2], p[1])


def _to_game_n(n):
    return (-n[0], n[2], n[1])


def export_objects(objs, origin=(0.0, 0.0, 0.0)):
    """
    Collects triangles from objects, grouped by material slot name.
    Returns {part: {'verts': [...], 'normals': [...], 'uvs': [...], 'indices': [...]}} with per-loop split vertices.
    """
    deps = bpy.context.evaluated_depsgraph_get()
    parts = {}
    ox, oy, oz = origin
    for ob in objs:
        if ob.type != 'MESH':
            continue
        eo = ob.evaluated_get(deps)
        me = eo.to_mesh()
        me.calc_loop_triangles()
        mw = ob.matrix_world
        nm = mw.to_3x3().inverted().transposed()
        # loop normals from evaluated mesh
        try:
            ln = me.corner_normals
            has_ln = len(ln) == len(me.loops)
        except Exception:
            has_ln = False
        slots = [m.name for m in me.materials] if me.materials else ['paint']
        for lt in me.loop_triangles:
            p = me.polygons[lt.polygon_index]
            mname = slots[p.material_index] if p.material_index < len(slots) else 'paint'
            if mname not in GAME_PARTS:
                # map unknown slots to nearest semantic part
                mname = 'paint' if mname.startswith('paint') else 'carbon'
            part = parts.setdefault(mname, {'verts': [], 'normals': [], 'uvs': [], 'indices': [], 'count': 0})
            pol_n = (nm @ lt.normal).normalized()
            ax, ay, az = abs(pol_n.x), abs(pol_n.y), abs(pol_n.z)
            for li in lt.loops:
                vi = me.loops[li].vertex_index
                co = mw @ me.vertices[vi].co
                co = Vector((co.x - ox, co.y - oy, co.z - oz))
                if has_ln:
                    nrm = (nm @ Vector(ln[li].vector)).normalized()
                else:
                    nrm = pol_n
                # box-projected UVs in metres
                if az >= ax and az >= ay:
                    uv = (co.x, co.y)
                elif ax >= ay:
                    uv = (co.y, co.z)
                else:
                    uv = (co.x, co.z)
                g = _to_game(co)
                gn = _to_game_n(nrm)
                part['verts'].append((g[0], g[1], g[2]))
                part['normals'].append((gn[0], gn[1], gn[2]))
                part['uvs'].append(uv)
            part['indices'].append((part['count'], part['count'] + 1, part['count'] + 2))
            part['count'] += 3
        eo.to_mesh_clear()
    return parts


def _pack_arrays(verts, normals, uvs, indices):
    n = len(verts)
    assert n <= 65535, 'too many vertices for uint16 indices: %d' % n
    xs = [v[0] for v in verts]
    ys = [v[1] for v in verts]
    zs = [v[2] for v in verts]
    lo = (min(xs), min(ys), min(zs))
    hi = (max(xs), max(ys), max(zs))
    ctr = [(lo[i] + hi[i]) * 0.5 for i in range(3)]
    half = [max(hi[i] - lo[i], 1e-4) * 0.5 for i in range(3)]
    buf = bytearray()
    buf += struct.pack('<II', n, len(indices) * 3)
    buf += struct.pack('<6f', ctr[0], ctr[1], ctr[2], half[0], half[1], half[2])
    for v in verts:
        for i in range(3):
            q = int(round((v[i] - ctr[i]) / half[i] * 32767.0))
            q = max(-32767, min(32767, q))
            buf += struct.pack('<h', q)
    for nr in normals:
        for i in range(3):
            q = int(round(nr[i] * 127.0))
            q = max(-127, min(127, q))
            buf += struct.pack('<b', q)
        buf += struct.pack('<B', 0)
    for uv in uvs:
        for i in range(2):
            q = int(round(uv[i] * 2048.0))   # +-16 m range, 0.5 mm precision
            q = max(-32767, min(32767, q))
            buf += struct.pack('<h', q)
    for tri in indices:
        buf += struct.pack('<HHH', tri[0], tri[1], tri[2])
    return base64.b64encode(bytes(buf)).decode('ascii'), n, len(indices)


def pack_parts(parts, dedup=True):
    """parts from export_objects -> {part: {b64, verts, tris}}"""
    out = {}
    for mname, p in parts.items():
        if not p['verts']:
            continue
        verts, normals, uvs, indices = p['verts'], p['normals'], p['uvs'], p['indices']
        if dedup:
            key_map = {}
            nv, nn, nu, ni = [], [], [], []
            remap = []
            for i in range(len(verts)):
                k = (round(verts[i][0], 3), round(verts[i][1], 3), round(verts[i][2], 3),
                     round(normals[i][0], 2), round(normals[i][1], 2), round(normals[i][2], 2),
                     round(uvs[i][0], 3), round(uvs[i][1], 3))
                j = key_map.get(k)
                if j is None:
                    j = len(nv)
                    key_map[k] = j
                    nv.append(verts[i]); nn.append(normals[i]); nu.append(uvs[i])
                remap.append(j)
            for tri in indices:
                ni.append((remap[tri[0]], remap[tri[1]], remap[tri[2]]))
            verts, normals, uvs, indices = nv, nn, nu, ni
        # split if > 65535 verts
        b64, n, tris = _pack_arrays(verts, normals, uvs, indices)
        out[mname] = {'b64': b64, 'verts': n, 'tris': tris // 3}
    return out


def mirror_x_objects(objs):
    """Mirror meshes across the YZ plane and keep face winding (used for wheel assets, which the exporter's
    (-x, z, y) rotation would otherwise flip so their open face ends up pointing inboard)."""
    for ob in objs:
        bm = bmesh.new()
        bm.from_mesh(ob.data)
        for v in bm.verts:
            v.co.x = -v.co.x
        bmesh.ops.reverse_faces(bm, faces=bm.faces[:])
        bm.to_mesh(ob.data)
        bm.free()
        ob.data.update()


def export_asset(objs, origin=(0.0, 0.0, 0.0)):
    parts = export_objects(objs, origin)
    packed = pack_parts(parts)
    return packed


def asset_stats(asset):
    return {k: (v['verts'], v['tris'], len(v['b64'])) for k, v in asset.items()}
