"""
build_gt.py — "Vanguard LMP" Le Mans prototype (Blender procedural model -> game asset).

Low, wide tub with high fender crests + narrow bubble canopy, roof scoop, shark fin, swan-neck wing.

Run:  blender -b --factory-startup --python build_gt.py -- [--preview]
"""
import sys, os, math, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy
from mathutils import Vector
import carlib as C
import common_parts as CP
from carlib import Curve, smoothstep, lerp, clamp, box, prism_x, prism_y, prism_z, lathe_y
from carshell import Shell, patch, stripe_patch, cabin_side_patch, glass_window_border, cabin_top_patch, swept_top_patch, side_patch

PI = math.pi
NAME = 'gt'


def profiles():
    P = {}
    P['w'] = Curve([
        (-2.36, 0.84), (-2.28, 0.905), (-2.08, 0.955), (-1.78, 0.995), (-1.46, 1.012),
        (-1.15, 1.0), (-0.75, 0.955), (-0.20, 0.925), (0.30, 0.925), (0.75, 0.955),
        (1.20, 0.995), (1.44, 1.018), (1.75, 1.01), (2.05, 0.975), (2.22, 0.91),
        (2.31, 0.80), (2.36, 0.68),
    ])
    P['zb'] = Curve([
        (-2.36, 0.34), (-2.25, 0.25), (-2.0, 0.17), (-1.70, 0.135), (-1.3, 0.105),
        (0.0, 0.095), (1.0, 0.10), (1.70, 0.12), (2.05, 0.15), (2.24, 0.19), (2.36, 0.25),
    ])
    P['zm'] = Curve([
        (-2.36, 0.70), (-2.2, 0.72), (-1.8, 0.725), (-1.46, 0.715), (-1.1, 0.69),
        (-0.6, 0.655), (0.0, 0.635), (0.5, 0.625), (1.0, 0.625), (1.44, 0.635),
        (1.8, 0.615), (2.08, 0.575), (2.25, 0.52), (2.36, 0.46),
    ])
    P['crown'] = Curve([
        (-2.36, 0.03), (-2.15, 0.055), (-1.7, 0.045), (-1.0, 0.035), (-0.3, 0.03),
        (0.4, 0.03), (0.9, 0.035), (1.4, 0.03), (1.9, 0.022), (2.2, 0.015), (2.36, 0.01),
    ])
    P['zt'] = lambda y: P['zm'](y) + P['crown'](y)
    P['fe'] = Curve([
        (-2.36, 0.03), (-2.0, 0.06), (-1.66, 0.09), (-1.46, 0.105), (-1.15, 0.09),
        (-0.75, 0.035), (-0.5, 0.0), (0.5, 0.0), (0.85, 0.03), (1.12, 0.08),
        (1.44, 0.115), (1.72, 0.09), (2.0, 0.055), (2.22, 0.018), (2.36, 0.0),
    ])
    P['fp'] = Curve([(-3, 0.58), (3, 0.58)])
    P['nu'] = Curve([(-2.36, 2.7), (-1.0, 2.6), (0.0, 2.45), (0.9, 2.55), (1.6, 2.6), (2.36, 2.1)])
    P['nd'] = Curve([(-2.36, 7.5), (-1.46, 8.5), (0.0, 9.0), (1.44, 8.5), (2.36, 6.0)])
    P['tb'] = Curve([
        (-2.36, 0.08), (-1.3, 0.10), (-0.6, 0.13), (0.2, 0.13), (0.9, 0.11), (2.36, 0.06),
    ])
    P['tk'] = Curve([(-2.36, 0.08), (-1.0, 0.10), (0.2, 0.11), (1.5, 0.10), (2.36, 0.08)])
    return P


AXLES = [
    dict(y=1.44, R=0.35, W=0.31, z=0.35, track=0.865, front=True),
    dict(y=-1.46, R=0.36, W=0.35, z=0.36, track=0.865, front=False),
]
TUB_Y0, TUB_Y1 = -2.34, 2.34
CAB_Y0, CAB_Y1 = -1.12, 1.00


def build_cabin(tub):
    wc = Curve([
        (1.00, 0.68), (0.80, 0.73), (0.40, 0.78), (0.0, 0.80), (-0.40, 0.79),
        (-0.80, 0.76), (-1.12, 0.70),
    ])
    roof = Curve([
        (-1.12, 0.875), (-0.95, 0.92), (-0.72, 0.98), (-0.45, 1.025), (-0.15, 1.04),
        (0.12, 1.025), (0.38, 0.975), (0.62, 0.885), (0.82, 0.785), (0.94, 0.725), (1.00, 0.695),
    ])
    keys = []
    y = CAB_Y0
    while y <= CAB_Y1 + 1e-6:
        p, _ = tub.top_at_x(y, wc(y), 1)
        keys.append((y, p.z - 0.03))
        y += 0.07
    base = Curve(keys)
    Pc = {
        'w': wc,
        'zb': lambda y: base(y) - 0.08,
        'zm': base,
        'zt': roof,
        'nu': Curve([(-1.2, 2.9), (-0.3, 3.3), (0.3, 3.3), (1.1, 2.8)]),
        'nd': Curve([(-3, 2.0), (3, 2.0)]),
        'tb': Curve([(1.0, 0.16), (0.5, 0.32), (0.0, 0.40), (-0.5, 0.40), (-0.9, 0.34), (-1.12, 0.22)]),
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

    # ---- canopy glass ----
    objs.append(cabin_top_patch('ws_trim', cabin, 0.44, 1.00, -0.84, 0.84, 'dark', ns=10, nt=12, offset=0.0022, base=-0.010))
    objs.append(cabin_top_patch('windshield', cabin, 0.475, 0.975, -0.78, 0.78, 'glass', ns=12, nt=12, offset=0.0048, base=-0.010))
    win_corners = (0.76, 0.36, -0.42, -0.72)
    for sx in (-1, 1):
        objs.append(glass_window_border('side_trim', cabin, win_corners, ns=14, nt=7, side=sx, border=0.024, top_border=0.012, bot_border=0.010, roof_rail=0.06, belt=0.018))
        objs.append(cabin_side_patch('side_glass', cabin, win_corners, 'glass', ns=14, nt=7, offset=0.0048, base=-0.012, side=sx, roof_rail=0.06, belt=0.020))
        def belt_fn(s, t, sx=sx):
            y = -0.95 + (0.92 + 0.95) * s
            i, fy = cabin._station(y)
            zm = cabin.zm[i] * (1 - fy) + cabin.zm[i + 1] * fy
            return cabin.side_z(y, zm + 0.004 + t * 0.03, sx)
        objs.append(patch('belt_trim', belt_fn, 16, 2, 'dark', offset=0.003, base=-0.012))
    objs.append(cabin_top_patch('rear_trim', cabin, -1.10, -0.50, -0.66, 0.66, 'dark', ns=8, nt=10, offset=0.0022, base=-0.010))
    objs.append(cabin_top_patch('rear_glass', cabin, -1.075, -0.535, -0.60, 0.60, 'glass', ns=8, nt=10, offset=0.0048, base=-0.010))

    # ---- twin nose stripes ----
    for sx in (-1, 1):
        objs.append(stripe_patch('nose_stripe', tub, 1.05, 2.20, 0.045, 0.135, 'accent', ns=16, nt=2, offset=0.0032, base=-0.004, side=sx))

    # ---- LMP headlamps on the fender noses ----
    for sx in (-1, 1):
        objs.append(swept_top_patch('hl_house', tub, 2.33, 2.00, 0.48, 0.36, 0.80, 0.80, 'dark', ns=10, nt=5, offset=0.0032, base=-0.012, side=sx))
        objs.append(swept_top_patch('hl_lens', tub, 2.285, 2.10, 0.555, 0.455, 0.745, 0.70, 'headlight', ns=10, nt=3, offset=0.0052, base=-0.008, side=sx))
        # fender-top louvres (dark recess + carbon slats)
        objs.append(swept_top_patch('fv_recess', tub, 1.72, 1.24, 0.54, 0.54, 0.72, 0.72, 'dark', ns=8, nt=3, offset=0.003, base=-0.008, side=sx))
        for k in range(4):
            yy = 1.65 - k * 0.10
            zz = tub.top_at_x(yy, 0.63 * sx, 1)[0].z
            objs.append(box('fv_slat', (sx * 0.63, yy, zz + 0.012), (0.16, 0.05, 0.014), 'carbon', rot=(-18, 0, sx * -8), bevel=0.004, segs=1))

    # ---- arch lips ----
    for ax in AXLES:
        w_here = P['w'](ax['y'])
        for sx in (-1, 1):
            objs.append(CP.arch_flare('lip', sx, ax['y'], ax['z'], ax['R'] + 0.024, ax['R'] + 0.056,
                                      w_here - 0.05, w_here + 0.012, -15.0, 195.0, 'paint', segs=24))

    # ---- splitter, fences, dive planes, intakes ----
    sp = [(-0.78, 2.04), (0.78, 2.04), (0.99, 2.22), (0.975, 2.40), (0.64, 2.46), (0.0, 2.43),
          (-0.64, 2.46), (-0.975, 2.40), (-0.99, 2.22)]
    objs.append(prism_z('splitter', sp, 0.070, 0.104, 'carbon', bevel=0.007, segs=2))
    for sx in (-1, 1):
        pts = [(2.12, 0.104), (2.435, 0.104), (2.435, 0.255), (2.35, 0.24), (2.16, 0.145)]
        a, b = sorted((sx * 0.955, sx * 0.975))
        objs.append(prism_x('fence', pts, a, b, 'carbon', bevel=0.004, segs=1))
        for k, (zz, yy, ll) in enumerate(((0.27, 2.22, 0.20), (0.36, 2.15, 0.20))):
            pts2 = [(yy - ll * 0.5, zz), (yy + ll * 0.5, zz + 0.03), (yy + ll * 0.5, zz + 0.046), (yy - ll * 0.5, zz + 0.014)]
            a, b = sorted((sx * 0.90, sx * 1.035))
            objs.append(prism_x('diveplane', pts2, a, b, 'carbon', bevel=0.004, segs=1))
    objs.append(box('grille', (0.0, 2.30, 0.29), (0.90, 0.09, 0.165), 'dark', bevel=0.03, segs=2))
    objs.append(box('grille_lip', (0.0, 2.33, 0.39), (0.82, 0.06, 0.024), 'carbon', bevel=0.008, segs=1))
    for sx in (-1, 1):
        objs.append(box('intake', (sx * 0.585, 2.21, 0.275), (0.26, 0.15, 0.165), 'dark', rot=(0, 0, sx * 22), bevel=0.03, segs=2))
        objs.append(box('intake_blade', (sx * 0.60, 2.235, 0.365), (0.25, 0.06, 0.02), 'carbon', rot=(0, 0, sx * 22), bevel=0.006, segs=1))

    # ---- side skirts, side pods, mirrors ----
    for sx in (-1, 1):
        sk = [(-1.0, 0.062), (1.0, 0.062), (1.04, 0.098), (1.04, 0.135), (-1.0, 0.135)]
        a, b = sorted((sx * 0.62, sx * 0.845))
        objs.append(prism_x('skirt', sk, a, b, 'carbon', bevel=0.008, segs=2))
        for wy in (1.0, -1.0):
            pts = [(wy - 0.02, 0.06), (wy + 0.02, 0.06), (wy + 0.02, 0.20), (wy - 0.02, 0.175)]
            a, b = sorted((sx * 0.79, sx * 0.84))
            objs.append(prism_x('skirt_fin', pts, a, b, 'carbon', bevel=0.004, segs=1))
        duct = (-0.12, 0.40, -0.08, 0.60, -0.62, 0.66, -0.82, 0.45)
        objs.append(side_patch('side_duct', tub, duct, 'dark', ns=8, nt=4, offset=0.0035, base=-0.010, side=sx))
        blade = (-0.08, 0.60, -0.05, 0.64, -0.62, 0.70, -0.66, 0.665)
        objs.append(side_patch('side_blade', tub, blade, 'carbon', ns=8, nt=2, offset=0.014, base=0.0, side=sx))
        # vertical turning vane behind the front wheel
        pts = [(0.82, 0.19), (0.87, 0.19), (0.84, 0.42), (0.79, 0.40)]
        a, b = sorted((sx * 0.955, sx * 0.985))
        objs.append(prism_x('side_vane', pts, a, b, 'carbon', bevel=0.004, segs=1))
        objs.extend(CP.mirror_pod(sx * 1.02, 0.55, 0.78, 'paint', side=sx, scale=0.86, stalk_from=0.90))

    # ---- roof scoop + shark fin ----
    scoop = [(0.28, 0.985), (0.12, 1.07), (-0.22, 1.09), (-0.66, 1.035), (-1.20, 0.88),
             (-1.20, 0.80), (-0.6, 0.93), (-0.10, 0.975), (0.2, 0.975)]
    objs.append(prism_x('scoop', scoop, -0.085, 0.085, 'paint', bevel=0.022, segs=2))
    objs.append(box('scoop_mouth', (0.0, 0.27, 1.025), (0.115, 0.05, 0.052), 'dark', rot=(-40, 0, 0), bevel=0.012, segs=2))
    objs.append(box('scoop_stripe', (0.0, -0.12, 1.092), (0.07, 0.50, 0.012), 'accent', rot=(-2.0, 0, 0), bevel=0.004, segs=1))
    fin = [(-0.50, 1.055), (-1.10, 1.05), (-2.02, 1.03), (-2.02, 0.775), (-1.45, 0.745), (-1.0, 0.86), (-0.62, 0.985)]
    objs.append(prism_x('shark_fin', fin, -0.013, 0.013, 'paint', bevel=0.006, segs=2))
    objs.append(prism_x('fin_stripe', [(-0.64, 1.012), (-2.0, 1.0), (-2.0, 0.955), (-0.72, 0.975)], -0.017, 0.017, 'accent', bevel=0.003, segs=1))

    # ---- engine cover louvres on the rear deck ----
    def deck_fn(s, t):
        y = -1.92 + (-1.16 + 1.92) * s
        x = -0.46 + 0.92 * t
        return tub.top_at_x(y, x, 1)
    objs.append(patch('deck_cover', deck_fn, 8, 6, 'carbon', offset=0.003, base=-0.006))
    for k in range(6):
        yy = -1.88 + k * 0.105
        zz = tub.top_at_x(yy, 0.0, 1)[0].z
        objs.append(box('louver', (0.0, yy, zz + 0.014), (0.72, 0.05, 0.016), 'carbon', rot=(-17, 0, 0), bevel=0.005, segs=1))

    # ---- swan-neck rear wing ----
    objs.extend(CP.rear_wing('wing', x_half=0.93, y_le=-2.02, z=1.14, chord=0.35, thickness=0.115, camber=0.07,
                             sweep=0.07, dihedral=0.045, pylons='swan', pylon_mat='carbon', wing_mat='carbon',
                             endplate=True, aoa=8.0, endplate_h=0.18))

    # ---- tail ----
    objs.append(box('tail_valance', (0.0, -2.345, 0.345), (1.25, 0.05, 0.105), 'carbon', bevel=0.03, segs=2))
    objs.append(box('tail_house', (0.0, -2.345, 0.665), (1.28, 0.045, 0.15), 'dark', bevel=0.02, segs=2))
    objs.append(box('tail_bar', (0.0, -2.375, 0.665), (1.44, 0.022, 0.032), 'taillight', bevel=0.008, segs=2))
    for sx in (-1, 1):
        objs.append(box('tail_corner', (sx * 0.675, -2.365, 0.62), (0.042, 0.026, 0.125), 'taillight', bevel=0.012, segs=2))
    objs.append(box('tail_mesh', (0.0, -2.35, 0.475), (0.94, 0.045, 0.135), 'dark', bevel=0.025, segs=2))
    for sx in (-1, 1):
        objs.append(box('tail_vent', (sx * 0.60, -2.335, 0.475), (0.17, 0.05, 0.13), 'carbon', bevel=0.02, segs=2))
        pts = [(-1.93, 0.36), (-2.34, 0.44), (-2.34, 0.48), (-1.96, 0.41)]
        a, b = sorted((sx * 0.90, sx * 0.985))
        objs.append(prism_x('tail_fin', pts, a, b, 'carbon', bevel=0.005, segs=1))

    ramp = [(-1.45, 0.092), (-2.345, 0.29), (-2.345, 0.345), (-1.45, 0.138)]
    objs.append(prism_x('diffuser', ramp, -0.84, 0.84, 'carbon', bevel=0.006, segs=1))
    fin2 = [(-1.52, 0.092), (-2.35, 0.288), (-2.35, 0.22), (-2.0, 0.11), (-1.52, 0.078)]
    for x in (-0.68, -0.41, -0.135, 0.135, 0.41, 0.68):
        objs.append(prism_x('diff_fin', fin2, x - 0.011, x + 0.011, 'carbon', bevel=0.004, segs=1))

    # single centre exhaust
    tip = lathe_y('exhaust', [(0.0, 0.0), (0.0, 0.055), (0.085, 0.055), (0.108, 0.068), (0.118, 0.068),
                              (0.118, 0.055), (0.02, 0.05), (0.02, 0.0)], 22, 'chrome', sharp=35.0)
    for v in tip.data.vertices:
        v.co = Vector((v.co.x, -2.475 + v.co.y, 0.40 + v.co.z))
    tip.data.update()
    objs.append(tip)
    glow = lathe_y('exhaust_glow', [(0.0, 0.0), (0.0, 0.045), (0.008, 0.045), (0.008, 0.0)], 16, 'nitro', sharp=60.0)
    for v in glow.data.vertices:
        v.co = Vector((v.co.x, -2.357 + v.co.y, 0.40 + v.co.z))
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
        CP.render_views(os.path.join(pdir, 'gt'), CP.DEFAULT_VIEWS[:3])
