"""Bind Tuantuan, author animation clips, and export the H5 model with Blender 4.3.

Run with the bpy Python module. Coordinates in the rig and animation tables are
in character space (+Y up, +Z forward). Only the Blender boundary uses Z up.
"""
import argparse
import json
from math import degrees, radians
from pathlib import Path

import bpy
import bmesh
import numpy as np
from mathutils import Euler, Quaternion, Vector
from mathutils.bvhtree import BVHTree


def xyz(point):
    x, y, z = point
    return Vector((x, -z, y))


def armature(pivots, trunk):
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
    bone('Root', None, xyz((0, 0, 0)), xyz((0, .42, 0)))
    bone('Pelvis', 'Root', hip, hip + xyz((0, .25, 0)))
    bone('Chest', 'Pelvis', hip + xyz((0, .25, 0)), joints['Neck'])
    bone('Head', 'Chest', joints['Neck'], joints['Hair'])
    bone('Hair', 'Head', joints['Hair'], joints['Hair'] + xyz((0, .44, 0)))
    bone('Tail', 'Pelvis', joints['Tail'], xyz((-.29, .41, -1.03)))
    bone('Scarf', 'Chest', joints['Scarf'], joints['Ribbon'])
    bone('Ribbon', 'Scarf', joints['Ribbon'], xyz((-1.31, 1.69, .44)))
    for suffix, sign in (('.R', -1), ('.L', 1)):
        def p(name):
            return joints[name + suffix]

        def side(name, parent, start, end):
            bone(name + suffix, parent, start, end)

        ear_mid = p('Ear') + xyz((sign * .72, .06, .08))
        side('Ear', 'Head', p('Ear'), ear_mid)
        side('EarTip', 'Ear' + suffix, ear_mid, xyz((sign * 2.35, 2.42, .37)))
        side('Brow', 'Head', p('Brow'), p('Brow') + xyz((sign * .13, .017, 0)))
        side('Arm', 'Chest', p('Shoulder'), p('Elbow'))
        side('Forearm', 'Arm' + suffix, p('Elbow'), p('Hand'))
        side('Hand', 'Forearm' + suffix, p('Hand'), p('Hand') + xyz((0, 0, .24)))
        ankle = p('Foot') + xyz((0, .26, 0))
        side('Leg', 'Pelvis', p('Hip'), p('Knee'))
        side('Shin', 'Leg' + suffix, p('Knee'), ankle)
        side('Foot', 'Shin' + suffix, ankle, ankle + xyz((0, -.06, .39)))

    chain = [xyz(t) for t in trunk[::8]]
    if len(chain) != 7:
        raise ValueError("Expected six trunk sections")
    parent = 'Head'
    for i, (a, b) in enumerate(zip(chain, chain[1:]), 1):
        name = f'Trunk.{i:02d}'
        bone(name, parent, a, b)
        parent = name
    bone('Tip', parent, chain[-1], chain[-1] + (chain[-1] - chain[-2]) * .35)

    bpy.ops.object.mode_set(mode='OBJECT')
    data.display_type = 'STICK'
    rig.show_in_front = False
    for b in data.bones:
        b.color.palette = ('THEME04' if b.name.endswith('.R') else
                           'THEME03' if b.name.endswith('.L') else 'THEME09')
    return rig


def blend(a, b, x):
    t = min(1, max(0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def weights(part, pos, index):
    # Longitudinal edge loops allow a short limb to bend without splitting the
    # inside of the elbow or dragging toenails away from the foot.
    s = part[-2:]
    if part.startswith("Arm."):
        t = index // 32 / 24
        elbow, hand = blend(.03, .65, t), blend(.51, .99, t)
        return {'Arm' + s: 1 - elbow, 'Forearm' + s: elbow - hand, 'Hand' + s: hand}
    if part.startswith("Wrist."):
        w = (index // 32) / 14
        t = .74 + .21 * w
        elbow, hand = blend(.03, .65, t), blend(.51, .99, t)
        return {'Arm' + s: 1 - elbow, 'Forearm' + s: elbow - hand, 'Hand' + s: hand}
    if part.startswith("Leg."):
        k = index // 44
        shin, thigh = blend(10, 19, k), blend(16, 29, k)
        return {'Foot' + s: 1 - shin, 'Shin' + s: shin - thigh, 'Leg' + s: thigh}
    if part.startswith("Ankle."):
        k = 12.2 + 4.8 * ((index // 44) / 14)
        shin, thigh = blend(10, 19, k), blend(16, 29, k)
        return {'Foot' + s: 1 - shin, 'Shin' + s: shin - thigh, 'Leg' + s: thigh}
    if part.startswith("Ear."):
        amount = blend(1.18, 2.15, abs(pos[0]))
        return {part: 1 - amount, 'EarTip' + s: amount}
    if part in ('Body', 'Belt'):
        amount = blend(.89, 1.56, pos[1])
        return {'Pelvis': 1 - amount, 'Chest': amount}
    if part == 'Buckle':
        return {'Pelvis': 1.}
    if part == 'Clasp':
        return {'Scarf': 1.}
    if part == 'TailTuft':
        return {'Tail': 1.}
    if part == 'Trunk':
        t = index // 24 / 8
        section = min(5, int(t))
        t -= section
        after = f'Trunk.{section + 2:02d}' if section < 5 else 'Tip'
        return {f'Trunk.{section + 1:02d}': 1 - t, after: t}
    return {part: 1.}


MAT_ORDER = ('Skin', 'Face', 'Cloth', 'Hair', 'Gloss')
MAT_PROPS = {
    'Skin':  dict(roughness=0.62, metallic=0.0, coat=0.08),
    'Face':  dict(roughness=0.60, metallic=0.0, coat=0.08),
    'Cloth': dict(roughness=0.86, metallic=0.0, coat=0.0),
    'Hair':  dict(roughness=0.34, metallic=0.05, coat=0.45),
    'Gloss': dict(roughness=0.20, metallic=0.65, coat=0.85),
}


def paint(name):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    vertex = nt.nodes.new('ShaderNodeVertexColor')
    vertex.layer_name = "Pigment"
    vertex.location = (-520, 280)
    bsdf = nt.nodes.get('Principled BSDF')
    props = MAT_PROPS.get(name, MAT_PROPS['Skin'])
    bsdf.inputs['Roughness'].default_value = props['roughness']
    bsdf.inputs['Metallic'].default_value = props['metallic']
    if 'Coat Weight' in bsdf.inputs:
        bsdf.inputs['Coat Weight'].default_value = props['coat']
    nt.links.new(vertex.outputs['Color'], bsdf.inputs['Base Color'])
    return mat


def bake_vertex_ao(mesh_data, samples=64, max_dist=1.25, smooth_passes=2):
    """Bake real Blender 4.3 raytraced hemispherical Ambient Occlusion per vertex."""
    bm = bmesh.new()
    bm.from_mesh(mesh_data)
    bm.verts.ensure_lookup_table()
    bm.faces.ensure_lookup_table()
    bm.normal_update()
    bvh = BVHTree.FromBMesh(bm)

    # Deterministic cosine-weighted Fibonacci hemisphere directions
    golden = np.pi * (3.0 - np.sqrt(5.0))
    idx = np.arange(samples, dtype=np.float64) + 0.5
    r = np.sqrt(idx / samples)
    theta = golden * idx
    dirs_local = np.column_stack([r * np.cos(theta), r * np.sin(theta), np.sqrt(np.maximum(0.0, 1.0 - r * r))])

    n_verts = len(bm.verts)
    ao = np.ones(n_verts, dtype=np.float32)
    eps = 0.0045
    inv_n = 1.0 / samples
    ray_cast = bvh.ray_cast

    for vi, v in enumerate(bm.verts):
        n = v.normal
        if n.length_squared < 1e-10:
            continue
        nx, ny, nz = n.x, n.y, n.z
        # Orthonormal tangent frame around vertex normal
        if abs(nz) < 0.99:
            inv_l = 1.0 / np.hypot(nx, ny)
            tx, ty, tz = -ny * inv_l, nx * inv_l, 0.0
        else:
            tx, ty, tz = 1.0, 0.0, 0.0
        bx = ny * tz - nz * ty
        by = nz * tx - nx * tz
        bz = nx * ty - ny * tx

        ox = v.co.x + nx * eps
        oy = v.co.y + ny * eps
        oz = v.co.z + nz * eps
        origin = Vector((ox, oy, oz))

        occ = 0.0
        for lx, ly, lz in dirs_local:
            dx = tx * lx + bx * ly + nx * lz
            dy = ty * lx + by * ly + ny * lz
            dz = tz * lx + bz * ly + nz * lz
            _, _, _, dist = ray_cast(origin, Vector((dx, dy, dz)), max_dist)
            if dist is not None and dist > 0.002:
                w = 1.0 - dist / max_dist
                occ += w * w
        # Subtle floor contact occlusion near ground plane (z = 0 in Blender space)
        floor_occ = 0.35 * np.exp(-max(0.0, v.co.z) * 7.5)
        ao[vi] = max(0.24, min(1.0, 1.0 - min(0.76, occ * inv_n * 1.45 + floor_occ)))

    # Topological Laplacian smoothing within connected surfaces for silky-smooth AO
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


def skin(rig, meshes, source_pivots):
    coords, faces, colors, face_slots = [], [], [], []
    influences = {b.name: [] for b in rig.data.bones}
    mat_index_map = {name: i for i, name in enumerate(MAT_ORDER)}
    for section in meshes:
        offset = len(coords)
        points = np.reshape(section['positions'], (-1, 3))
        if section['part'].startswith('Arm.'):
            rings = points.reshape((-1, 32, 3))
            rings[:] += (rings - rings.mean(axis=1, keepdims=True)) * .198
        if section['part'].startswith('Hand.'):
            points += (points - np.array(source_pivots[section['part']])) * .165
        for i, pt in enumerate(points):
            coords.append(xyz(pt))
            for name, weight in weights(section['part'], pt, i).items():
                if weight > 0:
                    influences[name].append((offset + i, weight))
        triangles = np.reshape(section['indices'], (-1, 3)) + offset
        faces.extend(triangles.tolist())
        colors.extend(section['colors'])
        mat_name = section['material']
        if mat_name == 'Paint':
            mat_name = 'Skin'
        slot = mat_index_map.get(mat_name, 0)
        face_slots.extend([slot] * len(triangles))

    data = bpy.data.meshes.new("TuantuanSkin")
    data.from_pydata(coords, [], faces)
    for name in MAT_ORDER:
        data.materials.append(paint(name))
    data.polygons.foreach_set("material_index", face_slots)
    data.polygons.foreach_set("use_smooth", [True] * len(faces))
    data.update()

    # Bake real Blender 4.3 raytraced Ambient Occlusion into Pigment alpha (COLOR_0.a)
    ao = bake_vertex_ao(data, samples=64, max_dist=1.25, smooth_passes=2)
    pigment = data.color_attributes.new("Pigment", 'BYTE_COLOR', 'POINT')
    rgb = np.reshape(colors, (-1, 3))
    rgba = np.column_stack([rgb, ao]).astype(np.float32)
    pigment.data.foreach_set('color_srgb', rgba.ravel())
    data.update()

    model = bpy.data.objects.new(data.name, data)
    bpy.context.collection.objects.link(model)
    model.parent = rig
    for name, group_weights in influences.items():
        group = model.vertex_groups.new(name=name)
        rigid = [i for i, w in group_weights if w == 1]
        if rigid:
            group.add(rigid, 1., 'REPLACE')
        for idx, w in group_weights:
            if w != 1:
                group.add([idx], w, 'REPLACE')
    model.modifiers.new('Tuantuan rig', 'ARMATURE').object = rig
    return model


def move(x=0., y=0., z=0.):
    return (0, 0, 0, x, y, z)


def animate(rig, name, frames):
    # All rotations are degrees in character space, relative to the parent.
    # Key the two boundaries even on unaffected controls. Switching from a held
    # KO in Blender must never leave the next action lying on the ground.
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
    """Weight shift. Counter-translate lower legs so both soles stay grounded."""
    pose = {'Pelvis': move(x, y, z)}
    for side in ('.L', '.R'):
        pose['Shin' + side] = move(-x * .46, -y * .48, -.42 * z - .68 * y)
        pose['Foot' + side] = move(-x * .54, -y * .52, -.58 * z + .68 * y)
    return pose


def reach(pivots, elbow, hand, side='.R'):
    """Bake a two-segment arm pose in chest space.

    Orient the cross-sections along the bent arm before adding foreshortening
    and extension. A translation-only punch exposes the thin edge of each ring.
    """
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
    """Aim the trunk's six sections in head space without stretching the skin."""
    pose = {}
    parent = Quaternion()
    for i, pitch in enumerate(pitches, 1):
        name = f'Trunk.{i:02d}'
        bone = rig.data.bones[name]
        x, z, y = bone.tail_local - bone.head_local
        target = Euler((-radians(pitch), radians(yaw), 0.)).to_quaternion() @ Vector((0., 0., 1.))
        rotation = Vector((x, y, -z)).rotation_difference(target)
        pose[name] = tuple(map(degrees, (parent.inverted() @ rotation).to_euler()))
        parent = rotation
    return pose


def prop_clips(rig, pivots):
    # Contact / release is exactly halfway through each action. Attachments
    # follow Tip or Hand.R/L, including during the overshoot after contact.
    gather = {**planted(-.04, -.13, -.06), 'Chest': (8, -14, 3), 'Head': (-6, 14, 0),
              'Arm.R': (-24, 0, 1), 'Arm.L': (-20, 0, 8), 'Ear.R': (0, 3, -6),
              'Ear.L': (0, -3, 6), **curl(rig, 40, [-44, -48, -32, 15, 60, 88])}
    loft = {**planted(-.09, .01, -.1), 'Chest': (-8, -22, 7), 'Head': (-6, 22, -2),
            'Arm.R': (8, 3, -20), 'Arm.L': (13, 0, 23), 'Ear.R': (0, -11, 12),
            'Ear.L': (0, 11, -12), 'Tail': (20, 14, 0),
            **curl(rig, 47, [-22, -19, 7, 30, 60, 88])}
    whip = {**planted(.09, -.05, .16), 'Chest': (13, 10, -5), 'Head': (-10, -2, 3),
            'Arm.R': (45, 0, -10), 'Arm.L': (28, 0, 16), 'Ear.R': (0, -25, -15),
            'Ear.L': (0, 25, 15), 'Ribbon': (0, -16, 16),
            **curl(rig, 30, [-5, -16, -22, -8, 9, 38])}
    drift = {**whip, 'Head': (-3, -6, 0), 'Ear.R': (0, -11, 3), 'Ear.L': (0, 11, -3),
             **curl(rig, 23, [-33, -32, -17, 14, 36, 57])}
    animate(rig, 'Nose', {0: {}, 4: gather, 9: loft, 13: whip, 16: drift, 26: {}})

    # Inhale, lift the tip, blow, and recoil. The ears and front tuft trail
    # the change in direction to make the moment of release readable.
    inhale = {**planted(-.055, -.16, -.06), 'Chest': (4, 1, 4), 'Head': (-8, 6, -4),
              'Arm.R': (-32, 0, -13), 'Arm.L': (-32, 0, 14),
              'Ear.R': (0, 12, -11), 'Ear.L': (0, -12, 11), 'Hair': (-6, 0, 0),
              **curl(rig, 29, [-45, -48, -21, 10, 43, 77])}
    blow = {**planted(.07, .05, .1), 'Chest': (6, 14, -5), 'Head': (-12, -4, 4),
            'Arm.R': (24, 0, -31), 'Arm.L': (33, 0, 39),
            'Ear.R': (0, -21, 8), 'Ear.L': (0, 21, -8), 'Hair': (-13, 0, 2),
            **curl(rig, 27, [-19, -23, -9, 8, 30, 53])}
    recoil = {**planted(-.09, -.04, -.1), 'Chest': (-11, 2, 5), 'Head': (-5, 7, -6),
              'Arm.R': (-34, 0, -30), 'Arm.L': (-34, 0, 30),
              'Ear.R': (0, 19, -12), 'Ear.L': (0, -19, 12), 'Hair': (15, 0, -7),
              **curl(rig, 23, [-23, -15, 8, 45, 77, 97])}
    animate(rig, 'Puff', {0: {}, 7: inhale, 12: blow, 15: recoil, 20: gather, 24: {}})

    # The two hands trace crossing arcs, then sweep apart.
    spread = {**planted(-.05, .028, -.08), 'Chest': (-6, -33, 4), 'Head': (-3, 26, 6),
              **reach(pivots, (-1.21, 1.31, .21), (-1.81, 1.65, .47)),
              **reach(pivots, (1.03, 1.17, .47), (1.52, 1.49, .78), '.L'),
              'Ear.R': (0, -15, -14), 'Ear.L': (0, 15, 14), 'Tail': (0, -18, 0)}
    sweep = {**planted(.14, -.12, .17), 'Chest': (4, 52, -4, .07, 0, .08),
             'Head': (-8, -48, 7), 'Trunk.01': (-26, 2, -2),
             **reach(pivots, (-.96, 1.56, .84), (-.835, 1.93, 1.81)),
             **reach(pivots, (1.01, 1.04, -.31), (1.5, 1.19, -.79), '.L'),
             'Ear.R': (0, 11, 5), 'Ear.L': (0, -11, -5)}
    dip = {**planted(.05, -.08, .05), 'Chest': (6, 28, -7), 'Head': (2, -24, 5),
           **reach(pivots, (-.86, 1.11, .59), (-.78, 1.07, 1.36)),
           **reach(pivots, (1.09, 1.27, .03), (1.6, 1.48, .01), '.L'),
           'Ear.R': (0, 17, 10), 'Ear.L': (0, -17, -5)}
    animate(rig, 'Fans', {0: {}, 7: spread, 12: sweep, 16: dip, 24: {}})

    # Sink under the load and slowly lift it clear of the ear, then drop
    # the shoulder into the swing. The free arm counterbalances the weight.
    squat = {**planted(-.08, -.205, -.016), 'Chest': (12, -23, -8), 'Head': (-6, 18, 5),
             **reach(pivots, (-1.06, 1.15, .11), (-1.24, .95, .41)),
             'Arm.L': (-20, 0, 25), 'Ear.R': (0, 2, 6), 'Ear.L': (0, -5, -4)}
    raise_box = {**planted(-.12, .03, -.12), 'Chest': (-11, -26, -3), 'Head': (-2, 21, 11),
                 **reach(pivots, (-1.28, 1.64, .53), (-1.85, 2.34, .75)),
                 **reach(pivots, (.96, 1.19, .4), (1.34, 1.5, .86), '.L'),
                 'Ear.R': (0, -48, 22), 'Ear.L': (0, 17, -8), 'Tail': (19, 20, 0)}
    pivot = {**planted(-.025, -.02, .04), 'Chest': (1, 2, 0), 'Head': (-10, -5, 9),
             'Ear.R': (0, -30, 14), 'Ear.L': (0, 13, -6), 'Arm.L': (14, 0, 22),
             **reach(pivots, (-1.22, 1.37, .58), (-1.58, 1.94, 1.09))}
    drop = {**planted(.145, -.185, .21), 'Chest': (15, 46, -5, .09, 0, .11),
            'Head': (-19, -42, 4), 'Trunk.01': (-34, 1, 0),
            **reach(pivots, (-.83, 1.78, .86), (-.91, 2.37, 1.74)),
            'Arm.L': (54, 0, 32), 'Ear.R': (0, -7, -15), 'Ear.L': (0, 7, 15)}
    bounce = {**drop, 'Chest': (18, 42, -5, .08, 0, .07), 'Head': (-14, -36, 6),
              **reach(pivots, (-.86, 1.44, .68), (-.89, 1.77, 1.46)),
              'Ear.R': (0, 12, 4), 'Ear.L': (0, -12, -4), 'Hair': (18, 0, 0)}
    animate(rig, 'Heave', {0: {}, 5: squat, 11: raise_box, 13: pivot, 16: drop, 19: bounce, 32: {}})


def clips(rig, pivots):
    idle = animate(rig, 'Idle', {
        0: {}, 15: {'Chest': (-2, 3, -1, 0, .037, 0), 'Head': (1, -1, 3),
                    'Forearm.R': (-6, 0, 0), 'Forearm.L': (4, 0, 0), 'Tail': (0, 22, 0)},
        30: {}, 45: {'Chest': (2, -3, 1, 0, -.032, 0), 'Head': (-1, 1, -3),
                     'Forearm.L': (-6, 0, 0), 'Forearm.R': (4, 0, 0), 'Tail': (0, -15, 0)},
        60: {},
    })

    # Horizontal travel and ballistic hop height belong to the battle stage.
    compress = {**planted(0, -.106, 0), 'Chest': (6, 0, 0), 'Head': (-1, 0, 0),
                'Forearm.R': (-18, 0, 0), 'Ear.R': (0, 3, -6), 'Ear.L': (0, -3, 6)}
    stride = {'Leg.L': (-46, 0, 0), 'Shin.L': (15, 0, 0), 'Foot.L': (-7, 0, 0),
              'Leg.R': (30, 0, 0), 'Shin.R': (16, 0, 0), 'Foot.R': (-34, 0, 0),
              'Chest': (10, 14, -3),
              'Head': (-9, -11, 4), 'Arm.R': (-31, 0, 4), 'Forearm.R': (-16, 0, 0),
              'Arm.L': (40, 0, 4), 'Ear.R': (0, -17, 7), 'Ear.L': (0, 17, -7),
              'Tail': (-17, 0, 0), 'Trunk.01': (-12, 0, 0)}
    animate(rig, 'Hop', {0: {}, 2: compress, 6: stride, 10: compress, 12: {}})

    # The contact marker is at the middle of each strike. Key the after-pose
    # just beyond contact to avoid a single, mechanically symmetrical tween.
    windup = {**planted(-.07, -.09, -.08), 'Chest': (-6, -36, 6),
              'Head': (-3, 19, 5), 'Hand.R': move(-.11, .27, -.08),
              'Hand.L': move(-.13, .41, .18), 'Ear.R': (0, 5, 9)}
    contact = {**planted(.14, -.039, .17), 'Chest': (8, 49, -5, .12, 0, .12),
               'Head': (-12, -48, 4), **reach(pivots, (-.786, 1.54, .84), (-.915, 2.068, 1.754)),
               'Arm.L': (18, 0, -9), 'Trunk.01': (-31, 3, -1), 'Ear.R': (0, 8, 0)}
    release = {**planted(.07, -.065, .092), 'Chest': (5, 32, -4), 'Head': (-2, -26, 6),
               'Arm.R': (-15, 0, 1), 'Hand.R': move(.18, .26, .37), 'Ear.L': (0, 14, -8)}
    animate(rig, 'Punch', {0: {}, 6: windup, 10: contact, 11: contact, 15: release, 20: {}})
    animate(rig, 'Jab', {0: {}, 2: release, 5: contact, 7: release, 10: {}})

    reel = {**planted(-.11, -.052, -.115), 'Chest': (-18, -14, 11), 'Head': (-16, 6, 7),
            'Arm.R': (-52, -16, -21), 'Arm.L': (-42, 13, 22), 'Trunk.01': (21, 0, 0),
            'Ear.R': (0, 26, -12), 'Ear.L': (0, -26, 14), 'Tail': (22, -9, 0)}
    animate(rig, 'Hit', {0: {}, 3: reel, 5: {**reel, 'Head': (-21, 15, -6)},
                         10: compress, 15: {}})
    dodge = {**planted(-.11, -.11, -.144), 'Chest': (-25, -29, 19), 'Head': (12, 13, 2),
             'Arm.R': (-49, 0, -15), 'Arm.L': (-64, 0, 13), 'Ear.R': (0, 18, -12),
             'Ear.L': (0, -21, 17), 'Trunk.01': (-15, -22, 0)}
    animate(rig, 'Dodge', {0: {}, 4: dodge, 9: dodge, 13: compress, 16: {}})

    raised = {**planted(-.055, -.042, -.065), 'Chest': (-8, -13, 3), 'Head': (-9, 13, 6),
              **reach(pivots, (-1.185, 1.169, .662), (-1.64, 1.904, .864)),
              'Arm.L': (-8, 0, 11), 'Forearm.L': move(.255, .188, .127),
              'Hand.L': move(.238, .45, .078),
              'Trunk.01': (-18, 0, 0), 'Ear.R': (0, -8, -10), 'Ear.L': (0, 8, 11)}
    jump = {**raised, 'Root': move(0, .40, 0), 'Leg.L': (-33, 0, 15), 'Leg.R': (24, 0, -9),
            'Shin.R': (27, 0, 0), 'Arm.L': (-19, 5, 21),
            'Ear.R': (0, 0, 21), 'Ear.L': (0, 0, -19)}
    animate(rig, 'Victory', {0: {}, 4: compress, 10: jump, 16: compress, 21: raised,
                              26: {**raised, 'Head': (-7, 6, -7)}})
    tucked = {'Chest': (8, 0, -5), 'Head': (-4, -9, 4), 'Leg.R': (-63, 0, -18),
              'Leg.L': (-68, 0, 12), 'Shin.R': (27, 0, 0), 'Shin.L': (27, 0, 0),
              'Arm.R': (-58, -27, -21), 'Arm.L': (-63, 27, 22), 'Ear.R': (0, 0, 22),
              'Ear.L': (0, 0, -22), 'Trunk.01': (-11, 0, 0)}
    landing = {**planted(0, -.22, .04), 'Chest': (7, 0, -3, 0, -.04, 0),
               'Head': (5, 0, -1), 'Arm.R': (14, 0, -38), 'Arm.L': (14, 0, 38),
               'Ear.R': (0, 0, -13), 'Ear.L': (0, 0, 14)}
    animate(rig, 'Slam', {0: {}, 4: compress, 10: tucked, 14: tucked,
                           18: landing, 21: raised, 25: {}})

    swing = {**windup, 'Ear.R': (0, -45, 3), 'Chest': (-8, -28, 10),
             **reach(pivots, (-1.134, 1.198, .681), (-1.49, 1.944, .99))}
    sweep = {**contact, **reach(pivots, (-.805, 1.57, .742), (-.944, 1.91, 1.58))}
    follow = {**release, 'Arm.R': (6, 0, 10), 'Hand.R': move(.30, .03, .325)}
    animate(rig, 'Swing', {0: {}, 7: swing, 12: sweep, 15: follow, 24: {}})
    rear = {**windup, 'Ear.R': (0, -49, 2), 'Chest': (-8, -41, 9), 'Head': (-7, 28, 4),
            **reach(pivots, (-1.21, 1.22, .74), (-1.51, 2.08, 1.147))}
    toss = {**contact, **reach(pivots, (-.855, 1.723, .782), (-.881, 2.31, 1.616))}
    animate(rig, 'Throw', {0: {}, 7: rear, 12: toss, 15: follow, 24: {}})
    prop_clips(rig, pivots)

    # Roll around camera-forward at the 45-degree three-quarter battle angle.
    def fall(angle, distance, height):
        roll = Quaternion(Vector((-.7071, 0, .7071)), radians(angle))
        return (*map(degrees, roll.to_euler()),
                distance * .7071, height, distance * .7071)

    down = {'Leg.L': (-24, 0, 16), 'Leg.R': (19, 0, -22), 'Head': (9, -7, 7),
            'Arm.R': (-38, 0, -26), 'Arm.L': (-26, 0, 43), 'Ear.R': (0, 20, 14),
            'Ear.L': (0, 2, 12), 'Trunk.01': (-16, 0, 0)}
    animate(rig, 'KO', {0: {}, 3: reel, 9: {**down, 'Root': fall(56, .96, .82)},
                        13: {**down, 'Root': fall(82, 1.45, 1.063)},
                        16: {**down, 'Root': fall(77, 1.43, 1.16)},
                        20: {**down, 'Root': fall(84, 1.50, 1.08)}})
    rig.animation_data.action = idle
    bpy.context.scene.frame_set(0)


def face_texture(model):
    """Paint a matching neutral expression for the Blender material preview.

    The client draws moving eyes and mouth from the rest-position coordinates.
    This packed texture never enters the game asset.
    """
    mesh = model.data
    uv = mesh.uv_layers.new(name='Expression')
    # Limit the planar projection to the front of the head.
    for polygon in mesh.polygons:
        if polygon.material_index == 1:
            for loop in polygon.loop_indices:
                x, z, y = mesh.vertices[mesh.loops[loop].vertex_index].co
                if z < -.07:
                    uv.data[loop].uv = (.5 + x / (2.18 * 1.082), .5 + (y - 2.725) / (2 * 1.07))

    size = 768
    y, x = np.mgrid[0:size, 0:size] / size - .5
    x, y = abs(x * 2.18), y * 2
    rgb = np.full((*x.shape, 3), [179, 186, 220], dtype=np.float32)
    blush = np.clip((.21 - np.hypot((x - .704) * .83, y + .386)) / .135, 0, 1) * .82
    rgb += ([252, 150, 124] - rgb) * blush[:, :, None]

    def ellipse(dx, dy, w, h, color):
        rgb[((dx / w)**2 + (dy / h)**2) <= 1] = color

    ink = [52, 29, 31]
    dx, dy = x - .509 + .088 * (y + .081), y + .081
    ellipse(dx, dy + .002, .224, .269, ink)
    ellipse(dx, dy, .211, .254, [255, 245, 216])
    ellipse(dx + .042, dy - .012, .154, .214, ink)
    ellipse(dx + .042, dy - .01, .146, .202, [148, 72, 33])
    ellipse(dx + .042, dy - .052, .118, .16, ink)
    ellipse(dx - .022, dy - .113, .038, .038, [255, 250, 231])
    ellipse(dx + .096, dy + .095, .019, .019, [255, 244, 221])
    d = (x / .32)**2
    smile = -.551 + .093 * d
    rgb[(x < .32) & (abs(y - smile) < .013 + .039 * (1 - d))] = ink
    ellipse(x - .04, y + .574, .088, .021, [254, 121, 104])

    atlas = bpy.data.images.new("Tuantuan expression", size, size, alpha=False)
    rgba = np.dstack([rgb / 255, np.ones_like(x)]).astype(np.float32)
    atlas.pixels.foreach_set(rgba.ravel())
    atlas.pack()
    tree = mesh.materials[1].node_tree
    image = tree.nodes.new('ShaderNodeTexImage')
    image.image = atlas
    image.location = (-535, 115)
    tree.links.new(image.outputs['Color'], tree.nodes['Principled BSDF'].inputs['Base Color'])


def studio():
    scene = bpy.context.scene
    scene.view_settings.view_transform = 'Standard'
    scene.render.engine = 'CYCLES'
    scene.render.resolution_x, scene.render.resolution_y = 960, 864
    scene.cycles.samples = 16
    scene.world = bpy.data.worlds.new("Studio")
    scene.world.color = (.86, .878, .977)
    center = xyz((0, 2.1, 0))

    def mount(data, position):
        obj = bpy.data.objects.new(data.name, data)
        scene.collection.objects.link(obj)
        obj.location = xyz(position)
        obj.rotation_euler = (center - obj.location).to_track_quat('-Z', 'Y').to_euler()
        obj.hide_set(True)
        return obj

    for name, pos, energy in [('Window', (-4, 7, 5), 345), ('Rim', (4, 5, -3), 550)]:
        light = bpy.data.lights.new(name, 'AREA')
        light.energy, light.size = energy, 4.
        mount(light, pos)
    camera = bpy.data.cameras.new("Portrait")
    camera.type, camera.ortho_scale = 'ORTHO', 6.22
    scene.camera = mount(camera, (-5, 3, 11))

    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type == 'VIEW_3D':
                space = area.spaces.active
                space.region_3d.view_location = center
                space.region_3d.view_distance = 6.9
                space.region_3d.view_rotation = scene.camera.rotation_euler.to_quaternion()
                space.region_3d.view_perspective = 'ORTHO'
                space.shading.type = 'MATERIAL'
                space.overlay.show_floor = False
                space.overlay.show_cursor = False
                space.overlay.show_extras = False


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
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--save', type=Path)
    args = parser.parse_args()
    if args.source.suffix == '.blend':
        bpy.ops.wm.open_mainfile(filepath=str(args.source.resolve()))
    else:
        raw = json.loads(args.source.read_text(encoding='utf-8'))
        bpy.ops.wm.read_factory_settings(use_empty=True)
        scene = bpy.context.scene
        scene.render.fps, scene.frame_start, scene.frame_end = 30, 0, 60
        rig = armature(raw['pivots'], raw['trunk'])
        model = skin(rig, raw['meshes'], raw['pivots'])
        clips(rig, raw['pivots'])
        face_texture(model)
        studio()
    if args.save:
        args.save.parent.mkdir(parents=True, exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=str(args.save.resolve()))
    # Keep the editable material in the saved scene. H5 supplies the live
    # shader and uses both materials' shared vertex colors.
    face = bpy.data.materials['Face'].node_tree
    face.links.new(next(n for n in face.nodes if n.type == 'VERTEX_COLOR').outputs['Color'],
                   face.nodes['Principled BSDF'].inputs['Base Color'])
    export_glb(args.output)


if __name__ == '__main__':
    main()
