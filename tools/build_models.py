"""Build Dusk Harbor vehicle & landmark assets in Blender and export them as a JS mesh library.

Run:  blender -b --python tools/build_models.py
Output: dusk-harbor/js/models_blender.js  (window.BLENDER_MODELS = {...})
Coordinates: Blender (X right, Y forward, Z up) -> game (X right, Y up, Z forward).

Vehicles are built from lofted body shells, a separate greenhouse (cabin) loft with
flush glazing assigned per-face, lathe-profiled tyres, multi-spoke alloy wheels and
separate trim / lamp parts.  This keeps silhouettes smooth and curved instead of
reading as stacked boxes.
"""
import bpy
import bmesh
import math
import json
import os
from mathutils import Matrix

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'dusk-harbor', 'js', 'models_blender.js')
PI = math.pi
TAU = PI * 2.0


# ------------------------------------------------------------------ utils
def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    for coll in (bpy.data.meshes, bpy.data.objects, bpy.data.materials):
        for item in list(coll):
            try:
                coll.remove(item)
            except Exception:
                pass


def get_mat(name):
    m = bpy.data.materials.get(name)
    if m is None:
        m = bpy.data.materials.new(name)
    return m


def finish_bm(name, bm, mat, bevel=0.0, segments=2, smooth_angle=46):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if bevel > 0:
        try:
            bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel, offset_type='OFFSET',
                            segments=segments, profile=0.5, affect='EDGES', clamp_overlap=True)
        except Exception as e:
            print('bevel skipped:', e)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(obj)
    obj['part'] = mat
    # smooth shading with sharp edges by angle
    for p in me.polygons:
        p.use_smooth = True
    try:
        me.set_sharp_from_angle(angle=math.radians(smooth_angle))
    except Exception:
        pass
    return obj


def make_mesh_obj(name, verts, faces, mat_names, face_mat=None, smooth_angle=48, bevel=0.0, bevel_seg=1):
    """Create a mesh object with real material slots (so one object can mix paint/glass)."""
    bm = bmesh.new()
    bv = [bm.verts.new(v) for v in verts]
    bm.verts.ensure_lookup_table()
    for fi, f in enumerate(faces):
        try:
            bf = bm.faces.new([bv[i] for i in f])
        except ValueError:
            continue
        if face_mat is not None:
            bf.material_index = int(face_mat[fi])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if bevel > 0:
        try:
            bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel, offset_type='OFFSET',
                            segments=bevel_seg, profile=0.5, affect='EDGES', clamp_overlap=True)
        except Exception as e:
            print('bevel skipped:', e)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(obj)
    for mn in mat_names:
        me.materials.append(get_mat(mn))
    for p in me.polygons:
        p.use_smooth = True
    try:
        me.set_sharp_from_angle(angle=math.radians(smooth_angle))
    except Exception:
        pass
    obj['part'] = mat_names[0]
    return obj


def box(name, mat, center, size, bevel=0.05, seg=2, rot=None):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=size, verts=bm.verts)
    if rot is not None:
        bmesh.ops.rotate(bm, cent=(0, 0, 0), matrix=rot, verts=bm.verts)
    bmesh.ops.translate(bm, vec=center, verts=bm.verts)
    return finish_bm(name, bm, mat, bevel, seg)


def prism(name, mat, verts, faces, bevel=0.04, seg=2):
    bm = bmesh.new()
    vs = [bm.verts.new(v) for v in verts]
    for f in faces:
        try:
            bm.faces.new([vs[i] for i in f])
        except Exception:
            pass
    return finish_bm(name, bm, mat, bevel, seg)


def cyl(name, mat, center, radius, depth, axis='Z', segments=20, bevel=0.015, radius2=None):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segments,
                          radius1=radius, radius2=radius if radius2 is None else radius2, depth=depth)
    if axis == 'X':
        bmesh.ops.rotate(bm, cent=(0, 0, 0), matrix=Matrix.Rotation(math.radians(90), 3, 'Y'), verts=bm.verts)
    elif axis == 'Y':
        bmesh.ops.rotate(bm, cent=(0, 0, 0), matrix=Matrix.Rotation(math.radians(90), 3, 'X'), verts=bm.verts)
    bmesh.ops.translate(bm, vec=center, verts=bm.verts)
    return finish_bm(name, bm, mat, bevel, 1)


def sphere(name, mat, center, radius, scale=(1, 1, 1), segs=16, rings=10):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=segs, v_segments=rings, radius=radius)
    bmesh.ops.scale(bm, vec=scale, verts=bm.verts)
    bmesh.ops.translate(bm, vec=center, verts=bm.verts)
    return finish_bm(name, bm, mat, 0.0)


def ellipsoid(name, mat, center, radii, segs=18, rings=12, rot_x=0.0):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=segs, v_segments=rings, radius=1.0)
    bmesh.ops.scale(bm, vec=radii, verts=bm.verts)
    if rot_x:
        bmesh.ops.rotate(bm, cent=(0, 0, 0), matrix=Matrix.Rotation(rot_x, 3, 'X'), verts=bm.verts)
    bmesh.ops.translate(bm, vec=center, verts=bm.verts)
    return finish_bm(name, bm, mat, 0.0)


def lathe_x(name, mat, center, profile, segments=28, smooth_angle=70):
    """Revolve a closed (x_offset, radius) profile around the X axis."""
    cx, cy, cz = center
    verts = []
    faces = []
    n = len(profile)
    for k in range(segments):
        a = TAU * k / segments
        ca, sa = math.cos(a), math.sin(a)
        for (u, rad) in profile:
            verts.append((cx + u, cy + rad * ca, cz + rad * sa))
    for k in range(segments):
        k2 = (k + 1) % segments
        for p in range(n):
            p2 = (p + 1) % n
            faces.append((k * n + p, k * n + p2, k2 * n + p2, k2 * n + p))
    return make_mesh_obj(name, verts, faces, [mat], smooth_angle=smooth_angle)


# ------------------------------------------------------------------ smooth profile helpers
def subdivide_keys(keys, fields, sub=3):
    """Non-uniform Catmull-Rom/Hermite resample of keyed profiles.

    keys: list of dicts sorted by 'y' (ascending).  Returns (stations, segment_specs).
    Each interval inherits top/side material metadata from its starting key.
    """
    n = len(keys)
    tangents = {f: [] for f in fields}
    for f in fields:
        arr = tangents[f]
        for i in range(n):
            if i == 0:
                dy = keys[1]['y'] - keys[0]['y']
                arr.append((keys[1][f] - keys[0][f]) / dy if abs(dy) > 1e-6 else 0.0)
            elif i == n - 1:
                dy = keys[-1]['y'] - keys[-2]['y']
                arr.append((keys[-1][f] - keys[-2][f]) / dy if abs(dy) > 1e-6 else 0.0)
            else:
                dy = keys[i + 1]['y'] - keys[i - 1]['y']
                arr.append((keys[i + 1][f] - keys[i - 1][f]) / dy if abs(dy) > 1e-6 else 0.0)
    out = [dict(keys[0])]
    specs = []
    for i in range(n - 1):
        k0, k1 = keys[i], keys[i + 1]
        h = k1['y'] - k0['y']
        for s in range(1, sub):
            t = s / sub
            h00 = 2 * t ** 3 - 3 * t ** 2 + 1
            h10 = t ** 3 - 2 * t ** 2 + t
            h01 = -2 * t ** 3 + 3 * t ** 2
            h11 = t ** 3 - t ** 2
            d = {'y': k0['y'] + t * h}
            for f in fields:
                d[f] = h00 * k0[f] + h10 * h * tangents[f][i] + h01 * k1[f] + h11 * h * tangents[f][i + 1]
            out.append(d)
        out.append(dict(k1))
        for _ in range(sub):
            specs.append({'top': k0.get('top'), 'side': k0.get('side')})
    return out, specs


def profile_at(keys, y):
    """Linear interpolation of the raw body keys (y, hw, zb, zt)."""
    if y <= keys[0][0]:
        return keys[0][1], keys[0][2], keys[0][3]
    if y >= keys[-1][0]:
        return keys[-1][1], keys[-1][2], keys[-1][3]
    for i in range(len(keys) - 1):
        y0, hw0, zb0, zt0 = keys[i]
        y1, hw1, zb1, zt1 = keys[i + 1]
        if y0 <= y <= y1:
            t = (y - y0) / max(1e-6, y1 - y0)
            return hw0 + (hw1 - hw0) * t, zb0 + (zb1 - zb0) * t, zt0 + (zt1 - zt0) * t
    return keys[-1][1], keys[-1][2], keys[-1][3]


def surface_top(keys, y, x, power=4.8):
    hw, zb, zt = profile_at(keys, y)
    q = min(1.0, abs(x) / max(1e-5, hw))
    zc = (zb + zt) * 0.5
    hz = (zt - zb) * 0.5
    return zc + hz * (max(0.0, 1.0 - q ** power) ** (1.0 / power))


def surface_side(keys, y, z, power=4.8):
    hw, zb, zt = profile_at(keys, y)
    zc = (zb + zt) * 0.5
    hz = (zt - zb) * 0.5
    s = min(1.0, abs(z - zc) / max(1e-5, hz))
    return hw * (max(0.0, 1.0 - s ** power) ** (1.0 / power))


# ------------------------------------------------------------------ loft builders
def build_body(name, keys, power=4.8, sub=3, N=28, mat='paint'):
    """Loft a rounded-box superellipse cross-section along Y."""
    stations, _ = subdivide_keys([{'y': k[0], 'hw': k[1], 'zb': k[2], 'zt': k[3]} for k in keys],
                                 ['hw', 'zb', 'zt'], sub=sub)
    ys = [s['y'] for s in stations]
    rings = []
    exp = 2.0 / power
    for s in stations:
        hw, zb, zt = s['hw'], s['zb'], s['zt']
        zc = (zb + zt) * 0.5
        hz = (zt - zb) * 0.5
        ring = []
        for k in range(N):
            a = TAU * k / N
            c, sn = math.cos(a), math.sin(a)
            ring.append((hw * math.copysign(abs(c) ** exp, c), zc + hz * math.copysign(abs(sn) ** exp, sn)))
        rings.append(ring)
    verts = []
    for i, ring in enumerate(rings):
        for (x, z) in ring:
            verts.append((x, ys[i], z))
    faces = []
    fm = []
    for i in range(len(ys) - 1):
        for j in range(N):
            a = i * N + j
            b = i * N + (j + 1) % N
            c = (i + 1) * N + (j + 1) % N
            d = (i + 1) * N + j
            faces.append((a, b, c, d))
            fm.append(0)
    faces.append(tuple(range(N)))
    fm.append(0)
    base = (len(ys) - 1) * N
    faces.append(tuple(base + j for j in reversed(range(N))))
    fm.append(0)
    return make_mesh_obj(name, verts, faces, [mat], face_mat=fm, smooth_angle=52)


def cabin_ring(st):
    wb, wt, z0, z1 = st['wb'], st['wt'], st['z0'], st['z1']
    h = max(0.02, z1 - z0)
    ws = wt + (wb - wt) * 0.30
    zs = z1 - h * 0.11
    zr = z1 - h * 0.035
    zc = z1 + h * 0.012
    zmid = z1 + (zc - z1) * 0.6
    return [
        (-wb, z0),
        (-ws, zs),
        (-wt, zr),
        (-wt * 0.55, zmid),
        (0.0, zc),
        (wt * 0.55, zmid),
        (wt, zr),
        (ws, zs),
        (wb, z0),
        (wb * 0.55, z0 - 0.008),
        (0.0, z0 - 0.012),
        (-wb * 0.55, z0 - 0.008),
    ]


def build_cabin(name, keys, sub=3):
    """Greenhouse loft; per-face materials: glass windshield/side windows/rear window."""
    stations, specs = subdivide_keys(keys, ['wb', 'wt', 'z0', 'z1'], sub=sub)
    ys = [s['y'] for s in stations]
    rings = [cabin_ring(s) for s in stations]
    N = 12
    verts = []
    for i, ring in enumerate(rings):
        for (x, z) in ring:
            verts.append((x, ys[i], z))
    faces = []
    fm = []

    def seg_mat(i, j):
        spec = specs[i] if i < len(specs) else {}
        if j in (2, 3, 4, 5) and spec.get('top') == 'glass':
            return 1
        if j in (0, 7) and spec.get('side') == 'glass':
            return 1
        return 0

    for i in range(len(ys) - 1):
        for j in range(N):
            a = i * N + j
            b = i * N + (j + 1) % N
            c = (i + 1) * N + (j + 1) % N
            d = (i + 1) * N + j
            faces.append((a, b, c, d))
            fm.append(seg_mat(i, j))
    faces.append(tuple(range(N)))
    fm.append(0)
    base = (len(ys) - 1) * N
    faces.append(tuple(base + j for j in reversed(range(N))))
    fm.append(0)
    return make_mesh_obj(name, verts, faces, ['paint', 'glass'], face_mat=fm, smooth_angle=46)


# ------------------------------------------------------------------ wheels
def add_wheel(parts, wy, r, width, side, body_hw, rim_mat='rimAlloy', spokes=5, twin=False, spoke_off=0.0, rim_ratio=0.68):
    """Wheel with lathe tyre, recessed alloy rim, twin/single spokes and a dark arch plug."""
    hw = width / 2.0
    cx = side * (body_hw + 0.045 - hw)
    rr = r * rim_ratio
    # dark wheel-well plug behind the wheel (visible as a thin arch ring)
    parts.append(cyl('wheelwell', 'trim', (side * (body_hw + 0.006 - 0.06), wy, r),
                     r + 0.058, 0.12, axis='X', segments=26, bevel=0.02))
    # tyre cross-section (low-profile-ish sidewall, closed loop around tread + bead)
    ri = rr
    sw = r - ri
    tp = [
        (-hw * 0.50, ri), (-hw * 0.88, ri + sw * 0.25), (-hw, ri + sw * 0.55),
        (-hw * 0.96, ri + sw * 0.82), (-hw * 0.74, r * 0.975), (-hw * 0.48, r),
        (hw * 0.48, r), (hw * 0.74, r * 0.975), (hw * 0.96, ri + sw * 0.82),
        (hw, ri + sw * 0.55), (hw * 0.88, ri + sw * 0.25), (hw * 0.50, ri),
    ]
    parts.append(lathe_x('tire', 'tire', (cx, wy, r), tp, segments=32, smooth_angle=70))
    # rim outer lip ring (sits just behind the outer tyre sidewall so the dish is visible)
    s = side
    lip = [
        (s * hw * 0.60, rr * 0.88), (s * hw * 0.86, rr * 0.88), (s * hw * 0.92, rr * 0.82),
        (s * hw * 0.84, rr * 0.76), (s * hw * 0.62, rr * 0.76), (s * hw * 0.58, rr * 0.79),
    ]
    if s < 0:
        lip = list(reversed(lip))
    parts.append(lathe_x('rim_lip', rim_mat, (cx, wy, r), lip, segments=32, smooth_angle=60))
    # brake disc behind the spokes
    parts.append(cyl('brake_disc', 'brakeDisc', (cx - s * hw * 0.04, wy, r),
                     rr * 0.80, 0.028, axis='X', segments=24, bevel=0.006))
    # brake caliper (dark, glimpsed through spokes)
    ca = 0.55
    parts.append(box('caliper', 'trim',
                     (cx + s * hw * 0.34, wy - rr * 0.62 * math.sin(ca), r + rr * 0.62 * math.cos(ca)),
                     (0.065, rr * 0.26, rr * 0.30), bevel=0.02, seg=1, rot=Matrix.Rotation(ca, 3, 'X')))
    # spokes
    angles = [spoke_off + k * TAU / spokes for k in range(spokes)]
    if twin:
        angs = []
        for a in angles:
            angs.extend([a - 0.20, a + 0.20])
    else:
        angs = angles
    rad_in, rad_out = rr * 0.12, rr * 0.89
    rad_mid, rad_len = (rad_in + rad_out) * 0.5, rad_out - rad_in
    tang = rr * (0.105 if twin else 0.19)
    for a in angs:
        ax = cx + s * hw * 0.60
        sy = wy - rad_mid * math.sin(a)
        sz = r + rad_mid * math.cos(a)
        parts.append(box('spoke', rim_mat, (ax, sy, sz), (0.046, tang, rad_len),
                         bevel=0.012, seg=1, rot=Matrix.Rotation(a, 3, 'X')))
    # hub + centre cap
    parts.append(cyl('hub', rim_mat, (cx + s * hw * 0.67, wy, r), rr * 0.26, 0.06, axis='X', segments=20, bevel=0.014))
    parts.append(cyl('cap', 'chrome', (cx + s * hw * 0.73, wy, r), rr * 0.12, 0.028, axis='X', segments=16, bevel=0.006))


def add_mirror(parts, sx, x_base, y, z, mat='paint', scale=1.0):
    """Door mirror: short dark stalk + painted aerodynamic cap + reflective glass face."""
    parts.append(box('mirror_stalk', 'trim', (sx * (x_base + 0.035 * scale), y, z - 0.01),
                     (0.10 * scale, 0.07 * scale, 0.045 * scale), bevel=0.015, seg=1))
    parts.append(ellipsoid('mirror_cap', mat, (sx * (x_base + 0.135 * scale), y, z + 0.025),
                            (0.115 * scale, 0.062 * scale, 0.045 * scale)))
    # glass face on the rear side of the cap
    parts.append(ellipsoid('mirror_glass', 'glass', (sx * (x_base + 0.135 * scale), y - 0.047 * scale, z + 0.025),
                            (0.090 * scale, 0.020 * scale, 0.034 * scale), segs=14, rings=8))


# ------------------------------------------------------------------ sedan / taxi
def build_sedan(paint_mat='paint', taxi=False):
    O = []
    body_keys = [
        (-2.27, 0.77, 0.29, 0.79),
        (-2.18, 0.84, 0.26, 0.84),
        (-2.02, 0.895, 0.23, 0.89),
        (-1.72, 0.92, 0.20, 0.93),
        (-1.20, 0.93, 0.18, 0.955),
        (-0.30, 0.93, 0.18, 0.96),
        (0.60, 0.93, 0.18, 0.96),
        (1.15, 0.925, 0.18, 0.945),
        (1.62, 0.915, 0.19, 0.91),
        (1.95, 0.895, 0.21, 0.87),
        (2.15, 0.85, 0.24, 0.825),
        (2.27, 0.77, 0.28, 0.78),
    ]
    O.append(build_body('body', body_keys, power=4.9, sub=3, N=28, mat=paint_mat))

    cabin_keys = [
        # y, wb, wt, z0, z1, top_mat, side_mat (applies to the interval ending at the next key)
        {'y': 0.82, 'wb': 0.845, 'wt': 0.795, 'z0': 0.94, 'z1': 0.968, 'top': 'glass', 'side': 'paint'},
        {'y': 0.60, 'wb': 0.850, 'wt': 0.735, 'z0': 0.94, 'z1': 1.105, 'top': 'glass', 'side': 'paint'},
        {'y': 0.34, 'wb': 0.855, 'wt': 0.675, 'z0': 0.94, 'z1': 1.305, 'top': 'glass', 'side': 'glass'},
        {'y': 0.08, 'wb': 0.860, 'wt': 0.655, 'z0': 0.94, 'z1': 1.420, 'top': 'paint', 'side': 'glass'},
        {'y': -0.22, 'wb': 0.860, 'wt': 0.648, 'z0': 0.94, 'z1': 1.445, 'top': 'paint', 'side': 'paint'},
        {'y': -0.34, 'wb': 0.860, 'wt': 0.645, 'z0': 0.94, 'z1': 1.445, 'top': 'paint', 'side': 'glass'},
        {'y': -0.88, 'wb': 0.855, 'wt': 0.640, 'z0': 0.94, 'z1': 1.430, 'top': 'paint', 'side': 'paint'},
        {'y': -1.06, 'wb': 0.848, 'wt': 0.662, 'z0': 0.94, 'z1': 1.345, 'top': 'glass', 'side': 'paint'},
        {'y': -1.28, 'wb': 0.840, 'wt': 0.708, 'z0': 0.94, 'z1': 1.200, 'top': 'glass', 'side': 'paint'},
        {'y': -1.46, 'wb': 0.830, 'wt': 0.762, 'z0': 0.94, 'z1': 1.040, 'top': 'glass', 'side': 'paint'},
        {'y': -1.56, 'wb': 0.820, 'wt': 0.790, 'z0': 0.94, 'z1': 0.968, 'top': 'glass', 'side': 'paint'},
    ]
    O.append(build_cabin('cabin', cabin_keys, sub=3))

    # wheels + subtle painted fender lips
    for sy in (1.36, -1.36):
        for sx in (-1, 1):
            add_wheel(O, sy, 0.335, 0.235, sx, 0.93, rim_mat='rimAlloy', spokes=5, twin=True, spoke_off=0.15, rim_ratio=0.69)

    # front fascia
    O.append(box('front_intake', 'trim', (0, 2.268, 0.40), (1.28, 0.035, 0.11), bevel=0.022, seg=2))
    O.append(box('grille_back', 'trim', (0, 2.270, 0.585), (0.76, 0.035, 0.13), bevel=0.02, seg=1))
    O.append(box('grille_bar', 'chrome', (0, 2.292, 0.625), (0.72, 0.022, 0.032), bevel=0.008, seg=1))
    O.append(ellipsoid('badge', 'chrome', (0, 2.292, 0.585), (0.045, 0.02, 0.045), segs=14, rings=8))
    for sx in (-1, 1):
        O.append(ellipsoid('headlight', 'lightsFront', (sx * 0.555, 2.268, 0.70),
                            (0.185, 0.045, 0.058), segs=18, rings=10))
        O.append(box('drl', 'lightsFront', (sx * 0.555, 2.28, 0.635), (0.30, 0.018, 0.022), bevel=0.006, seg=1))
        O.append(ellipsoid('taillight', 'lightsRear', (sx * 0.555, -2.268, 0.70),
                            (0.175, 0.04, 0.055), segs=18, rings=10))
    O.append(box('front_lip', 'trim', (0, 2.255, 0.325), (1.62, 0.10, 0.045), bevel=0.025, seg=2))
    O.append(box('rear_valance', 'trim', (0, -2.255, 0.36), (1.46, 0.09, 0.085), bevel=0.03, seg=2))
    O.append(box('rear_chrome', 'chrome', (0, -2.282, 0.635), (0.70, 0.02, 0.026), bevel=0.008, seg=1))
    O.append(box('plate_rear', 'rimAlloy', (0, -2.286, 0.55), (0.42, 0.02, 0.115), bevel=0.01, seg=1))
    O.append(box('plate_front', 'rimAlloy', (0, 2.288, 0.49), (0.42, 0.02, 0.105), bevel=0.01, seg=1))
    O.append(cyl('exhaust', 'chrome', (0.47, -2.315, 0.275), 0.045, 0.15, axis='Y', segments=16, bevel=0.012))

    # side details
    for sx in (-1, 1):
        O.append(box('handle_f', 'chrome', (sx * 0.918, 0.02, 0.868), (0.028, 0.145, 0.026), bevel=0.008, seg=1))
        O.append(box('handle_r', 'chrome', (sx * 0.918, -0.78, 0.868), (0.028, 0.145, 0.026), bevel=0.008, seg=1))
        O.append(box('sill', 'trim', (sx * 0.853, 0.0, 0.235), (0.055, 2.28, 0.075), bevel=0.02, seg=1))
        add_mirror(O, sx, 0.93, 0.59, 0.955, mat=paint_mat, scale=0.95)

    # roof antenna fin
    O.append(ellipsoid('sharkfin', paint_mat, (0, -1.06, 1.47), (0.035, 0.095, 0.06), segs=12, rings=8))

    if taxi:
        roof_z = 1.447
        O.append(box('roofsign_base', 'trim', (0, -0.37, roof_z + 0.018), (0.66, 0.27, 0.038), bevel=0.014, seg=1))
        O.append(box('roofsign', 'taxiSign', (0, -0.37, roof_z + 0.105), (0.56, 0.22, 0.14), bevel=0.04, seg=2))
        for sx in (-1, 1):
            # taxi checker belt stripe and roof side marker
            O.append(box('taxi_stripe', 'trim', (sx * 0.925, 0.0, 0.74), (0.022, 2.85, 0.075), bevel=0.008, seg=1))
    return O


# ------------------------------------------------------------------ sports coupe
def build_sports():
    O = []
    body_keys = [
        (-2.24, 0.74, 0.30, 0.70),
        (-2.16, 0.84, 0.26, 0.77),
        (-2.00, 0.92, 0.22, 0.84),
        (-1.70, 0.975, 0.19, 0.895),
        (-1.20, 0.99, 0.17, 0.905),
        (-0.20, 0.99, 0.16, 0.905),
        (0.62, 0.985, 0.16, 0.905),
        (1.15, 0.97, 0.17, 0.885),
        (1.66, 0.955, 0.19, 0.845),
        (1.98, 0.925, 0.22, 0.79),
        (2.15, 0.86, 0.25, 0.735),
        (2.24, 0.77, 0.29, 0.68),
    ]
    O.append(build_body('body', body_keys, power=4.7, sub=3, N=28, mat='paint'))

    cabin_keys = [
        {'y': 0.74, 'wb': 0.870, 'wt': 0.805, 'z0': 0.88, 'z1': 0.902, 'top': 'glass', 'side': 'paint'},
        {'y': 0.48, 'wb': 0.875, 'wt': 0.720, 'z0': 0.88, 'z1': 1.045, 'top': 'glass', 'side': 'paint'},
        {'y': 0.20, 'wb': 0.880, 'wt': 0.640, 'z0': 0.88, 'z1': 1.190, 'top': 'glass', 'side': 'glass'},
        {'y': -0.05, 'wb': 0.880, 'wt': 0.610, 'z0': 0.88, 'z1': 1.275, 'top': 'paint', 'side': 'glass'},
        {'y': -0.32, 'wb': 0.880, 'wt': 0.600, 'z0': 0.88, 'z1': 1.295, 'top': 'paint', 'side': 'glass'},
        {'y': -0.46, 'wb': 0.880, 'wt': 0.600, 'z0': 0.88, 'z1': 1.290, 'top': 'paint', 'side': 'paint'},
        {'y': -0.60, 'wb': 0.878, 'wt': 0.603, 'z0': 0.88, 'z1': 1.280, 'top': 'paint', 'side': 'glass'},
        {'y': -0.98, 'wb': 0.872, 'wt': 0.640, 'z0': 0.88, 'z1': 1.215, 'top': 'paint', 'side': 'paint'},
        {'y': -1.14, 'wb': 0.868, 'wt': 0.675, 'z0': 0.88, 'z1': 1.145, 'top': 'glass', 'side': 'paint'},
        {'y': -1.38, 'wb': 0.860, 'wt': 0.730, 'z0': 0.88, 'z1': 1.005, 'top': 'glass', 'side': 'paint'},
        {'y': -1.62, 'wb': 0.840, 'wt': 0.785, 'z0': 0.88, 'z1': 0.905, 'top': 'glass', 'side': 'paint'},
    ]
    O.append(build_cabin('cabin', cabin_keys, sub=3))

    for sy, r in ((1.38, 0.335), (-1.34, 0.350)):
        for sx in (-1, 1):
            add_wheel(O, sy, r, 0.265, sx, 0.99, rim_mat='rimBronze', spokes=5, twin=True, spoke_off=0.12, rim_ratio=0.72)

    # front splitter + intakes
    O.append(box('splitter', 'trim', (0, 2.235, 0.30), (1.88, 0.17, 0.038), bevel=0.02, seg=2))
    O.append(box('front_intake', 'trim', (0, 2.228, 0.435), (0.98, 0.04, 0.115), bevel=0.025, seg=2))
    for sx in (-1, 1):
        O.append(box('side_intake_f', 'trim', (sx * 0.67, 2.228, 0.43), (0.22, 0.04, 0.095), bevel=0.025, seg=1))
        O.append(ellipsoid('headlight', 'lightsFront', (sx * 0.585, 2.232, 0.575),
                            (0.205, 0.045, 0.048), segs=18, rings=10))
        O.append(box('headlight_trim', 'trim', (sx * 0.585, 2.222, 0.575), (0.48, 0.03, 0.115), bevel=0.02, seg=1))
        # rear round lamps on a dark panel
        O.append(cyl('taillight', 'lightsRear', (sx * 0.56, -2.258, 0.635), 0.078, 0.035, axis='Y', segments=20, bevel=0.012))
        O.append(box('handle', 'chrome', (sx * 0.962, -0.10, 0.805), (0.025, 0.13, 0.024), bevel=0.007, seg=1))
        O.append(box('side_vent', 'trim', (sx * (surface_side(body_keys, -0.62, 0.58) + 0.002), -0.62, 0.58),
                     (0.028, 0.34, 0.095), bevel=0.018, seg=1))
        add_mirror(O, sx, 0.985, 0.47, 0.905, mat='paint', scale=0.95)

    O.append(box('rear_panel', 'trim', (0, -2.245, 0.635), (0.90, 0.035, 0.165), bevel=0.025, seg=2))
    O.append(box('diffuser', 'trim', (0, -2.235, 0.305), (1.80, 0.14, 0.085), bevel=0.025, seg=2))
    for x in (-0.52, -0.18, 0.18, 0.52):
        O.append(box('diffuser_fin', 'trim', (x, -2.255, 0.35), (0.026, 0.11, 0.10), bevel=0.008, seg=1))
    for sx in (-1, 1):
        O.append(cyl('exhaust', 'chrome', (sx * 0.50, -2.30, 0.365), 0.047, 0.13, axis='Y', segments=16, bevel=0.012))
    O.append(box('plate_rear', 'rimAlloy', (0, -2.272, 0.515), (0.38, 0.02, 0.095), bevel=0.01, seg=1))

    # hood vents (sit flush on the hood crown)
    for sx in (-1, 1):
        yv = 1.50
        zv = surface_top(body_keys, yv, sx * 0.27, 4.7)
        O.append(box('hood_vent', 'trim', (sx * 0.27, yv, zv + 0.004), (0.24, 0.34, 0.018),
                     bevel=0.01, seg=1, rot=Matrix.Rotation(math.radians(-7.5), 3, 'X')))
    # side skirts following the lower body surface
    for sx in (-1, 1):
        xs = surface_side(body_keys, 0.0, 0.245, 4.7)
        O.append(box('skirt', 'trim', (sx * (xs + 0.006), 0.0, 0.245), (0.06, 2.60, 0.075), bevel=0.02, seg=1))

    # rear wing (low ducktail-style lip wing close to the deck)
    for sx in (-1, 1):
        O.append(box('wing_strut', 'trim', (sx * 0.58, -1.86, 0.975), (0.055, 0.14, 0.16), bevel=0.02, seg=1))
        O.append(box('wing_end', 'paint', (sx * 0.86, -1.88, 1.075), (0.026, 0.26, 0.085), bevel=0.015, seg=1))
    O.append(box('wing', 'paint', (0, -1.88, 1.085), (1.72, 0.29, 0.044), bevel=0.026, seg=2,
                 rot=Matrix.Rotation(math.radians(-6), 3, 'X')))
    return O


# ------------------------------------------------------------------ cargo van
def build_van():
    O = []
    body_keys = [
        (-2.50, 0.86, 0.30, 0.90),
        (-2.40, 0.94, 0.26, 0.97),
        (-2.15, 0.985, 0.23, 1.05),
        (-1.20, 1.00, 0.20, 1.12),
        (0.0, 1.00, 0.20, 1.16),
        (1.20, 1.00, 0.20, 1.16),
        (1.85, 0.99, 0.21, 1.13),
        (2.25, 0.95, 0.23, 1.02),
        (2.42, 0.88, 0.27, 0.86),
        (2.50, 0.80, 0.31, 0.76),
    ]
    O.append(build_body('body', body_keys, power=5.2, sub=3, N=28, mat='paint'))

    # tall cargo box loft (rounded rectangle cross-section)
    cargo_keys = [
        (-2.49, 0.90, 0.95, 2.00),
        (-2.42, 0.955, 0.90, 2.08),
        (-2.25, 0.985, 0.86, 2.12),
        (0.55, 0.985, 0.86, 2.12),
        (0.70, 0.94, 0.88, 2.04),
    ]
    O.append(build_body('cargo', cargo_keys, power=8.5, sub=3, N=32, mat='paint'))

    # cab greenhouse with big raked windscreen and door windows
    cabin_keys = [
        {'y': 1.76, 'wb': 0.950, 'wt': 0.905, 'z0': 1.08, 'z1': 1.160, 'top': 'glass', 'side': 'paint'},
        {'y': 1.55, 'wb': 0.955, 'wt': 0.855, 'z0': 1.08, 'z1': 1.470, 'top': 'glass', 'side': 'paint'},
        {'y': 1.28, 'wb': 0.960, 'wt': 0.815, 'z0': 1.08, 'z1': 1.860, 'top': 'glass', 'side': 'glass'},
        {'y': 1.04, 'wb': 0.960, 'wt': 0.800, 'z0': 1.08, 'z1': 2.045, 'top': 'paint', 'side': 'glass'},
        {'y': 0.82, 'wb': 0.960, 'wt': 0.800, 'z0': 1.08, 'z1': 2.100, 'top': 'paint', 'side': 'glass'},
        {'y': 0.58, 'wb': 0.950, 'wt': 0.800, 'z0': 1.08, 'z1': 2.085, 'top': 'paint', 'side': 'paint'},
    ]
    O.append(build_cabin('cabin', cabin_keys, sub=3))

    for sy, r in ((1.52, 0.365), (-1.42, 0.365)):
        for sx in (-1, 1):
            add_wheel(O, sy, r, 0.26, sx, 1.0, rim_mat='rimAlloy', spokes=6, twin=False, spoke_off=0.2, rim_ratio=0.66)

    # front fascia
    O.append(box('front_bumper', 'trim', (0, 2.485, 0.36), (1.74, 0.10, 0.17), bevel=0.045, seg=2))
    O.append(box('grille_back', 'trim', (0, 2.502, 0.58), (0.92, 0.035, 0.20), bevel=0.025, seg=1))
    for z in (0.515, 0.58, 0.645):
        O.append(box('grille_bar', 'chrome', (0, 2.522, z), (0.86, 0.02, 0.028), bevel=0.008, seg=1))
    for sx in (-1, 1):
        O.append(ellipsoid('headlight', 'lightsFront', (sx * 0.59, 2.502, 0.675),
                            (0.155, 0.035, 0.075), segs=16, rings=10))
        O.append(box('indicator', 'lightsFront', (sx * 0.735, 2.49, 0.60), (0.07, 0.03, 0.055), bevel=0.012, seg=1))
        # big van mirrors on arms
        O.append(box('mirror_arm', 'trim', (sx * 1.035, 1.46, 1.44), (0.14, 0.055, 0.055), bevel=0.018, seg=1))
        O.append(box('mirror_head', 'trim', (sx * 1.145, 1.43, 1.53), (0.085, 0.13, 0.25), bevel=0.035, seg=2))
        O.append(box('mirror_glass', 'glass', (sx * 1.145, 1.36, 1.53), (0.068, 0.018, 0.21), bevel=0.02, seg=1))
        # cab door handle
        O.append(box('handle', 'chrome', (sx * 0.948, 1.02, 1.24), (0.028, 0.16, 0.03), bevel=0.008, seg=1))
        # vertical rear lamps
        O.append(box('taillight', 'lightsRear', (sx * 0.82, -2.495, 0.86), (0.085, 0.035, 0.42), bevel=0.025, seg=2))
        O.append(box('rear_reflector', 'trim', (sx * 0.70, -2.495, 0.44), (0.16, 0.03, 0.06), bevel=0.012, seg=1))
    O.append(box('plate_front', 'rimAlloy', (0, 2.535, 0.43), (0.44, 0.02, 0.12), bevel=0.01, seg=1))

    # cargo box rear doors
    O.append(box('rear_bumper', 'trim', (0, -2.48, 0.40), (1.82, 0.11, 0.16), bevel=0.04, seg=2))
    O.append(box('door_seam', 'trim', (0, -2.496, 1.50), (0.028, 0.024, 1.06), bevel=0.008, seg=1))
    for sx in (-1, 1):
        O.append(box('rear_door_glass', 'glass', (sx * 0.47, -2.494, 1.73), (0.50, 0.022, 0.34), bevel=0.05, seg=2))
        O.append(box('rear_handle', 'chrome', (sx * 0.09, -2.505, 1.12), (0.035, 0.03, 0.18), bevel=0.01, seg=1))
        O.append(box('hinge', 'trim', (sx * 0.90, -2.492, 1.72), (0.05, 0.035, 0.14), bevel=0.012, seg=1))
        O.append(box('hinge', 'trim', (sx * 0.90, -2.492, 1.12), (0.05, 0.035, 0.14), bevel=0.012, seg=1))
    O.append(box('plate_rear', 'rimAlloy', (0, -2.535, 0.56), (0.44, 0.02, 0.12), bevel=0.01, seg=1))

    # roof ribs + sliding-door seam + side rub strip
    for x in (-0.56, 0.0, 0.56):
        O.append(box('roof_rib', 'trim', (x, -0.86, 2.115), (0.06, 2.55, 0.028), bevel=0.014, seg=1))
    for sx in (-1, 1):
        O.append(box('side_rubstrip', 'trim', (sx * 0.992, -0.85, 1.08), (0.028, 2.55, 0.075), bevel=0.018, seg=1))
        O.append(box('sliding_seam', 'trim', (sx * 0.995, 0.10, 1.52), (0.022, 0.028, 0.88), bevel=0.008, seg=1))
        O.append(box('sliding_seam2', 'trim', (sx * 0.995, -1.02, 1.52), (0.022, 0.028, 0.88), bevel=0.008, seg=1))
    # windscreen wipers
    for sx in (-1, 1):
        O.append(box('wiper', 'trim', (sx * 0.36, 1.63, 1.335), (0.52, 0.03, 0.022), bevel=0.008, seg=1,
                     rot=Matrix.Rotation(math.radians(-50), 3, 'X')))
    return O


# ------------------------------------------------------------------ character (Blender-built player / pedestrian)
def build_vertical(name, mat, bone, keys, power=2.6, N=20, sub=2, smooth_angle=55):
    """Loft an upright rounded cross-section along Blender Z (up).

    keys: list of (z, half_width_x, half_depth_y, center_y).
    Output local space: Blender x = character right/left, y = forward, z = up.
    """
    stations, _ = subdivide_keys(
        [{'y': k[0], 'hw': k[1], 'hd': k[2], 'cy': k[3]} for k in keys],
        ['hw', 'hd', 'cy'], sub=sub)
    zs = [s['y'] for s in stations]
    exp = 2.0 / power
    rings = []
    for s in stations:
        hw, hd, cy = s['hw'], s['hd'], s['cy']
        ring = []
        for k in range(N):
            a = TAU * k / N
            c, sn = math.cos(a), math.sin(a)
            ring.append((hw * math.copysign(abs(c) ** exp, c),
                         cy + hd * math.copysign(abs(sn) ** exp, sn)))
        rings.append(ring)
    verts = []
    for i, ring in enumerate(rings):
        for (x, y) in ring:
            verts.append((x, y, zs[i]))
    faces = []
    if len(zs) > 1:
        for i in range(len(zs) - 1):
            for j in range(N):
                a = i * N + j
                b = i * N + (j + 1) % N
                c = (i + 1) * N + (j + 1) % N
                d = (i + 1) * N + j
                faces.append((a, b, c, d))
    faces.append(tuple(range(N)))
    base = (len(zs) - 1) * N
    faces.append(tuple(base + j for j in reversed(range(N))))
    obj = make_mesh_obj(name, verts, faces, [mat], smooth_angle=smooth_angle)
    obj['bone'] = bone
    return obj


def build_character():
    O = []

    def A(obj, bone):
        obj['bone'] = bone
        O.append(obj)
        return obj

    # ---------------- torso: jacket shell + pelvis + zipper / pockets / collar ----------------
    torso_keys = [
        (0.925, 0.185, 0.114, 0.0),
        (0.955, 0.194, 0.122, 0.0),
        (0.995, 0.188, 0.120, 0.0),
        (1.055, 0.172, 0.112, 0.0),
        (1.140, 0.180, 0.118, 0.0),
        (1.240, 0.200, 0.126, 0.004),
        (1.340, 0.218, 0.135, 0.006),
        (1.420, 0.232, 0.130, 0.004),
        (1.470, 0.218, 0.114, 0.0),
        (1.505, 0.172, 0.093, 0.0),
    ]
    A(build_vertical('jacket_torso', 'jacket', 'torso', torso_keys, power=3.1, N=24, sub=2), 'torso')
    pelvis_keys = [
        (0.845, 0.155, 0.095, 0.0),
        (0.875, 0.178, 0.108, 0.004),
        (0.915, 0.186, 0.114, 0.004),
        (0.955, 0.184, 0.112, 0.0),
        (0.985, 0.174, 0.108, 0.0),
    ]
    A(build_vertical('pelvis', 'pants', 'torso', pelvis_keys, power=3.0, N=18, sub=2), 'torso')

    collar_keys = [
        (1.495, 0.086, 0.094, 0.0),
        (1.535, 0.080, 0.086, -0.002),
        (1.565, 0.070, 0.075, -0.004),
        (1.585, 0.065, 0.069, -0.004),
    ]
    A(build_vertical('jacket_collar', 'jacket', 'torso', collar_keys, power=2.8, N=18, sub=2), 'torso')

    zip_keys = [
        (0.935, 0.0065, 0.0045, 0.121),
        (0.990, 0.0065, 0.0045, 0.120),
        (1.055, 0.0065, 0.0045, 0.113),
        (1.140, 0.0065, 0.0045, 0.119),
        (1.240, 0.0065, 0.0045, 0.133),
        (1.340, 0.0065, 0.0045, 0.142),
        (1.420, 0.0065, 0.0045, 0.137),
        (1.470, 0.0065, 0.0045, 0.119),
        (1.500, 0.0065, 0.0045, 0.099),
        (1.555, 0.0060, 0.0040, 0.083),
        (1.580, 0.0055, 0.0038, 0.066),
    ]
    A(build_vertical('zipper', 'chrome', 'torso', zip_keys, power=2.4, N=8, sub=2), 'torso')
    A(box('zip_pull', 'chrome', (0, 0.135, 1.405), (0.018, 0.014, 0.048), bevel=0.006, seg=1), 'torso')
    for sx in (-1, 1):
        A(box('pocket_welt', 'trim', (sx * 0.108, 0.109, 1.050),
              (0.105, 0.014, 0.020), bevel=0.008, seg=1,
              rot=Matrix.Rotation(sx * 0.45, 3, 'Y')), 'torso')
    A(box('chest_pocket', 'trim', (0.102, 0.124, 1.305),
          (0.072, 0.012, 0.017), bevel=0.006, seg=1,
          rot=Matrix.Rotation(-0.18, 3, 'Y')), 'torso')
    A(box('back_yoke', 'trim', (0, -0.133, 1.385), (0.30, 0.010, 0.014), bevel=0.005, seg=1), 'torso')

    # ---------------- head + hair ----------------
    neck_keys = [
        (1.475, 0.056, 0.060, -0.004),
        (1.535, 0.052, 0.057, -0.004),
        (1.590, 0.055, 0.060, 0.0),
    ]
    A(build_vertical('neck', 'skin', 'head', neck_keys, power=2.4, N=18, sub=2), 'head')
    head_keys = [
        (1.565, 0.060, 0.070, 0.012),
        (1.585, 0.078, 0.087, 0.010),
        (1.615, 0.092, 0.103, 0.006),
        (1.655, 0.100, 0.112, 0.003),
        (1.700, 0.104, 0.116, 0.000),
        (1.745, 0.102, 0.118, -0.004),
        (1.795, 0.095, 0.110, -0.008),
        (1.835, 0.072, 0.085, -0.010),
        (1.855, 0.032, 0.040, -0.010),
    ]
    A(build_vertical('head_skull', 'skin', 'head', head_keys, power=2.15, N=24, sub=2), 'head')
    A(ellipsoid('chin', 'skin', (0, 0.062, 1.586), (0.044, 0.038, 0.030), segs=12, rings=8), 'head')
    A(ellipsoid('nose_bridge', 'skin', (0, 0.112, 1.705), (0.014, 0.026, 0.040), segs=12, rings=8), 'head')
    A(ellipsoid('nose_tip', 'skin', (0, 0.126, 1.676), (0.019, 0.024, 0.022), segs=12, rings=8), 'head')
    for sx in (-1, 1):
        A(ellipsoid('nostril', 'skin', (sx * 0.016, 0.119, 1.668), (0.011, 0.014, 0.011), segs=8, rings=6), 'head')
        A(ellipsoid('ear', 'skin', (sx * 0.102, -0.004, 1.688), (0.014, 0.024, 0.034), segs=10, rings=6), 'head')
        A(ellipsoid('brow', 'hair', (sx * 0.043, 0.110, 1.731), (0.030, 0.010, 0.0055), segs=10, rings=6), 'head')
        A(ellipsoid('eye_white', 'eyeWhite', (sx * 0.043, 0.108, 1.705), (0.019, 0.008, 0.010), segs=10, rings=6), 'head')
        A(ellipsoid('iris', 'hair', (sx * 0.043, 0.115, 1.705), (0.0085, 0.005, 0.0085), segs=8, rings=6), 'head')
        A(ellipsoid('sideburn', 'hair', (sx * 0.095, 0.018, 1.705), (0.013, 0.024, 0.044), segs=8, rings=6), 'head')
    A(ellipsoid('lip_upper', 'lip', (0, 0.109, 1.629), (0.028, 0.008, 0.005), segs=10, rings=6), 'head')
    A(ellipsoid('lip_lower', 'lip', (0, 0.108, 1.620), (0.024, 0.009, 0.0055), segs=10, rings=6), 'head')
    A(ellipsoid('hair_main', 'hair', (0, -0.018, 1.782), (0.109, 0.116, 0.086), segs=18, rings=10), 'head')
    A(ellipsoid('hair_fringe', 'hair', (0.012, 0.072, 1.818), (0.084, 0.055, 0.048), segs=16, rings=8, rot_x=0.22), 'head')
    A(ellipsoid('hair_back', 'hair', (0, -0.086, 1.700), (0.088, 0.052, 0.080), segs=16, rings=8), 'head')

    # ---------------- legs (bones thighL/R, shinL/R; separate mesh per side) ----------------
    for side, sfx in ((1, 'L'), (-1, 'R')):
        thigh_keys = [
            (0.045, 0.080, 0.098, 0.0),
            (0.000, 0.095, 0.112, 0.0),
            (-0.080, 0.092, 0.108, 0.0),
            (-0.170, 0.085, 0.098, 0.0),
            (-0.270, 0.075, 0.088, 0.0),
            (-0.360, 0.067, 0.079, 0.002),
            (-0.425, 0.061, 0.073, 0.004),
            (-0.455, 0.056, 0.066, 0.004),
        ]
        A(build_vertical('thigh_' + sfx, 'pants', 'thigh' + sfx, thigh_keys, power=2.7, N=16, sub=2), 'thigh' + sfx)
        A(box('cargo_pocket_' + sfx, 'pants', (side * 0.074, -0.004, -0.195),
              (0.036, 0.105, 0.125), bevel=0.022, seg=2), 'thigh' + sfx)
        A(box('cargo_flap_' + sfx, 'trim', (side * 0.080, -0.004, -0.138),
              (0.024, 0.110, 0.028), bevel=0.010, seg=1), 'thigh' + sfx)
        A(box('cargo_button_' + sfx, 'chrome', (side * 0.093, 0.022, -0.142),
              (0.012, 0.016, 0.016), bevel=0.005, seg=1), 'thigh' + sfx)

        shin_keys = [
            (0.030, 0.058, 0.070, 0.0),
            (0.000, 0.062, 0.074, 0.0),
            (-0.080, 0.066, 0.080, -0.006),
            (-0.180, 0.067, 0.082, -0.008),
            (-0.280, 0.056, 0.068, -0.004),
            (-0.360, 0.048, 0.057, 0.0),
            (-0.405, 0.045, 0.052, 0.004),
        ]
        A(build_vertical('shin_' + sfx, 'pants', 'shin' + sfx, shin_keys, power=2.8, N=16, sub=2), 'shin' + sfx)
        boot_collar = [
            (-0.380, 0.048, 0.056, 0.004),
            (-0.425, 0.055, 0.066, 0.010),
            (-0.462, 0.052, 0.066, 0.012),
        ]
        A(build_vertical('boot_collar_' + sfx, 'shoes', 'shin' + sfx, boot_collar, power=2.8, N=14, sub=1), 'shin' + sfx)
        A(ellipsoid('shoe_upper_' + sfx, 'shoes', (0, 0.062, -0.451), (0.054, 0.146, 0.056), segs=14, rings=9), 'shin' + sfx)
        A(ellipsoid('toe_cap_' + sfx, 'shoes', (0, 0.150, -0.460), (0.055, 0.078, 0.045), segs=12, rings=7), 'shin' + sfx)
        A(ellipsoid('heel_counter_' + sfx, 'shoes', (0, -0.060, -0.452), (0.052, 0.070, 0.056), segs=12, rings=7), 'shin' + sfx)
        A(box('shoe_sole_' + sfx, 'trim', (0, 0.052, -0.487), (0.112, 0.310, 0.026), bevel=0.022, seg=2), 'shin' + sfx)
        A(box('shoe_tongue_' + sfx, 'trim', (0, 0.032, -0.401), (0.052, 0.094, 0.018), bevel=0.012, seg=1), 'shin' + sfx)
        for ly in (0.020, 0.060, 0.100):
            A(box('lace_' + sfx, 'trim', (0, ly, -0.396), (0.070, 0.013, 0.007), bevel=0.004, seg=1), 'shin' + sfx)

    # ---------------- arms (upperArm + foreArm bones with sleeve, cuff, hand, fingers) ----------------
    for side, sfx in ((1, 'L'), (-1, 'R')):
        upper_keys = [
            (0.050, 0.046, 0.062, 0.0),
            (0.022, 0.061, 0.077, 0.0),
            (0.000, 0.070, 0.084, 0.0),
            (-0.060, 0.070, 0.082, 0.0),
            (-0.140, 0.064, 0.074, 0.0),
            (-0.220, 0.058, 0.066, 0.0),
            (-0.270, 0.054, 0.060, 0.0),
            (-0.295, 0.052, 0.057, 0.0),
        ]
        A(build_vertical('upper_arm_' + sfx, 'jacket', 'upperArm' + sfx, upper_keys, power=2.5, N=16, sub=2), 'upperArm' + sfx)
        if side == 1:
            A(box('sleeve_pocket', 'trim', (0.058, 0.020, -0.135),
                  (0.022, 0.070, 0.090), bevel=0.010, seg=1), 'upperArmL')
        fore_keys = [
            (0.022, 0.052, 0.058, 0.0),
            (0.000, 0.054, 0.060, 0.0),
            (-0.080, 0.050, 0.056, 0.0),
            (-0.180, 0.045, 0.050, 0.0),
            (-0.240, 0.043, 0.048, 0.0),
            (-0.265, 0.042, 0.046, 0.0),
        ]
        A(build_vertical('forearm_sleeve_' + sfx, 'jacket', 'foreArm' + sfx, fore_keys, power=2.5, N=16, sub=2), 'foreArm' + sfx)
        cuff_keys = [
            (-0.238, 0.045, 0.050, 0.0),
            (-0.250, 0.044, 0.049, 0.0),
            (-0.268, 0.042, 0.046, 0.0),
        ]
        A(build_vertical('cuff_' + sfx, 'trim', 'foreArm' + sfx, cuff_keys, power=2.5, N=16, sub=1), 'foreArm' + sfx)
        A(ellipsoid('palm_' + sfx, 'skin', (0, 0.006, -0.306), (0.043, 0.031, 0.071), segs=14, rings=9), 'foreArm' + sfx)
        A(ellipsoid('knuckles_' + sfx, 'skin', (0, 0.010, -0.352), (0.040, 0.026, 0.038), segs=12, rings=7), 'foreArm' + sfx)
        for fx in (-0.030, -0.010, 0.010, 0.030):
            A(ellipsoid('finger_' + sfx, 'skin', (fx, 0.010, -0.380), (0.0095, 0.013, 0.032), segs=8, rings=6), 'foreArm' + sfx)
        A(ellipsoid('thumb_' + sfx, 'skin', (-side * 0.038, 0.034, -0.298),
                    (0.017, 0.020, 0.042), segs=10, rings=6, rot_x=0.35), 'foreArm' + sfx)

    # ---------------- rifle (bone gun, local origin = right hand grip, +Y = muzzle) ----------------
    A(box('receiver', 'gunmetal', (0, 0.070, 0.078), (0.056, 0.360, 0.092), bevel=0.022, seg=2), 'gun')
    A(box('receiver_rail', 'trim', (0, 0.100, 0.128), (0.028, 0.420, 0.014), bevel=0.006, seg=1), 'gun')
    A(box('handguard', 'trim', (0, 0.325, 0.074), (0.050, 0.190, 0.064), bevel=0.018, seg=2), 'gun')
    A(box('handguard_rail', 'trim', (0, 0.330, 0.111), (0.026, 0.170, 0.012), bevel=0.005, seg=1), 'gun')
    A(cyl('barrel', 'gunmetal', (0, 0.555, 0.078), 0.014, 0.280, axis='Y', segments=14, bevel=0.004), 'gun')
    A(box('gas_block', 'gunmetal', (0, 0.505, 0.092), (0.032, 0.030, 0.056), bevel=0.008, seg=1), 'gun')
    A(cyl('muzzle', 'gunmetal', (0, 0.715, 0.078), 0.024, 0.072, axis='Y', segments=16, bevel=0.008), 'gun')
    A(cyl('muzzle_ring', 'gunmetal', (0, 0.700, 0.078), 0.027, 0.024, axis='Y', segments=16, bevel=0.006), 'gun')
    A(box('optic_base', 'trim', (0, 0.085, 0.142), (0.044, 0.110, 0.035), bevel=0.012, seg=1), 'gun')
    A(box('optic', 'gunmetal', (0, 0.100, 0.166), (0.046, 0.095, 0.046), bevel=0.020, seg=2), 'gun')
    A(box('optic_lens', 'glass', (0, 0.150, 0.166), (0.034, 0.008, 0.034), bevel=0.012, seg=1), 'gun')
    A(box('grip', 'trim', (0, -0.004, -0.048), (0.038, 0.050, 0.118), bevel=0.016, seg=2,
          rot=Matrix.Rotation(math.radians(-18), 3, 'X')), 'gun')
    A(box('trigger_guard', 'gunmetal', (0, 0.054, -0.024), (0.014, 0.086, 0.012), bevel=0.004, seg=1), 'gun')
    A(box('trigger', 'gunmetal', (0, 0.046, 0.002), (0.010, 0.016, 0.034), bevel=0.004, seg=1,
          rot=Matrix.Rotation(math.radians(12), 3, 'X')), 'gun')
    A(box('magazine', 'gunmetal', (0, 0.138, -0.062), (0.036, 0.076, 0.180), bevel=0.014, seg=2,
          rot=Matrix.Rotation(math.radians(12), 3, 'X')), 'gun')
    A(cyl('stock_tube', 'gunmetal', (0, -0.185, 0.086), 0.019, 0.140, axis='Y', segments=14, bevel=0.005), 'gun')
    A(box('stock', 'trim', (0, -0.275, 0.080), (0.046, 0.150, 0.100), bevel=0.025, seg=2), 'gun')
    A(box('buttpad', 'trim', (0, -0.360, 0.078), (0.050, 0.026, 0.112), bevel=0.012, seg=2), 'gun')
    A(box('charging_handle', 'gunmetal', (0.036, 0.125, 0.100), (0.024, 0.050, 0.018), bevel=0.006, seg=1), 'gun')

    return O


# ------------------------------------------------------------------ landmark tower (Blender hero building)
def build_landmark():
    O = []
    O.append(box('podium', 'concrete', (0, 0, 2.2), (17.0, 17.0, 4.4), bevel=0.18, seg=2))
    O.append(box('podium_trim', 'concrete', (0, 0, 4.5), (17.8, 17.8, 0.3), bevel=0.08, seg=2))
    O.append(box('canopy', 'metal', (0, 8.8, 3.4), (8.5, 1.8, 0.22), bevel=0.05, seg=2))
    O.append(box('door_light', 'emissiveCyan', (0, 9.04, 3.25), (7.2, 0.10, 0.10), bevel=0.02, seg=1))
    O.append(box('tier1_glass', 'glass', (0, 0, 10.4), (11.6, 11.6, 11.4), bevel=0.16, seg=2))
    O.append(box('tier1_frame', 'concrete', (0, 0, 4.85), (12.5, 12.5, 0.5), bevel=0.10, seg=2))
    for sx in (-1, 1):
        for sy in (-1, 1):
            O.append(box('col1', 'concrete', (sx * 5.85, sy * 5.85, 10.4), (0.62, 0.62, 11.6), bevel=0.08, seg=1))
    O.append(box('band1', 'metal', (0, 0, 16.25), (12.2, 12.2, 0.55), bevel=0.09, seg=2))
    O.append(box('band1_light', 'emissiveCyan', (0, 0, 16.58), (12.35, 12.35, 0.10), bevel=0.02, seg=1))
    O.append(box('tier2', 'glass', (0, 0, 21.2), (9.6, 9.6, 9.8), bevel=0.15, seg=2))
    O.append(box('tier2_trim', 'concrete', (0, 0, 16.8), (10.4, 10.4, 0.5), bevel=0.09, seg=2))
    for sx in (-1, 1):
        for sy in (-1, 1):
            O.append(box('col2', 'metal', (sx * 4.9, sy * 4.9, 21.2), (0.52, 0.52, 9.8), bevel=0.07, seg=1))
    O.append(box('band2', 'concrete', (0, 0, 26.25), (10.3, 10.3, 0.6), bevel=0.1, seg=2))
    O.append(box('band2_light', 'emissiveAmber', (0, 0, 26.62), (10.45, 10.45, 0.12), bevel=0.02, seg=1))
    O.append(box('tier3', 'glass', (0, 0, 29.4), (7.0, 7.0, 6.2), bevel=0.14, seg=2))
    O.append(box('tier3_crown', 'metal', (0, 0, 32.75), (7.8, 7.8, 0.55), bevel=0.1, seg=2))
    O.append(cyl('spire_base', 'metal', (0, 0, 33.5), 2.3, 1.0, axis='Z', segments=8, bevel=0.06))
    O.append(cyl('spire', 'metal', (0, 0, 35.8), 1.0, 4.6, axis='Z', segments=8, bevel=0.04, radius2=0.12))
    O.append(cyl('spire_light', 'emissiveCyan', (0, 0, 38.2), 0.38, 0.38, axis='Z', segments=12, bevel=0.05))
    O.append(box('roof_a', 'metal', (2.4, -2.2, 33.4), (2.0, 2.4, 0.9), bevel=0.07, seg=1))
    O.append(box('roof_b', 'metal', (-2.6, 1.9, 33.3), (1.6, 1.8, 0.7), bevel=0.06, seg=1))
    for sx in (-1, 1):
        O.append(box('fin_side', 'concrete', (sx * 5.86, 0, 10.4), (0.25, 0.55, 11.5), bevel=0.04, seg=1))
    O.append(box('steps', 'concrete', (0, 9.45, 0.3), (9.4, 1.3, 0.6), bevel=0.08, seg=1))
    return O


# ------------------------------------------------------------------ export
def export_model(name, objs):
    deps = bpy.context.evaluated_depsgraph_get()
    parts = {}
    vmaps = {}
    for obj in objs:
        ev = obj.evaluated_get(deps)
        me = ev.to_mesh()
        me.calc_loop_triangles()
        try:
            cn = me.corner_normals
        except Exception:
            cn = None
        slot_names = []
        try:
            slot_names = [m.name if m is not None else '' for m in ev.data.materials]
        except Exception:
            slot_names = []
        base_part = obj.get('part', 'concrete')
        mat = ev.matrix_world
        nmat = mat.to_3x3().inverted().transposed()
        for tri in me.loop_triangles:
            if slot_names and 0 <= tri.material_index < len(slot_names) and slot_names[tri.material_index]:
                part = slot_names[tri.material_index]
            else:
                part = base_part
            part_data = parts.setdefault(part, {'p': [], 'n': [], 'u': [], 'i': []})
            vmap = vmaps.setdefault(part, {})
            P, N, U, I = part_data['p'], part_data['n'], part_data['u'], part_data['i']
            ids = []
            for li in tri.loops:
                v = me.vertices[me.loops[li].vertex_index]
                co = mat @ v.co
                if cn is not None:
                    n = nmat @ cn[li].vector
                else:
                    n = nmat @ tri.normal
                n.normalize()
                # Blender (x,y,z) -> game (x,z,y)
                gx, gy, gz = co.x, co.z, co.y
                nx, ny, nz = n.x, n.z, n.y
                gx, gy, gz = round(gx, 3), round(gy, 3), round(gz, 3)
                nx, ny, nz = round(nx, 3), round(ny, 3), round(nz, 3)
                # planar UV in metres based on dominant normal component
                ax, ay, az = abs(nx), abs(ny), abs(nz)
                if ay >= ax and ay >= az:
                    u, vv = gx, gz
                elif ax >= az:
                    u, vv = gz, gy
                else:
                    u, vv = gx, gy
                u, vv = round(u * 0.5, 2), round(vv * 0.5, 2)
                key = (gx, gy, gz, nx, ny, nz, u, vv)
                idx = vmap.get(key)
                if idx is None:
                    idx = len(P) // 3
                    vmap[key] = idx
                    P.extend((gx, gy, gz))
                    N.extend((nx, ny, nz))
                    U.extend((u, vv))
                ids.append(idx)
            # reverse winding because mapping swaps Y/Z (reflection)
            I.extend((ids[0], ids[2], ids[1]))
        ev.to_mesh_clear()
    return parts


def export_character(name, objs):
    """Group character meshes by animation bone then material (bone -> material -> mesh)."""
    deps = bpy.context.evaluated_depsgraph_get()
    out = {}
    vmaps = {}
    for obj in objs:
        bone = obj.get('bone', 'torso')
        ev = obj.evaluated_get(deps)
        me = ev.to_mesh()
        me.calc_loop_triangles()
        try:
            cn = me.corner_normals
        except Exception:
            cn = None
        slot_names = []
        try:
            slot_names = [m.name if m is not None else '' for m in ev.data.materials]
        except Exception:
            slot_names = []
        base_part = obj.get('part', 'trim')
        mat = ev.matrix_world
        nmat = mat.to_3x3().inverted().transposed()
        for tri in me.loop_triangles:
            if slot_names and 0 <= tri.material_index < len(slot_names) and slot_names[tri.material_index]:
                part = slot_names[tri.material_index]
            else:
                part = base_part
            bone_parts = out.setdefault(bone, {})
            part_data = bone_parts.setdefault(part, {'p': [], 'n': [], 'u': [], 'i': []})
            vmap = vmaps.setdefault((bone, part), {})
            P, N, U, I = part_data['p'], part_data['n'], part_data['u'], part_data['i']
            ids = []
            for li in tri.loops:
                v = me.vertices[me.loops[li].vertex_index]
                co = mat @ v.co
                if cn is not None:
                    n = nmat @ cn[li].vector
                else:
                    n = nmat @ tri.normal
                n.normalize()
                gx, gy, gz = co.x, co.z, co.y
                nx, ny, nz = n.x, n.z, n.y
                gx, gy, gz = round(gx, 3), round(gy, 3), round(gz, 3)
                nx, ny, nz = round(nx, 3), round(ny, 3), round(nz, 3)
                ax, ay, az = abs(nx), abs(ny), abs(nz)
                if ay >= ax and ay >= az:
                    u, vv = gx, gz
                elif ax >= az:
                    u, vv = gz, gy
                else:
                    u, vv = gx, gy
                u, vv = round(u * 0.5, 2), round(vv * 0.5, 2)
                key = (gx, gy, gz, nx, ny, nz, u, vv)
                idx = vmap.get(key)
                if idx is None:
                    idx = len(P) // 3
                    vmap[key] = idx
                    P.extend((gx, gy, gz))
                    N.extend((nx, ny, nz))
                    U.extend((u, vv))
                ids.append(idx)
            I.extend((ids[0], ids[2], ids[1]))
        ev.to_mesh_clear()
    return out


def main():
    clear_scene()
    models = {}
    models['sedan'] = export_model('sedan', build_sedan())
    models['taxi'] = export_model('taxi', build_sedan(taxi=True))
    models['sports'] = export_model('sports', build_sports())
    models['van'] = export_model('van', build_van())
    models['landmark'] = export_model('landmark', build_landmark())
    models['character'] = export_character('character', build_character())

    stats = {}
    for name, parts in models.items():
        if name == 'character':
            flat = [d for bp in parts.values() for d in bp.values()]
            stats[name] = {
                'bones': sorted(parts.keys()),
                'parts': sorted({m for bp in parts.values() for m in bp.keys()}),
                'verts': sum(len(d['p']) // 3 for d in flat),
                'tris': sum(len(d['i']) // 3 for d in flat)
            }
        else:
            v = sum(len(d['p']) // 3 for d in parts.values())
            t = sum(len(d['i']) // 3 for d in parts.values())
            stats[name] = {'parts': sorted(parts.keys()), 'verts': v, 'tris': t}
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'w') as f:
        f.write('/* Generated by tools/build_models.py using Blender 4.5 — vehicle, character & landmark meshes */\n')
        f.write('window.BLENDER_MODELS = ')
        json.dump(models, f, separators=(',', ':'))
        f.write(';\n')
    print('BUILT_MODELS', json.dumps(stats))
    print('OUTPUT', OUT, os.path.getsize(OUT), 'bytes')


main()
