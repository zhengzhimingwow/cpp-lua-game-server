"""Build the official NICI Elephant Amadou master 3D model in Blender 4.3.

Master base + modular skin slot architecture (Headwear / Neckwear) bound to
the canonical 33-bone Tuantuan rig with all 15 combat animations preserved.

Uses real Blender 4.3 Voxel Remesh + Smooth fusion (zero ball-joint seams),
procedural 3D combed fur & fluffy fleece displacement, topological weight
smoothing, and 64-ray BVHTree hemispherical Ambient Occlusion baked to COLOR_0.a.

Usage:
  build-tuan/venv/bin/python tools/tuantuan/amadou_build.py build-tuan/tuantuan.glb --save build-tuan/amadou.blend
"""
import argparse
import math
from math import cos, degrees, exp, pi, radians, sin, sqrt
from pathlib import Path

import bpy
import bmesh
import numpy as np
from mathutils import Euler, Matrix, Quaternion, Vector, noise
from mathutils.bvhtree import BVHTree

# ---------------------------------------------------------------------------
# Color palette sampled from tools/tuantuan/amadou_master_ref.jpg (Version 1)
# ---------------------------------------------------------------------------
COL_VELOUR = np.array([0.495, 0.462, 0.456], dtype=np.float32)       # Warm taupe-gray velour
COL_VELOUR_HI = np.array([0.565, 0.530, 0.520], dtype=np.float32)    # Soft velour crown/cheek lift
COL_CREAM = np.array([0.925, 0.848, 0.752], dtype=np.float32)        # Warm cream-beige inner ear/pads
COL_CREAM_DEEP = np.array([0.855, 0.758, 0.655], dtype=np.float32)   # Deeper cream ear center
COL_FUR_ROOT = np.array([0.465, 0.422, 0.398], dtype=np.float32)     # Shaggy fur crevice root
COL_FUR_TIP = np.array([0.675, 0.630, 0.598], dtype=np.float32)      # Shaggy fur fluffy tip
COL_ICE_BLUE = np.array([0.665, 0.842, 0.935], dtype=np.float32)     # Iconic pastel ice-blue fleece
COL_ICE_TIP = np.array([0.755, 0.898, 0.968], dtype=np.float32)      # Fluffy ice-blue highlight
COL_NOSTRIL = np.array([0.235, 0.195, 0.185], dtype=np.float32)      # Dark espresso nostril dot
COL_SOLE = np.array([0.395, 0.365, 0.360], dtype=np.float32)         # Soft dark gray foot sole

MAT_ORDER = ('Velour', 'Face', 'Fur', 'Accessory', 'Gloss')
MAT_PROPS = {
    'Velour':    dict(roughness=0.74, metallic=0.0, coat=0.04),
    'Face':      dict(roughness=0.72, metallic=0.0, coat=0.05),
    'Fur':       dict(roughness=0.92, metallic=0.0, coat=0.0),
    'Accessory': dict(roughness=0.88, metallic=0.0, coat=0.0),
    'Gloss':     dict(roughness=0.22, metallic=0.55, coat=0.80),
}


def xyz(pt):
    """Character space (+Y up, +Z forward) -> Blender space (+Z up, -Y forward)."""
    x, y, z = pt
    return Vector((x, -z, y))


def from_bl(v):
    """Blender Vector -> character space (x, y, z)."""
    return (v.x, v.z, -v.y)


def smoothstep(a, b, x):
    t = min(1.0, max(0.0, (x - a) / (b - a)))
    return t * t * (3.0 - 2.0 * t)


def smoothstep_np(a, b, x):
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


# ---------------------------------------------------------------------------
# Trunk centerline & exact canonical joint layout (character space +Y up, +Z fwd)
# ---------------------------------------------------------------------------
def build_trunk_curve():
    """Chunky Amadou trunk curving seamlessly from between eyes downward & forward."""
    # 7 anchor points -> 49 evenly sampled rings (matches 6 trunk bones + tip)
    pts = []
    n = 48
    for i in range(n + 1):
        t = i / n
        # Starts right between eyes (0, 2.38, 0.56), arches out smoothly then dips forward
        # Tip at (0, 1.48, 1.15) stays cleanly separated in front of the ice-blue scarf!
        y = 2.38 - 0.90 * (t ** 1.08) + 0.06 * sin(pi * t)
        z = 0.54 + 0.58 * (t ** 0.78) + 0.05 * sin(pi * t)
        # Very slight playful natural curl near the very tip
        x = 0.0
        pts.append((x, y, z))
    return pts


def trunk_radius(t):
    """Wide seamless root tapering softly to chunky round tip."""
    base = 0.305 * ((1.0 - t) ** 1.38) + 0.162
    tip_flare = 0.018 * smoothstep(0.84, 1.0, t)
    # Subtle plush horizontal trunk folds
    crease = 0.0
    for f in (0.22, 0.34, 0.46):
        crease += 0.008 * exp(-((t - f) / 0.025) ** 2)
    return base + tip_flare - crease


def canonical_pivots(trunk_pts):
    """Exact anatomical joint positions matching Version 1 proportions."""
    p = {
        'Hip':     (0.0, 1.08, 0.0),
        'Neck':    (0.0, 2.02, 0.04),
        'Head':    (0.0, 2.54, 0.04),
        'Hair':    (0.0, 3.30, 0.02),   # Drives subtle winter hat & pom-pom bounce
        'Scarf':   (0.0, 2.02, 0.06),
        'Ribbon':  (0.46, 1.88, 0.58),  # Left-chest layered hanging ice-blue scarf tails
        'Tail':    (0.0, 0.80, -0.78),
        'Tip':     trunk_pts[-1],
    }
    for suffix, s in (('.R', -1.0), ('.L', 1.0)):
        p['Ear' + suffix]      = (s * 0.68, 2.66, -0.02)
        p['Brow' + suffix]     = (s * 0.23, 2.94, 0.64)
        p['Shoulder' + suffix] = (s * 0.72, 1.62, 0.02)
        p['Elbow' + suffix]    = (s * 1.00, 1.40, 0.10)
        p['Hand' + suffix]     = (s * 1.24, 1.18, 0.22)
        p['Hip' + suffix]      = (s * 0.44, 0.86, 0.02)
        p['Knee' + suffix]     = (s * 0.45, 0.56, 0.05)
        p['Foot' + suffix]     = (s * 0.46, 0.22, 0.08)
    return p


# ---------------------------------------------------------------------------
# BMesh helper primitives (all created in character coords, converted to Blender)
# ---------------------------------------------------------------------------
def bm_add_ellipsoid(bm, center, radii, rot_euler=(0.0, 0.0, 0.0), u_seg=28, v_seg=18):
    mat = (Matrix.Translation(xyz(center))
           @ Euler((rot_euler[0], -rot_euler[2], rot_euler[1]), 'XYZ').to_matrix().to_4x4()
           @ Matrix.Diagonal((radii[0], radii[2], radii[1], 1.0)))
    bmesh.ops.create_uvsphere(bm, u_segments=u_seg, v_segments=v_seg, radius=1.0, matrix=mat)


def bm_add_super_egg(bm, center, radii, a=0.92, b=0.95, flare=0.0, u_seg=36, v_seg=24, rot_xyz=(0, 0, 0)):
    rot = Euler(rot_xyz, 'XYZ').to_matrix()
    verts = []
    for j in range(v_seg + 1):
        v = j / v_seg
        phi = (v - 0.5) * pi
        sp = sin(phi)
        t = math.copysign(abs(sp) ** a, sp)
        r = (max(0.0, cos(phi)) ** a) * (1.0 - t * flare)
        ring = []
        for i in range(u_seg):
            u = 2.0 * pi * i / u_seg
            su, cu = sin(u), cos(u)
            x = r * math.copysign(abs(su) ** b, su) * radii[0]
            y = t * radii[1]
            z = r * math.copysign(abs(cu) ** b, cu) * radii[2]
            pt = rot @ Vector((x, y, z)) + Vector(center)
            ring.append(bm.verts.new(xyz(pt)))
        verts.append(ring)
    for j in range(v_seg):
        for i in range(u_seg):
            ni = (i + 1) % u_seg
            v0, v1, v2, v3 = verts[j][i], verts[j][ni], verts[j + 1][ni], verts[j + 1][i]
            try:
                bm.faces.new((v0, v1, v2, v3))
            except ValueError:
                pass


def bm_add_capsule_chain(bm, points, radius_fn, segs=18):
    """Add overlapping spheres along a curve for buttery smooth Voxel Remesh fusion."""
    n = len(points)
    for i, pt in enumerate(points):
        t = i / max(1, n - 1)
        r = radius_fn(t)
        bm_add_ellipsoid(bm, pt, (r, r, r), u_seg=segs, v_seg=max(10, segs // 2))


def voxel_remesh_obj(name, bm, voxel_size=0.025, smooth_iter=10, smooth_factor=0.5, decimate_ratio=0.45):
    """Turn a BMesh into a Blender object, apply real Voxel Remesh + Smooth + Decimate."""
    mesh = bpy.data.meshes.new(name + "_raw")
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)

    rem = obj.modifiers.new("VoxelRemesh", 'REMESH')
    rem.mode = 'VOXEL'
    rem.voxel_size = voxel_size
    rem.adaptivity = 0.0
    rem.use_smooth_shade = True

    sm = obj.modifiers.new("Smooth", 'SMOOTH')
    sm.factor = smooth_factor
    sm.iterations = smooth_iter

    if decimate_ratio < 0.99:
        dec = obj.modifiers.new("Decimate", 'DECIMATE')
        dec.ratio = decimate_ratio

    deps = bpy.context.evaluated_depsgraph_get()
    eval_obj = obj.evaluated_get(deps)
    final_mesh = bpy.data.meshes.new_from_object(eval_obj)
    final_mesh.name = name

    bpy.data.objects.remove(obj, do_unlink=True)
    bpy.data.meshes.remove(mesh, do_unlink=True)
    return final_mesh


# ---------------------------------------------------------------------------
# 1. Seamless Head + Trunk + Oversized Cream-Lined Floppy Ears
# ---------------------------------------------------------------------------
def build_head_unit(trunk_pts):
    bm = bmesh.new()

    # Main soft pear-cheeked plush head (plump cheeks below, gently rounded crown above)
    bm_add_super_egg(bm, (0.0, 2.54, 0.04), (0.79, 0.72, 0.76), a=0.92, b=0.95, flare=0.14, u_seg=44, v_seg=30)
    # Soft chubby lower cheeks blending gently into the trunk bridge
    for s in (-1.0, 1.0):
        bm_add_ellipsoid(bm, (s * 0.44, 2.34, 0.34), (0.44, 0.36, 0.40), u_seg=24, v_seg=16)
    # Subtle soft 3D eye-dome mounds so oval white eyes curve naturally in 3D
    for s in (-1.0, 1.0):
        bm_add_ellipsoid(bm, (s * 0.255, 2.66, 0.62), (0.18, 0.23, 0.16), u_seg=20, v_seg=14)
    # Seamless chin / lower jaw cushion
    bm_add_ellipsoid(bm, (0.0, 2.18, 0.24), (0.48, 0.26, 0.42), u_seg=24, v_seg=16)
    # Neck anchor tucked inside scarf
    bm_add_ellipsoid(bm, (0.0, 1.98, 0.04), (0.48, 0.24, 0.46), u_seg=22, v_seg=14)

    # Chunky tapering elephant trunk fused seamlessly into face via dense capsule chain
    dense_trunk = []
    for i in range(41):
        idx_f = i / 40.0 * (len(trunk_pts) - 1)
        i0 = int(idx_f)
        i1 = min(len(trunk_pts) - 1, i0 + 1)
        f = idx_f - i0
        p0, p1 = trunk_pts[i0], trunk_pts[i1]
        dense_trunk.append((p0[0]*(1-f)+p1[0]*f, p0[1]*(1-f)+p1[1]*f, p0[2]*(1-f)+p1[2]*f))
    # Extra flare bridge right at the nose root
    bm_add_ellipsoid(bm, (0.0, 2.38, 0.56), (0.34, 0.30, 0.30), u_seg=24, v_seg=16)
    bm_add_capsule_chain(bm, dense_trunk, trunk_radius, segs=22)

    # Oversized floppy plush ears fused smoothly into sides of head!
    # Modeled as sculpted cupped ear sheets with thick rolled outer border and gentle wavy lower lobe
    for s in (-1.0, 1.0):
        # Soft root bridge connecting ear into temple
        bm_add_ellipsoid(bm, (s * 0.72, 2.68, -0.02), (0.28, 0.34, 0.26), u_seg=20, v_seg=14)
        # Sculpted thick plush ear flap (sampled smoothly in polar coordinates)
        u_seg, v_seg = 44, 18
        ear_verts = []
        for j in range(v_seg + 1):
            v = j / v_seg  # 0 = front center, 0.5 = outer rim, 1 = back center
            rad = sin(pi * v)
            front = cos(pi * v)  # +1 front face, -1 back face
            ring = []
            for i in range(u_seg):
                u = 2.0 * pi * i / u_seg
                cx, cy = cos(u) * rad, sin(u) * rad  # cx: outward(+1) to head(-1), cy: up(+1) to down(-1)
                # Iconic floppy NICI Amadou ear silhouette: wide rounded upper curve + wavy soft lower lobe
                out_stretch = 1.0 + 0.18 * max(0.0, cx) + 0.10 * sin(2.0 * u - 0.4)
                lobe_wave = 1.0 - 0.12 * exp(-((cy + 0.48) / 0.24) ** 2) * max(0.0, cx)
                ex = (0.58 + 0.56 * cx * out_stretch * lobe_wave) * 1.02
                ey = 0.64 * cy * (1.0 + 0.14 * max(0.0, cx)) - 0.10 * max(0.0, cx) ** 1.4
                # Gentle concave front cup + soft forward curl + thick rounded rim cushion
                cup = 0.14 * (rad ** 1.6) + 0.10 * max(0.0, cx) ** 1.8 - 0.06 * cy
                rim_thick = 0.135 + 0.045 * smoothstep(0.60, 0.98, rad)
                ez = cup + front * rim_thick * (0.72 if front > 0 else 1.0)
                # World placement on side of head (s = -1 right, +1 left)
                wx = s * (0.58 + ex)
                wy = 2.60 + ey
                wz = -0.10 + ez
                ring.append(bm.verts.new(xyz((wx, wy, wz))))
            ear_verts.append(ring)
        for j in range(v_seg):
            for i in range(u_seg):
                ni = (i + 1) % u_seg
                quad = (ear_verts[j][i], ear_verts[j][ni], ear_verts[j + 1][ni], ear_verts[j + 1][i])
                if s < 0:
                    quad = tuple(reversed(quad))
                try:
                    bm.faces.new(quad)
                except ValueError:
                    pass

    mesh = voxel_remesh_obj("HeadUnit", bm, voxel_size=0.025, smooth_iter=12, smooth_factor=0.52, decimate_ratio=0.42)

    # Paint vertex colors & assign materials (Face on skull/face, Velour on trunk & ears)
    n_verts = len(mesh.vertices)
    coords = np.empty(n_verts * 3, dtype=np.float32)
    normals = np.empty(n_verts * 3, dtype=np.float32)
    mesh.vertices.foreach_get("co", coords)
    mesh.vertices.foreach_get("normal", normals)
    coords = coords.reshape((-1, 3))
    normals = normals.reshape((-1, 3))
    # Convert to character coords (+Y up, +Z forward)
    cx, cy, cz = coords[:, 0], coords[:, 2], -coords[:, 1]
    nx, ny, nz = normals[:, 0], normals[:, 2], -normals[:, 1]

    colors = np.tile(COL_VELOUR, (n_verts, 1))
    # Subtle soft velour crown/snout lift
    crown = smoothstep_np(2.2, 3.1, cy) * smoothstep_np(-0.2, 0.8, nz)
    colors = colors * (1.0 - 0.35 * crown[:, None]) + COL_VELOUR_HI * (0.35 * crown[:, None])

    # Creamy-beige velvety inner ear cushion (lush wide cup with sleek rolled taupe-gray border)
    ax = np.abs(cx)
    ear_dx = (ax - 1.24) / 0.56
    ear_dy = (cy - 2.58) / 0.62
    ear_r = np.hypot(ear_dx, ear_dy)
    ear_blend = smoothstep_np(0.92, 0.72, ear_r) * smoothstep_np(0.74, 0.88, ax) * smoothstep_np(0.18, 0.50, nz)
    ear_col = COL_CREAM * (1.0 - 0.30 * np.clip(1.0 - ear_r, 0.0, 1.0)[:, None]) + COL_CREAM_DEEP * (0.30 * np.clip(1.0 - ear_r, 0.0, 1.0)[:, None])
    colors = colors * (1.0 - ear_blend[:, None]) + ear_col * ear_blend[:, None]

    # Creamy-beige circular trunk tip pad + two cute dark nostril dots!
    tip_pt = trunk_pts[-1]
    tx, ty, tz = cx - tip_pt[0], cy - tip_pt[1], cz - tip_pt[2]
    tip_d = np.sqrt(tx * tx + ty * ty + tz * tz)
    tip_axis = np.array([0.0, -0.48, 0.877], dtype=np.float32)
    tip_proj = tx * tip_axis[0] + ty * tip_axis[1] + tz * tip_axis[2]
    tip_perp = np.sqrt(np.maximum(0.0, tip_d * tip_d - tip_proj * tip_proj))
    tip_mask = smoothstep_np(0.168, 0.132, tip_perp) * smoothstep_np(0.01, 0.075, tip_proj) * smoothstep_np(0.26, 0.18, tip_d)
    colors = colors * (1.0 - tip_mask[:, None]) + COL_CREAM * tip_mask[:, None]

    # Two cute tiny dark nostril dots on the cream pad
    for ns in (-0.048, 0.048):
        nd = np.sqrt((tx - ns) ** 2 + (ty + 0.025) ** 2 + (tz - 0.135) ** 2)
        dot_m = smoothstep_np(0.034, 0.017, nd) * tip_mask
        colors = colors * (1.0 - dot_m[:, None]) + COL_NOSTRIL * dot_m[:, None]

    # Subtle trunk crease shading rings
    trunk_zone = (ax < 0.32) & (cz > 0.55) & (cy > 1.72) & (cy < 2.30)
    for fy in (2.16, 2.02, 1.88):
        fold = np.exp(-((cy - fy) / 0.022) ** 2) * trunk_zone
        colors *= (1.0 - 0.10 * fold[:, None])

    # Assign polygon material: Face for front-center skull where live eyes/brows render, Velour elsewhere
    face_slots = []
    for poly in mesh.polygons:
        c = poly.center
        pcx, pcy, pcz = c.x, c.z, -c.y
        # Face region covers front face above trunk base & between ears
        is_face = (abs(pcx) < 0.78) and (pcy > 2.04) and (pcy < 3.24) and (pcz > 0.02)
        face_slots.append(MAT_ORDER.index('Face') if is_face else MAT_ORDER.index('Velour'))

    return mesh, colors, face_slots


# ---------------------------------------------------------------------------
# 2. Seamless Fluffy Shaggy Fur Body + Upper Arms + Thighs + Tail
# ---------------------------------------------------------------------------
def build_fur_body(pivots):
    bm = bmesh.new()

    # Roly-poly pear-shaped cuddly plush torso (wide soft belly, cozy NICI silhouette)
    bm_add_super_egg(bm, (0.0, 1.24, 0.0), (0.86, 0.80, 0.80), a=0.90, b=0.95, flare=0.22, u_seg=44, v_seg=28)
    # Extra plush lower tummy puffiness
    bm_add_ellipsoid(bm, (0.0, 1.02, 0.10), (0.84, 0.54, 0.78), u_seg=32, v_seg=20)

    # Seamless chubby furry upper arms angled cleanly out in A-pose
    for s in (-1.0, 1.0):
        sh = Vector(pivots['Shoulder' + ('.R' if s < 0 else '.L')])
        el = Vector(pivots['Elbow' + ('.R' if s < 0 else '.L')])
        wr = Vector((s * 1.13, 1.26, 0.17))
        arm_pts = []
        for i in range(15):
            t = i / 14.0
            pt = sh * ((1-t)**2) + el * (2*(1-t)*t) + wr * (t**2)
            arm_pts.append((pt.x, pt.y, pt.z))
        bm_add_capsule_chain(bm, arm_pts, lambda t: 0.33 - 0.09 * t, segs=18)

    # Seamless chubby short furry thighs merging down to ankles
    for s in (-1.0, 1.0):
        hip = Vector((s * 0.44, 0.88, 0.02))
        ank = Vector((s * 0.46, 0.42, 0.05))
        leg_pts = [tuple(hip.lerp(ank, i / 10.0)) for i in range(11)]
        bm_add_capsule_chain(bm, leg_pts, lambda t: 0.34 - 0.06 * t, segs=18)

    # Cute little plush tail with fluffy brush tip at the back
    tail_pts = [(0.0, 0.80, -0.74), (0.04, 0.74, -0.92), (0.08, 0.68, -1.06)]
    bm_add_capsule_chain(bm, tail_pts, lambda t: 0.095 - 0.02 * t, segs=12)
    bm_add_ellipsoid(bm, (0.10, 0.65, -1.16), (0.14, 0.13, 0.17), u_seg=16, v_seg=12)

    mesh = voxel_remesh_obj("FurBody", bm, voxel_size=0.028, smooth_iter=10, smooth_factor=0.5, decimate_ratio=0.55)

    # Apply sculpted 3D combed shaggy plush fur relief directly to vertices!
    n_verts = len(mesh.vertices)
    coords = np.empty(n_verts * 3, dtype=np.float32)
    normals = np.empty(n_verts * 3, dtype=np.float32)
    mesh.vertices.foreach_get("co", coords)
    mesh.vertices.foreach_get("normal", normals)
    coords = coords.reshape((-1, 3))
    normals = normals.reshape((-1, 3))

    disp_vals = np.zeros(n_verts, dtype=np.float32)
    for i in range(n_verts):
        v = coords[i]
        n = normals[i]
        cx, cy, cz = v[0], v[2], -v[1]
        # Taper fur displacement smoothly near wrist & ankle cuffs so paws/feet join cleanly
        wrist_dist = min(sqrt((cx + 1.15)**2 + (cy - 1.24)**2), sqrt((cx - 1.15)**2 + (cy - 1.24)**2))
        wrist_fade = smoothstep(0.08, 0.30, wrist_dist)
        ankle_fade = smoothstep(0.36, 0.56, cy)
        neck_fade = smoothstep(2.05, 1.82, cy)
        mask = wrist_fade * ankle_fade * neck_fade

        # Combed downward shaggy fur clumps (elongated slightly vertically like hanging plush fur!)
        p1 = Vector((cx * 4.6, cy * 2.9, cz * 4.6))
        p2 = Vector((cx * 9.5 + 3.1, cy * 5.8, cz * 9.5 - 1.7))
        tuft = 0.65 * noise.noise(p1) + 0.35 * noise.noise(p2)
        # Soft center plush stitch hint on front belly (subtle cozy seam like NICI plush!)
        belly_seam = 0.0
        if cz > 0.35 and cy < 1.55 and cy > 0.70:
            belly_seam = -0.022 * exp(-(cx / 0.045) ** 2)
        d = (0.048 * tuft + 0.014) * mask + belly_seam
        coords[i] = v + n * d
        disp_vals[i] = np.clip(0.5 + tuft * 0.72, 0.0, 1.0)

    mesh.vertices.foreach_set("co", coords.ravel())
    mesh.update()

    # Smooth vertex colors from deeper taupe-brown fur roots to fluffy lighter tips
    colors = COL_FUR_ROOT * (1.0 - disp_vals[:, None]) + COL_FUR_TIP * disp_vals[:, None]
    face_slots = [MAT_ORDER.index('Fur')] * len(mesh.polygons)
    return mesh, colors, face_slots


# ---------------------------------------------------------------------------
# 3. Seamless Velour Paws & Chunky Standing Elephant Feet
# ---------------------------------------------------------------------------
def build_paws_and_feet(pivots):
    bm = bmesh.new()

    # Rounded plump taupe-gray velour paws (NO separated human finger balls!)
    for s in (-1.0, 1.0):
        hand = Vector(pivots['Hand' + ('.R' if s < 0 else '.L')])
        # Slight outward-down tilt matching A-pose arm direction
        bm_add_super_egg(bm, (hand.x, hand.y, hand.z), (0.24, 0.22, 0.21), a=0.88, b=0.92,
                         u_seg=28, v_seg=20, rot_xyz=(0.15, -s * 0.25, s * 0.62))
        # Cute softly sculpted 3-scallop cream paw pad cushion seamlessly blended on front-lower palm
        for k in (-1, 0, 1):
            px = hand.x + s * (0.06 + 0.03 * abs(k))
            py = hand.y + 0.045 * k + 0.02
            pz = hand.z + 0.145 - 0.022 * abs(k)
            bm_add_ellipsoid(bm, (px, py, pz), (0.078, 0.068, 0.055), u_seg=16, v_seg=12)

    # Chunky wide standing velour elephant feet (flat cushioned sole at y = 0!)
    for s in (-1.0, 1.0):
        fx = s * 0.46
        bm_add_super_egg(bm, (fx, 0.22, 0.12), (0.34, 0.225, 0.41), a=0.78, b=0.88, flare=-0.12, u_seg=32, v_seg=22)
        # 3 adorable rounded cream plush toes seamlessly nestled into the front foot rim
        for k in (-1, 0, 1):
            tx = fx + k * 0.160
            ty = 0.145
            tz = 0.440 - 0.045 * abs(k)
            bm_add_ellipsoid(bm, (tx, ty, tz), (0.102 - 0.008 * abs(k), 0.105, 0.092), u_seg=18, v_seg=12)

    mesh = voxel_remesh_obj("PawsFeet", bm, voxel_size=0.018, smooth_iter=8, smooth_factor=0.45, decimate_ratio=0.42)

    n_verts = len(mesh.vertices)
    coords = np.empty(n_verts * 3, dtype=np.float32)
    mesh.vertices.foreach_get("co", coords)
    coords = coords.reshape((-1, 3))
    cx, cy, cz = coords[:, 0], coords[:, 2], -coords[:, 1]

    colors = np.tile(COL_VELOUR, (n_verts, 1))
    # Darker warm sole rim at bottom of feet (y < 0.06)
    sole_m = smoothstep_np(0.085, 0.035, cy)
    colors = colors * (1.0 - sole_m[:, None]) + COL_SOLE * sole_m[:, None]

    # Paint warm cream-beige 3-scallop toe patches on front of feet
    toe_m = np.zeros(n_verts, dtype=np.float32)
    for s in (-1.0, 1.0):
        fx = s * 0.46
        for k in (-1, 0, 1):
            tx, ty, tz = fx + k * 0.160, 0.15, 0.460 - 0.045 * abs(k)
            d = np.sqrt(((cx - tx) / 0.110) ** 2 + ((cy - ty) / 0.115) ** 2 + ((cz - tz) / 0.116) ** 2)
            toe_m = np.maximum(toe_m, smoothstep_np(1.02, 0.78, d))
    toe_m *= smoothstep_np(0.055, 0.09, cy)
    colors = colors * (1.0 - toe_m[:, None]) + COL_CREAM * toe_m[:, None]

    # Paint warm cream-beige cute paw pad on front of paws
    pad_m = np.zeros(n_verts, dtype=np.float32)
    for s in (-1.0, 1.0):
        hand = pivots['Hand' + ('.R' if s < 0 else '.L')]
        for k in (-1, 0, 1):
            px = hand[0] + s * (0.065 + 0.025 * abs(k))
            py = hand[1] + 0.045 * k + 0.025
            pz = hand[2] + 0.165 - 0.022 * abs(k)
            d = np.sqrt(((cx - px) / 0.095) ** 2 + ((cy - py) / 0.088) ** 2 + ((cz - pz) / 0.095) ** 2)
            pad_m = np.maximum(pad_m, smoothstep_np(1.02, 0.72, d))
    colors = colors * (1.0 - pad_m[:, None]) + COL_CREAM * pad_m[:, None]

    face_slots = [MAT_ORDER.index('Velour')] * len(mesh.polygons)
    return mesh, colors, face_slots


# ---------------------------------------------------------------------------
# 4. Modular Skin Slot: Headwear (Amadou Shaggy Fur Beanie + Ice-Blue Cuff & Pom-Pom)
# ---------------------------------------------------------------------------
def build_headwear_slot():
    # Part A: Shaggy gray-brown fur crown dome (sits snugly atop head, y in [3.20..3.92])
    bm_crown = bmesh.new()
    bm_add_super_egg(bm_crown, (0.0, 3.48, 0.02), (0.61, 0.47, 0.59), a=0.88, b=0.95, flare=0.38, u_seg=36, v_seg=22)
    crown_mesh = voxel_remesh_obj("HatCrown", bm_crown, voxel_size=0.022, smooth_iter=6, smooth_factor=0.45, decimate_ratio=0.55)
    # Apply matching shaggy fur displacement to hat crown
    nv = len(crown_mesh.vertices)
    co = np.empty(nv * 3, dtype=np.float32)
    no = np.empty(nv * 3, dtype=np.float32)
    crown_mesh.vertices.foreach_get("co", co)
    crown_mesh.vertices.foreach_get("normal", no)
    co, no = co.reshape((-1, 3)), no.reshape((-1, 3))
    disp = np.zeros(nv, dtype=np.float32)
    for i in range(nv):
        v, n = co[i], no[i]
        p = Vector((v[0] * 6.0, v[2] * 4.2, -v[1] * 6.0))
        t = 0.7 * noise.noise(p) + 0.3 * noise.noise(p * 2.0 + Vector((1.7, 2.3, 0.9)))
        co[i] = v + n * (0.042 * t + 0.012)
        disp[i] = np.clip(0.5 + t * 0.75, 0.0, 1.0)
    crown_mesh.vertices.foreach_set("co", co.ravel())
    crown_mesh.update()
    crown_cols = COL_FUR_ROOT * (1.0 - disp[:, None]) + COL_FUR_TIP * disp[:, None]
    crown_slots = [MAT_ORDER.index('Fur')] * len(crown_mesh.polygons)

    # Part B: Fluffy pastel ice-blue fleece cuff band + big fluffy top pom-pom (Accessory slot!)
    bm_acc = bmesh.new()
    cuff_pts = []
    for i in range(40):
        u = 2.0 * pi * i / 40.0
        rx, rz = 0.64, 0.62
        y = 3.21 + 0.068 * cos(u)
        cuff_pts.append((rx * sin(u), y, 0.04 + rz * cos(u)))
    bm_add_capsule_chain(bm_acc, cuff_pts, lambda _t: 0.145, segs=16)
    bm_add_ellipsoid(bm_acc, (0.0, 4.02, 0.0), (0.285, 0.270, 0.285), u_seg=28, v_seg=20)
    acc_mesh = voxel_remesh_obj("HatTrim", bm_acc, voxel_size=0.020, smooth_iter=6, smooth_factor=0.45, decimate_ratio=0.50)

    # Soft curly fleece/sherpa puff displacement on cuff & pom-pom
    nv2 = len(acc_mesh.vertices)
    co2 = np.empty(nv2 * 3, dtype=np.float32)
    no2 = np.empty(nv2 * 3, dtype=np.float32)
    acc_mesh.vertices.foreach_get("co", co2)
    acc_mesh.vertices.foreach_get("normal", no2)
    co2, no2 = co2.reshape((-1, 3)), no2.reshape((-1, 3))
    disp2 = np.zeros(nv2, dtype=np.float32)
    for i in range(nv2):
        v, n = co2[i], no2[i]
        p = Vector((v[0] * 9.0, v[2] * 9.0, -v[1] * 9.0))
        t = 0.65 * noise.noise(p) + 0.35 * noise.noise(p * 2.1)
        co2[i] = v + n * (0.032 * t + 0.008)
        disp2[i] = np.clip(0.5 + t * 0.7, 0.0, 1.0)
    acc_mesh.vertices.foreach_set("co", co2.ravel())
    acc_mesh.update()
    acc_cols = COL_ICE_BLUE * (1.0 - 0.55 * disp2[:, None]) + COL_ICE_TIP * (0.55 * disp2[:, None])
    acc_slots = [MAT_ORDER.index('Accessory')] * len(acc_mesh.polygons)

    return [(crown_mesh, crown_cols, crown_slots, 'Hat'),
            (acc_mesh, acc_cols, acc_slots, 'Hat')]


# ---------------------------------------------------------------------------
# 5. Modular Skin Slot: Neckwear (Amadou Fluffy Ice-Blue Scarf + Layered Tails)
# ---------------------------------------------------------------------------
def build_neckwear_slot():
    # Ring wrapping warmly around neck (bound to Scarf)
    bm_ring = bmesh.new()
    ring_pts = []
    for i in range(44):
        u = 2.0 * pi * i / 44.0
        # Dips slightly in front under trunk & puffs softly around collar
        rx, rz = 0.72, 0.67
        y = 2.02 - 0.05 * cos(u) + 0.025 * sin(3.0 * u)
        ring_pts.append((rx * sin(u), y, 0.04 + rz * cos(u)))
    bm_add_capsule_chain(bm_ring, ring_pts, lambda _t: 0.165, segs=16)
    # Cozy knotted fold on left chest (viewer right)
    bm_add_ellipsoid(bm_ring, (0.44, 1.94, 0.56), (0.20, 0.18, 0.19), u_seg=18, v_seg=12)
    ring_mesh = voxel_remesh_obj("ScarfRing", bm_ring, voxel_size=0.022, smooth_iter=6, smooth_factor=0.45, decimate_ratio=0.50)

    # Two distinct layered fluffy hanging scarf tails draping cleanly down left chest (bound to Ribbon)
    tail_defs = [
        ("ScarfTailFront", [(0.45, 1.94, 0.64), (0.58, 1.72, 0.78), (0.72, 1.48, 0.80)], 1.0),
        ("ScarfTailBack",  [(0.34, 1.88, 0.56), (0.39, 1.62, 0.69), (0.43, 1.36, 0.71)], 0.94),
    ]
    tail_meshes = []
    for tname, t_pts, r_scale in tail_defs:
        bm_t = bmesh.new()
        for i in range(13):
            f = i / 12.0
            p = (Vector(t_pts[0]) * ((1-f)**2) + Vector(t_pts[1]) * (2*(1-f)*f) + Vector(t_pts[2]) * (f**2))
            w = (0.132 + 0.028 * f) * r_scale
            bm_add_ellipsoid(bm_t, (p.x, p.y, p.z), (w, 0.105, 0.068), u_seg=16, v_seg=10)
        tail_meshes.append((voxel_remesh_obj(tname, bm_t, voxel_size=0.018, smooth_iter=6, smooth_factor=0.45, decimate_ratio=0.50), 'Ribbon'))

    out = []
    for mesh, part in [(ring_mesh, 'Scarf'), *tail_meshes]:
        nv = len(mesh.vertices)
        co = np.empty(nv * 3, dtype=np.float32)
        no = np.empty(nv * 3, dtype=np.float32)
        mesh.vertices.foreach_get("co", co)
        mesh.vertices.foreach_get("normal", no)
        co, no = co.reshape((-1, 3)), no.reshape((-1, 3))
        disp = np.zeros(nv, dtype=np.float32)
        for i in range(nv):
            v, n = co[i], no[i]
            p = Vector((v[0] * 9.5, v[2] * 9.5, -v[1] * 9.5))
            t = 0.65 * noise.noise(p) + 0.35 * noise.noise(p * 2.1 + Vector((2.2, 0.5, 1.4)))
            co[i] = v + n * (0.028 * t + 0.006)
            disp[i] = np.clip(0.5 + t * 0.7, 0.0, 1.0)
        mesh.vertices.foreach_set("co", co.ravel())
        mesh.update()
        cols = COL_ICE_BLUE * (1.0 - 0.55 * disp[:, None]) + COL_ICE_TIP * (0.55 * disp[:, None])
        slots = [MAT_ORDER.index('Accessory')] * len(mesh.polygons)
        out.append((mesh, cols, slots, part))
    return out


# ---------------------------------------------------------------------------
# Armature (Exact 33 Canonical Bones) & Smooth Seamless Skin Weighting
# ---------------------------------------------------------------------------
def build_armature(pivots, trunk_pts):
    joints = {name: xyz(p) for name, p in pivots.items()}
    data = bpy.data.armatures.new("Tuantuan")
    rig = bpy.data.objects.new("Tuantuan", data)
    bpy.context.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    rig.select_set(True)
    bpy.ops.object.mode_set(mode='EDIT')

    def bone(name, parent, head, tail):
        b = data.edit_bones.new(name)
        b.head, b.tail = head, tail
        if parent:
            b.parent = data.edit_bones[parent]

    hip = joints['Hip']
    bone('Root', None, xyz((0, 0, 0)), xyz((0, 0.42, 0)))
    bone('Pelvis', 'Root', hip, hip + xyz((0, 0.28, 0)))
    bone('Chest', 'Pelvis', hip + xyz((0, 0.28, 0)), joints['Neck'])
    bone('Head', 'Chest', joints['Neck'], joints['Hair'])
    bone('Hair', 'Head', joints['Hair'], xyz((0, 4.02, 0)))
    bone('Tail', 'Pelvis', joints['Tail'], xyz((0.10, 0.64, -1.20)))
    bone('Scarf', 'Chest', joints['Scarf'], joints['Ribbon'])
    bone('Ribbon', 'Scarf', joints['Ribbon'], xyz((0.58, 1.44, 0.74)))

    for suffix, sign in (('.R', -1.0), ('.L', 1.0)):
        def p(name):
            return joints[name + suffix]

        def side(name, parent, start, end):
            bone(name + suffix, parent, start, end)

        ear_mid = p('Ear') + xyz((sign * 0.56, -0.02, 0.06))
        side('Ear', 'Head', p('Ear'), ear_mid)
        side('EarTip', 'Ear' + suffix, ear_mid, xyz((sign * 1.76, 2.52, 0.16)))
        side('Brow', 'Head', p('Brow'), p('Brow') + xyz((sign * 0.12, 0.02, 0)))
        side('Arm', 'Chest', p('Shoulder'), p('Elbow'))
        side('Forearm', 'Arm' + suffix, p('Elbow'), p('Hand'))
        side('Hand', 'Forearm' + suffix, p('Hand'), p('Hand') + xyz((sign * 0.18, -0.08, 0.12)))
        ankle = p('Foot') + xyz((0, 0.22, 0))
        side('Leg', 'Pelvis', p('Hip'), p('Knee'))
        side('Shin', 'Leg' + suffix, p('Knee'), ankle)
        side('Foot', 'Shin' + suffix, ankle, ankle + xyz((0, -0.04, 0.36)))

    chain = [xyz(t) for t in trunk_pts[::8]]
    if len(chain) != 7:
        raise ValueError("Expected six trunk sections")
    parent = 'Head'
    for i, (a, b) in enumerate(zip(chain, chain[1:]), 1):
        name = f'Trunk.{i:02d}'
        bone(name, parent, a, b)
        parent = name
    bone('Tip', parent, chain[-1], chain[-1] + (chain[-1] - chain[-2]) * 0.40)

    bpy.ops.object.mode_set(mode='OBJECT')
    data.display_type = 'STICK'
    rig.show_in_front = False
    return rig


def compute_part_weights(part_tag, pt_char, pivots, trunk_pts):
    """Smooth continuous anatomical bone weights for seamless Voxel-Remeshed parts."""
    x, y, z = pt_char

    if part_tag == 'Hat':
        # Lower cuff stays locked to Head; upper crown & pom-pom bounce gently with Hair!
        bob = smoothstep(3.26, 3.85, y)
        return {'Head': 1.0 - bob, 'Hair': bob}

    if part_tag == 'Scarf':
        return {'Scarf': 1.0}

    if part_tag == 'Ribbon':
        w = smoothstep(1.94, 1.56, y)
        return {'Scarf': 1.0 - w, 'Ribbon': w}

    if part_tag == 'HeadUnit':
        # Check if vertex belongs to Left/Right oversized ears
        ax = abs(x)
        if ax > 0.64 and z < 0.45:
            s = '.R' if x < 0 else '.L'
            ear_w = smoothstep(0.64, 0.84, ax)
            tip_w = smoothstep(1.12, 1.62, ax) * ear_w
            base_w = ear_w - tip_w
            return {'Head': 1.0 - ear_w, 'Ear' + s: base_w, 'EarTip' + s: tip_w}

        # Check distance to trunk centerline for seamless head->trunk->tip bending!
        if ax < 0.42 and z > 0.48 and y < 2.48:
            # Find nearest parameter t in [0, 1] along trunk_pts
            best_d2 = 1e9
            best_t = 0.0
            for idx, tp in enumerate(trunk_pts):
                d2 = (x - tp[0])**2 + (y - tp[1])**2 + (z - tp[2])**2
                if d2 < best_d2:
                    best_d2 = d2
                    best_t = idx / (len(trunk_pts) - 1)
            # Smooth transition from Head into Trunk.01 near the nose bridge
            trunk_w = smoothstep(0.02, 0.16, best_t)
            if trunk_w > 0.001:
                sec_f = best_t * 6.0
                sec = min(5, int(sec_f))
                frac = sec_f - sec
                b0 = f'Trunk.{sec + 1:02d}'
                b1 = f'Trunk.{sec + 2:02d}' if sec < 5 else 'Tip'
                out = {}
                if 1.0 - trunk_w > 0.001:
                    out['Head'] = 1.0 - trunk_w
                out[b0] = out.get(b0, 0.0) + trunk_w * (1.0 - frac)
                out[b1] = out.get(b1, 0.0) + trunk_w * frac
                return out

        return {'Head': 1.0}

    if part_tag == 'FurBody':
        # Tail at back
        if z < -0.74 and y < 0.96 and abs(x) < 0.34:
            tw = smoothstep(-0.74, -0.90, z)
            return {'Pelvis': 1.0 - tw, 'Tail': tw}

        # Seamless furry arms: use TRUE 3D distance to Shoulder->Hand segment so belly bulge NEVER gets arm weights!
        s = '.R' if x < 0 else '.L'
        sh = pivots['Shoulder' + s]
        ha = pivots['Hand' + s]
        vx, vy, vz = ha[0] - sh[0], ha[1] - sh[1], ha[2] - sh[2]
        l2 = max(1e-5, vx*vx + vy*vy + vz*vz)
        proj = ((x - sh[0])*vx + (y - sh[1])*vy + (z - sh[2])*vz) / l2
        clamped_p = min(1.0, max(0.0, proj))
        cx_p = sh[0] + vx * clamped_p
        cy_p = sh[1] + vy * clamped_p
        cz_p = sh[2] + vz * clamped_p
        d_arm = sqrt((x - cx_p)**2 + (y - cy_p)**2 + (z - cz_p)**2)

        # Arm tube radius is <= 0.34; only vertices genuinely outside torso & within arm cylinder get arm weights
        if proj > 0.02 and d_arm < 0.39 and abs(x) > 0.72:
            arm_in = smoothstep(0.02, 0.32, proj) * smoothstep(0.39, 0.25, d_arm) * smoothstep(0.72, 0.90, abs(x))
            if arm_in > 0.001:
                elbow = smoothstep(0.24, 0.72, proj)
                hand_w = smoothstep(0.68, 0.98, proj)
                a_w = arm_in * (1.0 - elbow)
                f_w = arm_in * (elbow - hand_w)
                h_w = arm_in * hand_w
                chest_w = 1.0 - arm_in
                res = {}
                if chest_w > 0.001: res['Chest'] = chest_w
                if a_w > 0.001:     res['Arm' + s] = a_w
                if f_w > 0.001:     res['Forearm' + s] = f_w
                if h_w > 0.001:     res['Hand' + s] = h_w
                return res

        # Seamless furry thighs / legs below belly (y < 0.76)
        if y < 0.76:
            leg_in = smoothstep(0.76, 0.58, y)
            shin = smoothstep(0.66, 0.46, y)
            foot = smoothstep(0.45, 0.32, y)
            thigh_w = leg_in * (1.0 - shin)
            shin_w = leg_in * (shin - foot)
            foot_w = leg_in * foot
            pelvis_w = 1.0 - leg_in
            res = {}
            if pelvis_w > 0.001: res['Pelvis'] = pelvis_w
            if thigh_w > 0.001:  res['Leg' + s] = thigh_w
            if shin_w > 0.001:   res['Shin' + s] = shin_w
            if foot_w > 0.001:   res['Foot' + s] = foot_w
            return res

        # Torso Pelvis <-> Chest smooth blend
        ch = smoothstep(0.95, 1.62, y)
        return {'Pelvis': 1.0 - ch, 'Chest': ch}

    if part_tag == 'PawsFeet':
        s = '.R' if x < 0 else '.L'
        if y > 0.70:
            return {'Hand' + s: 1.0}
        return {'Foot' + s: 1.0}

    return {'Pelvis': 1.0}


def bake_vertex_ao(mesh_data, samples=64, max_dist=1.35, smooth_passes=2):
    """Bake real Blender 4.3 raytraced 64-ray hemispherical AO per vertex."""
    bm = bmesh.new()
    bm.from_mesh(mesh_data)
    bm.verts.ensure_lookup_table()
    bm.faces.ensure_lookup_table()
    bm.normal_update()
    bvh = BVHTree.FromBMesh(bm)

    golden = np.pi * (3.0 - np.sqrt(5.0))
    idx = np.arange(samples, dtype=np.float64) + 0.5
    r = np.sqrt(idx / samples)
    theta = golden * idx
    dirs_local = np.column_stack([r * np.cos(theta), r * np.sin(theta), np.sqrt(np.maximum(0.0, 1.0 - r * r))])

    n_verts = len(bm.verts)
    ao = np.ones(n_verts, dtype=np.float32)
    eps = 0.005
    inv_n = 1.0 / samples
    ray_cast = bvh.ray_cast

    for vi, v in enumerate(bm.verts):
        n = v.normal
        if n.length_squared < 1e-10:
            continue
        nx, ny, nz = n.x, n.y, n.z
        if abs(nz) < 0.99:
            inv_l = 1.0 / np.hypot(nx, ny)
            tx, ty, tz = -ny * inv_l, nx * inv_l, 0.0
        else:
            tx, ty, tz = 1.0, 0.0, 0.0
        bx = ny * tz - nz * ty
        by = nz * tx - nx * tz
        bz = nx * ty - ny * tx

        origin = Vector((v.co.x + nx * eps, v.co.y + ny * eps, v.co.z + nz * eps))
        occ = 0.0
        for lx, ly, lz in dirs_local:
            dx = tx * lx + bx * ly + nx * lz
            dy = ty * lx + by * ly + ny * lz
            dz = tz * lx + bz * ly + nz * lz
            _, _, _, dist = ray_cast(origin, Vector((dx, dy, dz)), max_dist)
            if dist is not None and dist > 0.0025:
                w = 1.0 - dist / max_dist
                occ += w * w
        floor_occ = 0.36 * np.exp(-max(0.0, v.co.z) * 7.0)
        ao[vi] = max(0.24, min(1.0, 1.0 - min(0.76, occ * inv_n * 1.48 + floor_occ)))

    for _ in range(smooth_passes):
        nxt = ao.copy()
        for vi, v in enumerate(bm.verts):
            edges = v.link_edges
            if not edges:
                continue
            acc = ao[vi] * 2.0
            cnt = 2.0
            for e in edges:
                acc += ao[e.other_vert(v).index]
                cnt += 1.0
            nxt[vi] = acc / cnt
        ao = nxt

    bm.free()
    return ao


def make_material(name):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    vertex = nt.nodes.new('ShaderNodeVertexColor')
    vertex.layer_name = "Pigment"
    vertex.location = (-520, 280)
    bsdf = nt.nodes.get('Principled BSDF')
    props = MAT_PROPS.get(name, MAT_PROPS['Velour'])
    bsdf.inputs['Roughness'].default_value = props['roughness']
    bsdf.inputs['Metallic'].default_value = props['metallic']
    if 'Coat Weight' in bsdf.inputs:
        bsdf.inputs['Coat Weight'].default_value = props['coat']
    nt.links.new(vertex.outputs['Color'], bsdf.inputs['Base Color'])
    return mat


def assemble_character(rig, parts, pivots, trunk_pts):
    """Merge all sculpted parts into TuantuanSkin with smooth weights & baked AO."""
    all_coords = []
    all_faces = []
    all_colors = []
    all_slots = []
    influences = {b.name: [] for b in rig.data.bones}

    for mesh_part, colors, slots, part_tag in parts:
        offset = len(all_coords)
        for vi, v in enumerate(mesh_part.vertices):
            all_coords.append(v.co.copy())
            pt_char = from_bl(v.co)
            wmap = compute_part_weights(part_tag, pt_char, pivots, trunk_pts)
            for bname, w in wmap.items():
                if w > 0.001:
                    influences[bname].append((offset + vi, w))
        for poly in mesh_part.polygons:
            all_faces.append([offset + idx for idx in poly.vertices])
        all_colors.append(colors)
        all_slots.extend(slots)
        bpy.data.meshes.remove(mesh_part, do_unlink=True)

    data = bpy.data.meshes.new("TuantuanSkin")
    data.from_pydata(all_coords, [], all_faces)
    for name in MAT_ORDER:
        data.materials.append(make_material(name))
    data.polygons.foreach_set("material_index", all_slots)
    data.polygons.foreach_set("use_smooth", [True] * len(all_faces))
    data.update()

    # Bake real 64-ray Blender BVH Ambient Occlusion into Pigment alpha (COLOR_0.a)
    ao = bake_vertex_ao(data, samples=64, max_dist=1.35, smooth_passes=2)
    rgb = np.vstack(all_colors).astype(np.float32)
    rgba = np.column_stack([np.clip(rgb, 0.0, 1.0), ao]).astype(np.float32)
    pigment = data.color_attributes.new("Pigment", 'BYTE_COLOR', 'POINT')
    pigment.data.foreach_set('color_srgb', rgba.ravel())
    data.update()

    model = bpy.data.objects.new(data.name, data)
    bpy.context.collection.objects.link(model)
    model.parent = rig
    for bname, gw in influences.items():
        grp = model.vertex_groups.new(name=bname)
        rigid = [i for i, w in gw if w >= 0.999]
        if rigid:
            grp.add(rigid, 1.0, 'REPLACE')
        for idx, w in gw:
            if w < 0.999:
                grp.add([idx], w, 'REPLACE')

    # Apply 2 passes of Blender's native Vertex Weight Smooth + strict 4-bone limit for clean glTF export!
    bpy.context.view_layer.objects.active = model
    model.select_set(True)
    bpy.ops.object.mode_set(mode='WEIGHT_PAINT')
    bpy.ops.object.vertex_group_smooth(group_select_mode='ALL', factor=0.45, repeat=2)
    bpy.ops.object.vertex_group_limit_total(group_select_mode='ALL', limit=4)
    bpy.ops.object.vertex_group_normalize_all(group_select_mode='ALL', lock_active=False)
    bpy.ops.object.mode_set(mode='OBJECT')

    model.modifiers.new('Tuantuan rig', 'ARMATURE').object = rig
    print(f"Amadou master mesh: {len(data.vertices)} verts, {len(data.polygons)} faces, 5 materials")
    return model


# ---------------------------------------------------------------------------
# All 15 Canonical Combat Animations (reused directly from rig.py contract!)
# ---------------------------------------------------------------------------
def move(x=0.0, y=0.0, z=0.0):
    return (0, 0, 0, x, y, z)


def animate(rig, name, frames):
    change_basis = Quaternion((1, 0, 0), radians(90))
    channels = set().union(*(pose.keys() for pose in frames.values()))
    action = bpy.data.actions.new(name)
    action.use_fake_user = True
    rig.animation_data_create().action = action
    for key in rig.pose.bones.keys():
        bone = rig.pose.bones[key]
        rest = bone.bone.matrix_local.to_quaternion()
        basis = rest.inverted() @ change_basis
        for frame, pose in sorted(frames.items()):
            if key not in channels and frame not in (min(frames), max(frames)):
                continue
            values = pose.get(key, (0, 0, 0))
            rotation = Euler(tuple(map(radians, values[:3]))).to_quaternion()
            bone.rotation_quaternion = basis @ rotation @ basis.inverted()
            bone.location = basis @ Vector(values[3:] or (0, 0, 0))
            bone.keyframe_insert("rotation_quaternion", frame=frame, group=key)
            bone.keyframe_insert("location", frame=frame, group=key)
    for curve in action.fcurves:
        for k in curve.keyframe_points:
            k.handle_left_type = k.handle_right_type = 'AUTO_CLAMPED'
    return action


def planted(x, y, z):
    pose = {'Pelvis': move(x, y, z)}
    for side in ('.L', '.R'):
        pose['Shin' + side] = move(-x * 0.46, -y * 0.48, -0.42 * z - 0.68 * y)
        pose['Foot' + side] = move(-x * 0.54, -y * 0.52, -0.58 * z + 0.68 * y)
    return pose


def reach(pivots, elbow, hand, side='.R'):
    shoulder = Vector(pivots['Shoulder' + side])
    rest_elbow = Vector(pivots['Elbow' + side])
    rest_hand = Vector(pivots['Hand' + side])
    upper, lower = rest_elbow - shoulder, rest_hand - rest_elbow
    to_elbow, to_hand = Vector(elbow) - shoulder, Vector(hand) - Vector(elbow)
    arm_q = upper.rotation_difference(to_elbow)
    fore_q = lower.rotation_difference(to_hand)

    def angles(q):
        return tuple(map(degrees, q.to_euler()))

    return {
        'Arm' + side: angles(arm_q),
        'Forearm' + side: (*angles(arm_q.inverted() @ fore_q), *(arm_q.inverted() @ to_elbow - upper)),
        'Hand' + side: (*angles(fore_q.inverted()), *(fore_q.inverted() @ to_hand - lower)),
    }


def curl(rig, yaw, pitches):
    pose = {}
    parent = Quaternion()
    for i, pitch in enumerate(pitches, 1):
        name = f'Trunk.{i:02d}'
        bone = rig.data.bones[name]
        x, z, y = bone.tail_local - bone.head_local
        target = Euler((-radians(pitch), radians(yaw), 0.0)).to_quaternion() @ Vector((0.0, 0.0, 1.0))
        rotation = Vector((x, y, -z)).rotation_difference(target)
        pose[name] = tuple(map(degrees, (parent.inverted() @ rotation).to_euler()))
        parent = rotation
    return pose


def build_clips(rig, pivots):
    # Special prop clips (contact / release at u = 0.5)
    gather = {**planted(-0.04, -0.11, -0.05), 'Chest': (8, -14, 3), 'Head': (-6, 14, 0),
              'Arm.R': (-20, 0, 4), 'Arm.L': (-18, 0, -4), 'Ear.R': (0, 4, -6),
              'Ear.L': (0, -4, 6), **curl(rig, 32, [-42, -40, -24, 15, 52, 76])}
    loft = {**planted(-0.08, 0.01, -0.09), 'Chest': (-8, -20, 6), 'Head': (-6, 20, -2),
            'Arm.R': (10, 4, -16), 'Arm.L': (12, 0, 18), 'Ear.R': (0, -10, 12),
            'Ear.L': (0, 10, -12), 'Tail': (18, 12, 0),
            **curl(rig, 38, [-20, -15, 8, 28, 56, 82])}
    whip = {**planted(0.08, -0.05, 0.14), 'Chest': (12, 10, -5), 'Head': (-8, -2, 3),
            'Arm.R': (38, 0, -8), 'Arm.L': (24, 0, 14), 'Ear.R': (0, -22, -14),
            'Ear.L': (0, 22, 14), 'Ribbon': (0, -16, 16),
            **curl(rig, 24, [-4, -14, -18, -6, 12, 38])}
    drift = {**whip, 'Head': (-3, -6, 0), 'Ear.R': (0, -10, 3), 'Ear.L': (0, 10, -3),
             **curl(rig, 18, [-30, -28, -14, 12, 32, 52])}
    animate(rig, 'Nose', {0: {}, 4: gather, 9: loft, 13: whip, 16: drift, 26: {}})

    inhale = {**planted(-0.05, -0.14, -0.05), 'Chest': (4, 1, 4), 'Head': (-8, 6, -4),
              'Arm.R': (-28, 0, -12), 'Arm.L': (-28, 0, 12),
              'Ear.R': (0, 12, -10), 'Ear.L': (0, -12, 10), 'Hair': (-6, 0, 0),
              **curl(rig, 22, [-42, -44, -18, 12, 42, 72])}
    blow = {**planted(0.06, 0.04, 0.09), 'Chest': (6, 12, -5), 'Head': (-10, -4, 4),
            'Arm.R': (22, 0, -26), 'Arm.L': (28, 0, 32),
            'Ear.R': (0, -18, 8), 'Ear.L': (0, 18, -8), 'Hair': (-12, 0, 2),
            **curl(rig, 20, [-16, -20, -6, 10, 28, 48])}
    recoil = {**planted(-0.08, -0.04, -0.09), 'Chest': (-10, 2, 5), 'Head': (-5, 7, -6),
              'Arm.R': (-30, 0, -26), 'Arm.L': (-30, 0, 26),
              'Ear.R': (0, 18, -12), 'Ear.L': (0, -18, 12), 'Hair': (14, 0, -6),
              **curl(rig, 16, [-20, -12, 8, 42, 72, 92])}
    animate(rig, 'Puff', {0: {}, 7: inhale, 12: blow, 15: recoil, 20: gather, 24: {}})

    spread = {**planted(-0.04, 0.02, -0.07), 'Chest': (-6, -28, 4), 'Head': (-3, 22, 5),
              **reach(pivots, (-1.18, 1.56, 0.24), (-1.62, 1.88, 0.50)),
              **reach(pivots, (1.12, 1.48, 0.36), (1.48, 1.72, 0.68), '.L'),
              'Ear.R': (0, -14, -12), 'Ear.L': (0, 14, 12), 'Tail': (0, -16, 0)}
    sweep = {**planted(0.12, -0.10, 0.14), 'Chest': (4, 44, -4, 0.06, 0, 0.06),
             'Head': (-8, -40, 6), 'Trunk.01': (-22, 2, -2),
             **reach(pivots, (-0.98, 1.66, 0.72), (-0.88, 1.98, 1.48)),
             **reach(pivots, (1.06, 1.32, -0.24), (1.42, 1.44, -0.62), '.L'),
             'Ear.R': (0, 10, 5), 'Ear.L': (0, -10, -5)}
    dip = {**planted(0.04, -0.07, 0.04), 'Chest': (6, 24, -6), 'Head': (2, -20, 4),
           **reach(pivots, (-0.94, 1.32, 0.52), (-0.86, 1.24, 1.18)),
           **reach(pivots, (1.12, 1.48, 0.04), (1.52, 1.62, 0.04), '.L'),
           'Ear.R': (0, 14, 8), 'Ear.L': (0, -14, -4)}
    animate(rig, 'Fans', {0: {}, 7: spread, 12: sweep, 16: dip, 24: {}})

    squat = {**planted(-0.07, -0.18, -0.02), 'Chest': (10, -20, -6), 'Head': (-6, 16, 4),
             **reach(pivots, (-1.08, 1.32, 0.14), (-1.28, 1.10, 0.36)),
             'Arm.L': (-18, 0, 22), 'Ear.R': (0, 2, 6), 'Ear.L': (0, -5, -4)}
    raise_box = {**planted(-0.10, 0.02, -0.10), 'Chest': (-10, -22, -3), 'Head': (-2, 18, 8),
                 **reach(pivots, (-1.22, 1.82, 0.44), (-1.68, 2.38, 0.68)),
                 **reach(pivots, (1.04, 1.42, 0.32), (1.36, 1.68, 0.72), '.L'),
                 'Ear.R': (0, -38, 18), 'Ear.L': (0, 14, -6), 'Tail': (16, 16, 0)}
    pivot = {**planted(-0.02, -0.02, 0.04), 'Chest': (1, 2, 0), 'Head': (-8, -5, 7),
             'Ear.R': (0, -26, 12), 'Ear.L': (0, 12, -5), 'Arm.L': (12, 0, 18),
             **reach(pivots, (-1.18, 1.56, 0.48), (-1.48, 2.04, 0.96))}
    drop = {**planted(0.12, -0.16, 0.18), 'Chest': (14, 38, -5, 0.08, 0, 0.09),
            'Head': (-16, -34, 4), 'Trunk.01': (-28, 1, 0),
            **reach(pivots, (-0.88, 1.82, 0.76), (-0.92, 2.28, 1.46)),
            'Arm.L': (44, 0, 26), 'Ear.R': (0, -7, -14), 'Ear.L': (0, 7, 14)}
    bounce = {**drop, 'Chest': (16, 34, -5, 0.06, 0, 0.06), 'Head': (-12, -30, 5),
              **reach(pivots, (-0.90, 1.54, 0.58), (-0.92, 1.84, 1.24)),
              'Ear.R': (0, 12, 4), 'Ear.L': (0, -12, -4), 'Hair': (14, 0, 0)}
    animate(rig, 'Heave', {0: {}, 5: squat, 11: raise_box, 13: pivot, 16: drop, 19: bounce, 32: {}})

    # Core movement & combat clips
    idle = animate(rig, 'Idle', {
        0: {}, 15: {'Chest': (-2, 3, -1, 0, 0.032, 0), 'Head': (1, -1, 2.5),
                    'Forearm.R': (-5, 0, 0), 'Forearm.L': (4, 0, 0),
                    'Hair': (3, 0, -2), 'Ribbon': (2, 0, 3), 'Tail': (0, 20, 0)},
        30: {}, 45: {'Chest': (2, -3, 1, 0, -0.028, 0), 'Head': (-1, 1, -2.5),
                     'Forearm.L': (-5, 0, 0), 'Forearm.R': (4, 0, 0),
                     'Hair': (-3, 0, 2), 'Ribbon': (-2, 0, -3), 'Tail': (0, -15, 0)},
        60: {},
    })

    compress = {**planted(0, -0.095, 0), 'Chest': (5, 0, 0), 'Head': (-1, 0, 0),
                'Forearm.R': (-14, 0, 0), 'Ear.R': (0, 4, -6), 'Ear.L': (0, -4, 6), 'Hair': (6, 0, 0)}
    stride = {'Leg.L': (-38, 0, 0), 'Shin.L': (14, 0, 0), 'Foot.L': (-6, 0, 0),
              'Leg.R': (26, 0, 0), 'Shin.R': (14, 0, 0), 'Foot.R': (-28, 0, 0),
              'Chest': (8, 12, -3), 'Head': (-8, -10, 4),
              'Arm.R': (-26, 0, 4), 'Forearm.R': (-14, 0, 0), 'Arm.L': (32, 0, 4),
              'Ear.R': (0, -16, 7), 'Ear.L': (0, 16, -7), 'Hair': (-8, 0, 0),
              'Ribbon': (-10, 0, 8), 'Tail': (-15, 0, 0), 'Trunk.01': (-10, 0, 0)}
    animate(rig, 'Hop', {0: {}, 2: compress, 6: stride, 10: compress, 12: {}})

    windup = {**planted(-0.06, -0.08, -0.07), 'Chest': (-6, -32, 5),
              'Head': (-3, 18, 4), 'Arm.R': (-18, -14, -14), 'Arm.L': (12, 8, 14),
              'Ear.R': (0, 5, 9), 'Hair': (-5, 0, 4)}
    contact = {**planted(0.12, -0.035, 0.14), 'Chest': (8, 42, -5, 0.10, 0, 0.10),
               'Head': (-10, -40, 4),
               **reach(pivots, (-0.88, 1.62, 0.72), (-0.94, 1.98, 1.48)),
               'Arm.L': (16, 0, -8), 'Trunk.01': (-24, 3, -1), 'Ear.R': (0, 8, 0), 'Hair': (8, 0, -5)}
    release = {**planted(0.06, -0.055, 0.08), 'Chest': (5, 26, -4), 'Head': (-2, -22, 5),
               'Arm.R': (-12, 0, 2), 'Ear.L': (0, 14, -8)}
    animate(rig, 'Punch', {0: {}, 6: windup, 10: contact, 11: contact, 15: release, 20: {}})
    animate(rig, 'Jab', {0: {}, 2: release, 5: contact, 7: release, 10: {}})

    reel = {**planted(-0.10, -0.048, -0.10), 'Chest': (-16, -12, 10), 'Head': (-14, 6, 6),
            'Arm.R': (-42, -14, -18), 'Arm.L': (-36, 12, 18), 'Trunk.01': (18, 0, 0),
            'Ear.R': (0, 24, -12), 'Ear.L': (0, -24, 14), 'Hair': (-14, 0, 8),
            'Ribbon': (-14, 8, -10), 'Tail': (20, -8, 0)}
    animate(rig, 'Hit', {0: {}, 3: reel, 5: {**reel, 'Head': (-18, 14, -5)}, 10: compress, 15: {}})

    dodge = {**planted(-0.10, -0.10, -0.12), 'Chest': (-22, -26, 16), 'Head': (10, 12, 2),
             'Arm.R': (-42, 0, -14), 'Arm.L': (-52, 0, 12), 'Ear.R': (0, 18, -12),
             'Ear.L': (0, -20, 16), 'Trunk.01': (-12, -18, 0), 'Hair': (-10, 0, 10)}
    animate(rig, 'Dodge', {0: {}, 4: dodge, 9: dodge, 13: compress, 16: {}})

    raised = {**planted(-0.05, -0.038, -0.06), 'Chest': (-8, -12, 3), 'Head': (-8, 12, 5),
              **reach(pivots, (-1.12, 1.58, 0.42), (-1.42, 2.08, 0.58)),
              'Arm.L': (-22, 0, 28), 'Trunk.01': (-16, 0, 0),
              'Ear.R': (0, -8, -10), 'Ear.L': (0, 8, 10), 'Hair': (6, 0, -5)}
    jump = {**raised, 'Root': move(0, 0.38, 0), 'Leg.L': (-28, 0, 12), 'Leg.R': (22, 0, -8),
            'Shin.R': (22, 0, 0), 'Arm.L': (-34, 6, 36),
            'Ear.R': (0, 0, 20), 'Ear.L': (0, 0, -18), 'Hair': (-10, 0, 6)}
    animate(rig, 'Victory', {0: {}, 4: compress, 10: jump, 16: compress, 21: raised,
                              26: {**raised, 'Head': (-6, 6, -6)}})

    tucked = {'Chest': (8, 0, -5), 'Head': (-4, -8, 4), 'Leg.R': (-54, 0, -14),
              'Leg.L': (-58, 0, 10), 'Shin.R': (24, 0, 0), 'Shin.L': (24, 0, 0),
              'Arm.R': (-48, -22, -18), 'Arm.L': (-52, 22, 18), 'Ear.R': (0, 0, 20),
              'Ear.L': (0, 0, -20), 'Trunk.01': (-10, 0, 0)}
    landing = {**planted(0, -0.20, 0.04), 'Chest': (7, 0, -3, 0, -0.04, 0),
               'Head': (5, 0, -1), 'Arm.R': (14, 0, -32), 'Arm.L': (14, 0, 32),
               'Ear.R': (0, 0, -13), 'Ear.L': (0, 0, 14), 'Hair': (14, 0, 0)}
    animate(rig, 'Slam', {0: {}, 4: compress, 10: tucked, 14: tucked, 18: landing, 21: raised, 25: {}})

    swing = {**windup, 'Ear.R': (0, -38, 3), 'Chest': (-8, -26, 8),
             **reach(pivots, (-1.14, 1.52, 0.48), (-1.46, 2.02, 0.78))}
    sweep = {**contact, **reach(pivots, (-0.90, 1.66, 0.64), (-0.96, 1.94, 1.38))}
    follow = {**release, 'Arm.R': (6, 0, 10)}
    animate(rig, 'Swing', {0: {}, 7: swing, 12: sweep, 15: follow, 24: {}})

    rear = {**windup, 'Ear.R': (0, -40, 2), 'Chest': (-8, -34, 8), 'Head': (-6, 24, 4),
            **reach(pivots, (-1.16, 1.56, 0.54), (-1.48, 2.12, 0.92))}
    toss = {**contact, **reach(pivots, (-0.92, 1.78, 0.68), (-0.92, 2.22, 1.40))}
    animate(rig, 'Throw', {0: {}, 7: rear, 12: toss, 15: follow, 24: {}})

    def fall(angle, distance, height):
        roll = Quaternion(Vector((-0.7071, 0, 0.7071)), radians(angle))
        return (*map(degrees, roll.to_euler()), distance * 0.7071, height, distance * 0.7071)

    down = {'Leg.L': (-22, 0, 14), 'Leg.R': (16, 0, -18), 'Head': (8, -6, 6),
            'Arm.R': (-32, 0, -22), 'Arm.L': (-22, 0, 36), 'Ear.R': (0, 18, 12),
            'Ear.L': (0, 2, 10), 'Trunk.01': (-14, 0, 0)}
    animate(rig, 'KO', {0: {}, 3: reel, 9: {**down, 'Root': fall(56, 0.92, 0.80)},
                        13: {**down, 'Root': fall(82, 1.38, 1.04)},
                        16: {**down, 'Root': fall(77, 1.36, 1.12)},
                        20: {**down, 'Root': fall(84, 1.42, 1.05)}})

    rig.animation_data.action = idle
    bpy.context.scene.frame_set(0)


def setup_studio():
    scene = bpy.context.scene
    scene.view_settings.view_transform = 'Standard'
    scene.render.engine = 'CYCLES'
    scene.render.resolution_x, scene.render.resolution_y = 960, 864
    scene.cycles.samples = 16
    scene.world = bpy.data.worlds.new("Studio")
    scene.world.color = (0.92, 0.93, 0.95)
    center = xyz((0, 2.05, 0))

    def mount(data, position):
        obj = bpy.data.objects.new(data.name, data)
        scene.collection.objects.link(obj)
        obj.location = xyz(position)
        obj.rotation_euler = (center - obj.location).to_track_quat('-Z', 'Y').to_euler()
        obj.hide_set(True)
        return obj

    for name, pos, energy in [('Key', (-4, 7, 5), 340), ('Rim', (4, 5, -3), 500)]:
        light = bpy.data.lights.new(name, 'AREA')
        light.energy, light.size = energy, 4.0
        mount(light, pos)
    camera = bpy.data.cameras.new("Portrait")
    camera.type, camera.ortho_scale = 'ORTHO', 5.8
    scene.camera = mount(camera, (0, 2.1, 12))


def export_glb(dest):
    dest.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=str(dest.resolve()), export_format='GLB', export_yup=True,
        export_skins=True, export_animations=True, export_animation_mode='ACTIONS',
        export_vertex_color='ACTIVE', export_all_vertex_colors=False,
        export_optimize_animation_size=True, export_optimize_animation_keep_anim_armature=False,
        export_rest_position_armature=True, export_texcoords=False, export_image_format='NONE',
        export_morph=False, export_lights=False, export_cameras=False)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('--save', type=Path)
    parser.add_argument('--from-blend', type=Path)
    args = parser.parse_args()

    if args.from_blend:
        bpy.ops.wm.open_mainfile(filepath=str(args.from_blend.resolve()))
    else:
        bpy.ops.wm.read_factory_settings(use_empty=True)
        scene = bpy.context.scene
        scene.render.fps, scene.frame_start, scene.frame_end = 30, 0, 60

        trunk_pts = build_trunk_curve()
        pivots = canonical_pivots(trunk_pts)
        rig = build_armature(pivots, trunk_pts)

        head_m, head_c, head_s = build_head_unit(trunk_pts)
        body_m, body_c, body_s = build_fur_body(pivots)
        pf_m, pf_c, pf_s = build_paws_and_feet(pivots)
        hat_parts = build_headwear_slot()
        scarf_parts = build_neckwear_slot()

        parts = [
            (head_m, head_c, head_s, 'HeadUnit'),
            (body_m, body_c, body_s, 'FurBody'),
            (pf_m, pf_c, pf_s, 'PawsFeet'),
            *hat_parts,
            *scarf_parts,
        ]
        assemble_character(rig, parts, pivots, trunk_pts)
        build_clips(rig, pivots)
        setup_studio()

    if args.save:
        args.save.parent.mkdir(parents=True, exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=str(args.save.resolve()))

    export_glb(args.output)


if __name__ == '__main__':
    main()
