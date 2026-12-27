"""
build_supercar.py — "Vesper S" mid-engine supercar (Blender procedural model -> game asset).

Two-piece shell: low wide tub (wheel arches cut tight) + separate greenhouse with crisp belt line,
conforming glass / trim / stripe / lamp panels laid on the exact shell surface.

Run:  blender -b --factory-startup --python build_supercar.py -- [--preview]
"""
import sys, os, math, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy
from mathutils import Vector
import carlib as C
import common_parts as CP
import carshell as S
from carlib import Curve, smoothstep, lerp, clamp, box, prism_x, prism_y, prism_z, lathe_y
from carshell import Shell, patch, stripe_patch, top_patch, cabin_side_patch, glass_window_border, cabin_top_patch, swept_top_patch, side_patch

PI = math.pi
NAME = 'super'


# ----------------------------------------------------------------------------
# lower body (tub) profile — Blender local: X right, Y forward, Z up; metres
# ----------------------------------------------------------------------------
def profiles():
    P = {}
    # plan-view half width (widest line at the shoulder height zm)
    P['w'] = Curve([
        (-2.32, 0.85), (-2.24, 0.915), (-2.05, 0.965), (-1.75, 1.002), (-1.36, 1.02),
        (-1.10, 1.006), (-0.60, 0.972), (-0.05, 0.952), (0.45, 0.955), (0.95, 0.978),
        (1.36, 1.012), (1.70, 1.008), (2.0, 0.972), (2.18, 0.90), (2.28, 0.79), (2.32, 0.68),
    ])
    # floor
    P['zb'] = Curve([
        (-2.32, 0.36), (-2.22, 0.27), (-1.95, 0.19), (-1.60, 0.14), (-1.0, 0.115),
        (0.0, 0.11), (1.0, 0.115), (1.7, 0.135), (2.05, 0.165), (2.2, 0.20), (2.32, 0.27),
    ])
    # shoulder / belt line (widest point & top edge of the flank)
    P['zm'] = Curve([
        (-2.32, 0.82), (-2.20, 0.845), (-1.75, 0.86), (-1.36, 0.86), (-1.05, 0.842),
        (-0.55, 0.808), (0.0, 0.792), (0.45, 0.782), (0.95, 0.78), (1.36, 0.778),
        (1.70, 0.752), (2.0, 0.70), (2.18, 0.62), (2.32, 0.52),
    ])
    # crown: how high the centre of the top surface sits above the shoulder (hood / deck crown)
    P['crown'] = Curve([
        (-2.32, 0.03), (-2.15, 0.055), (-1.7, 0.045), (-1.1, 0.04), (-0.5, 0.038),
        (0.2, 0.038), (0.9, 0.04), (1.3, 0.032), (1.7, 0.024), (2.05, 0.018), (2.32, 0.01),
    ])
    P['zt'] = lambda y: P['zm'](y) + P['crown'](y)
    # raised fender crests above the wheel arches
    P['fe'] = Curve([
        (-2.32, 0.022), (-1.95, 0.040), (-1.60, 0.058), (-1.36, 0.066), (-1.08, 0.054),
        (-0.70, 0.018), (-0.45, 0.0), (0.55, 0.0), (0.90, 0.016), (1.12, 0.040),
        (1.36, 0.058), (1.66, 0.046), (1.95, 0.026), (2.15, 0.007), (2.32, 0.0),
    ])
    P['fp'] = Curve([(-3, 0.58), (3, 0.58)])
    P['nu'] = Curve([(-2.32, 2.7), (-1.2, 2.6), (0.0, 2.4), (0.9, 2.5), (1.6, 2.6), (2.32, 2.1)])
    P['nd'] = Curve([(-2.32, 7.5), (-1.36, 8.5), (0.0, 9.0), (1.36, 8.5), (2.32, 6.0)])
    P['tb'] = Curve([
        (-2.32, 0.10), (-1.2, 0.12), (-0.5, 0.15), (0.3, 0.16), (0.9, 0.13),
        (1.5, 0.10), (2.32, 0.06),
    ])
    P['tk'] = Curve([(-2.32, 0.08), (-1.0, 0.10), (0.2, 0.12), (1.5, 0.10), (2.32, 0.08)])
    return P


AXLES = [
    dict(y=1.36, R=0.35, W=0.31, z=0.35, track=0.855, front=True),
    dict(y=-1.36, R=0.36, W=0.35, z=0.36, track=0.855, front=False),
]
TUB_Y0, TUB_Y1 = -2.30, 2.30
CAB_Y0, CAB_Y1 = -1.16, 1.04


def build_cabin(tub):
    wc = Curve([
        (1.04, 0.72), (0.85, 0.775), (0.55, 0.80), (0.15, 0.815), (-0.25, 0.815),
        (-0.65, 0.80), (-0.95, 0.775), (-1.16, 0.735),
    ])
    roof = Curve([
        (-1.16, 0.945), (-1.05, 1.005), (-0.85, 1.08), (-0.62, 1.142), (-0.40, 1.182),
        (-0.15, 1.20), (0.12, 1.168), (0.40, 1.085), (0.64, 0.985), (0.84, 0.90),
        (0.97, 0.85), (1.04, 0.83),
    ])
    # base height: tuck the greenhouse 3 cm into the tub surface along its footprint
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
        'nu': Curve([(-1.2, 2.9), (-0.3, 3.35), (0.3, 3.35), (1.1, 2.8)]),
        'nd': Curve([(-3, 2.0), (3, 2.0)]),
        'tb': Curve([(1.04, 0.14), (0.5, 0.26), (0.0, 0.33), (-0.45, 0.35), (-0.85, 0.31), (-1.16, 0.22)]),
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
        for cut in C.wheel_arch_cutters(ax['y'], ax['z'], ax['R'] + 0.032, ax['track'], depth=0.62):
            C.boolean_cut(body, cut)
    C.set_sharp(body, 42.0)

    cabin, cbase, croof, cwc = build_cabin(tub)
    cab = cabin.to_mesh('cabin', 'paint', cap_front=False, cap_back=False)
    C.set_sharp(cab, 42.0)
    objs = [body, cab]

    # ---- glasshouse panels ----
    # windshield (glass + black surround)
    objs.append(cabin_top_patch('ws_trim', cabin, 0.395, 1.04, -0.84, 0.84, 'dark', ns=10, nt=12, offset=0.0022, base=-0.010))
    objs.append(cabin_top_patch('windshield', cabin, 0.435, 1.005, -0.775, 0.775, 'glass', ns=12, nt=12, offset=0.0048, base=-0.010))
    # side windows with rubber trim
    win_corners = (0.83, 0.30, -0.46, -0.80)
    for sx in (-1, 1):
        objs.append(glass_window_border('side_trim', cabin, win_corners, ns=14, nt=7, side=sx, border=0.026, top_border=0.012, bot_border=0.010, roof_rail=0.070, belt=0.020))
        objs.append(cabin_side_patch('side_glass', cabin, win_corners, 'glass', ns=14, nt=7, offset=0.0048, base=-0.012, side=sx, roof_rail=0.070, belt=0.022))
        # black belt-line strip along the greenhouse base hides the tub/cabin seam
        def belt_fn(s, t, sx=sx):
            y = -0.95 + (0.93 + 0.95) * s
            i, fy = cabin._station(y)
            zm = cabin.zm[i] * (1 - fy) + cabin.zm[i + 1] * fy
            z = zm + 0.004 + t * 0.034
            return cabin.side_z(y, z, sx)
        objs.append(patch('belt_trim', belt_fn, 16, 2, 'dark', offset=0.003, base=-0.012))
    # rear glass (engine bay window) + trim
    objs.append(cabin_top_patch('rear_trim', cabin, -1.125, -0.72, -0.60, 0.60, 'dark', ns=8, nt=10, offset=0.0022, base=-0.010))
    objs.append(cabin_top_patch('rear_glass', cabin, -1.10, -0.75, -0.54, 0.54, 'glass', ns=8, nt=10, offset=0.0048, base=-0.010))

    # ---- livery: twin centre stripes over hood and roof ----
    for sx in (-1, 1):
        objs.append(stripe_patch('hood_stripe', tub, 1.075, 2.13, 0.065, 0.195, 'accent', ns=18, nt=2, offset=0.0032, base=-0.004, side=sx))

        def roof_fn(s, t, sx=sx):
            y = -0.70 + (0.39 + 0.70) * s
            u = (0.085 + (0.25 - 0.085) * t) * sx
            return cabin.point_upper(y, u), cabin.normal_upper(y, u)
        objs.append(patch('roof_stripe', roof_fn, 14, 2, 'accent', offset=0.0038, base=-0.004))

    # ---- headlights: slim LED blades set into the fender tops, dark socket + lens ----
    for sx in (-1, 1):
        objs.append(swept_top_patch('hl_house', tub, 2.26, 1.94, 0.52, 0.38, 0.78, 0.79, 'dark', ns=10, nt=5, offset=0.0032, base=-0.012, side=sx))
        objs.append(swept_top_patch('hl_lens', tub, 2.225, 2.00, 0.60, 0.48, 0.725, 0.70, 'headlight', ns=10, nt=3, offset=0.0052, base=-0.008, side=sx))
        # thin carbon eyebrow over the lamp
        objs.append(swept_top_patch('hl_brow', tub, 2.25, 2.02, 0.575, 0.445, 0.60, 0.505, 'carbon', ns=8, nt=1, offset=0.0076, base=0.003, side=sx))
        # hood vents: dark recess + carbon slats
        objs.append(swept_top_patch('hood_vent', tub, 1.86, 1.50, 0.245, 0.245, 0.42, 0.42, 'dark', ns=6, nt=3, offset=0.003, base=-0.008, side=sx))
        for k in range(3):
            yy = 1.785 - k * 0.10
            zz = tub.top_at_x(yy, 0.33 * sx, 1)[0].z
            objs.append(box('hood_slat', (sx * 0.33, yy, zz + 0.012), (0.17, 0.05, 0.014), 'carbon', rot=(-16, 0, sx * -6), bevel=0.004, segs=1))

    # ---- fender arch lips ----
    for ax in AXLES:
        w_here = P['w'](ax['y'])
        for sx in (-1, 1):
            objs.append(CP.arch_flare('lip', sx, ax['y'], ax['z'], ax['R'] + 0.024, ax['R'] + 0.058,
                                      w_here - 0.055, w_here + 0.012, -15.0, 195.0, 'paint', segs=24))

    # ---- front splitter, grille, corner intakes ----
    sp = [(-0.78, 2.00), (0.78, 2.00), (0.96, 2.16), (0.94, 2.30), (0.62, 2.355), (0.0, 2.33),
          (-0.62, 2.355), (-0.94, 2.30), (-0.96, 2.16)]
    objs.append(prism_z('splitter', sp, 0.082, 0.115, 'carbon', bevel=0.007, segs=2))
    for sx in (-1, 1):
        pts = [(2.08, 0.115), (2.335, 0.115), (2.335, 0.215), (2.27, 0.20), (2.10, 0.135)]
        a, b = sorted((sx * 0.925, sx * 0.942))
        objs.append(prism_x('fence', pts, a, b, 'carbon', bevel=0.004, segs=1))
    objs.append(box('grille', (0.0, 2.285, 0.345), (0.92, 0.085, 0.165), 'dark', bevel=0.03, segs=2))
    objs.append(box('grille_lip', (0.0, 2.31, 0.448), (0.84, 0.06, 0.025), 'carbon', bevel=0.008, segs=1))
    for sx in (-1, 1):
        objs.append(box('intake', (sx * 0.575, 2.17, 0.325), (0.26, 0.16, 0.175), 'dark', rot=(0, 0, sx * 24), bevel=0.032, segs=2))
        objs.append(box('intake_blade', (sx * 0.60, 2.185, 0.415), (0.24, 0.07, 0.022), 'carbon', rot=(0, 0, sx * 24), bevel=0.006, segs=1))

    # ---- side skirts, side intakes, mirrors ----
    for sx in (-1, 1):
        sk = [(-1.02, 0.075), (1.02, 0.075), (1.06, 0.112), (1.06, 0.15), (-1.02, 0.15)]
        a, b = sorted((sx * 0.66, sx * 0.86))
        objs.append(prism_x('skirt', sk, a, b, 'carbon', bevel=0.008, segs=2))
        for wy in (1.02, -1.02):
            pts = [(wy - 0.02, 0.072), (wy + 0.02, 0.072), (wy + 0.02, 0.22), (wy - 0.02, 0.19)]
            a, b = sorted((sx * 0.80, sx * 0.85))
            objs.append(prism_x('skirt_fin', pts, a, b, 'carbon', bevel=0.004, segs=1))
        duct = (-0.46, 0.455, -0.22, 0.665, -0.70, 0.715, -0.92, 0.50)
        objs.append(side_patch('side_duct', tub, duct, 'dark', ns=8, nt=4, offset=0.0035, base=-0.010, side=sx))
        blade = (-0.22, 0.665, -0.20, 0.705, -0.70, 0.755, -0.74, 0.715)
        objs.append(side_patch('side_blade', tub, blade, 'carbon', ns=8, nt=2, offset=0.014, base=0.0, side=sx))
        objs.extend(CP.mirror_pod(sx * 0.995, 0.60, 0.90, 'paint', side=sx, scale=1.0, stalk_from=0.875))

    # ---- engine cover panel + louvres ----
    def deck_fn(s, t):
        y = -1.90 + (-1.20 + 1.90) * s
        x = -0.46 + 0.92 * t
        return tub.top_at_x(y, x, 1)
    objs.append(patch('deck_cover', deck_fn, 8, 6, 'carbon', offset=0.003, base=-0.006))
    for k in range(6):
        yy = -1.86 + k * 0.105
        zz = tub.top_at_x(yy, 0.0, 1)[0].z
        objs.append(box('louver', (0.0, yy, zz + 0.014), (0.70, 0.05, 0.016), 'carbon', rot=(-16, 0, 0), bevel=0.005, segs=1))

    # ---- rear wing ----
    objs.extend(CP.rear_wing('wing', x_half=0.88, y_le=-1.90, z=1.085, chord=0.32, thickness=0.11, camber=0.06,
                             sweep=0.06, dihedral=0.04, pylons='straight', pylon_mat='carbon', wing_mat='carbon',
                             endplate=True, aoa=7.0, endplate_h=0.135))

    # ---- tail: light bar, mesh panel, diffuser, exhausts ----
    objs.append(box('tail_valance', (0.0, -2.295, 0.405), (1.36, 0.05, 0.11), 'carbon', bevel=0.03, segs=2))
    objs.append(box('tail_house', (0.0, -2.305, 0.79), (1.36, 0.045, 0.175), 'dark', bevel=0.02, segs=2))
    objs.append(box('tail_bar', (0.0, -2.335, 0.79), (1.50, 0.022, 0.034), 'taillight', bevel=0.008, segs=2))
    for sx in (-1, 1):
        objs.append(box('tail_corner', (sx * 0.705, -2.325, 0.74), (0.045, 0.026, 0.14), 'taillight', bevel=0.012, segs=2))
    objs.append(box('tail_mesh', (0.0, -2.31, 0.56), (1.0, 0.045, 0.14), 'dark', bevel=0.025, segs=2))
    for sx in (-1, 1):
        objs.append(box('tail_vent', (sx * 0.62, -2.295, 0.555), (0.18, 0.05, 0.135), 'carbon', bevel=0.02, segs=2))
        pts = [(-1.93, 0.40), (-2.29, 0.49), (-2.29, 0.53), (-1.96, 0.45)]
        a, b = sorted((sx * 0.92, sx * 1.0))
        objs.append(prism_x('tail_fin', pts, a, b, 'carbon', bevel=0.005, segs=1))

    ramp = [(-1.48, 0.105), (-2.29, 0.30), (-2.29, 0.36), (-1.48, 0.15)]
    objs.append(prism_x('diffuser', ramp, -0.84, 0.84, 'carbon', bevel=0.006, segs=1))
    fin = [(-1.55, 0.105), (-2.30, 0.30), (-2.30, 0.245), (-2.0, 0.125), (-1.55, 0.085)]
    for x in (-0.66, -0.33, 0.0, 0.33, 0.66):
        objs.append(prism_x('diff_fin', fin, x - 0.011, x + 0.011, 'carbon', bevel=0.004, segs=1))

    for sx in (-1, 1):
        cx = sx * 0.235
        tip = lathe_y('exhaust', [(0.0, 0.0), (0.0, 0.050), (0.085, 0.050), (0.105, 0.060), (0.115, 0.060),
                                  (0.115, 0.050), (0.02, 0.045), (0.02, 0.0)], 20, 'chrome', sharp=35.0)
        for v in tip.data.vertices:
            v.co = Vector((v.co.x + cx, -2.445 + v.co.y, 0.455 + v.co.z))
        tip.data.update()
        objs.append(tip)
        glow = lathe_y('exhaust_glow', [(0.0, 0.0), (0.0, 0.040), (0.008, 0.040), (0.008, 0.0)], 16, 'nitro', sharp=60.0)
        for v in glow.data.vertices:
            v.co = Vector((v.co.x + cx, -2.342 + v.co.y, 0.455 + v.co.z))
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
        prefix = os.path.join(pdir, 'super')
        CP.render_views(prefix, CP.DEFAULT_VIEWS[:3])
