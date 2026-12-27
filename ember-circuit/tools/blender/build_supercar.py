"""
build_supercar.py — "Vesper S" mid-engine supercar (Blender procedural model -> game asset).

Run:  blender -b --factory-startup --python build_supercar.py -- [--preview]
"""
import sys, os, math, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy
from mathutils import Vector
import carlib as C
import common_parts as CP
from carlib import Curve, smoothstep, lerp, clamp, box, prism_x, prism_y, prism_z, lathe_y

PI = math.pi
NAME = 'super'


# ----------------------------------------------------------------------------
# body profile (Blender local: X right, Y forward, Z up; metres)
# ----------------------------------------------------------------------------
def profiles():
    P = {}
    P['w'] = Curve([
        (-2.27, 0.93), (-2.16, 0.975), (-1.86, 1.01), (-1.52, 1.04), (-1.33, 1.048),
        (-1.05, 1.03), (-0.60, 0.992), (-0.10, 0.975), (0.45, 0.976), (0.95, 1.0),
        (1.34, 1.042), (1.62, 1.036), (1.90, 1.005), (2.08, 0.955), (2.18, 0.885), (2.27, 0.77),
    ])
    P['zb'] = Curve([
        (-2.27, 0.37), (-2.17, 0.275), (-1.96, 0.20), (-1.70, 0.155), (-1.30, 0.125),
        (0.0, 0.115), (1.0, 0.12), (1.60, 0.14), (1.95, 0.165), (2.12, 0.20), (2.27, 0.265),
    ])
    P['zm'] = Curve([
        (-2.27, 0.72), (-1.80, 0.72), (-1.33, 0.70), (-0.90, 0.675), (-0.30, 0.645),
        (0.35, 0.62), (0.95, 0.60), (1.34, 0.60), (1.75, 0.58), (2.05, 0.54), (2.27, 0.50),
    ])
    P['zt'] = Curve([
        (-2.27, 0.85), (-2.18, 0.905), (-1.95, 0.92), (-1.60, 0.93), (-1.36, 0.955),
        (-1.10, 1.01), (-0.82, 1.10), (-0.52, 1.175), (-0.18, 1.205), (0.10, 1.195),
        (0.38, 1.145), (0.64, 1.05), (0.86, 0.925), (1.06, 0.835), (1.36, 0.775),
        (1.75, 0.735), (2.0, 0.685), (2.14, 0.63), (2.27, 0.545),
    ])
    P['fe'] = Curve([
        (-2.27, 0.035), (-1.9, 0.055), (-1.55, 0.075), (-1.33, 0.085), (-1.05, 0.07),
        (-0.70, 0.025), (-0.48, 0.0), (0.55, 0.0), (0.90, 0.02), (1.12, 0.055),
        (1.34, 0.095), (1.62, 0.07), (1.90, 0.04), (2.12, 0.015), (2.27, 0.0),
    ])
    P['fp'] = Curve([(-3, 0.60), (3, 0.60)])
    P['nu'] = Curve([(-2.27, 2.5), (-1.0, 2.35), (0.0, 2.15), (0.8, 2.2), (1.5, 2.3), (2.27, 2.0)])
    P['nd'] = Curve([(-2.27, 3.0), (0.0, 3.3), (2.27, 3.0)])
    P['tb'] = Curve([
        (-2.27, 0.06), (-1.45, 0.08), (-1.15, 0.2), (-0.85, 0.38), (-0.45, 0.46),
        (0.0, 0.45), (0.35, 0.40), (0.62, 0.30), (0.9, 0.12), (1.15, 0.05), (2.27, 0.05),
    ])
    P['tk'] = Curve([(-2.27, 0.10), (0.0, 0.12), (2.27, 0.14)])
    return P


UPOW = 1.42


def top_z(P, y, x_abs):
    """Approximate top-surface height at longitudinal y and |x| (for seating add-ons on the shell)."""
    w = P['w'](y)
    zm = P['zm'](y)
    zt = P['zt'](y)
    nu = P['nu'](y)
    tb = P['tb'](y)
    t = min(0.999, x_abs / max(w, 1e-4))
    u = t ** (1.0 / UPOW)
    for _ in range(12):
        h = max(0.0, 1.0 - abs(u) ** nu)
        pinch = tb * smoothstep(0.16, 0.92, h)
        u = min(0.999, (t / max(1e-3, 1.0 - pinch)) ** (1.0 / UPOW))
    h = max(0.0, 1.0 - abs(u) ** nu)
    z = zm + (zt - zm) * h
    au = abs(u)
    fp = 0.60
    tt = clamp((au - 0.06) / (fp - 0.06)) if au <= fp else clamp((1.0 - au) / (1.0 - fp))
    z += P['fe'](y) * (math.sin(PI * 0.5 * tt) ** 2)
    return z


AXLES = [
    dict(y=1.34, R=0.35, W=0.31, z=0.35, track=0.865, front=True),
    dict(y=-1.33, R=0.36, W=0.35, z=0.36, track=0.872, front=False),
]


def build():
    C.reset_scene()
    P = profiles()
    n_st = 48
    y0, y1 = -2.245, 2.245
    ys = [y0 + (y1 - y0) * i / (n_st - 1) for i in range(n_st)]

    def mat_fn(cx, cy, cz, nx, ny, nz, col, row, upper):
        ymid = 0.5 * (ys[row] + ys[row + 1])
        if upper and col is not None:
            ac = abs(col)
            if 0.50 < ymid < 1.10 and ac <= 4:          # windshield
                return 'glass'
            if -0.62 < ymid < 0.50 and 3 <= ac <= 5:    # side glass
                return 'glass'
            if -1.33 < ymid < -0.46 and ac <= 4:        # engine cover glass
                return 'glass'
            # twin racing stripes over hood and roof (accent livery colour)
            if ac == 2 and (1.17 < ymid < 2.14 or -0.42 < ymid < 0.50):
                return 'accent'
        return None

    body = C.loft_body('body', ys, P, K=15, L=9, mat_fn=mat_fn, cap_mat='paint', crease=0.55, u_pow=UPOW)
    C.add_subsurf(body, 1)

    for ax in AXLES:
        for c in C.wheel_arch_cutters(ax['y'], ax['z'], ax['R'] + 0.045, 0.885, depth=0.66):
            C.boolean_cut(body, c)
    C.set_sharp(body, 42.0)

    objs = [body]

    # ---- bolt-on fender flares (body colour) ----
    for ax in AXLES:
        rw = ax['R']
        w_here = P['w'](ax['y'] + 0.02)
        for sx in (-1, 1):
            objs.append(CP.arch_flare('flare', sx, ax['y'], ax['z'], rw + 0.026, rw + 0.082,
                                      w_here - 0.10, w_here + 0.032, -8.0, 188.0, 'paint', segs=22))

    # ---- front splitter + canards (carbon) ----
    sp = [(-0.76, 2.08), (0.76, 2.08), (0.975, 2.23), (0.95, 2.33), (0.64, 2.375),
          (0.0, 2.345), (-0.64, 2.375), (-0.95, 2.33), (-0.975, 2.23)]
    objs.append(prism_z('splitter', sp, 0.098, 0.132, 'carbon', bevel=0.007, segs=2))
    for sx in (-1, 1):
        pts = [(2.16, 0.132), (2.365, 0.132), (2.365, 0.235), (2.30, 0.225), (2.19, 0.15)]
        objs.append(prism_x('canard', pts, sx * 0.935, sx * 0.952, 'carbon', bevel=0.004, segs=1))
        # dive plane on the bumper flank
        pts2 = [(sx * 0.80, 0.385), (sx * 1.00, 0.44), (sx * 0.99, 0.455), (sx * 0.80, 0.405)] if sx > 0 else \
               [(sx * 0.80, 0.385), (sx * 0.99, 0.44), (sx * 0.99, 0.455), (sx * 0.80, 0.405)]
        # skip extra dive planes; canards already read well

    # ---- front intakes / grille (dark) ----
    objs.append(box('grille_main', (0.0, 2.205, 0.325), (0.92, 0.12, 0.15), 'dark', bevel=0.035, segs=2))
    objs.append(box('grille_lip', (0.0, 2.255, 0.428), (0.86, 0.07, 0.028), 'carbon', bevel=0.008, segs=1))
    for sx in (-1, 1):
        objs.append(box('intake_side', (sx * 0.64, 2.14, 0.365), (0.27, 0.13, 0.18), 'dark', rot=(0, 0, sx * 16), bevel=0.035, segs=2))
        objs.append(box('intake_blade', (sx * 0.64, 2.185, 0.42), (0.25, 0.05, 0.022), 'carbon', rot=(0, 0, sx * 16), bevel=0.006, segs=1))

    # ---- headlights (smooth cat-eye lenses set into the fender crests) ----
    for sx in (-1, 1):
        z = top_z(P, 2.0, 0.62)
        rot = (-12.0, -8.0 * sx, sx * -20.0)
        objs.append(CP.sphere_ellipsoid('hl_house', (sx * 0.64, 1.99, z - 0.008), (0.245, 0.215, 0.040), 'dark', segs=20, rings=10, rot=rot))
        objs.append(CP.sphere_ellipsoid('hl_lens', (sx * 0.636, 2.0, z - 0.002), (0.20, 0.17, 0.040), 'headlight', segs=20, rings=10, rot=rot))
        # hood vent
        zv = top_z(P, 1.72, 0.36)
        objs.append(box('hood_vent', (sx * 0.36, 1.72, zv + 0.004), (0.17, 0.34, 0.03), 'dark', rot=(6, 0, 0), bevel=0.012, segs=2))
        objs.append(box('hood_vent_fin', (sx * 0.36, 1.72, zv + 0.018), (0.035, 0.32, 0.016), 'carbon', rot=(6, 0, 0), bevel=0.005, segs=1))

    # ---- side skirts + side intakes + mirrors ----
    for sx in (-1, 1):
        sk = [(-0.93, 0.108), (0.93, 0.108), (0.97, 0.15), (0.97, 0.19), (-0.93, 0.19)]
        # prism_x expects (y, z); skirt outer face sits ~3 cm proud of the body side
        sk_x0, sk_x1 = sx * 0.90, sx * 1.015
        if sx < 0:
            sk_x0, sk_x1 = sk_x1, sk_x0
        objs.append(prism_x('skirt', sk, sk_x0, sk_x1, 'carbon', bevel=0.008, segs=2))
        # vertical winglets at the skirt ends
        for wy in (0.93, -0.93):
            pts = [(wy - 0.02, 0.105), (wy + 0.02, 0.105), (wy + 0.02, 0.25), (wy - 0.02, 0.22)]
            a, b = sorted((sx * 0.955, sx * 1.0))
            objs.append(prism_x('skirt_fin', pts, a, b, 'carbon', bevel=0.004, segs=1))

        # side intake ahead of the rear wheel (dark duct with carbon scoop blade)
        w_in = P['w'](-0.72)
        duct = [(-0.36, 0.445), (-0.34, 0.66), (-0.86, 0.705), (-0.92, 0.60), (-0.80, 0.44)]
        a, b = sorted((sx * (w_in - 0.035), sx * (w_in + 0.028)))
        objs.append(prism_x('side_duct', duct, a, b, 'dark', bevel=0.012, segs=2))
        blade = [(-0.34, 0.635), (-0.90, 0.69), (-0.965, 0.70), (-0.95, 0.725), (-0.36, 0.675)]
        a, b = sorted((sx * (w_in - 0.03), sx * (w_in + 0.06)))
        objs.append(prism_x('side_blade', blade, a, b, 'carbon', bevel=0.006, segs=2))

        objs.extend(CP.mirror_pod(sx * 1.02, 0.60, 0.865, 'paint', side=sx, scale=1.0))

    # ---- engine cover louvers ----
    for i in range(6):
        y = -1.24 + i * 0.118
        z = top_z(P, y, 0.26)
        objs.append(box('louver', (0.0, y, z + 0.012), (0.74, 0.055, 0.018), 'carbon', rot=(-20, 0, 0), bevel=0.006, segs=1))

    # ---- rear wing ----
    objs.extend(CP.rear_wing('wing', x_half=0.86, y_le=-1.84, z=1.035, chord=0.29, thickness=0.11, camber=0.055,
                             sweep=0.05, dihedral=0.04, pylons='straight', pylon_mat='carbon', wing_mat='carbon',
                             endplate=True, aoa=7.0, endplate_h=0.125))

    # ---- tail: light bar, mesh panel, diffuser, exhausts ----
    objs.append(box('tail_house', (0.0, -2.243, 0.748), (1.66, 0.035, 0.105), 'dark', bevel=0.016, segs=2))
    objs.append(box('tail_bar', (0.0, -2.262, 0.748), (1.56, 0.022, 0.038), 'taillight', bevel=0.008, segs=2))
    for sx in (-1, 1):
        objs.append(box('tail_corner', (sx * 0.745, -2.255, 0.69), (0.05, 0.03, 0.15), 'taillight', bevel=0.012, segs=2))
    objs.append(box('tail_mesh', (0.0, -2.248, 0.565), (1.14, 0.04, 0.15), 'dark', bevel=0.025, segs=2))
    for sx in (-1, 1):
        objs.append(box('tail_vent', (sx * 0.70, -2.235, 0.56), (0.20, 0.05, 0.15), 'carbon', bevel=0.02, segs=2))
        # rear corner winglets
        pts = [(-1.95, 0.42), (-2.26, 0.52), (-2.26, 0.56), (-1.98, 0.47)]
        a, b = sorted((sx * 0.94, sx * 1.02))
        objs.append(prism_x('tail_fin', pts, a, b, 'carbon', bevel=0.006, segs=1))

    # diffuser ramp + strakes
    ramp = [(-1.45, 0.115), (-2.27, 0.305), (-2.27, 0.365), (-1.45, 0.158)]
    objs.append(prism_x('diffuser', ramp, -0.84, 0.84, 'carbon', bevel=0.006, segs=1))
    fin = [(-1.52, 0.112), (-2.275, 0.305), (-2.275, 0.250), (-1.98, 0.132), (-1.52, 0.098)]
    for x in (-0.68, -0.34, 0.0, 0.34, 0.68):
        objs.append(prism_x('diff_fin', fin, x - 0.011, x + 0.011, 'carbon', bevel=0.004, segs=1))

    # twin exhaust tips with nitro glow
    for sx in (-1, 1):
        cx = sx * 0.235
        def shift(prof, cx=cx):
            return prof
        tip_prof = [(0.0, 0.0), (0.0, 0.050), (0.085, 0.050), (0.105, 0.060), (0.115, 0.060), (0.115, 0.050), (0.02, 0.045), (0.02, 0.0)]
        tip = lathe_y('exhaust', tip_prof, 20, 'chrome', sharp=35.0)
        # rotate so the lathe axis (Y) points backward and position at tail
        for v in tip.data.vertices:
            v.co = Vector((v.co.x + cx, -2.36 + v.co.y, 0.455 + v.co.z))
        tip.data.update()
        objs.append(tip)
        glow = lathe_y('exhaust_glow', [(0.0, 0.0), (0.0, 0.040), (0.008, 0.040), (0.008, 0.0)], 16, 'nitro', sharp=60.0)
        for v in glow.data.vertices:
            v.co = Vector((v.co.x + cx, -2.262 + v.co.y, 0.455 + v.co.z))
        glow.data.update()
        objs.append(glow)

    return objs


if __name__ == '__main__':
    args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    t0 = time.time()
    objs = build()
    print('built in %.2fs, objects: %d' % (time.time() - t0, len(objs)))
    if '--preview' in args:
        # show wheels on the preview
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
