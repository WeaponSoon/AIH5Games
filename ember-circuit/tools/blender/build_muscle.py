"""
build_muscle.py — "Rampart GT" front-engine muscle / GT coupe (Blender procedural model -> game asset).

Run:  blender -b --factory-startup --python build_muscle.py -- [--preview]
"""
import sys, os, math, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy
from mathutils import Vector
import carlib as C
import common_parts as CP
from carlib import Curve, smoothstep, lerp, clamp, box, prism_x, prism_y, prism_z, lathe_y

PI = math.pi
NAME = 'muscle'
UPOW = 1.36


def profiles():
    P = {}
    P['w'] = Curve([
        (-2.40, 0.90), (-2.30, 0.965), (-2.0, 1.01), (-1.66, 1.035), (-1.40, 1.045),
        (-1.05, 1.03), (-0.55, 0.99), (0.0, 0.972), (0.55, 0.978), (1.02, 1.0),
        (1.46, 1.045), (1.78, 1.036), (2.08, 1.0), (2.26, 0.965), (2.36, 0.92), (2.42, 0.86),
    ])
    P['zb'] = Curve([
        (-2.42, 0.34), (-2.30, 0.27), (-2.05, 0.20), (-1.78, 0.155), (-1.35, 0.125),
        (0.0, 0.12), (1.0, 0.125), (1.7, 0.14), (2.05, 0.165), (2.25, 0.20), (2.42, 0.25),
    ])
    P['zm'] = Curve([
        (-2.42, 0.77), (-1.95, 0.775), (-1.40, 0.755), (-0.95, 0.735), (-0.35, 0.71),
        (0.3, 0.695), (0.9, 0.685), (1.46, 0.675), (1.85, 0.66), (2.15, 0.63), (2.42, 0.58),
    ])
    P['zt'] = Curve([
        (-2.42, 0.93), (-2.32, 1.005), (-2.12, 0.99), (-1.75, 0.975), (-1.42, 0.985),
        (-1.12, 1.045), (-0.86, 1.145), (-0.56, 1.225), (-0.20, 1.25), (0.16, 1.24),
        (0.42, 1.205), (0.66, 1.12), (0.86, 1.025), (1.04, 0.975), (1.5, 0.94),
        (1.95, 0.895), (2.2, 0.855), (2.34, 0.815), (2.42, 0.75),
    ])
    P['fe'] = Curve([
        (-2.42, 0.025), (-2.0, 0.045), (-1.65, 0.062), (-1.40, 0.070), (-1.05, 0.055),
        (-0.70, 0.02), (-0.48, 0.0), (0.72, 0.0), (0.98, 0.02), (1.2, 0.055),
        (1.46, 0.075), (1.74, 0.06), (2.0, 0.04), (2.22, 0.018), (2.42, 0.0),
    ])
    P['fp'] = Curve([(-3, 0.62), (3, 0.62)])
    P['nu'] = Curve([(-2.42, 2.8), (-1.0, 2.7), (0.2, 2.45), (1.0, 2.6), (2.42, 2.45)])
    P['nd'] = Curve([(-2.42, 3.4), (0.0, 3.5), (2.42, 3.4)])
    P['tb'] = Curve([
        (-2.42, 0.05), (-1.30, 0.07), (-1.02, 0.17), (-0.72, 0.30), (-0.36, 0.38),
        (0.12, 0.38), (0.42, 0.34), (0.68, 0.24), (0.94, 0.10), (1.2, 0.05), (2.42, 0.05),
    ])
    P['tk'] = Curve([(-2.42, 0.09), (0.0, 0.10), (2.42, 0.11)])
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
    au = abs(u); fp = 0.62
    tt = clamp((au - 0.06) / (fp - 0.06)) if au <= fp else clamp((1.0 - au) / (1.0 - fp))
    z += P['fe'](y) * (math.sin(PI * 0.5 * tt) ** 2)
    return z


AXLES = [
    dict(y=1.46, R=0.35, W=0.31, z=0.35, track=0.875, front=True),
    dict(y=-1.40, R=0.36, W=0.35, z=0.36, track=0.875, front=False),
]


def build():
    C.reset_scene()
    P = profiles()
    n_st = 48
    y0, y1 = -2.39, 2.39
    ys = [y0 + (y1 - y0) * i / (n_st - 1) for i in range(n_st)]

    def mat_fn(cx, cy, cz, nx, ny, nz, col, row, upper):
        ymid = 0.5 * (ys[row] + ys[row + 1])
        if upper and col is not None:
            ac = abs(col)
            if 0.44 < ymid < 1.00 and ac <= 4:          # windshield
                return 'glass'
            if -0.94 < ymid < 0.44 and 3 <= ac <= 5:    # door + quarter glass
                return 'glass'
            if -1.16 < ymid < -0.84 and ac <= 3:        # fastback rear glass
                return 'glass'
            # twin racing stripes over hood and roof
            if ac == 2 and (1.04 < ymid < 2.33 or -0.40 < ymid < 0.44):
                return 'accent'
        return None

    body = C.loft_body('body', ys, P, K=15, L=9, mat_fn=mat_fn, cap_mat='paint', crease=0.6, u_pow=UPOW)
    C.add_subsurf(body, 1)
    for ax in AXLES:
        for c in C.wheel_arch_cutters(ax['y'], ax['z'], ax['R'] + 0.045, 0.885, depth=0.68):
            C.boolean_cut(body, c)
    C.set_sharp(body, 42.0)
    objs = [body]

    # ---- fender flares ----
    for ax in AXLES:
        rw = ax['R']
        w_here = P['w'](ax['y'] + 0.02)
        for sx in (-1, 1):
            objs.append(CP.arch_flare('flare', sx, ax['y'], ax['z'], rw + 0.028, rw + 0.082,
                                      w_here - 0.10, w_here + 0.030, -10.0, 190.0, 'paint', segs=22))

    # ---- front splitter ----
    sp = [(-0.82, 2.14), (0.82, 2.14), (0.99, 2.30), (0.975, 2.42), (0.62, 2.455),
          (0.0, 2.435), (-0.62, 2.455), (-0.975, 2.42), (-0.99, 2.30)]
    objs.append(prism_z('splitter', sp, 0.098, 0.132, 'carbon', bevel=0.008, segs=2))

    # ---- front fascia: big grille, slim upper grille, intakes ----
    objs.append(box('grille_main', (0.0, 2.375, 0.555), (1.00, 0.10, 0.27), 'dark', bevel=0.045, segs=2))
    objs.append(box('grille_bar', (0.0, 2.415, 0.60), (0.94, 0.035, 0.035), 'carbon', bevel=0.012, segs=1))
    objs.append(box('grille_top', (0.0, 2.405, 0.715), (0.62, 0.07, 0.07), 'dark', bevel=0.028, segs=2))
    for sx in (-1, 1):
        objs.append(box('intake_side', (sx * 0.74, 2.355, 0.47), (0.20, 0.10, 0.20), 'dark', rot=(0, 0, sx * 22), bevel=0.04, segs=2))
        objs.append(box('intake_led', (sx * 0.775, 2.40, 0.585), (0.035, 0.03, 0.16), 'headlight', rot=(0, 0, sx * 22), bevel=0.01, segs=1))

    # ---- headlights: wrap-around lamp pods set into the front corners ----
    for sx in (-1, 1):
        rot = (-4.0, sx * -6.0, sx * 36.0)
        objs.append(CP.sphere_ellipsoid('hl_house', (sx * 0.66, 2.32, 0.705), (0.215, 0.090, 0.074), 'dark', segs=20, rings=10, rot=rot))
        objs.append(CP.sphere_ellipsoid('hl_lens', (sx * 0.672, 2.35, 0.706), (0.188, 0.078, 0.055), 'headlight', segs=20, rings=10, rot=rot))
        objs.append(box('hl_drl', (sx * 0.715, 2.375, 0.632), (0.022, 0.03, 0.085), 'headlight', rot=rot, bevel=0.008, segs=1))

    # ---- hood: twin vents + pins ----
    for sx in (-1, 1):
        zv = top_z(P, 1.70, 0.36)
        objs.append(box('hood_vent', (sx * 0.36, 1.70, zv + 0.004), (0.20, 0.44, 0.032), 'dark', rot=(3, 0, 0), bevel=0.016, segs=2))
        for k in range(3):
            yy = 1.56 + k * 0.14
            zz = top_z(P, yy, 0.36)
            objs.append(box('hood_slat', (sx * 0.36, yy, zz + 0.018), (0.19, 0.04, 0.018), 'carbon', rot=(3, 0, 0), bevel=0.006, segs=1))
        zp = top_z(P, 2.02, 0.66)
        pin = C.lathe_z('hood_pin', [(0.0, 0.0), (0.030, 0.0), (0.030, 0.022), (0.016, 0.030), (0.0, 0.030)], 14, 'chrome', sharp=40.0)
        for v in pin.data.vertices:
            v.co = Vector((v.co.x + sx * 0.66, v.co.y + 2.02, v.co.z + zp - 0.008))
        pin.data.update()
        objs.append(pin)

    # ---- side skirts, fender vents, mirrors ----
    for sx in (-1, 1):
        sk = [(-1.0, 0.112), (1.0, 0.112), (1.04, 0.155), (1.04, 0.195), (-1.0, 0.195)]
        a, b = sorted((sx * 0.90, sx * 1.01))
        objs.append(prism_x('skirt', sk, a, b, 'carbon', bevel=0.008, segs=2))
        for wy in (1.0, -1.0):
            pts = [(wy - 0.02, 0.108), (wy + 0.02, 0.108), (wy + 0.02, 0.26), (wy - 0.02, 0.225)]
            a, b = sorted((sx * 0.955, sx * 1.0))
            objs.append(prism_x('skirt_fin', pts, a, b, 'carbon', bevel=0.004, segs=1))
        # fender vent behind the front wheel
        wv = P['w'](0.90)
        objs.append(box('fender_vent', (sx * (wv - 0.012), 0.90, 0.575), (0.05, 0.26, 0.085), 'dark', rot=(0, 0, sx * -3), bevel=0.02, segs=2))
        objs.append(box('fender_vent_blade', (sx * (wv + 0.012), 0.90, 0.605), (0.03, 0.27, 0.024), 'carbon', rot=(0, 0, sx * -3), bevel=0.008, segs=1))
        # rear quarter window louvre (classic muscle car touch)
        for k in range(3):
            yy = -0.62 - k * 0.11
            xw = P['w'](yy) * 0.99
            objs.append(box('quarter_louver', (sx * (xw - 0.03), yy, 0.985), (0.05, 0.075, 0.13), 'carbon', rot=(0, 0, 0), bevel=0.012, segs=1))
        objs.extend(CP.mirror_pod(sx * 1.0, 0.54, 0.935, 'paint', side=sx, scale=0.96))

    # ---- rear: dark tail panel, triple-bar lamps, ducktail, wing, diffuser ----
    objs.append(box('tail_panel', (0.0, -2.385, 0.80), (1.06, 0.04, 0.235), 'dark', bevel=0.022, segs=2))
    for sx in (-1, 1):
        for k in range(3):
            x = sx * (0.50 + k * 0.10)
            objs.append(box('tail_bar', (x, -2.405, 0.80), (0.048, 0.03, 0.18), 'taillight', bevel=0.014, segs=2))
    # outer wrap-around tail lamps
    for sx in (-1, 1):
        objs.append(box('tail_side', (sx * 0.905, -2.32, 0.80), (0.06, 0.16, 0.055), 'taillight', rot=(0, 0, sx * -10), bevel=0.014, segs=2))
    objs.append(box('tail_mesh', (0.0, -2.388, 0.50), (1.34, 0.04, 0.16), 'dark', bevel=0.03, segs=2))
    objs.append(box('tail_badge', (0.0, -2.405, 0.80), (0.10, 0.03, 0.055), 'chrome', bevel=0.012, segs=1))
    # ducktail lip
    objs.append(box('ducktail', (0.0, -2.30, 1.028), (1.80, 0.24, 0.04), 'paint', rot=(14, 0, 0), bevel=0.014, segs=2))

    objs.extend(CP.rear_wing('wing', x_half=0.86, y_le=-2.12, z=1.185, chord=0.29, thickness=0.125, camber=0.05,
                             sweep=0.0, dihedral=0.025, pylons='upright', pylon_mat='carbon', wing_mat='carbon',
                             endplate=True, aoa=8.0, endplate_h=0.115))

    ramp = [(-1.50, 0.122), (-2.385, 0.32), (-2.385, 0.375), (-1.50, 0.165)]
    objs.append(prism_x('diffuser', ramp, -0.84, 0.84, 'carbon', bevel=0.006, segs=1))
    fin = [(-1.58, 0.12), (-2.39, 0.318), (-2.39, 0.25), (-2.02, 0.128), (-1.58, 0.105)]
    for x in (-0.60, -0.30, 0.0, 0.30, 0.60):
        objs.append(prism_x('diff_fin', fin, x - 0.011, x + 0.011, 'carbon', bevel=0.004, segs=1))

    # quad exhaust tips
    for sx in (-1, 1):
        for k in range(2):
            cx = sx * (0.30 + k * 0.115)
            tip_prof = [(0.0, 0.0), (0.0, 0.040), (0.075, 0.040), (0.092, 0.048), (0.10, 0.048), (0.10, 0.040), (0.02, 0.036), (0.02, 0.0)]
            tip = lathe_y('exhaust', tip_prof, 18, 'chrome', sharp=35.0)
            for v in tip.data.vertices:
                v.co = Vector((v.co.x + cx, -2.47 + v.co.y, 0.455 + v.co.z))
            tip.data.update()
            objs.append(tip)
            glow = lathe_y('exhaust_glow', [(0.0, 0.0), (0.0, 0.032), (0.008, 0.032), (0.008, 0.0)], 14, 'nitro', sharp=60.0)
            for v in glow.data.vertices:
                v.co = Vector((v.co.x + cx, -2.392 + v.co.y, 0.455 + v.co.z))
            glow.data.update()
            objs.append(glow)

    return objs


if __name__ == '__main__':
    args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    t0 = time.time()
    objs = build()
    print('built in %.2fs, objects: %d' % (time.time() - t0, len(objs)))
    if '--preview' in args:
        wf = CP.make_wheel('wf', AXLES[0]['R'], AXLES[0]['W'], spokes=5, twin=False)
        wr = CP.make_wheel('wr', AXLES[1]['R'], AXLES[1]['W'], spokes=5, twin=False)
        for ax, wh in zip(AXLES, (wf, wr)):
            for sx in (-1, 1):
                for part in wh.values():
                    o = bpy.data.objects.new('pw_' + part.name, part.data)
                    bpy.context.scene.collection.objects.link(o)
                    o.location = (sx * ax['track'], ax['y'], ax['z'])
        pdir = os.environ.get('CAR_PREVIEW_DIR', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'previews'))
        os.makedirs(pdir, exist_ok=True)
        prefix = os.path.join(pdir, 'muscle')
        CP.render_views(prefix, CP.DEFAULT_VIEWS[:3])
