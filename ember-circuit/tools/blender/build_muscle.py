"""
build_muscle.py — "Rampart GT" front-engine muscle coupe (Blender procedural model -> game asset).

Long bonnet, set-back cabin with door + quarter glass and B-pillar, triple-bar tail lamps, ducktail + wing.

Run:  blender -b --factory-startup --python build_muscle.py -- [--preview]
"""
import sys, os, math, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy
from mathutils import Vector
import carlib as C
import common_parts as CP
from carlib import Curve, smoothstep, lerp, clamp, box, prism_x, prism_y, prism_z, lathe_y, lathe_z
from carshell import Shell, patch, stripe_patch, cabin_side_patch, glass_window_border, cabin_top_patch, swept_top_patch, side_patch

PI = math.pi
NAME = 'muscle'


def profiles():
    P = {}
    P['w'] = Curve([
        (-2.42, 0.90), (-2.34, 0.955), (-2.15, 0.99), (-1.85, 1.01), (-1.40, 1.02),
        (-1.05, 1.01), (-0.55, 0.975), (0.0, 0.96), (0.55, 0.965), (1.05, 0.99),
        (1.46, 1.02), (1.78, 1.015), (2.08, 0.985), (2.26, 0.945), (2.36, 0.90), (2.42, 0.84),
    ])
    P['zb'] = Curve([
        (-2.42, 0.36), (-2.32, 0.28), (-2.05, 0.20), (-1.78, 0.155), (-1.35, 0.125),
        (0.0, 0.12), (1.0, 0.125), (1.70, 0.14), (2.05, 0.165), (2.25, 0.20), (2.42, 0.27),
    ])
    P['zm'] = Curve([
        (-2.42, 0.84), (-2.25, 0.865), (-1.80, 0.875), (-1.40, 0.875), (-1.0, 0.855),
        (-0.5, 0.835), (0.0, 0.825), (0.5, 0.825), (1.0, 0.835), (1.46, 0.85),
        (1.80, 0.83), (2.10, 0.78), (2.28, 0.70), (2.42, 0.60),
    ])
    P['crown'] = Curve([
        (-2.42, 0.03), (-2.2, 0.05), (-1.7, 0.04), (-1.0, 0.035), (-0.2, 0.035),
        (0.5, 0.04), (1.0, 0.045), (1.5, 0.035), (2.0, 0.028), (2.3, 0.02), (2.42, 0.01),
    ])
    P['zt'] = lambda y: P['zm'](y) + P['crown'](y)
    P['fe'] = Curve([
        (-2.42, 0.03), (-2.05, 0.05), (-1.66, 0.065), (-1.40, 0.075), (-1.08, 0.06),
        (-0.72, 0.02), (-0.5, 0.0), (0.6, 0.0), (0.95, 0.02), (1.18, 0.055),
        (1.46, 0.075), (1.76, 0.06), (2.02, 0.04), (2.24, 0.015), (2.42, 0.0),
    ])
    P['fp'] = Curve([(-3, 0.60), (3, 0.60)])
    P['nu'] = Curve([(-2.42, 3.2), (-1.0, 3.0), (0.0, 2.9), (1.2, 3.0), (2.42, 2.6)])
    P['nd'] = Curve([(-2.42, 7.5), (-1.40, 8.5), (0.0, 9.0), (1.46, 8.5), (2.42, 6.5)])
    P['tb'] = Curve([(-2.42, 0.08), (-1.4, 0.10), (-0.5, 0.12), (0.3, 0.12), (1.0, 0.10), (2.42, 0.06)])
    P['tk'] = Curve([(-2.42, 0.07), (-1.0, 0.09), (0.2, 0.10), (1.5, 0.09), (2.42, 0.07)])
    return P


AXLES = [
    dict(y=1.46, R=0.35, W=0.31, z=0.35, track=0.865, front=True),
    dict(y=-1.40, R=0.36, W=0.35, z=0.36, track=0.865, front=False),
]
TUB_Y0, TUB_Y1 = -2.40, 2.40
CAB_Y0, CAB_Y1 = -1.16, 0.78


def build_cabin(tub):
    wc = Curve([
        (0.78, 0.73), (0.58, 0.785), (0.25, 0.81), (-0.15, 0.81), (-0.6, 0.80),
        (-0.95, 0.775), (-1.16, 0.73),
    ])
    roof = Curve([
        (-1.16, 0.955), (-1.02, 1.02), (-0.82, 1.10), (-0.58, 1.185), (-0.35, 1.24),
        (-0.12, 1.26), (0.12, 1.245), (0.32, 1.19), (0.50, 1.09), (0.64, 0.99),
        (0.74, 0.92), (0.80, 0.87),
    ])
    keys = []
    y = CAB_Y0
    while y <= CAB_Y1 + 1e-6:
        p, _ = tub.top_at_x(y, wc(y), 1)
        keys.append((y, p.z - 0.032))
        y += 0.07
    base = Curve(keys)
    Pc = {
        'w': wc,
        'zb': lambda y: base(y) - 0.09,
        'zm': base,
        'zt': roof,
        'nu': Curve([(-1.2, 2.9), (-0.3, 3.25), (0.3, 3.25), (0.9, 2.8)]),
        'nd': Curve([(-3, 2.0), (3, 2.0)]),
        'tb': Curve([(0.78, 0.14), (0.3, 0.25), (-0.1, 0.31), (-0.5, 0.32), (-0.9, 0.27), (-1.16, 0.20)]),
        'tk': Curve([(-3, 0.05), (3, 0.05)]),
        'fp': Curve([(-3, 0.5), (3, 0.5)]),
    }
    n = 40
    ys = [CAB_Y0 + (CAB_Y1 - CAB_Y0) * i / (n - 1) for i in range(n)]
    return Shell(Pc, ys, K=17, L=5, fe=False), base, roof, wc


def build():
    C.reset_scene()
    P = profiles()
    n = 64
    ys = [TUB_Y0 + (TUB_Y1 - TUB_Y0) * i / (n - 1) for i in range(n)]
    tub = Shell(P, ys, K=21, L=9)
    body = tub.to_mesh('body', 'paint')
    for ax in AXLES:
        for cut in C.wheel_arch_cutters(ax['y'], ax['z'], ax['R'] + 0.032, ax['track'], depth=0.64):
            C.boolean_cut(body, cut)
    C.set_sharp(body, 42.0)

    cabin, cbase, croof, cwc = build_cabin(tub)
    cab = cabin.to_mesh('cabin', 'paint', cap_front=False, cap_back=False)
    C.set_sharp(cab, 42.0)
    objs = [body, cab]

    # ---- greenhouse glass ----
    objs.append(cabin_top_patch('ws_trim', cabin, 0.255, 0.78, -0.84, 0.84, 'dark', ns=10, nt=12, offset=0.0022, base=-0.010))
    objs.append(cabin_top_patch('windshield', cabin, 0.295, 0.745, -0.78, 0.78, 'glass', ns=12, nt=12, offset=0.0048, base=-0.010))
    door_corners = (0.60, 0.16, -0.34, -0.52)
    qtr_corners = (-0.62, -0.42, -0.72, -1.02)
    for sx in (-1, 1):
        objs.append(glass_window_border('door_trim', cabin, door_corners, ns=14, nt=7, side=sx, border=0.024, top_border=0.012, bot_border=0.010, roof_rail=0.062, belt=0.018))
        objs.append(cabin_side_patch('door_glass', cabin, door_corners, 'glass', ns=14, nt=7, offset=0.0048, base=-0.012, side=sx, roof_rail=0.062, belt=0.020))
        objs.append(glass_window_border('qtr_trim', cabin, qtr_corners, ns=12, nt=6, side=sx, border=0.022, top_border=0.012, bot_border=0.010, roof_rail=0.075, belt=0.018))
        objs.append(cabin_side_patch('qtr_glass', cabin, qtr_corners, 'glass', ns=12, nt=6, offset=0.0048, base=-0.012, side=sx, roof_rail=0.075, belt=0.020))
        def belt_fn(s, t, sx=sx):
            y = -0.98 + (0.68 + 0.98) * s
            i, fy = cabin._station(y)
            zm = cabin.zm[i] * (1 - fy) + cabin.zm[i + 1] * fy
            return cabin.side_z(y, zm + 0.004 + t * 0.03, sx)
        objs.append(patch('belt_trim', belt_fn, 16, 2, 'dark', offset=0.003, base=-0.012))
    # black B-pillar cover between door and quarter glass
    for sx in (-1, 1):
        def bpillar_fn(s, t, sx=sx):
            yb = -0.52 + (-0.62 + 0.52) * s
            yt = -0.337 + (-0.428 + 0.337) * s
            y = yb + (yt - yb) * t
            i, fy = cabin._station(y)
            zm = cabin.zm[i] * (1 - fy) + cabin.zm[i + 1] * fy
            zt = cabin.zt[i] * (1 - fy) + cabin.zt[i + 1] * fy
            z = zm + 0.03 + (zt - 0.066 - zm - 0.03) * t
            return cabin.side_z(y, z, sx)
        objs.append(patch('b_pillar', bpillar_fn, 3, 8, 'dark', offset=0.0036, base=-0.010))
    # rear window + trim (fastback)
    objs.append(cabin_top_patch('rw_trim', cabin, -1.13, -0.58, -0.68, 0.68, 'dark', ns=8, nt=10, offset=0.0022, base=-0.010))
    objs.append(cabin_top_patch('rear_glass', cabin, -1.105, -0.615, -0.62, 0.62, 'glass', ns=8, nt=10, offset=0.0048, base=-0.010))

    # ---- twin stripes: bonnet, roof, boot lid ----
    for sx in (-1, 1):
        objs.append(stripe_patch('hood_stripe', tub, 0.83, 2.22, 0.07, 0.20, 'accent', ns=18, nt=2, offset=0.0032, base=-0.004, side=sx))
        objs.append(stripe_patch('deck_stripe', tub, -2.24, -1.19, 0.07, 0.20, 'accent', ns=12, nt=2, offset=0.0032, base=-0.004, side=sx))

        def roof_fn(s, t, sx=sx):
            y = -0.60 + (0.27 + 0.60) * s
            u = (0.085 + (0.245 - 0.085) * t) * sx
            return cabin.point_upper(y, u), cabin.normal_upper(y, u)
        objs.append(patch('roof_stripe', roof_fn, 12, 2, 'accent', offset=0.0038, base=-0.004))

    # ---- twin rectangular headlamps set into the front corners ----
    for sx in (-1, 1):
        objs.append(swept_top_patch('hl_house', tub, 2.385, 2.09, 0.48, 0.42, 0.82, 0.81, 'dark', ns=8, nt=5, offset=0.0032, base=-0.012, side=sx))
        objs.append(swept_top_patch('hl_lens1', tub, 2.345, 2.17, 0.535, 0.49, 0.63, 0.60, 'headlight', ns=6, nt=3, offset=0.0050, base=-0.008, side=sx))
        objs.append(swept_top_patch('hl_lens2', tub, 2.345, 2.17, 0.675, 0.645, 0.775, 0.76, 'headlight', ns=6, nt=3, offset=0.0050, base=-0.008, side=sx))
        # bonnet vents + carbon slats
        objs.append(swept_top_patch('hood_vent', tub, 2.02, 1.62, 0.25, 0.25, 0.41, 0.41, 'dark', ns=6, nt=3, offset=0.003, base=-0.008, side=sx))
        for k in range(3):
            yy = 1.945 - k * 0.105
            zz = tub.top_at_x(yy, 0.33 * sx, 1)[0].z
            objs.append(box('hood_slat', (sx * 0.33, yy, zz + 0.012), (0.155, 0.05, 0.014), 'carbon', rot=(-16, 0, sx * -4), bevel=0.004, segs=1))

    # ---- arch lips ----
    for ax in AXLES:
        w_here = P['w'](ax['y'])
        for sx in (-1, 1):
            objs.append(CP.arch_flare('lip', sx, ax['y'], ax['z'], ax['R'] + 0.024, ax['R'] + 0.056,
                                      w_here - 0.05, w_here + 0.012, -15.0, 195.0, 'paint', segs=24))

    # ---- front splitter, grille, upper grille, corner intakes ----
    sp = [(-0.80, 2.08), (0.80, 2.08), (0.985, 2.24), (0.97, 2.38), (0.62, 2.435), (0.0, 2.41),
          (-0.62, 2.435), (-0.97, 2.38), (-0.985, 2.24)]
    objs.append(prism_z('splitter', sp, 0.095, 0.128, 'carbon', bevel=0.008, segs=2))
    objs.append(box('grille', (0.0, 2.385, 0.50), (0.96, 0.09, 0.235), 'dark', bevel=0.04, segs=2))
    objs.append(box('grille_bar', (0.0, 2.425, 0.545), (0.90, 0.035, 0.03), 'carbon', bevel=0.01, segs=1))
    objs.append(box('grille_top', (0.0, 2.41, 0.665), (0.60, 0.07, 0.07), 'dark', bevel=0.028, segs=2))
    for sx in (-1, 1):
        objs.append(box('intake', (sx * 0.73, 2.35, 0.435), (0.20, 0.10, 0.195), 'dark', rot=(0, 0, sx * 20), bevel=0.038, segs=2))
        objs.append(box('intake_led', (sx * 0.765, 2.395, 0.535), (0.032, 0.03, 0.15), 'headlight', rot=(0, 0, sx * 20), bevel=0.01, segs=1))

    # ---- side skirts, fender vent, mirrors ----
    for sx in (-1, 1):
        sk = [(-1.00, 0.078), (1.00, 0.078), (1.04, 0.115), (1.04, 0.155), (-1.00, 0.155)]
        a, b = sorted((sx * 0.67, sx * 0.865))
        objs.append(prism_x('skirt', sk, a, b, 'carbon', bevel=0.008, segs=2))
        for wy in (1.0, -1.0):
            pts = [(wy - 0.02, 0.076), (wy + 0.02, 0.076), (wy + 0.02, 0.225), (wy - 0.02, 0.195)]
            a, b = sorted((sx * 0.80, sx * 0.86))
            objs.append(prism_x('skirt_fin', pts, a, b, 'carbon', bevel=0.004, segs=1))
        vent = (0.80, 0.545, 0.84, 0.635, 1.0, 0.635, 1.02, 0.545)
        objs.append(side_patch('fender_vent', tub, vent, 'dark', ns=5, nt=3, offset=0.0035, base=-0.010, side=sx))
        blade = (0.83, 0.635, 0.85, 0.66, 1.0, 0.66, 1.02, 0.635)
        objs.append(side_patch('fender_blade', tub, blade, 'carbon', ns=5, nt=2, offset=0.012, base=0.0, side=sx))
        # rear side marker lamp on the flank
        objs.append(side_patch('marker', tub, (-2.06, 0.735, -2.06, 0.79, -2.20, 0.79, -2.20, 0.745), 'taillight', ns=3, nt=2, offset=0.004, base=-0.008, side=sx))
        objs.extend(CP.mirror_pod(sx * 1.03, 0.56, 0.93, 'paint', side=sx, scale=0.95, stalk_from=0.895))

    # ---- tail: dark panel, triple-bar lamps, wrap lamps, badge, ducktail, mesh, valance ----
    objs.append(box('tail_panel', (0.0, -2.405, 0.80), (1.30, 0.045, 0.225), 'dark', bevel=0.022, segs=2))
    for sx in (-1, 1):
        for k in range(3):
            x = sx * (0.46 + k * 0.095)
            objs.append(box('tail_bar', (x, -2.435, 0.80), (0.046, 0.024, 0.175), 'taillight', bevel=0.014, segs=2))
        objs.append(box('tail_side', (sx * 0.925, -2.33, 0.80), (0.055, 0.15, 0.05), 'taillight', rot=(0, 0, sx * -10), bevel=0.014, segs=2))
    objs.append(box('tail_badge', (0.0, -2.435, 0.805), (0.10, 0.028, 0.05), 'chrome', bevel=0.012, segs=1))
    objs.append(box('ducktail', (0.0, -2.325, 0.89), (1.78, 0.24, 0.04), 'paint', rot=(13, 0, 0), bevel=0.014, segs=2))
    objs.append(box('tail_mesh', (0.0, -2.415, 0.50), (1.28, 0.045, 0.15), 'dark', bevel=0.03, segs=2))
    objs.append(box('tail_valance', (0.0, -2.405, 0.385), (1.50, 0.045, 0.09), 'carbon', bevel=0.025, segs=2))

    objs.extend(CP.rear_wing('wing', x_half=0.86, y_le=-2.14, z=1.165, chord=0.28, thickness=0.125, camber=0.05,
                             sweep=0.0, dihedral=0.022, pylons='upright', pylon_mat='carbon', wing_mat='carbon',
                             endplate=True, aoa=8.0, endplate_h=0.105))

    ramp = [(-1.50, 0.115), (-2.405, 0.315), (-2.405, 0.37), (-1.50, 0.16)]
    objs.append(prism_x('diffuser', ramp, -0.84, 0.84, 'carbon', bevel=0.006, segs=1))
    fin = [(-1.58, 0.115), (-2.41, 0.315), (-2.41, 0.25), (-2.04, 0.128), (-1.58, 0.10)]
    for x in (-0.60, -0.30, 0.0, 0.30, 0.60):
        objs.append(prism_x('diff_fin', fin, x - 0.011, x + 0.011, 'carbon', bevel=0.004, segs=1))

    # quad exhausts
    for sx in (-1, 1):
        for k in range(2):
            cx = sx * (0.30 + k * 0.115)
            tip = lathe_y('exhaust', [(0.0, 0.0), (0.0, 0.040), (0.075, 0.040), (0.092, 0.048), (0.10, 0.048),
                                      (0.10, 0.040), (0.02, 0.036), (0.02, 0.0)], 18, 'chrome', sharp=35.0)
            for v in tip.data.vertices:
                v.co = Vector((v.co.x + cx, -2.485 + v.co.y, 0.445 + v.co.z))
            tip.data.update()
            objs.append(tip)
            glow = lathe_y('exhaust_glow', [(0.0, 0.0), (0.0, 0.032), (0.008, 0.032), (0.008, 0.0)], 14, 'nitro', sharp=60.0)
            for v in glow.data.vertices:
                v.co = Vector((v.co.x + cx, -2.407 + v.co.y, 0.445 + v.co.z))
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
        CP.render_views(os.path.join(pdir, 'muscle'), CP.DEFAULT_VIEWS[:3])
