"""
carshell.py — analytic loft shells + surface-conforming panels for the car bodies.

Why this exists: the first-generation cars were a single sub-divided tube that blended the cabin into the
body (blob look).  A car reads as a car when it has a separate lower body (tub) and a distinct greenhouse
sitting on top, crisp belt line, tight wheel arches and panels (glass / lamps / stripes / vents) that hug
the surface exactly.  Shell samples the same profile curves as the mesh and exposes bilinear queries on the
*rendered triangles*, so patches built with `patch()` sit perfectly flush on the bodywork.
"""
import bpy
import bmesh
import math
from mathutils import Vector
import carlib as C
from carlib import Curve, smoothstep, clamp

PI = math.pi


def _col(arr, val):
    """Find bracketing indices in an ascending array -> (j0, j1, frac)."""
    n = len(arr)
    if val <= arr[0]:
        return 0, 0, 0.0
    if val >= arr[-1]:
        return n - 1, n - 1, 0.0
    lo, hi = 0, n - 1
    while hi - lo > 1:
        mid = (lo + hi) // 2
        if arr[mid] <= val:
            lo = mid
        else:
            hi = mid
    return lo, hi, (val - arr[lo]) / (arr[hi] - arr[lo])


class Shell:
    """Closed loft ring body with parametric queries matching the generated triangles."""

    def __init__(self, P, ys, K=19, L=9, u_pow=1.0, fe=True):
        self.P = P
        self.ys = list(ys)
        self.K = K
        self.L = L
        self.u_pow = u_pow
        self.M = K + L - 2
        self.top_center = (K - 1) // 2
        n = len(self.ys)
        self.w = [P['w'](y) for y in self.ys]
        self.zb = [P['zb'](y) for y in self.ys]
        self.zm = [P['zm'](y) for y in self.ys]
        self.zt = [P['zt'](y) for y in self.ys]
        self.nu = [P['nu'](y) for y in self.ys]
        self.nd = [P['nd'](y) for y in self.ys]
        self.tb = [P['tb'](y) for y in self.ys]
        self.tk = [P['tk'](y) for y in self.ys]
        self.fe = [P['fe'](y) if (fe and 'fe' in P) else 0.0 for y in self.ys]
        self.fp = P['fp'](0.0) if 'fp' in P else 0.58

        self.uy = []
        for j in range(K):
            ub = -math.cos(PI * j / (K - 1))
            self.uy.append(math.copysign(abs(ub) ** u_pow, ub) if u_pow != 1.0 else ub)
        self.ul = [(-1.0, 0)]
        for i2 in range(L - 2, 0, -1):
            u = math.cos(PI * i2 / (L - 1))
            u = math.copysign(abs(u) ** u_pow, u) if u_pow != 1.0 else u
            self.ul.append((u, K - 1 + i2))
        self.ul.append((1.0, K - 1))

        self.rings = []
        for i in range(n):
            ring = []
            for j in range(K):
                ring.append(self._upper_pt(i, self.uy[j]))
            for i2 in range(1, L - 1):
                u = math.cos(PI * i2 / (L - 1))
                u = math.copysign(abs(u) ** u_pow, u) if u_pow != 1.0 else u
                ring.append(self._lower_pt(i, u))
            self.rings.append(ring)

    # ---- section point builders (identical to the old loft_body formulas) ----
    def _upper_pt(self, i, u):
        au = abs(u)
        nu = self.nu[i]
        h = max(0.0, 1.0 - au ** nu)
        z = self.zm[i] + (self.zt[i] - self.zm[i]) * h
        fe = self.fe[i]
        if fe != 0.0:
            fp = self.fp
            t = clamp((au - 0.06) / (fp - 0.06)) if au <= fp else clamp((1.0 - au) / (1.0 - fp))
            z += fe * (math.sin(PI * 0.5 * t) ** 2)
        pinch = self.tb[i] * smoothstep(0.16, 0.92, h)
        x = self.w[i] * u * (1.0 - pinch)
        return [x, self.ys[i], z]

    def _lower_pt(self, i, u):
        au = abs(u)
        h = max(0.0, 1.0 - au ** self.nd[i])
        z = self.zm[i] - (self.zm[i] - self.zb[i]) * h
        pinch = self.tk[i] * smoothstep(0.25, 0.95, h)
        x = self.w[i] * u * (1.0 - pinch)
        return [x, self.ys[i], z]

    # ---- bilinear queries on the rendered triangles ----
    def _station(self, y):
        ys = self.ys
        if y <= ys[0]:
            return 0, 0.0
        if y >= ys[-1]:
            return len(ys) - 2, 1.0
        lo, hi = 0, len(ys) - 1
        while hi - lo > 1:
            mid = (lo + hi) // 2
            if ys[mid] <= y:
                lo = mid
            else:
                hi = mid
        return lo, (y - ys[lo]) / (ys[lo + 1] - ys[lo])

    def _bilinear(self, i, fy, j0, j1, ft):
        M = self.M
        A = self.rings[i][j0 % M]
        B = self.rings[i][j1 % M]
        Cc = self.rings[i + 1][j1 % M]
        D = self.rings[i + 1][j0 % M]
        out = [0.0, 0.0, 0.0]
        for k in range(3):
            a = A[k] * (1 - ft) + B[k] * ft
            b = D[k] * (1 - ft) + Cc[k] * ft
            out[k] = a * (1 - fy) + b * fy
        return out

    def point_upper(self, y, u):
        i, fy = self._station(y)
        u = clamp(u, -1.0, 1.0)
        j0, j1, ft = _col(self.uy, u)
        return Vector(self._bilinear(i, fy, j0, j1, ft))

    def point_lower(self, y, u):
        i, fy = self._station(y)
        u = clamp(u, -1.0, 1.0)
        us = [a for a, _ in self.ul]
        k0, k1, ft = _col(us, u)
        j0, j1 = self.ul[k0][1], self.ul[k1][1]
        return Vector(self._bilinear(i, fy, j0, j1, ft))

    def normal_upper(self, y, u):
        ey = 0.004
        eu = 0.012
        y0, y1 = max(self.ys[0], y - ey), min(self.ys[-1], y + ey)
        u0, u1 = max(-1.0, u - eu), min(1.0, u + eu)
        du = self.point_upper(y, u1) - self.point_upper(y, u0)
        dy = self.point_upper(y1, u) - self.point_upper(y0, u)
        n = du.cross(dy)
        if n.length < 1e-9:
            return Vector((0, 0, 1))
        return n.normalized()

    def normal_lower(self, y, u):
        ey = 0.004
        eu = 0.012
        y0, y1 = max(self.ys[0], y - ey), min(self.ys[-1], y + ey)
        u0, u1 = max(-1.0, u - eu), min(1.0, u + eu)
        du = self.point_lower(y, u1) - self.point_lower(y, u0)
        dy = self.point_lower(y1, u) - self.point_lower(y0, u)
        n = du.cross(dy)
        if n.length < 1e-9:
            return Vector((0, 0, -1))
        return -n.normalized() if n.z > 0 else n.normalized()

    def side_z_lower(self, y, z, side=1):
        """Point / normal on the lower-lobe flank at height z (door panels, side intakes, vents)."""
        y = clamp(y, self.ys[0], self.ys[-1])
        i, fy = self._station(y)
        zm = self.zm[i] * (1 - fy) + self.zm[i + 1] * fy
        zb = self.zb[i] * (1 - fy) + self.zb[i + 1] * fy
        nd = self.nd[i] * (1 - fy) + self.nd[i + 1] * fy
        h = clamp((zm - z) / max(zm - zb, 1e-5), 0.0, 0.995)
        u = (1.0 - h) ** (1.0 / nd)
        return self.point_lower(y, side * u), self.normal_lower(y, side * u)

    def top_at_x(self, y, x, side=1):
        """Point on the upper surface at lateral offset x (>=0) for station y."""
        i, fy = self._station(y)
        w = self.w[i] * (1 - fy) + self.w[i + 1] * fy
        t = min(0.995, abs(x) / max(w, 1e-4))
        u = t ** (1.0 / self.u_pow)
        for _ in range(24):
            P = self.point_upper(y, u)
            # bisection on monotonic x(u)
            break
        lo, hi = 0.0, 1.0
        for _ in range(26):
            mid = 0.5 * (lo + hi)
            if self.point_upper(y, mid).x < abs(x):
                lo = mid
            else:
                hi = mid
        sgn = side if x >= 0 else -side
        u = 0.5 * (lo + hi) * sgn
        return self.point_upper(y, u), self.normal_upper(y, u)

    def side_z(self, y, z, side=1):
        """Point / normal on the upper lobe flank at height z (for greenhouses)."""
        i, fy = self._station(clamp(y, self.ys[0], self.ys[-1]))
        zm = self.zm[i] * (1 - fy) + self.zm[i + 1] * fy
        zt = self.zt[i] * (1 - fy) + self.zt[i + 1] * fy
        nu = self.nu[i] * (1 - fy) + self.nu[i + 1] * fy
        h = clamp((z - zm) / max(zt - zm, 1e-5), 0.0, 0.995)
        u = (1.0 - h) ** (1.0 / nu)
        return self.point_upper(y, side * u), self.normal_upper(y, side * u)

    def top_center_y(self, y, x_abs, side=1):
        """Convenience: surface point+normal at |x| via the upper lobe (uses top_at_x)."""
        return self.top_at_x(y, x_abs, side)

    # ---- mesh generation ----
    def to_mesh(self, name, material='paint', cap_front=True, cap_back=True, extra_mats=None):
        M = self.M
        ns = len(self.ys)
        verts = []
        for ring in self.rings:
            for p in ring:
                verts.append(tuple(p))
        faces = []
        fmats = []
        for i in range(ns - 1):
            for j in range(M):
                a = i * M + j
                b = i * M + (j + 1) % M
                c = (i + 1) * M + (j + 1) % M
                d = (i + 1) * M + j
                faces.append((a, b, c, d))
                fmats.append(0)
        if cap_front:
            f0 = (0.0, self.ys[0], 0.5 * (self.zb[0] + self.zt[0]))
            verts.append(f0)
            ci = len(verts) - 1
            for j in range(M):
                faces.append((ci, j, (j + 1) % M))
                fmats.append(0)
        if cap_back:
            base = (ns - 1) * M
            f1 = (0.0, self.ys[-1], 0.5 * (self.zb[-1] + self.zt[-1]))
            verts.append(f1)
            ci = len(verts) - 1
            for j in range(M):
                faces.append((ci, base + (j + 1) % M, base + j))
                fmats.append(0)
        bm = bmesh.new()
        bv = [bm.verts.new(v) for v in verts]
        for k, f in enumerate(faces):
            try:
                bf = bm.faces.new([bv[i] for i in f])
                bf.material_index = fmats[k]
            except ValueError:
                pass
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        me = bpy.data.meshes.new(name)
        bm.to_mesh(me)
        bm.free()
        ob = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(ob)
        me.materials.append(C.mat(material))
        for p in me.polygons:
            p.use_smooth = True
        return ob

# ----------------------------------------------------------------------------
# conforming panel patches
# ----------------------------------------------------------------------------
def patch(name, fn, ns, nt, material, offset=0.004, base=-0.012, smooth=True, sharp=40.0, closed_ends=True):
    """Thin closed slab hugging a surface.

    fn(s, t) -> (P, N) on the body for s,t in [0,1]. Top skin at P + N*offset, bottom skin at P + N*base.
    """
    N1 = ns + 1
    M1 = nt + 1
    top = []
    bot = []
    for iv in range(M1):
        t = iv / nt
        for iu in range(N1):
            s = iu / ns
            P, N = fn(s, t)
            top.append(tuple(P + N * offset))
            bot.append(tuple(P + N * base))
    nv = len(top)
    # top face orientation test with the first cell
    P00, N00 = fn(0.0, 0.0)
    Pa, Na = fn(1.0 / ns, 0.0)
    Pb, Nb = fn(0.0, 1.0 / nt)
    g = (Pa - P00).cross(Pb - P00)
    flip = g.dot(N00) < 0.0
    faces = []
    for iv in range(nt):
        for iu in range(ns):
            a = iv * N1 + iu
            b = a + 1
            c = a + N1 + 1
            d = a + N1
            if flip:
                faces.append((a, d, c, b))
            else:
                faces.append((a, b, c, d))
    # bottom (sharing the same index grid, offset by nv)
    for iv in range(nt):
        for iu in range(ns):
            a = nv + iv * N1 + iu
            b = a + 1
            c = a + N1 + 1
            d = a + N1
            if flip:
                faces.append((a, b, c, d))
            else:
                faces.append((a, d, c, b))
    # rim
    def rim(i0, i1):
        faces.append((i0, i1, nv + i1, nv + i0))
    for iu in range(ns):
        rim(iu, iu + 1)                                   # t = 0 edge
        rim(nt * N1 + iu + 1, nt * N1 + iu)               # t = 1 edge
    for iv in range(nt):
        rim(iv * N1 + N1 - 1, (iv + 1) * N1 + N1 - 1)     # s = 1 edge
        rim((iv + 1) * N1, iv * N1)                       # s = 0 edge
    bm = bmesh.new()
    bv = [bm.verts.new(v) for v in top + bot]
    for f in faces:
        try:
            bm.faces.new([bv[i] for i in f])
        except ValueError:
            pass
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    me.materials.append(C.mat(material))
    if smooth:
        for p in me.polygons:
            p.use_smooth = True
        C.set_sharp(ob, sharp)
    return ob


def quad_patch(name, pt_fn, corners, material, ns=10, nt=6, offset=0.004, base=-0.012, edges=None):
    """Panel whose (y, z) footprint is a quad in side-view space.

    pt_fn(y, z) -> (P, N) on the side surface.  corners = (yF_bot, zF_bot, yF_top, zF_top, yR_top, zR_top, yR_bot, zR_bot).
    edges (optional) = (bot_fn(s), top_fn(s)) overriding the vertical bounds along s in [0,1] (s: front -> rear).
    """
    yFb, zFb, yFt, zFt, yRt, zRt, yRb, zRb = corners

    def fn(s, t):
        yb = yFb + (yRb - yFb) * s
        yt = yFt + (yRt - yFt) * s
        zb = zFb + (zRb - zFb) * s
        zt = zFt + (zRt - zFt) * s
        if edges:
            e = edges(s)
            if e is not None:
                zb, zt = e
        y = yb + (yt - yb) * t
        z = zb + (zt - zb) * t
        return pt_fn(y, z)

    return patch(name, fn, ns, nt, material, offset, base)


# ----------------------------------------------------------------------------
# small geometry helpers shared by the car scripts
# ----------------------------------------------------------------------------
def stripe_patch(name, shell, y0, y1, x0, x1, material='accent', ns=14, nt=2, offset=0.0035, base=-0.004, side=1):
    """Racing stripe over the upper body between lateral offsets x0..x1 for y in y0..y1."""
    def fn(s, t):
        y = y1 + (y0 - y1) * s        # s: front -> rear
        x = (x0 + (x1 - x0) * t) * side
        return shell.top_at_x(y, x, 1)

    return patch(name, fn, ns, nt, material, offset, base)


def top_patch(name, shell, y0, y1, x0, x1, material='headlight', ns=8, nt=4, offset=0.004, base=-0.010, side=1):
    """Patch on the upper surface at lateral offsets x0..x1 for y in y0..y1."""
    def fn(s, t):
        y = y0 + (y1 - y0) * s
        x = x0 + (x1 - x0) * t
        return shell.top_at_x(y, x, side)

    return patch(name, fn, ns, nt, material, offset, base)


def cabin_side_patch(name, cabin, corners, material, ns=12, nt=6, offset=0.004, base=-0.012, side=1, roof_rail=0.055, belt=0.018):
    """Window panel on the greenhouse flank.  corners = (yF_bot, yF_top, yR_top, yR_bot).

    Bottom z follows the belt line (cabin base + belt), top z follows the roof rail (roof line - roof_rail)
    of the cabin shell at every station, so the window shape hugs the greenhouse.
    """
    yFb, yFt, yRt, yRb = corners

    def fn(s, t):
        yb = yFb + (yRb - yFb) * s
        yt = yFt + (yRt - yFt) * s
        y = yb + (yt - yb) * t
        i, fy = cabin._station(y)
        zm = cabin.zm[i] * (1 - fy) + cabin.zm[i + 1] * fy
        zt = cabin.zt[i] * (1 - fy) + cabin.zt[i + 1] * fy
        zb = zm + belt
        zt2 = zt - roof_rail
        z = zb + (zt2 - zb) * t
        return cabin.side_z(y, z, side)

    return patch(name, fn, ns, nt, material, offset, base)


def glass_window_border(name, cabin, corners, ns=12, nt=6, side=1, border=0.022, top_border=0.012, bot_border=0.012,
                        roof_rail=0.055, belt=0.018):
    """Black trim ring drawn around a side window (slightly larger quad, just under the glass)."""
    yFb, yFt, yRt, yRb = corners
    c2 = (yFb + border, yFt + border * 0.7, yRt - border * 0.7, yRb - border)
    return cabin_side_patch(name, cabin, c2, 'dark', ns=ns, nt=nt, offset=0.0022, base=-0.006, side=side,
                            roof_rail=roof_rail - top_border, belt=belt - bot_border)


def cabin_top_patch(name, cabin, y0, y1, u0, u1, material, ns=10, nt=8, offset=0.0045, base=-0.012, u_edge_fn=None):
    """Panel on the top of the greenhouse (windshield / roof stripes / rear glass).  u0..u1 in cabin ring param."""
    def fn(s, t):
        y = y0 + (y1 - y0) * s
        ue = u_edge_fn(s) if u_edge_fn else 1.0
        u = (u0 + (u1 - u0) * t) * ue
        return cabin.point_upper(y, u), cabin.normal_upper(y, u)
    return patch(name, fn, ns, nt, material, offset, base)


def swept_top_patch(name, tub, y0, y1, xin0, xin1, xout0, xout1, material, ns=10, nt=4, offset=0.004, base=-0.010, side=1):
    """Blade-shaped panel on the tub top: x bounds sweep linearly from x*0 at y0 to x*1 at y1."""
    def fn(s, t):
        y = y0 + (y1 - y0) * s
        xin = xin0 + (xin1 - xin0) * s
        xout = xout0 + (xout1 - xout0) * s
        return tub.top_at_x(y, (xin + (xout - xin) * t) * side, 1)
    return patch(name, fn, ns, nt, material, offset, base)


def side_patch(name, tub, corners, material, ns=10, nt=5, offset=0.004, base=-0.012, side=1, lower=True):
    """Quad panel on the flank.  corners = (yF_bot, zF_bot, yF_top, zF_top, yR_top, zR_top, yR_bot, zR_bot)."""
    yFb, zFb, yFt, zFt, yRt, zRt, yRb, zRb = corners
    fn_pt = tub.side_z_lower if lower else tub.side_z

    def fn(s, t):
        yb = yFb + (yRb - yFb) * s
        yt = yFt + (yRt - yFt) * s
        zb = zFb + (zRb - zFb) * s
        zt = zFt + (zRt - zFt) * s
        y = yb + (yt - yb) * t
        z = zb + (zt - zb) * t
        return fn_pt(y, z, side)

    return patch(name, fn, ns, nt, material, offset, base)
