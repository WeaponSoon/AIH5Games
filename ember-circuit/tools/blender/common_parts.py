"""
common_parts.py — shared sub-assemblies (wheels, exhausts, mirrors, wings, previews).
"""
import bpy
import bmesh
import math
from mathutils import Vector, Matrix
import carlib as C
from carlib import box, lathe_x, lathe_z, prism_x, prism_y, prism_z, sweep_rings, sphere_ellipsoid

PI = math.pi


# ----------------------------------------------------------------------------
# Wheels (centered at origin, axle along X, symmetric so both sides can share one mesh)
# ----------------------------------------------------------------------------
def make_wheel(prefix='wheel', R=0.355, W=0.31, spokes=5, twin=True, rim_mat='rim', caliper_mat='caliper', drum_mat='dark'):
    """Returns dict of objects: tire, rim, disc, caliper."""
    hw = W * 0.5
    rr = R * 0.665        # rim bead radius
    tw = hw * 0.87
    bw = hw * 0.84

    # ---- tire (lathe around X) ----
    def side(s):
        return [
            (s * hw * 0.80, rr + 0.004),
            (s * hw * 0.94, rr + (R - rr) * 0.25),
            (s * hw, rr + (R - rr) * 0.58),
            (s * hw * 0.985, R * 0.952),
            (s * hw * 0.89, R * 0.992),
            (s * tw, R),
        ]
    # closed torus-like loop: inner bead (+x) -> +x sidewall -> tread -> -x sidewall -> inner bead (-x) -> liner tube
    prof = [(bw, rr + 0.004)]
    prof += side(1)
    # tread with two circumferential grooves, from +tw to -tw
    grooves = [(tw * 0.34, 0.011), (-tw * 0.34, 0.011)]
    for gx, gw in grooves:
        prof.append((gx + gw, R))
        prof.append((gx + gw * 0.55, R - 0.008))
        prof.append((gx - gw * 0.55, R - 0.008))
        prof.append((gx - gw, R))
    prof.append((-tw, R))
    prof += list(reversed(side(-1)))
    prof.append((-bw, rr + 0.004))
    tire = lathe_x(prefix + '_tire', prof, 40, 'tire', sharp=50.0, caps=False)

    # ---- rim barrel: symmetric thin shell, open on both faces (outer wall hidden in the tire bead) ----
    barrel = [
        (-bw, rr + 0.014), (-bw + 0.012, rr + 0.014), (-bw + 0.045, rr - 0.004),
        (bw - 0.045, rr - 0.004), (bw - 0.012, rr + 0.014), (bw, rr + 0.014),
        (bw, rr - 0.006), (bw - 0.045, rr - 0.026), (-bw + 0.045, rr - 0.026), (-bw, rr - 0.006),
    ]
    objs_rim = [lathe_x(prefix + '_barrel', barrel, 40, 'barrel', sharp=35.0, caps=False)]

    # ---- hub + centre lock ----
    hub_prof = [(-bw * 0.86, 0.0), (-bw * 0.86, 0.044), (-bw * 0.78, 0.055), (bw * 0.78, 0.055), (bw * 0.86, 0.044), (bw * 0.86, 0.0)]
    objs_rim.append(lathe_x(prefix + '_hub', hub_prof, 24, rim_mat, sharp=40.0))
    nut_prof = [(-bw * 1.02, 0.0), (-bw * 1.02, 0.026), (-bw * 0.92, 0.036), (bw * 0.92, 0.036), (bw * 1.02, 0.026), (bw * 1.02, 0.0)]
    nut = lathe_x(prefix + '_nut', nut_prof, 6, 'chrome', sharp=25.0)

    # ---- spokes ----
    for s in (-1, 1):
        xh = s * bw * 0.80      # hub end (shallow dish: the spokes stay visible from shallow / rear angles)
        xr = s * bw * 1.00      # rim end flush with the lip
        for k in range(spokes):
            a0 = 2 * PI * k / spokes + PI / 2
            r0, r1 = 0.048, rr - 0.012
            if twin:
                rm = max(0.086, R * 0.25)
                # base bar hub -> split point
                _spoke_bar(prefix + '_sp', xh, xh + (xr - xh) * 0.45, r0, rm + 0.004, a0, a0, 0.030, 0.024, rim_mat, objs_rim)
                for sgn in (-1, 1):
                    a1 = a0 + sgn * math.radians(16.0)
                    _spoke_bar(prefix + '_sp', xh + (xr - xh) * 0.30, xr, rm - 0.008, r1, a0, a1, 0.021, 0.015, rim_mat, objs_rim)
            else:
                _spoke_bar(prefix + '_sp', xh, xr, r0, r1, a0, a0, 0.046, 0.026, rim_mat, objs_rim)

    rim = C.join_meshes(objs_rim, prefix + '_rim')
    C.set_sharp(rim, 35.0)

    # ---- brake disc + hat ----
    disc_prof = [(-0.013, 0.070), (-0.013, 0.158), (-0.009, 0.162), (0.009, 0.162), (0.013, 0.158), (0.013, 0.070)]
    disc = lathe_x(prefix + '_disc', disc_prof, 28, 'disc', sharp=35.0)

    # ---- caliper: arc block gripping the disc at the front-upper side ----
    cal = _caliper(prefix + '_caliper', 0.104, 0.176, -0.048, 0.048, math.radians(112.0), math.radians(32.0))
    if caliper_mat != 'caliper':
        cal.data.materials[0] = C.mat(caliper_mat)

    return {'tire': tire, 'rim': rim, 'disc': disc, 'caliper': cal, 'nut': nut}


def _spoke_bar(name, x0, x1, r0, r1, a0, a1, w0, w1, material='rim', out=None):
    """Radial bar from (x0, r0, a0) to (x1, r1, a1) around the X axis; tapered box with slight crown."""
    p0 = Vector((x0, r0 * math.cos(a0), r0 * math.sin(a0)))
    p1 = Vector((x1, r1 * math.cos(a1), r1 * math.sin(a1)))
    d = p1 - p0
    L = d.length
    am = math.atan2(d.z, d.y)
    mid = (p0 + p1) * 0.5
    ob = box(name, (mid.x, mid.y, mid.z), ((w0 + w1) * 0.5, L + 0.012, (w0 + w1) * 0.5 * 0.96),
             material, rot=(math.degrees(am), 0, 0), bevel=0.008, segs=1)
    if out is not None:
        out.append(ob)
    return ob


def _caliper(name, r_in, r_out, x0, x1, a_center, a_half, segs=7):
    rings = []
    for i in range(segs + 1):
        a = a_center - a_half + (2 * a_half) * i / segs
        ring = []
        # rounded-rect cross-section in (radial, x) space
        for (dx, dr, ch) in [(-0.5, -0.5, 0.18), (0.5, -0.5, 0.18), (0.5, 0.5, 0.18), (-0.5, 0.5, 0.18)]:
            rr = r_in + (dr + 0.5) * (r_out - r_in)
            xx = x0 + (dx + 0.5) * (x1 - x0)
            ring.append((xx, rr * math.cos(a), rr * math.sin(a)))
        rings.append(ring)
    ob = sweep_rings(name, rings, 'caliper', closed_profile=True, cap_start=True, cap_end=True, sharp=40.0)
    C.add_bevel(ob, 0.007, 2)
    C.set_sharp(ob, 40.0)
    return ob


# ----------------------------------------------------------------------------
# Small common parts
# ----------------------------------------------------------------------------
def exhaust_tip(x, y, z, r=0.046, length=0.16, direction='z', tip_mat='chrome'):
    """Open-looking exhaust pipe: outer chrome sleeve + dark bore + optional glow disc inside."""
    objs = []
    if direction == 'z':
        # pipe pointing along -Y (rear): build along Z then rotate
        pass
    return objs


def mirror_pod(x, y, z, material='paint', side=1, scale=1.0, carbon='carbon', stalk_from=None):
    """Door mirror: rounded pod on a short stalk.  x = pod centre (signed), stalk_from = body attach x (>=0 abs)."""
    sx = side
    objs = []
    objs.append(sphere_ellipsoid('mirror', (x, y, z), (0.105 * scale, 0.070 * scale, 0.046 * scale), material, segs=16, rings=9, rot=(0, 0, -16 * sx)))
    objs.append(sphere_ellipsoid('mirror_glass', (x, y - 0.026 * scale, z + 0.002), (0.090 * scale, 0.050 * scale, 0.036 * scale), 'glass', segs=16, rings=9, rot=(0, 0, -16 * sx)))
    at = abs(x) if stalk_from is None else stalk_from
    cxm = sx * (at * 0.45 + abs(x) * 0.55)
    half = abs(x) - at
    objs.append(box('mirror_stalk', (cxm, y + 0.015, z - 0.030 * scale), (abs(half) + 0.06, 0.042, 0.020), carbon, rot=(0, 14 * sx, -10 * sx), bevel=0.005, segs=1))
    return objs


def arch_flare(name, sx, axle_y, axle_z, r_in, r_out, x_in, x_out, a0, a1, material='paint', segs=22, chamfer=0.15):
    """Bolt-on fender flare: arc band around the wheel arch.  Angles in degrees from +Y (front) toward +Z (up)."""
    rings = []
    for i in range(segs + 1):
        a = math.radians(a0 + (a1 - a0) * i / segs)
        ca, sa = math.cos(a), math.sin(a)
        # cross-section: 8 points around a rounded rectangle in (x, radial) space
        rr = (r_in + r_out) * 0.5
        hr = (r_out - r_in) * 0.5
        xc = (x_in + x_out) * 0.5
        hx = (x_out - x_in) * 0.5
        ch_r, ch_x = hr * chamfer, hx * chamfer
        prof = [
            (-hx + ch_x, hr), (hx - ch_x, hr), (hx, hr - ch_r), (hx, -hr + ch_r),
            (hx - ch_x, -hr), (-hx + ch_x, -hr), (-hx, -hr + ch_r), (-hx, hr - ch_r),
        ]
        ring = []
        for (dx, dr) in prof:
            # slightly narrow the flare at its ends so it melts into the body
            taper = 0.55 + 0.45 * math.sin(PI * i / segs) ** 0.5
            r_here = rr + dr * taper
            x_here = xc + dx * (0.7 + 0.3 * taper)
            ring.append((sx * x_here, axle_y + r_here * ca, axle_z + r_here * sa))
        rings.append(ring)
    return sweep_rings(name, rings, material, closed_profile=True, cap_start=True, cap_end=True, sharp=45.0)


def airfoil(chord, thickness=0.12, camber=0.05, n=14, inverted=False):
    """Simple cambered airfoil profile in (y, z) with leading edge at y=0, trailing edge at y=-chord (downforce: inverted)."""
    pts = []
    for i in range(n + 1):
        t = i / n
        x = t                      # 0 leading -> 1 trailing
        yt = 5 * thickness * (0.2969 * math.sqrt(x) - 0.1260 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1015 * x ** 4)
        yc = camber * 4 * x * (1 - x)
        yy = -x * chord
        if inverted:
            pts.append((yy, -yc * chord * 0.6 + yt * chord * 0.55))
        else:
            pts.append((yy, yc * chord * 0.6 + yt * chord * 0.55))
    lower = []
    for i in range(n, -1, -1):
        t = i / n
        x = t
        yt = 5 * thickness * (0.2969 * math.sqrt(x) - 0.1260 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1015 * x ** 4)
        yc = camber * 4 * x * (1 - x)
        yy = -x * chord
        if inverted:
            lower.append((yy, -yc * chord * 0.6 - yt * chord * 0.55))
        else:
            lower.append((yy, yc * chord * 0.6 - yt * chord * 0.55))
    # skip duplicated leading/trailing points
    return pts + lower[1:-1]


def rear_wing(name, x_half, y_le, z, chord=0.32, thickness=0.11, camber=0.06, sweep=0.0, dihedral=0.0,
              pylons='swan', pylon_mat='carbon', wing_mat='carbon', endplate=True, aoa=8.0, endplate_h=0.22):
    """Returns list of objects: main plane, endplates, pylons."""
    objs = []
    afl = airfoil(chord, thickness, camber, n=12, inverted=True)
    rings = []
    span_n = 10
    for i in range(span_n + 1):
        t = i / span_n
        x = -x_half + 2 * x_half * t
        # gentle spanwise dish: tips a touch higher
        zt = z + dihedral * (abs(x) / x_half) ** 2
        yt = y_le + sweep * (abs(x) / x_half) ** 2
        ring = []
        tilt = math.radians(aoa)
        ct, st = math.cos(tilt), math.sin(tilt)
        for (py, pz) in afl:
            ry = py * ct - pz * st
            rz = py * st + pz * ct
            # chord shrinks slightly at tips
            ring.append((x, yt + ry, zt + rz))
        rings.append(ring)
    objs.append(sweep_rings(name + '_plane', rings, wing_mat, closed_profile=True, cap_start=True, cap_end=True, sharp=50.0))

    if endplate:
        # shaped endplates: (y, z) outline relative to wing LE and z
        ep = [
            (0.05, 0.045), (-0.02, endplate_h * 0.55), (-chord * 0.55, endplate_h * 0.58), (-chord * 1.02, endplate_h * 0.30),
            (-chord * 1.12, -0.02), (-chord * 0.70, -endplate_h * 0.55), (-chord * 0.10, -endplate_h * 0.62),
            (0.06, -endplate_h * 0.4),
        ]
        for s in (-1, 1):
            pts = [(y_le + py, z + pz) for (py, pz) in ep]
            objs.append(prism_x(name + '_ep', pts, s * x_half - 0.012, s * x_half + 0.012, wing_mat, bevel=0.006, segs=2))
    if pylons == 'swan':
        # swan-neck pylons: rise from the deck, arc over and attach to the top of the wing
        for s in (-1, 1):
            px = s * (x_half * 0.36)
            pts = [
                (y_le + chord * 0.55, z - 0.42), (y_le + chord * 0.72, z - 0.25), (y_le + chord * 0.62, z - 0.02),
                (y_le + chord * 0.42, z + 0.075), (y_le + chord * 0.22, z + 0.062), (y_le + chord * 0.26, z + 0.010),
                (y_le + chord * 0.44, z + 0.012), (y_le + chord * 0.40, z - 0.10), (y_le + chord * 0.22, z - 0.42),
            ]
            objs.append(prism_x(name + '_pylon', pts, px - 0.014, px + 0.014, pylon_mat, bevel=0.006, segs=2))
    elif pylons == 'straight' or pylons == 'upright':
        for s in (-1, 1):
            px = s * (x_half * 0.36)
            pts = [
                (y_le + chord * 0.55, z - 0.44), (y_le + chord * 0.78, z - 0.40), (y_le + chord * 0.42, z + 0.028),
                (y_le + chord * 0.16, z + 0.028), (y_le + chord * 0.22, z - 0.06), (y_le + chord * 0.42, z - 0.16),
            ]
            objs.append(prism_x(name + '_pylon', pts, px - 0.014, px + 0.014, pylon_mat, bevel=0.006, segs=2))
    return objs


def louver_row(name, x, y0, y1, z_fn, count, width, depth=0.02, angle=24.0, material='carbon'):
    """A row of angled slats along Y at given x (slats span `width` in X)."""
    objs = []
    for i in range(count):
        t = (i + 0.5) / count
        y = y0 + (y1 - y0) * t
        z = z_fn(y)
        ob = box(name, (x, y, z), (width, 0.035, depth), material, rot=(angle, 0, 0), bevel=0.004, segs=1)
        objs.append(ob)
    return objs


# ----------------------------------------------------------------------------
# preview rendering
# ----------------------------------------------------------------------------
def setup_preview(scene=None):
    sc = scene or bpy.context.scene
    sc.render.engine = 'CYCLES'
    sc.cycles.device = 'CPU'
    sc.cycles.samples = 28
    sc.cycles.use_denoising = True
    sc.cycles.max_bounces = 4
    sc.render.resolution_x = 960
    sc.render.resolution_y = 560
    sc.render.image_settings.file_format = 'PNG'
    sc.view_settings.view_transform = 'Filmic'
    sc.view_settings.look = 'Medium High Contrast'
    # world
    w = bpy.data.worlds.get('PreviewWorld') or bpy.data.worlds.new('PreviewWorld')
    sc.world = w
    w.use_nodes = True
    bg = w.node_tree.nodes.get('Background')
    bg.inputs[0].default_value = (0.30, 0.40, 0.62, 1.0)
    bg.inputs[1].default_value = 0.62
    # ground
    gm = bpy.data.meshes.new('ground')
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=40.0)
    bm.to_mesh(gm)
    bm.free()
    g = bpy.data.objects.new('ground', gm)
    sc.collection.objects.link(g)
    m = bpy.data.materials.new('groundmat')
    m.use_nodes = True
    b = m.node_tree.nodes.get('Principled BSDF')
    b.inputs['Base Color'].default_value = (0.11, 0.105, 0.10, 1)
    b.inputs['Roughness'].default_value = 0.55
    gm.materials.append(m)
    # key sun
    sd = bpy.data.lights.new('sun', 'SUN')
    sd.energy = 4.6
    sd.angle = math.radians(3.5)
    sd.color = (1.0, 0.84, 0.64)
    so = bpy.data.objects.new('sun', sd)
    sc.collection.objects.link(so)
    so.rotation_euler = (math.radians(60), math.radians(-6), math.radians(52))
    # rim area light
    ad = bpy.data.lights.new('rim', 'AREA')
    ad.energy = 900
    ad.size = 5
    ad.color = (0.7, 0.82, 1.0)
    ao = bpy.data.objects.new('rim', ad)
    sc.collection.objects.link(ao)
    ao.location = (-5.0, -5.0, 4.5)
    _look_at(ao, (0, 0, 0.5))
    # camera
    cd = bpy.data.cameras.new('cam')
    cd.lens = 55
    co = bpy.data.objects.new('cam', cd)
    sc.collection.objects.link(co)
    sc.camera = co
    return sc, co, g


def _look_at(ob, target):
    d = Vector(target) - ob.location
    ob.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()


def render_views(prefix, views, samples=28, res=(960, 560)):
    sc, cam, ground = setup_preview()
    sc.cycles.samples = samples
    sc.render.resolution_x, sc.render.resolution_y = res
    files = []
    for name, pos, target, lens in views:
        cam.location = pos
        _look_at(cam, target)
        cam.data.lens = lens
        fp = '%s_%s.png' % (prefix, name)
        sc.render.filepath = fp
        bpy.ops.render.render(write_still=True)
        files.append(fp)
    return files


DEFAULT_VIEWS = [
    ('front34', (5.3, 6.1, 2.3), (0.0, 0.1, 0.52), 52),
    ('rear34', (-5.2, -6.3, 2.4), (0.0, -0.1, 0.56), 52),
    ('side', (8.6, 0.0, 0.85), (0.0, 0.0, 0.58), 58),
    ('top', (0.01, 0.0, 10.0), (0.0, 0.0, 0.4), 60),
]
