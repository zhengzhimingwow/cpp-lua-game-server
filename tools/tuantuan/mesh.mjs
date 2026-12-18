// Generate Tuantuan's bind pose (+Y up, +Z forward) for rig.py.
// node tools/tuantuan/mesh.mjs path/to/mesh.json
import { writeFileSync } from 'node:fs';
import * as T from 'three';

const output = process.argv[2];
if (!output) throw new Error('Usage: node tools/tuantuan/mesh.mjs <output.json>');

const { PI, abs, cos, exp, fround, max, min, sin, sqrt } = Math;
const vector = (x, y, z) => new T.Vector3(x, y, z);
const rounded = v => v.toArray().map(n => +n.toFixed(5));
const unit = n => min(1, max(0, n));
const signedPow = (x, p) => Math.sign(x) * abs(x) ** p;
function smooth(a, b, x) {
  const t = unit((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

const skin = 0xb3badc, blue = 0x545587, deep = 0x404066, peach = 0xffaea1;
const gold = 0xffbf38, milk = 0xffe7cd;
const sphere = new T.SphereGeometry(1, 20, 14);
const trunkSegments = 48, trunkSides = 24;
const sides = [-1, 1];

function group(parent, x = 0, y = 0, z = 0) {
  const node = new T.Group();
  node.position.set(x, y, z);
  parent.add(node);
  return node;
}

function shape(parent, geometry, color) {
  const node = group(parent);
  node.geometry = geometry;
  node.base = vector(...new T.Color(color).convertLinearToSRGB().toArray());
  return node;
}

function ball(parent, color, x, y, z, width, height, depth) {
  const node = shape(parent, sphere, color);
  node.position.set(x, y, z);
  node.scale.set(width, height, depth);
  return node;
}

// The order of the rings and their vertices is part of the skinning contract
// with rig.py. Each sample returns XYZ and optional pigment multipliers.
function shell(parent, color, count, segments, sample, reverse = false) {
  const geometry = new T.BufferGeometry();
  const position = new T.BufferAttribute(new Float32Array(count * (segments + 1) * 3), 3);
  const pigment = new T.BufferAttribute(new Float32Array(position.array.length), 3);
  const indices = [];
  for (let j = 0; j <= segments; j++) {
    for (let i = 0; i < count; i++) {
      const [x, y, z, r = 1, g = r, b = r] = sample(2 * PI * i / count, j / segments, j);
      const a = j * count + i;
      position.setXYZ(a, x, y, z);
      pigment.setXYZ(a, r, g, b);
      if (j === segments) continue;
      const next = j * count + (i + 1) % count;
      if (reverse) indices.push(a, a + count, next, next, a + count, next + count);
      else indices.push(a, next, a + count, next, next + count, a + count);
    }
  }
  geometry.setAttribute('position', position);
  geometry.setAttribute('pigment', pigment);
  geometry.setIndex(indices);
  return shape(parent, geometry, color);
}

function egg(parent, color, center, radii, a, b, flare = 0, count = 32, segments = 22) {
  const node = shell(parent, color, count, segments, (u, v) => {
    const phi = (v - .5) * PI;
    const t = signedPow(sin(phi), a);
    const r = max(0, cos(phi)) ** a * (1 - t * flare);
    return [r * signedPow(sin(u), b) * radii[0], t * radii[1], r * signedPow(cos(u), b) * radii[2]];
  });
  node.position.set(...center);
  return node;
}

// Transport the cross-section axes along the curve to avoid twisting the tube.
function tube(parent, color, count, segments, center, radius, axis, tint) {
  const points = Array.from({ length: segments + 1 }, (_, i) => center(i / segments, i));
  let right = vector(...axis);
  const rings = points.map((point, i) => {
    const tangent = points[min(i + 1, segments)].clone().sub(points[max(i - 1, 0)]).normalize();
    const across = right.clone().cross(tangent).normalize();
    right = tangent.clone().cross(across).normalize();
    return { point, right, across, r: radius(i / segments) };
  });
  return shell(parent, color, count, segments, (u, v, i) => {
    const ring = rings[i];
    const p = ring.point.clone().addScaledVector(ring.right, ring.r * sin(u))
      .addScaledVector(ring.across, ring.r * cos(u));
    return [p.x, p.y, p.z, tint?.(v)];
  });
}

function curve(parent, color, coords, radius, axis = [1, 0, 0], segments = 22) {
  const path = new T.CatmullRomCurve3(coords.map(xyz => vector(...xyz)));
  return tube(parent, color, 20, segments, v => path.getPoint(v), radius, axis);
}

function ear(head, s) {
  // The two ears have slightly different rest angles and droop.
  const phase = -s * .035;
  const tilt = .062 * sin((phase - .082) * 1.6 * PI);
  const angle = sin(phase * PI * 1.6);
  const pivot = group(head, s * .76, .034, -.055);
  pivot.rotation.set(-.065, -s * (.178 + .065 * angle), s * (-.065 + .047 * angle * .73));
  const pinna = group(pivot, .631 * s, -.066, 0);

  function surface(u, radius, depth) {
    const x = sin(u) * radius, y = cos(u) * radius;
    const out = max(0, x) ** 1.48;
    const lobe = 1 - .2 * exp(-(((y + .512) / .173) ** 2)) * out;
    const arch = .15 * out + .188 * smooth(.41, .96, y) + .145 * smooth(.4, .95, -y) * out
      - .074 * y + .059 * cos(4 * x + 3 * y);
    // Preserve the single-precision sculpt before applying the rest bend.
    const px = fround(s * (.918 * x * lobe * (1 + .116 * y) + .079 * y));
    const py = fround(1.098 * y - .135 * x - .252 * out + .089 * sin(PI * (y + .3)) * out);
    const pz = fround(arch + depth);
    const f = unit((px * s + .423) / 1.334), lift = 1.05 * f * f;
    return [px - s * lift * .087 * abs(tilt), py + lift * tilt, pz + lift * (.134 * tilt + .066)];
  }

  // Mirroring the pinna also reverses its winding, but not the star's.
  shell(pinna, skin, 54, 32, (u, v) => {
    const front = cos(PI * v);
    return surface(u, sin(PI * v), .234 * front - (front > 0 ? .243 * front ** 2.36 : 0));
  }, s < 0);
  shell(pinna, peach, 54, 18, (u, v) => {
    const r = .875 * v, f = sqrt(1 - r * r);
    const pos = surface(u, r, .234 * f - .243 * f ** 2.36 + .006);
    return [...pos, 1 - .106 * v ** 6, 1 - .238 * v ** 7, 1 - .221 * v ** 6];
  }, s < 0);

  if (s < 0) {
    const star = shell(pinna, gold, 40, 16, (u, v) => {
      const f = cos(5 * u), wave = .815 + .203 * f + .018 * cos(10 * u);
      const q = sin(PI * v), w = .293 * q * (.9 + (wave - .9) * q * q);
      return [sin(u) * w, cos(u) * w, .293 * .35 * cos(PI * v) * (1 + .12 * f * q)];
    });
    star.position.set(.356, .621, .266);
    star.rotation.set(-.055, -.42, -.28);
  }
  return pivot;
}

const faceRadii = [1.047, .948, .905];
function brow(head, s) {
  // Sample the head surface at the brow pivot.
  const x = .563, y = .286, h = y / faceRadii[1];
  const r = max(0, 1 - abs(h) ** (2 / .901)) ** (.901 / 2) * (1 - h * .09);
  const z = faceRadii[2] * r * max(0, 1 - abs(x / faceRadii[0] / r) ** (2 / .94)) ** (.94 / 2);
  const node = group(head, s * x, y, z + .002);
  node.rotation.set(-.252, .54 * s, -.32 * s);
  curve(node, deep, [[-.134, -.017, -.012], [-.035, .037, 0], [.074, .014, 0], [.13, -.029, -.013]],
    v => .023 * sin(PI * v) ** .67, [0, 0, 1]);
  return node;
}

function hair(head) {
  const crest = group(head, 0, .863, .22);
  crest.scale.set(1.07, 1.52, 1.15);
  for (const [radius, points] of [
    [.128, [[-.34, -.05, .024], [-.24, .105, .036], [-.025, .229, -.011], [.181, .269, -.013], [.31, .24, .012]]],
    [.123, [[-.235, -.014, .05], [.026, .10, .093], [.255, .11, .088], [.452, .052, .129], [.573, -.049, .17]]],
    [.126, [[-.32, -.039, .027], [-.095, .063, .17], [.114, .035, .261], [.241, -.059, .367], [.314, -.215, .416]]],
  ]) {
    curve(crest, blue, points, t => radius * (.006 + sin(PI * t ** .65) ** .79), [0, 0, 1], 32);
  }
  return crest;
}

function nose(head) {
  const points = [vector(0, -.26, .765)];
  let direction;
  for (let i = 1; i <= trunkSegments; i++) {
    const v = i / trunkSegments;
    const pitch = -.336 - .361 * sin(PI * min(1, v * 1.69))
      + 2.595 * smooth(.336, 1.128, v) + .04 * smooth(0, .64, v);
    const yaw = .37 + .24 * sin(PI * v) + 1.78 * smooth(.695, 1, v);
    direction = vector(sin(yaw) * cos(pitch), sin(pitch), cos(yaw) * cos(pitch));
    points.push(points[i - 1].clone().addScaledVector(direction, 1.893 * .966 / trunkSegments));
  }
  function radius(v) {
    let r = .124 + .135 * (1 - v) ** 1.58 + .012 * smooth(.905, 1, v);
    for (const fold of [.195, .28, .353, .425, .49]) {
      r -= .007 * exp(-(((v - fold) / .013) ** 2));
    }
    return r;
  }
  const trunk = tube(head, skin, trunkSides, trunkSegments, (_, i) => points[i], radius,
    [1, 0, 0], v => 1 - .26 * smooth(.97, 1, v));
  const tip = group(head);
  tip.position.copy(points[trunkSegments]);
  tip.quaternion.setFromUnitVectors(vector(0, 0, 1), direction);
  shape(tip, new T.TorusGeometry(.102, .037, 10, 28), skin);
  ball(tip, deep, 0, 0, -.021, .09, .09, .026);
  return { trunk, tip };
}

function kerchief(chest) {
  const scarf = group(chest, 0, .765, 0);
  const yellow = 0xffdb16; // Y05
  // Keep the cream stripe independent of the fabric's base color.
  const fabric = new T.Color(yellow).convertLinearToSRGB().toArray();
  const cream = new T.Color(0xfdf9bb).convertLinearToSRGB().toArray();
  shell(scarf, 0xffffff, 64, 40, (u, v) => {
    const h = max(0, cos(u)) ** 3 * (1 - abs(sin(u)) * .84);
    const y = .061 - .24 * v - .568 * v * h;
    const wrinkle = .024 * sin(3.2 * PI * v + .6 * h) * sin(PI * v) + .011 * sin(u * 16) * h;
    const r = .713 + .135 * sin(PI * (v * .74 + .15)) + .134 * v * h + wrinkle;
    const tint = v > .631 && v < .814 ? cream : fabric;
    return [r * sin(u), y, (r - .043 + .052 * h) * cos(u), ...tint];
  }, true);
  egg(scarf, yellow, [0, -.063, 0], [.796, .167, .749], .85, .94);
  const knot = group(scarf, -.672, -.117, .52);
  for (const dx of [-.041, .046]) ball(knot, yellow, dx, 0, 0, .102, .147, .133).rotation.z = -.21;
  const ribbon = group(knot);
  for (const [y, z] of [[-.24, -.066], [-.03, .573]]) {
    const tie = group(ribbon);
    tie.rotation.set(0, y, z);
    const leaf = curve(tie, yellow, [[0, 0, 0], [-.227, .042, .005], [-.45, .064, .043], [-.706, -.012, .051]],
      t => .167 * (.038 + sin(PI * t ** .82) ** .86), [0, 1, 0]);
    leaf.scale.z = .52;
  }
  return { scarf, ribbon };
}

function armAndHand(chest, s) {
  const shoulder = vector(s * .586, .279, .046);
  const elbow = vector(s * .933, -.121, .123);
  const fist = vector(s * .875, -.072, .441);
  const path = new T.QuadraticBezierCurve3(shoulder, elbow, fist);
  const arm = tube(chest, skin, 32, 24, v => path.getPoint(v),
    v => (.211 + .022 * v) * (.34 + .66 * smooth(0, .207, v)), [0, 0, 1]);
  const hand = group(chest);
  hand.position.copy(fist);
  hand.rotation.set(.29, -s * .39, s * .16, 'YXZ');
  egg(hand, skin, [0, 0, 0], [.268, .297, .257], .91, .91);
  for (let i = -1; i <= 1; i++) {
    ball(hand, skin, -.053 * s, i * .146, .119 - abs(i) * .018, .184, .135, .139);
  }
  ball(hand, skin, -s * .195, .056, .036, .117, .164, .148).rotation.z = s * .26;
  return { arm, hand };
}

function legAndFoot(world, s) {
  const foot = group(world, s * .484, 0, .048);
  foot.rotation.y = s * .099;
  for (let i = -1; i <= 1; i++) {
    const toe = group(foot, i * .217, .136, .437 - .066 * abs(i));
    toe.rotation.y = i * .538;
    egg(toe, milk, [0, 0, 0], [.126 - abs(i) * .01, .132, .068], .81, .91, .11, 24, 18);
  }
  const ankle = vector(0, .259, .058).applyQuaternion(foot.quaternion).add(foot.position);
  const knee = ankle.clone().add(vector(0, .17, 0));
  const centers = new T.QuadraticBezierCurve3(ankle, knee, vector(s * .44, .769, 0));
  // Rings 0..11 shape the sole, 11..26 the leg, 26..33 the rounded upper cap.
  const leg = shell(world, skin, 44, 33, (u, _, i) => {
    const t = unit((i - 11) / 15), cap = unit((i - 26) / 7), phi = PI / 2 * (i / 11);
    const radius = i < 11 ? sin(phi) ** .77 : cos(cap * PI / 2);
    const p = i < 11 ? ankle.clone() : centers.getPoint(t);
    if (i < 11) p.y -= .259 * max(0, cos(phi)) ** .77;
    p.y += sin(PI / 2 * cap) * .292;
    const offset = vector(signedPow(sin(u), .94) * (.392 - .041 * t) * radius,
      0, signedPow(cos(u), .94) * (.438 - .073 * t) * radius);
    p.add(offset.clone().applyQuaternion(foot.quaternion).lerp(offset, smooth(0, 1, t)));
    return [p.x, p.y, p.z, 1 - .105 * smooth(.058, .769, p.y)];
  });
  return { foot, leg };
}

function buildModel() {
  const world = new T.Group();
  const chest = group(world, 0, 1.072, 0);
  const neck = group(chest, 0, .923, .055);
  const head = group(neck, 0, .73, .015);
  head.scale.set(1.082, 1.07, 1.06);
  const skull = egg(head, skin, [0, 0, 0], faceRadii, .901, .94, .09, 112, 76);
  const face = sides.map(s => ({ ear: ear(head, s), brow: brow(head, s) }));
  const crest = hair(head);
  const { trunk, tip } = nose(head);
  const body = egg(chest, skin, [0, .096, 0], [.802, .78, .707], .95, .98, .1);
  const { scarf, ribbon } = kerchief(chest);
  const tail = group(chest, 0, -.22, -.553);
  tail.rotation.y = .56;
  curve(tail, skin, [[0, 0, 0], [0, -.13, -.3], [0, -.43, -.427], [0, -.495, -.59]], t => .048 - .015 * t);
  ball(tail, blue, 0, -.498, -.611, .081, .065, .12);
  const arms = sides.map(s => armAndHand(chest, s));
  const legs = sides.map(s => legAndFoot(world, s));
  world.updateMatrixWorld(true);

  const pivots = {};
  function attach(part, node) {
    pivots[part] = rounded(node.getWorldPosition(vector()));
    node.traverse(child => {
      if (child.geometry) child.part = part;
    });
  }
  attach('Body', body);
  attach('Head', skull);
  attach('Hair', crest);
  attach('Scarf', scarf);
  attach('Tail', tail);
  attach('Trunk', trunk);
  attach('Tip', tip);
  sides.forEach((s, i) => {
    const suffix = s < 0 ? '.R' : '.L';
    attach('Ear' + suffix, face[i].ear);
    attach('Arm' + suffix, arms[i].arm);
    attach('Hand' + suffix, arms[i].hand);
    attach('Brow' + suffix, face[i].brow);
    attach('Foot' + suffix, legs[i].foot);
    attach('Leg' + suffix, legs[i].leg);
    if (i === 0) attach('Ribbon', ribbon);
    pivots['Shoulder' + suffix] = [s * .586, 1.351, .046];
    pivots['Elbow' + suffix] = [s * .83, 1.07, .187];
    pivots['Knee' + suffix] = [s * .47, .523, .1];
    pivots['Hip' + suffix] = [s * .44, .769, 0];
  });
  pivots.Hip = rounded(chest.position);
  pivots.Neck = rounded(neck.getWorldPosition(vector()));
  return { world, pivots };
}

function exportModel({ world, pivots }) {
  const meshes = [];
  const rings = Array.from({ length: trunkSegments + 1 }, () => vector());
  world.traverse(node => {
    if (!node.geometry) return;
    const { part, geometry, matrixWorld, base } = node;
    if (!part) throw new Error('Geometry is missing a rig part');
    const { position, pigment } = geometry.attributes;
    const positions = [], indices = [], colors = [];
    for (let i = 0; i < position.count; i++) {
      const p = vector().fromBufferAttribute(position, i).applyMatrix4(matrixWorld);
      positions.push(...rounded(p));
      const c = pigment ? vector().fromBufferAttribute(pigment, i).multiply(base) : base;
      colors.push(...rounded(c).map(x => min(x, 1)));
      if (part === 'Trunk') rings[Math.floor(i / trunkSides)].addScaledVector(p, 1 / trunkSides);
    }

    // Drop degenerate triangles at the poles after rounding to export precision.
    const idx = geometry.index.array;
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i], b = idx[i + 1], c = idx[i + 2];
      const va = vector().fromArray(positions, 3 * a);
      const vb = vector().fromArray(positions, 3 * b);
      const vc = vector().fromArray(positions, 3 * c);
      if (vb.sub(va).cross(vc.sub(va)).lengthSq() > 1e-17) indices.push(a, b, c);
    }
    const material = part === 'Head' ? 'Face' : 'Paint';
    meshes.push({ name: part + '_' + meshes.length, part, material, positions, indices, colors });
  });
  return { meshes, pivots, trunk: rings.map(rounded) };
}

const model = exportModel(buildModel());
writeFileSync(output, JSON.stringify(model));
console.log('Tuantuan:', model.meshes.length, 'meshes,', model.meshes.reduce((n, m) => n + m.positions.length / 3, 0), 'vertices');
