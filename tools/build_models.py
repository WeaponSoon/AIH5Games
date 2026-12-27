"""Build Dusk Harbor vehicle & landmark assets in Blender and export them as a JS mesh library.

Run:  blender -b --python tools/build_models.py
Output: dusk-harbor/js/models_blender.js  (window.BLENDER_MODELS = {...})
Coordinates: Blender (X right, Y forward, Z up) -> game (X right, Y up, Z forward).
"""
import bpy
import bmesh
import math
import json
import os
from mathutils import Matrix

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'dusk-harbor', 'js', 'models_blender.js')

# ------------------------------------------------------------------ utils
def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    for coll in (bpy.data.meshes, bpy.data.objects, bpy.data.materials):
        for item in list(coll):
            try:
                coll.remove(item)
            except Exception:
                pass


def finish_bm(name, bm, mat, bevel=0.0, segments=2):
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
        me.set_sharp_from_angle(angle=math.radians(46))
    except Exception:
        pass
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


def wheel(x, y, r, width, rim_mat='chrome', rim_ratio=0.62):
    objs = []
    objs.append(cyl('tire', 'trim', (x, y, r), r, width, axis='X', segments=22, bevel=r * 0.16))
    # rim slightly wider than tire side so it is visible
    objs.append(cyl('rim', rim_mat, (x + (0.012 if x > 0 else -0.012), y, r), r * rim_ratio, width * 1.04, axis='X', segments=16, bevel=0.012))
    objs.append(cyl('hub', 'trim', (x + (0.02 if x > 0 else -0.02), y, r), r * 0.2, width * 1.09, axis='X', segments=10, bevel=0.005))
    return objs


def cabin(name, mat, y_front_bottom, y_back_bottom, z_bottom, y_front_top, y_back_top, z_top, w_bottom, w_top, bevel=0.045):
    verts = [
        (-w_bottom, y_back_bottom, z_bottom), (w_bottom, y_back_bottom, z_bottom),
        (w_bottom, y_front_bottom, z_bottom), (-w_bottom, y_front_bottom, z_bottom),
        (-w_top, y_back_top, z_top), (w_top, y_back_top, z_top),
        (w_top, y_front_top, z_top), (-w_top, y_front_top, z_top),
    ]
    faces = [(0, 1, 2, 3), (4, 7, 6, 5), (0, 4, 5, 1), (1, 5, 6, 2), (2, 6, 7, 3), (3, 7, 4, 0)]
    return prism(name, mat, verts, faces, bevel=bevel, seg=2)


def slope_window(name, mat, center, width, height, thickness, rx=0.0, rz=0.0, bevel=0.012):
    # thin glass panel oriented in local XZ plane (faces forward along Y), rotated by rx around X
    rot = Matrix.Rotation(math.radians(rx), 3, 'X') @ Matrix.Rotation(math.radians(rz), 3, 'Z')
    return box(name, mat, center, (width, thickness, height), bevel=bevel, seg=1, rot=rot)


# ------------------------------------------------------------------ vehicles
def build_sedan(paint_mat='paint', taxi=False):
    O = []
    # main body shell
    O.append(box('body', paint_mat, (0, 0.0, 0.64), (1.84, 4.38, 0.54), bevel=0.10, seg=2))
    O.append(box('hood', paint_mat, (0, 1.48, 0.92), (1.70, 1.30, 0.16), bevel=0.06, seg=2))
    O.append(box('trunk', paint_mat, (0, -1.66, 0.92), (1.70, 0.96, 0.16), bevel=0.06, seg=2))
    # cabin shell
    O.append(cabin('cabin', paint_mat, 0.95, -1.28, 0.90, 0.36, -0.92, 1.52, 0.82, 0.67, bevel=0.055))
    # glass: windscreen / rear / side windows
    O.append(slope_window('windshield', 'glass', (0, 0.655, 1.225), 1.44, 0.74, 0.035, rx=-49.0))
    O.append(slope_window('rearwin', 'glass', (0, -1.10, 1.225), 1.40, 0.70, 0.035, rx=40.0))
    for sx in (-1, 1):
        rz = 13.0 * sx
        O.append(slope_window('sidewin', 'glass', (sx * 0.795, -0.16, 1.235), 1.55, 0.44, 0.03, rz=-sx * 13.0))
        O.append(box('pillar', paint_mat, (sx * 0.787, -0.18, 1.235), (0.035, 0.10, 0.47), bevel=0.012, seg=1, rot=Matrix.Rotation(math.radians(rz), 3, 'Z')))
    # wheels
    for sx in (-1, 1):
        for sy in (-1.36, 1.38):
            O += wheel(sx * 0.86, sy, 0.335, 0.24)
    # bumpers / grille / trim
    O.append(box('bumper_f', 'trim', (0, 2.16, 0.54), (1.88, 0.26, 0.20), bevel=0.06, seg=2))
    O.append(box('bumper_r', 'trim', (0, -2.16, 0.54), (1.88, 0.26, 0.20), bevel=0.06, seg=2))
    O.append(box('grille', 'chrome', (0, 2.235, 0.76), (1.05, 0.055, 0.15), bevel=0.02, seg=1))
    O.append(box('skirt_l', 'trim', (-0.925, 0.0, 0.42), (0.06, 2.7, 0.12), bevel=0.02, seg=1))
    O.append(box('skirt_r', 'trim', (0.925, 0.0, 0.42), (0.06, 2.7, 0.12), bevel=0.02, seg=1))
    for sx in (-1, 1):
        O.append(box('mirror', 'trim', (sx * 1.0, 0.82, 1.06), (0.20, 0.09, 0.10), bevel=0.03, seg=1))
        O.append(box('headlight', 'lightsFront', (sx * 0.62, 2.205, 0.84), (0.40, 0.06, 0.13), bevel=0.03, seg=1))
        O.append(box('taillight', 'lightsRear', (sx * 0.62, -2.195, 0.86), (0.44, 0.06, 0.12), bevel=0.025, seg=1))
    O.append(box('plate_r', 'trim', (0, -2.23, 0.62), (0.46, 0.03, 0.13), bevel=0.01, seg=1))
    O.append(box('plate_f', 'trim', (0, 2.235, 0.50), (0.46, 0.03, 0.12), bevel=0.01, seg=1))
    if taxi:
        O.append(box('roofsign', 'taxiSign', (0, -0.05, 1.63), (0.62, 0.26, 0.16), bevel=0.04, seg=1))
        O.append(box('roofsign_base', 'trim', (0, -0.05, 1.535), (0.70, 0.30, 0.045), bevel=0.015, seg=1))
        for sx in (-1, 1):
            O.append(box('stripe', 'trim', (sx * 0.928, 0.0, 0.74), (0.03, 3.3, 0.10), bevel=0.01, seg=1))
    return O


def build_sports():
    O = []
    O.append(box('body', 'paint', (0, 0.0, 0.56), (1.96, 4.42, 0.44), bevel=0.11, seg=2))
    O.append(box('hood', 'paint', (0, 1.42, 0.80), (1.80, 1.50, 0.13), bevel=0.07, seg=2))
    O.append(box('deck', 'paint', (0, -1.62, 0.83), (1.82, 0.98, 0.13), bevel=0.06, seg=2))
    O.append(cabin('cabin', 'paint', 0.62, -1.30, 0.78, 0.05, -0.85, 1.26, 0.83, 0.62, bevel=0.05))
    O.append(slope_window('windshield', 'glass', (0, 0.345, 1.02), 1.40, 0.66, 0.035, rx=-55.0))
    O.append(slope_window('rearwin', 'glass', (0, -1.085, 1.02), 1.34, 0.58, 0.035, rx=44.0))
    for sx in (-1, 1):
        O.append(slope_window('sidewin', 'glass', (sx * 0.795, -0.32, 1.03), 1.32, 0.34, 0.028, rz=-sx * 18.0))
    for sx in (-1, 1):
        O += wheel(sx * 0.90, -1.34, 0.36, 0.28, rim_mat='rimBronze', rim_ratio=0.66)
        O += wheel(sx * 0.90, 1.42, 0.35, 0.27, rim_mat='rimBronze', rim_ratio=0.66)
    # front splitter, side skirts, rear diffuser
    O.append(box('splitter', 'trim', (0, 2.20, 0.38), (1.94, 0.30, 0.09), bevel=0.025, seg=1))
    O.append(box('diffuser', 'trim', (0, -2.20, 0.40), (1.86, 0.28, 0.14), bevel=0.03, seg=1))
    for sx in (-1, 1):
        O.append(box('skirt', 'trim', (sx * 0.965, 0.0, 0.36), (0.07, 2.6, 0.10), bevel=0.02, seg=1))
        O.append(box('mirror', 'trim', (sx * 1.02, 0.53, 0.95), (0.18, 0.08, 0.085), bevel=0.03, seg=1))
        O.append(box('headlight', 'lightsFront', (sx * 0.67, 2.21, 0.72), (0.46, 0.05, 0.08), bevel=0.025, seg=1))
        O.append(box('taillight', 'lightsRear', (sx * 0.64, -2.215, 0.74), (0.50, 0.05, 0.075), bevel=0.02, seg=1))
    # spoiler
    for sx in (-0.68, 0.68):
        O.append(box('wing_strut', 'trim', (sx, -1.86, 1.01), (0.07, 0.16, 0.26), bevel=0.02, seg=1))
    O.append(box('wing', 'paint', (0, -1.92, 1.18), (1.76, 0.30, 0.055), bevel=0.03, seg=1, rot=Matrix.Rotation(math.radians(-7), 3, 'X')))
    O.append(box('hoodvent', 'trim', (0, 1.42, 0.872), (0.62, 0.42, 0.02), bevel=0.01, seg=1))
    return O


def build_van():
    O = []
    # lower body
    O.append(box('body', 'paint', (0, 0.0, 0.72), (1.98, 4.95, 0.62), bevel=0.10, seg=2))
    # tall cargo box
    O.append(box('cargo', 'paint', (0, -0.62, 1.55), (1.92, 3.62, 1.15), bevel=0.09, seg=2))
    # cab / hood
    O.append(box('hood', 'paint', (0, 1.92, 0.96), (1.80, 1.05, 0.42), bevel=0.07, seg=2))
    O.append(box('cab_roof', 'paint', (0, 1.28, 1.72), (1.86, 1.02, 0.22), bevel=0.07, seg=2))
    # cab side / windscreen glass
    O.append(slope_window('windshield', 'glass', (0, 1.75, 1.36), 1.62, 0.74, 0.04, rx=-24.0))
    for sx in (-1, 1):
        O.append(slope_window('cabwin', 'glass', (sx * 0.952, 1.22, 1.38), 0.82, 0.56, 0.035, rz=-sx * 1.5))
    # rear door seam & handle
    O.append(box('reardoorgap', 'trim', (0, -2.455, 1.55), (0.035, 0.03, 1.02), bevel=0.01, seg=1))
    O.append(box('rearbumper', 'trim', (0, -2.44, 0.50), (1.98, 0.22, 0.22), bevel=0.06, seg=2))
    O.append(box('frontbumper', 'trim', (0, 2.46, 0.52), (1.96, 0.22, 0.22), bevel=0.06, seg=2))
    O.append(box('grille', 'chrome', (0, 2.52, 0.86), (1.05, 0.05, 0.22), bevel=0.02, seg=1))
    for sx in (-1, 1):
        O += wheel(sx * 0.90, 1.55, 0.37, 0.26)
        O += wheel(sx * 0.90, -1.52, 0.37, 0.26)
        O.append(box('mirror', 'trim', (sx * 1.12, 1.66, 1.36), (0.24, 0.09, 0.22), bevel=0.035, seg=1))
        O.append(box('headlight', 'lightsFront', (sx * 0.68, 2.505, 0.95), (0.40, 0.05, 0.20), bevel=0.035, seg=1))
        O.append(box('taillight', 'lightsRear', (sx * 0.78, -2.455, 0.92), (0.22, 0.05, 0.42), bevel=0.035, seg=1))
    O.append(box('skirt', 'trim', (0, -0.2, 0.38), (2.0, 3.4, 0.12), bevel=0.03, seg=1))
    return O


# ------------------------------------------------------------------ landmark tower (Blender hero building)
def build_landmark():
    O = []
    # podium
    O.append(box('podium', 'concrete', (0, 0, 2.2), (17.0, 17.0, 4.4), bevel=0.18, seg=2))
    O.append(box('podium_trim', 'concrete', (0, 0, 4.5), (17.8, 17.8, 0.3), bevel=0.08, seg=2))
    # podium entrance canopy + emissive strips
    O.append(box('canopy', 'metal', (0, 8.8, 3.4), (8.5, 1.8, 0.22), bevel=0.05, seg=2))
    O.append(box('door_light', 'emissiveCyan', (0, 9.04, 3.25), (7.2, 0.10, 0.10), bevel=0.02, seg=1))
    # stepped tower tiers
    tiers = [
        (12.0, 0.0, 8.0, 12.0, 8.2),     # width, yoff, zcenter, height, ...
    ]
    # tier 1 (glass) 4.6 .. 16
    O.append(box('tier1_glass', 'glass', (0, 0, 10.4), (11.6, 11.6, 11.4), bevel=0.16, seg=2))
    O.append(box('tier1_frame', 'concrete', (0, 0, 4.85), (12.5, 12.5, 0.5), bevel=0.10, seg=2))
    # corner columns tier1
    for sx in (-1, 1):
        for sy in (-1, 1):
            O.append(box('col1', 'concrete', (sx * 5.85, sy * 5.85, 10.4), (0.62, 0.62, 11.6), bevel=0.08, seg=1))
    # band + tier 2 (concrete/glass) 16 .. 26
    O.append(box('band1', 'metal', (0, 0, 16.25), (12.2, 12.2, 0.55), bevel=0.09, seg=2))
    O.append(box('band1_light', 'emissiveCyan', (0, 0, 16.58), (12.35, 12.35, 0.10), bevel=0.02, seg=1))
    O.append(box('tier2', 'glass', (0, 0, 21.2), (9.6, 9.6, 9.8), bevel=0.15, seg=2))
    O.append(box('tier2_trim', 'concrete', (0, 0, 16.8), (10.4, 10.4, 0.5), bevel=0.09, seg=2))
    for sx in (-1, 1):
        for sy in (-1, 1):
            O.append(box('col2', 'metal', (sx * 4.9, sy * 4.9, 21.2), (0.52, 0.52, 9.8), bevel=0.07, seg=1))
    # band + tier 3 crown 26 .. 32
    O.append(box('band2', 'concrete', (0, 0, 26.25), (10.3, 10.3, 0.6), bevel=0.1, seg=2))
    O.append(box('band2_light', 'emissiveAmber', (0, 0, 26.62), (10.45, 10.45, 0.12), bevel=0.02, seg=1))
    O.append(box('tier3', 'glass', (0, 0, 29.4), (7.0, 7.0, 6.2), bevel=0.14, seg=2))
    O.append(box('tier3_crown', 'metal', (0, 0, 32.75), (7.8, 7.8, 0.55), bevel=0.1, seg=2))
    # spire
    O.append(cyl('spire_base', 'metal', (0, 0, 33.5), 2.3, 1.0, axis='Z', segments=8, bevel=0.06))
    O.append(cyl('spire', 'metal', (0, 0, 35.8), 1.0, 4.6, axis='Z', segments=8, bevel=0.04, radius2=0.12))
    O.append(cyl('spire_light', 'emissiveCyan', (0, 0, 38.2), 0.38, 0.38, axis='Z', segments=12, bevel=0.05))
    # rooftop mechanical units
    O.append(box('roof_a', 'metal', (2.4, -2.2, 33.4), (2.0, 2.4, 0.9), bevel=0.07, seg=1))
    O.append(box('roof_b', 'metal', (-2.6, 1.9, 33.3), (1.6, 1.8, 0.7), bevel=0.06, seg=1))
    # vertical accent fins on tier1/2
    for sx in (-1, 1):
        O.append(box('fin_side', 'concrete', (sx * 5.86, 0, 10.4), (0.25, 0.55, 11.5), bevel=0.04, seg=1))
    # base planters / steps
    O.append(box('steps', 'concrete', (0, 9.45, 0.3), (9.4, 1.3, 0.6), bevel=0.08, seg=1))
    return O


# ------------------------------------------------------------------ export
def export_model(name, objs):
    deps = bpy.context.evaluated_depsgraph_get()
    parts = {}
    for obj in objs:
        part = obj.get('part', 'concrete')
        ev = obj.evaluated_get(deps)
        me = ev.to_mesh()
        me.calc_loop_triangles()
        try:
            cn = me.corner_normals
        except Exception:
            cn = None
        P, N, U, I = parts.setdefault(part, {'p': [], 'n': [], 'u': [], 'i': []})['p'], None, None, None
        part_data = parts[part]
        P, N, U, I = part_data['p'], part_data['n'], part_data['u'], part_data['i']
        mat = ev.matrix_world
        nmat = mat.to_3x3().inverted().transposed()
        for tri in me.loop_triangles:
            base = len(P) // 3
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
                P.extend((round(gx, 4), round(gy, 4), round(gz, 4)))
                N.extend((round(nx, 4), round(ny, 4), round(nz, 4)))
                # planar UV in metres based on dominant normal component
                ax, ay, az = abs(nx), abs(ny), abs(nz)
                if ay >= ax and ay >= az:
                    u, vv = gx, gz
                elif ax >= az:
                    u, vv = gz, gy
                else:
                    u, vv = gx, gy
                U.extend((round(u * 0.5, 3), round(vv * 0.5, 3)))
            # reverse winding because mapping swaps Y/Z (reflection)
            I.extend((base, base + 2, base + 1))
        ev.to_mesh_clear()
    out = {}
    for part, d in parts.items():
        out[part] = d
    return out


def main():
    clear_scene()
    models = {}
    models['sedan'] = export_model('sedan', build_sedan())
    models['taxi'] = export_model('taxi', build_sedan(taxi=True))
    models['sports'] = export_model('sports', build_sports())
    models['van'] = export_model('van', build_van())
    models['landmark'] = export_model('landmark', build_landmark())

    stats = {}
    for name, parts in models.items():
        v = sum(len(d['p']) // 3 for d in parts.values())
        t = sum(len(d['i']) // 3 for d in parts.values())
        stats[name] = {'parts': list(parts.keys()), 'verts': v, 'tris': t}
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'w') as f:
        f.write('/* Generated by tools/build_models.py using Blender 4.5 — vehicle & landmark meshes */\n')
        f.write('window.BLENDER_MODELS = ')
        json.dump(models, f, separators=(',', ':'))
        f.write(';\n')
    print('BUILT_MODELS', json.dumps(stats))
    print('OUTPUT', OUT, os.path.getsize(OUT), 'bytes')


main()
