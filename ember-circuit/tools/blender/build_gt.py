"""
build_gt.py — "Vanguard LMP" Le Mans prototype / hypercar (Blender procedural model -> game asset).

Run:  blender -b --factory-startup --python build_gt.py -- [--preview]
"""
import sys, os, math, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy
from mathutils import Vector
import carlib as C
import common_parts as CP
from carlib import Curve, smoothstep, lerp, clamp, box, prism_x, prism_y, prism_z, lathe_y

PI = math.pi
NAME = 'gt'
UPOW = 1.40


def profiles():
    P = {}
    P['w'] = Curve([
        (-2.38, 0.88), (-2.27, 0.955), (-1.95, 0.995), (-1.62, 1.03), (-1.46, 1.04),
        (-1.15, 1.02), (-0.80, 0.975), (-0.25, 0.946), (0.25, 0.942), (0.75, 0.965),
        (1.20, 1.005), (1.44, 1.035), (1.75, 1.03), (2.05, 0.995), (2.22, 0.92),
        (2.31, 0.82), (2.38, 0.70),
    ])
    P['zb'] = Curve([
        (-2.38, 0.34), (-2.27, 0.25), (-2.0, 0.175), (-1.7, 0.135), (-1.3, 0.105),
        (0.0, 0.095), (1.0, 0.10), (1.7, 0.12), (2.05, 0.15), (2.24, 0.19), (2.38, 0.25),
    ])
    P['zm'] = Curve([
        (-2.38, 0.66), (-1.9, 0.66), (-1.46, 0.64), (-0.9, 0.61), (-0.2, 0.595),
        (0.5, 0.59), (1.0, 0.585), (1.44, 0.59), (1.85, 0.575), (2.15, 0.54), (2.38, 0.50),
    ])
    P['zt'] = Curve([
        (-2.38, 0.78), (-2.27, 0.845), (-1.95, 0.85), (-1.5, 0.865), (-1.2, 0.915),
        (-0.9, 0.995), (-0.58, 1.065), (-0.25, 1.10), (0.12, 1.095), (0.45, 1.055),
        (0.72, 0.965), (0.95, 0.85), (1.15, 0.755), (1.44, 0.675), (1.8, 0.635),
        (2.08, 0.595), (2.24, 0.55), (2.38, 0.475),
    ])
    P['fe'] = Curve([
        (-2.38, 0.035), (-2.0, 0.06), (-1.65, 0.088), (-1.46, 0.105), (-1.15, 0.09),
        (-0.8, 0.045), (-0.5, 0.008), (0.5, 0.0), (0.85, 0.025), (1.1, 0.06),
        (1.30, 0.10), (1.44, 0.115), (1.72, 0.088), (2.0, 0.052), (2.22, 0.018), (2.38, 0.0),
    ])
    P['fp'] = Curve([(-3, 0.60), (3, 0.60)])
    P['nu'] = Curve([(-2.38, 2.5), (-1.0, 2.35), (0.0, 2.2), (0.9, 2.25), (1.6, 2.3), (2.38, 2.0)])
    P['nd'] = Curve([(-2.38, 3.0), (0.0, 3.3), (2.38, 2.9)])
    P['tb'] = Curve([
        (-2.38, 0.05), (-1.35, 0.08), (-1.02, 0.22), (-0.70, 0.44), (-0.30, 0.55),
        (0.15, 0.55), (0.50, 0.50), (0.78, 0.34), (1.02, 0.12), (1.20, 0.05), (2.38, 0.05),
    ])
    P['tk'] = Curve([(-2.38, 0.10), (0.0, 0.12), (2.38, 0.13)])
    return P


def top_z(P, y, x_abs):
    w = P['w'](y); zm = P['zm'](y); zt = P['zt'](y); nu = P['nu'](y); tb = P['tb'](y)
    t = min(0.999, x_abs / max(w, 1e-4))
    u = t ** (1.0 / UPOW)
    for _ in range(12):
        h = max(0.0, 1.0 - abs(u) ** nu)
        pinch = tb * smoothstep(0.16, 0.92, h)
        u = min(0.999, (t / max(1e-3, 1.0 - pinch)) ** (1.0 / UPOW))
    h = max(0.0, 1.0 - abs(u) ** nu)
    z = zm + (zt - zm) * h
    au = abs(u); fp = 0.60
    tt = clamp((au - 0.06) / (fp - 0.06)) if au <= fp else clamp((1.0 - au) / (1.0 - fp))
    z += P['fe'](y) * (math.sin(PI * 0.5 * tt) ** 2)
    return z


AXLES = [
    dict(y=1.44, R=0.35, W=0.31, z=0.35, track=0.865, front=True),
    dict(y=-1.46, R=0.36, W=0.35, z=0.36, track=0.875, front=False),
]


def build():
    C.reset_scene()
    P = profiles()
    n_st = 48
    y0, y1 = -2.355, 2.355
    ys = [y0 + (y1 - y0) * i / (n_st - 1) for i in range(n_st)]

    def mat_fn(cx, cy, cz, nx, ny, nz, col, row, upper):
        ymid = 0.5 * (ys[row] + ys[row + 1])
        if upper and col is not None:
            ac = abs(col)
            # fighter-jet style bubble canopy: one continuous glasshouse
            if -0.72 < ymid < 1.00 and ac <= 4:
                return 'glass'
            if -0.58 < ymid < 0.36 and ac == 5:
                return 'glass'
            # engine cover glass (below the louvres)
            if -1.35 < ymid < -0.72 and ac <= 3:
                return 'glass'
            # twin racing stripes along the long nose
            if ac == 2 and 1.10 < ymid < 2.24:
                return 'accent'
        return None

    body = C.loft_body('body', ys, P, K=15, L=9, mat_fn=mat_fn, cap_mat='paint', crease=0.55, u_pow=UPOW)
    C.add_subsurf(body, 1)
    for ax in AXLES:
        for c in C.wheel_arch_cutters(ax['y'], ax['z'], ax['R'] + 0.042, 0.885, depth=0.68):
            C.boolean_cut(body, c)
    C.set_sharp(body, 42.0)
    objs = [body]

    # ---- fender flares ----
    for ax in AXLES:
        rw = ax['R']
        w_here = P['w'](ax['y'] + 0.02)
        for sx in (-1, 1):
            objs.append(CP.arch_flare('flare', sx, ax['y'], ax['z'], rw + 0.024, rw + 0.080,
                                      w_here - 0.10, w_here + 0.030, -8.0, 188.0, 'paint', segs=22))

    # ---- front splitter (carbon plank, fences + dive planes) ----
    sp = [(-0.78, 2.10), (0.78, 2.10), (0.99, 2.26), (0.975, 2.40), (0.66, 2.46),
          (0.0, 2.42), (-0.66, 2.46), (-0.975, 2.40), (-0.99, 2.26)]
    objs.append(prism_z('splitter', sp, 0.078, 0.112, 'carbon', bevel=0.007, segs=2))
    for sx in (-1, 1):
        pts = [(2.16, 0.112), (2.445, 0.112), (2.445, 0.275), (2.36, 0.25), (2.20, 0.15)]
        objs.append(prism_x('fence', pts, sx * 0.955, sx * 0.975, 'carbon', bevel=0.004, segs=1))
        # stacked dive planes on the bumper corner
        for k, (zz, yy, ll) in enumerate(((0.30, 2.10, 0.20), (0.385, 2.02, 0.19))):
            pts2 = [(yy - ll * 0.5, zz), (yy + ll * 0.5, zz + 0.03), (yy + ll * 0.5, zz + 0.048), (yy - ll * 0.5, zz + 0.016)]
            a, b = sorted((sx * 0.90, sx * 1.035))
            objs.append(prism_x('diveplane', pts2, a, b, 'carbon', bevel=0.004, segs=1))

    # ---- front intakes ----
    objs.append(box('grille_main', (0.0, 2.30, 0.285), (0.86, 0.13, 0.14), 'dark', bevel=0.035, segs=2))
    objs.append(box('grille_lip', (0.0, 2.345, 0.375), (0.80, 0.07, 0.028), 'carbon', bevel=0.008, segs=1))
    for sx in (-1, 1):
        objs.append(box('intake_side', (sx * 0.66, 2.22, 0.315), (0.27, 0.14, 0.16), 'dark', rot=(0, 0, sx * 18), bevel=0.035, segs=2))
        objs.append(box('intake_blade', (sx * 0.66, 2.275, 0.372), (0.25, 0.055, 0.022), 'carbon', rot=(0, 0, sx * 18), bevel=0.006, segs=1))

    # ---- headlights (vertical LMP clusters on the fender noses) ----
    for sx in (-1, 1):
        z = top_z(P, 2.06, 0.64)
        rot = (-38.0, -10.0 * sx, sx * -16.0)
        objs.append(CP.sphere_ellipsoid('hl_house', (sx * 0.655, 2.17, z - 0.055), (0.185, 0.135, 0.10), 'dark', segs=20, rings=10, rot=rot))
        objs.append(CP.sphere_ellipsoid('hl_lens', (sx * 0.652, 2.195, z - 0.052), (0.145, 0.10, 0.085), 'headlight', segs=20, rings=10, rot=rot))
        # fender-top louvres
        for k in range(4):
            yy = 1.20 + k * 0.085
            zz = top_z(P, yy, 0.70)
            objs.append(box('fender_louver', (sx * 0.70, yy, zz + 0.006), (0.24, 0.045, 0.016), 'carbon', rot=(-22, 0, sx * -8), bevel=0.005, segs=1))

    # ---- hood vents ----
    for sx in (-1, 1):
        zv = top_z(P, 1.62, 0.33)
        objs.append(box('hood_vent', (sx * 0.33, 1.62, zv + 0.004), (0.16, 0.34, 0.028), 'dark', rot=(4, 0, 0), bevel=0.012, segs=2))
        objs.append(box('hood_vent_fin', (sx * 0.33, 1.62, zv + 0.017), (0.032, 0.32, 0.015), 'carbon', rot=(4, 0, 0), bevel=0.005, segs=1))

    # ---- side skirts, side pods, mirrors ----
    for sx in (-1, 1):
        sk = [(-1.02, 0.092), (1.02, 0.092), (1.06, 0.135), (1.06, 0.175), (-1.02, 0.175)]
        a, b = sorted((sx * 0.90, sx * 1.005))
        objs.append(prism_x('skirt', sk, a, b, 'carbon', bevel=0.008, segs=2))
        for wy in (1.02, -1.02):
            pts = [(wy - 0.02, 0.09), (wy + 0.02, 0.09), (wy + 0.02, 0.245), (wy - 0.02, 0.21)]
            a, b = sorted((sx * 0.95, sx * 1.0))
            objs.append(prism_x('skirt_fin', pts, a, b, 'carbon', bevel=0.004, segs=1))

        # large radiator intake ahead of the rear wheel
        w_in = P['w'](-0.66)
        duct = [(-0.18, 0.40), (-0.16, 0.63), (-0.80, 0.675), (-0.88, 0.55), (-0.74, 0.39)]
        a, b = sorted((sx * (w_in - 0.035), sx * (w_in + 0.026)))
        objs.append(prism_x('side_duct', duct, a, b, 'dark', bevel=0.012, segs=2))
        blade = [(-0.16, 0.605), (-0.84, 0.665), (-0.93, 0.68), (-0.91, 0.705), (-0.18, 0.648)]
        a, b = sorted((sx * (w_in - 0.03), sx * (w_in + 0.065)))
        objs.append(prism_x('side_blade', blade, a, b, 'carbon', bevel=0.006, segs=2))
        # small vertical turning vane on the flank behind the front wheel
        vane = [(0.80, 0.20), (0.87, 0.20), (0.83, 0.44), (0.77, 0.42)]
        a, b = sorted((sx * 0.985, sx * 1.012))
        objs.append(prism_x('side_vane', vane, a, b, 'carbon', bevel=0.004, segs=1))

        objs.extend(CP.mirror_pod(sx * 0.985, 0.56, 0.80, 'paint', side=sx, scale=0.86))

    # ---- roof scoop + shark fin ----
    scoop = [(0.30, 1.045), (0.14, 1.115), (-0.18, 1.13), (-0.66, 1.06), (-1.26, 0.90),
             (-1.26, 0.82), (-0.60, 0.93), (0.02, 1.03), (0.22, 1.04)]
    objs.append(prism_x('scoop', scoop, -0.085, 0.085, 'paint', bevel=0.022, segs=2))
    objs.append(box('scoop_mouth', (0.0, 0.28, 1.075), (0.12, 0.045, 0.05), 'dark', rot=(-38, 0, 0), bevel=0.012, segs=2))
    # accent stripe along the scoop
    objs.append(box('scoop_stripe', (0.0, -0.13, 1.126), (0.075, 0.50, 0.012), 'accent', rot=(-2.5, 0, 0), bevel=0.004, segs=1))
    fin = [(-0.60, 1.135), (-1.20, 1.13), (-2.04, 1.115), (-2.04, 0.88), (-1.45, 0.88), (-1.0, 0.97), (-0.72, 1.04)]
    objs.append(prism_x('shark_fin', fin, -0.013, 0.013, 'paint', bevel=0.006, segs=2))
    objs.append(prism_x('shark_fin_stripe', [(-0.72, 1.134), (-2.0, 1.12), (-2.0, 1.085), (-0.78, 1.085)],
                        -0.017, 0.017, 'accent', bevel=0.003, segs=1))

    # ---- engine cover louvres ----
    for i in range(6):
        y = -1.30 + i * 0.105
        if y > -0.70:
            break
        z = top_z(P, y, 0.24)
        objs.append(box('louver', (0.0, y, z + 0.012), (0.70, 0.05, 0.018), 'carbon', rot=(-20, 0, 0), bevel=0.006, segs=1))

    # ---- swan-neck rear wing ----
    objs.extend(CP.rear_wing('wing', x_half=0.94, y_le=-2.02, z=1.19, chord=0.35, thickness=0.115, camber=0.07,
                             sweep=0.07, dihedral=0.05, pylons='swan', pylon_mat='carbon', wing_mat='carbon',
                             endplate=True, aoa=8.0, endplate_h=0.19))

    # ---- tail ----
    objs.append(box('tail_house', (0.0, -2.345, 0.675), (1.68, 0.035, 0.095), 'dark', bevel=0.016, segs=2))
    objs.append(box('tail_bar', (0.0, -2.366, 0.675), (1.58, 0.022, 0.036), 'taillight', bevel=0.008, segs=2))
    for sx in (-1, 1):
        objs.append(box('tail_corner', (sx * 0.76, -2.358, 0.62), (0.05, 0.03, 0.15), 'taillight', bevel=0.012, segs=2))
    objs.append(box('tail_mesh', (0.0, -2.35, 0.51), (1.22, 0.045, 0.16), 'dark', bevel=0.025, segs=2))
    for sx in (-1, 1):
        objs.append(box('tail_vent', (sx * 0.72, -2.335, 0.50), (0.20, 0.05, 0.15), 'carbon', bevel=0.02, segs=2))
        pts = [(-2.04, 0.40), (-2.34, 0.48), (-2.34, 0.52), (-2.07, 0.45)]
        a, b = sorted((sx * 0.93, sx * 1.01))
        objs.append(prism_x('tail_fin', pts, a, b, 'carbon', bevel=0.006, segs=1))

    ramp = [(-1.45, 0.095), (-2.36, 0.30), (-2.36, 0.355), (-1.45, 0.14)]
    objs.append(prism_x('diffuser', ramp, -0.86, 0.86, 'carbon', bevel=0.006, segs=1))
    fin2 = [(-1.52, 0.094), (-2.365, 0.298), (-2.365, 0.225), (-2.0, 0.105), (-1.52, 0.082)]
    for x in (-0.70, -0.42, -0.14, 0.14, 0.42, 0.70):
        objs.append(prism_x('diff_fin', fin2, x - 0.011, x + 0.011, 'carbon', bevel=0.004, segs=1))

    # single central exhaust
    tip_prof = [(0.0, 0.0), (0.0, 0.058), (0.085, 0.058), (0.108, 0.070), (0.118, 0.070), (0.118, 0.058), (0.02, 0.052), (0.02, 0.0)]
    tip = lathe_y('exhaust', tip_prof, 22, 'chrome', sharp=35.0)
    for v in tip.data.vertices:
        v.co = Vector((v.co.x, -2.45 + v.co.y, 0.42 + v.co.z))
    tip.data.update()
    objs.append(tip)
    glow = lathe_y('exhaust_glow', [(0.0, 0.0), (0.0, 0.046), (0.008, 0.046), (0.008, 0.0)], 16, 'nitro', sharp=60.0)
    for v in glow.data.vertices:
        v.co = Vector((v.co.x, -2.352 + v.co.y, 0.42 + v.co.z))
    glow.data.update()
    objs.append(glow)

    return objs


if __name__ == '__main__':
    args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    t0 = time.time()
    objs = build()
    print('built in %.2fs, objects: %d' % (time.time() - t0, len(objs)))
    if '--preview' in args:
        wf = CP.make_wheel('wf', AXLES[0]['R'], AXLES[0]['W'], spokes=5, twin=True)
        wr = CP.make_wheel('wr', AXLES[1]['R'], AXLES[1]['W'], spokes=5, twin=True)
        for ax, wh in zip(AXLES, (wf, wr)):
            for sx in (-1, 1):
                for part in wh.values():
                    o = bpy.data.objects.new('pw_' + part.name, part.data)
                    bpy.context.scene.collection.objects.link(o)
                    o.location = (sx * ax['track'], ax['y'], ax['z'])
        pdir = os.environ.get('CAR_PREVIEW_DIR', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'previews'))
        os.makedirs(pdir, exist_ok=True)
        prefix = os.path.join(pdir, 'gt')
        CP.render_views(prefix, CP.DEFAULT_VIEWS[:3])
