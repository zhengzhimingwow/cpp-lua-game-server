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

const skin = 0xb3badc, blue = 0x4b4e84, deep = 0x3b3d68, peach = 0xffa69b;
const gold = 0xffc63a, goldRich = 0xf4a81f, pearl = 0xfff6e5, milk = 0xfff0dc;
const navy = 0x353966, trimCream = 0xfdf3c8, yellowY05 = 0xffdb16;
const sphere = new T.SphereGeometry(1, 28, 20);
const trunkSegments = 48, trunkSides = 24;
const sides = [-1, 1];

function srgbArr(hex) {
  return new T.Color(hex).convertLinearToSRGB().toArray();
}

function group(parent, x = 0, y = 0, z = 0) {
  const node = new T.Group();
  node.position.set(x, y, z);
  parent.add(node);
  return node;
}

function shape(parent, geometry, color, mat = null) {
  const node = group(parent);
  node.geometry = geometry;
  node.base = vector(...srgbArr(color));
  if (mat) node.matOverride = mat;
  return node;
}

function ball(parent, color, x, y, z, width, height, depth, mat = null) {
  const node = shape(parent, sphere, color, mat);
  node.position.set(x, y, z);
  node.scale.set(width, height, depth);
  return node;
}

// The order of the rings and their vertices is part of the skinning contract
// with rig.py. Each sample returns XYZ and optional pigment multipliers.
function shell(parent, color, count, segments, sample, reverse = false, mat = null) {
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
  return shape(parent, geometry, color, mat);
}

function egg(parent, color, center, radii, a, b, flare = 0, count = 36, segments = 24, mat = null, tint = null) {
  const node = shell(parent, color, count, segments, (u, v) => {
    const phi = (v - .5) * PI;
    const t = signedPow(sin(phi), a);
    const r = max(0, cos(phi)) ** a * (1 - t * flare);
    const x = r * signedPow(sin(u), b) * radii[0];
    const y = t * radii[1];
    const z = r * signedPow(cos(u), b) * radii[2];
    const c = tint ? tint(u, v, x, y, z) : null;
    return c ? [x, y, z, ...c] : [x, y, z];
  }, false, mat);
  node.position.set(...center);
  return node;
}

// Transport the cross-section axes along the curve to avoid twisting the tube.
function tube(parent, color, count, segments, center, radius, axis, tint, mat = null) {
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
    const c = tint?.(v, u);
    return Array.isArray(c) ? [p.x, p.y, p.z, ...c] : [p.x, p.y, p.z, c];
  }, false, mat);
}

function curve(parent, color, coords, radius, axis = [1, 0, 0], segments = 24, tint = null, mat = null) {
  const path = new T.CatmullRomCurve3(coords.map(xyz => vector(...xyz)));
  return tube(parent, color, 24, segments, v => path.getPoint(v), radius, axis, tint, mat);
}

function starCharm(parent, scale, depthScale, mat = 'Gloss') {
  const holder = group(parent);
  shell(holder, gold, 50, 20, (u, v) => {
    const f = cos(5 * u), wave = .805 + .218 * f + .022 * cos(10 * u);
    const q = sin(PI * v), w = scale * q * (.88 + (wave - .88) * q * q);
    const bevel = cos(PI * v);
    const z = scale * depthScale * signedPow(bevel, .78) * (1 + .14 * f * q);
    const rimHighlight = 1 + .08 * smooth(.55, .95, q);
    return [sin(u) * w, cos(u) * w, z, rimHighlight, rimHighlight * .97, rimHighlight * .92];
  }, false, mat);
  // Gleaming center enamel stud
  ball(holder, pearl, 0, 0, scale * depthScale * .78, scale * .24, scale * .24, scale * depthScale * .45, mat);
  return holder;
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
    const px = fround(s * (.918 * x * lobe * (1 + .116 * y) + .079 * y));
    const py = fround(1.098 * y - .135 * x - .252 * out + .089 * sin(PI * (y + .3)) * out);
    const pz = fround(arch + depth);
    const f = unit((px * s + .423) / 1.334), lift = 1.05 * f * f;
    return [px - s * lift * .087 * abs(tilt), py + lift * tilt, pz + lift * (.134 * tilt + .066)];
  }

  // Sculpted plush outer ear with thickened soft rim lip
  shell(pinna, skin, 64, 36, (u, v) => {
    const front = cos(PI * v), rad = sin(PI * v);
    const rimLip = .034 * smooth(.72, .98, rad) * (front > 0 ? 1 : -.35);
    const depth = .248 * front - (front > 0 ? .246 * front ** 2.32 : 0) + rimLip;
    const shade = 1 - .06 * smooth(.75, 1, rad) * (front < 0 ? 1 : 0);
    return [...surface(u, rad, depth), shade, shade, min(1, shade * 1.02)];
  }, s < 0, 'Skin');

  // Rich soft rosy-peach inner ear cushion with warm radial gradient
  shell(pinna, peach, 64, 22, (u, v) => {
    const r = .875 * v, f = sqrt(1 - r * r);
    const pos = surface(u, r, .248 * f - .246 * f ** 2.32 + .010);
    const centerWarm = 1 - .14 * (1 - smooth(0, .55, v));
    const edgeSoft = 1 - .11 * v ** 5;
    return [...pos, min(1, edgeSoft * 1.01), centerWarm * (1 - .20 * v ** 6), centerWarm * (1 - .19 * v ** 5)];
  }, s < 0, 'Skin');

  if (s < 0) {
    const star = starCharm(pinna, .305, .39, 'Gloss');
    star.position.set(.356, .621, .276);
    star.rotation.set(-.055, -.42, -.28);
  }
  return pivot;
}

const faceRadii = [1.047, .948, .905];
function brow(head, s) {
  const x = .563, y = .286, h = y / faceRadii[1];
  const r = max(0, 1 - abs(h) ** (2 / .901)) ** (.901 / 2) * (1 - h * .09);
  const z = faceRadii[2] * r * max(0, 1 - abs(x / faceRadii[0] / r) ** (2 / .94)) ** (.94 / 2);
  const node = group(head, s * x, y, z + .005);
  node.rotation.set(-.252, .54 * s, -.32 * s);
  curve(node, deep, [[-.138, -.018, -.012], [-.036, .039, .003], [.076, .015, .002], [.134, -.030, -.013]],
    v => .027 * sin(PI * v) ** .62, [0, 0, 1], 22, null, 'Hair');
  return node;
}

function hair(head) {
  // 5 layered sculpted sweeping chibi hair locks with root-to-tip depth gradient
  const crest = group(head, 0, .863, .22);
  crest.scale.set(1.08, 1.54, 1.16);
  const hairTint = (v) => {
    const k = .84 + .24 * sin(PI * v ** .75);
    return [k * .96, k * .98, min(1.15, k * 1.05)];
  };
  for (const [radius, points] of [
    // Main tall crest swoop
    [.142, [[-.35, -.06, .02], [-.24, .12, .03], [-.02, .255, -.015], [.20, .295, -.015], [.35, .245, .015]]],
    // Mid-front wave lock
    [.134, [[-.24, -.02, .055], [.03, .115, .10], [.27, .125, .095], [.48, .055, .135], [.61, -.065, .185]]],
    // Playful forehead fringe lock
    [.130, [[-.32, -.045, .03], [-.095, .07, .178], [.12, .04, .272], [.25, -.062, .378], [.33, -.228, .426]]],
    // Left side soft counter-curl
    [.106, [[-.38, -.05, .04], [-.44, .05, .09], [-.48, .12, .145], [-.52, .06, .20], [-.54, -.05, .24]]],
    // Back volume tuft
    [.112, [[-.18, -.02, -.05], [-.02, .13, -.11], [.14, .18, -.13], [.28, .13, -.11], [.36, .02, -.08]]],
  ]) {
    curve(crest, blue, points, t => radius * (.010 + sin(PI * t ** .62) ** .74), [0, 0, 1], 36, hairTint, 'Hair');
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
    let r = .126 + .138 * (1 - v) ** 1.56 + .016 * smooth(.895, 1, v);
    for (const fold of [.195, .28, .353, .425, .49]) {
      r -= .010 * exp(-(((v - fold) / .014) ** 2));
    }
    return r;
  }
  const trunk = tube(head, skin, trunkSides, trunkSegments, (_, i) => points[i], radius,
    [1, 0, 0], v => {
      let crease = 0;
      for (const fold of [.195, .28, .353, .425, .49]) {
        crease += exp(-(((v - fold) / .015) ** 2));
      }
      return (1 - .24 * smooth(.96, 1, v)) * (1 - .065 * crease);
    }, 'Skin');
  const tip = group(head);
  tip.position.copy(points[trunkSegments]);
  tip.quaternion.setFromUnitVectors(vector(0, 0, 1), direction);
  shape(tip, new T.TorusGeometry(.104, .040, 14, 32), skin, 'Skin');
  ball(tip, deep, 0, 0, -.021, .090, .090, .026, 'Skin');
  return { trunk, tip };
}

function kerchief(chest) {
  const scarf = group(chest, 0, .765, 0);
  // Keep exact Y05 yellow on scarf fabric, knot, and ribbons so rival swaps to G03 cleanly!
  const fabric = srgbArr(yellowY05);
  const cream = srgbArr(0xfdf9bb);
  const edgeTrim = srgbArr(0xfff4c2);
  shell(scarf, 0xffffff, 72, 44, (u, v) => {
    const h = max(0, cos(u)) ** 3 * (1 - abs(sin(u)) * .84);
    const y = .061 - .24 * v - .568 * v * h;
    const wrinkle = .026 * sin(3.2 * PI * v + .6 * h) * sin(PI * v) + .013 * sin(u * 16) * h;
    const hemCurl = .012 * smooth(.90, 1.0, v);
    const r = .713 + .135 * sin(PI * (v * .74 + .15)) + .134 * v * h + wrinkle + hemCurl;
    const tint = (v > .631 && v < .814) ? cream : (v > .945 ? edgeTrim : fabric);
    return [r * sin(u), y, (r - .043 + .052 * h) * cos(u), ...tint];
  }, true, 'Cloth');
  // Thickened collar roll
  egg(scarf, yellowY05, [0, -.063, 0], [.802, .172, .755], .85, .94, 0, 44, 24, 'Cloth');
  const knot = group(scarf, -.672, -.117, .52);
  for (const dx of [-.041, .046]) {
    ball(knot, yellowY05, dx, 0, 0, .106, .150, .138, 'Cloth').rotation.z = -.21;
  }
  // Glossy metallic gold scarf clasp ring hugging the knot
  const clasp = group(scarf, -.672, -.117, .52);
  clasp.rotation.set(.22, .68, -.21);
  shape(clasp, new T.TorusGeometry(.138, .034, 14, 32), gold, 'Gloss');

  const ribbon = group(knot);
  for (const [y, z] of [[-.24, -.066], [-.03, .573]]) {
    const tie = group(ribbon);
    tie.rotation.set(0, y, z);
    const leaf = curve(tie, yellowY05, [[0, 0, 0], [-.227, .042, .005], [-.45, .064, .043], [-.706, -.012, .051]],
      t => .172 * (.042 + sin(PI * t ** .82) ** .86), [0, 1, 0], 26, null, 'Cloth');
    leaf.scale.z = .54;
  }
  return { scarf, ribbon, clasp };
}

function fighterBelt(chest) {
  // Tailored fighter waist belt hugging body superellipsoid around y_chest in [-0.30, -0.09]
  // Uses exact Y05 accent stripe so protagonist has gold-yellow & rival has lime-green trim!
  const belt = group(chest, 0, 0, 0);
  const navyCol = srgbArr(navy);
  const stripeCol = srgbArr(yellowY05);
  const trimCol = srgbArr(trimCream);

  // Body surface helper (matches body egg: center [0, .096, 0], radii [.802, .78, .707], a=.95, b=.98, flare=.1)
  function bodyRadiusAt(u, yChest) {
    const ty = (yChest - .096) / .78;
    const sinPhi = signedPow(ty, 1 / .95);
    const cosPhi = sqrt(max(0, 1 - sinPhi * sinPhi));
    const r = (cosPhi ** .95) * (1 - ty * .1);
    return [r * signedPow(sin(u), .98) * .802, r * signedPow(cos(u), .98) * .707];
  }

  shell(belt, 0xffffff, 72, 20, (u, v) => {
    const y0 = -.305, y1 = -.095;
    const y = y0 + (y1 - y0) * v;
    const [bx, bz] = bodyRadiusAt(u, y);
    // Pillowy cross-section bevel so top and bottom edges curve cleanly into the belly
    const pillow = .052 * (sin(PI * v) ** .42) + .008;
    const len = max(1e-5, sqrt(bx * bx + bz * bz));
    const nx = bx / len, nz = bz / len;
    const tint = (v > .42 && v < .58) ? stripeCol : ((v < .14 || v > .86) ? trimCol : navyCol);
    return [bx + nx * pillow, y, bz + nz * pillow, ...tint];
  }, false, 'Cloth');

  // Chunky metallic gold champion star buckle right at front center of belt
  const buckle = group(chest, 0, -.20, 0);
  const [, frontZ] = bodyRadiusAt(0, -.20);
  buckle.position.set(0, -.20, frontZ + .056);
  // Rounded beveled gold buckle plate
  egg(buckle, goldRich, [0, 0, 0], [.205, .148, .052], .55, .55, 0, 32, 18, 'Gloss');
  // Recessed inner navy enamel field
  egg(buckle, navy, [0, 0, .022], [.162, .112, .036], .58, .58, 0, 28, 16, 'Cloth');
  // Raised bright gold star emblem in buckle center
  const bStar = starCharm(buckle, .092, .36, 'Gloss');
  bStar.position.set(0, 0, .048);

  return { belt, buckle };
}

function armAndHand(chest, s) {
  const shoulder = vector(s * .586, .279, .046);
  const elbow = vector(s * .933, -.121, .123);
  const fist = vector(s * .875, -.072, .441);
  const path = new T.QuadraticBezierCurve3(shoulder, elbow, fist);
  const armR = v => (.211 + .022 * v) * (.34 + .66 * smooth(0, .207, v));
  const arm = tube(chest, skin, 32, 24, v => path.getPoint(v), armR, [0, 0, 1], null, 'Skin');

  // Athletic boxing wristband wrapping snugly around wrist (v in [0.74, 0.95] along arm Bezier)
  // Radius accounts for rig.py's 1.198 arm expansion so it hugs seamlessly with zero clipping!
  const navyCol = srgbArr(navy);
  const stripeCol = srgbArr(yellowY05);
  const trimCol = srgbArr(trimCream);
  const w0 = .74, w1 = .95;
  const wrist = tube(
    chest, 0xffffff, 32, 14,
    v => path.getPoint(w0 + (w1 - w0) * v),
    v => {
      const av = w0 + (w1 - w0) * v;
      return armR(av) * 1.198 + .034 * (sin(PI * v) ** .40) + .007;
    },
    [0, 0, 1],
    v => (v > .38 && v < .62) ? stripeCol : ((v < .15 || v > .85) ? trimCol : navyCol),
    'Cloth',
  );

  const hand = group(chest);
  hand.position.copy(fist);
  hand.rotation.set(.29, -s * .39, s * .16, 'YXZ');
  egg(hand, skin, [0, 0, 0], [.268, .297, .257], .91, .91, 0, 32, 22, 'Skin');
  for (let i = -1; i <= 1; i++) {
    ball(hand, skin, -.053 * s, i * .146, .119 - abs(i) * .018, .184, .135, .139, 'Skin');
  }
  ball(hand, skin, -s * .195, .056, .036, .117, .164, .148, 'Skin').rotation.z = s * .26;
  return { arm, wrist, hand };
}

function legAndFoot(world, s) {
  const foot = group(world, s * .484, 0, .048);
  foot.rotation.y = s * .099;
  for (let i = -1; i <= 1; i++) {
    const toe = group(foot, i * .217, .136, .437 - .066 * abs(i));
    toe.rotation.y = i * .538;
    egg(toe, milk, [0, 0, 0], [.128 - abs(i) * .01, .134, .072], .81, .91, .11, 28, 20, 'Gloss');
  }
  const ankle = vector(0, .259, .058).applyQuaternion(foot.quaternion).add(foot.position);
  const knee = ankle.clone().add(vector(0, .17, 0));
  const centers = new T.QuadraticBezierCurve3(ankle, knee, vector(s * .44, .769, 0));

  function legPoint(u, ringIdx) {
    const t = unit((ringIdx - 11) / 15), cap = unit((ringIdx - 26) / 7), phi = PI / 2 * (ringIdx / 11);
    const radius = ringIdx < 11 ? sin(phi) ** .77 : cos(cap * PI / 2);
    const p = ringIdx < 11 ? ankle.clone() : centers.getPoint(t);
    if (ringIdx < 11) p.y -= .259 * max(0, cos(phi)) ** .77;
    p.y += sin(PI / 2 * cap) * .292;
    const offset = vector(signedPow(sin(u), .94) * (.392 - .041 * t) * radius,
      0, signedPow(cos(u), .94) * (.438 - .073 * t) * radius);
    const rotated = offset.clone().applyQuaternion(foot.quaternion).lerp(offset, smooth(0, 1, t));
    return { center: p, offset: rotated };
  }

  // Rings 0..11 shape the sole, 11..26 the leg, 26..33 the rounded upper cap.
  const leg = shell(world, skin, 44, 33, (u, _, i) => {
    const { center, offset } = legPoint(u, i);
    const p = center.add(offset);
    return [p.x, p.y, p.z, 1 - .105 * smooth(.058, .769, p.y)];
  }, false, 'Skin');

  // Sporty athletic ankle wrap sitting right above the cute exposed elephant toes (rings 12.2..16.8)
  const navyCol = srgbArr(navy);
  const stripeCol = srgbArr(yellowY05);
  const trimCol = srgbArr(trimCream);
  const ankleWrap = shell(world, 0xffffff, 44, 14, (u, v) => {
    const ringIdx = 12.2 + 4.8 * v;
    const { center, offset } = legPoint(u, ringIdx);
    const bulge = 1 + .115 * (sin(PI * v) ** .40) + .022;
    const p = center.addScaledVector(offset, bulge);
    const tint = (v > .38 && v < .62) ? stripeCol : ((v < .15 || v > .85) ? trimCol : navyCol);
    return [p.x, p.y, p.z, ...tint];
  }, false, 'Cloth');

  return { foot, leg, ankleWrap };
}

function buildModel() {
  const world = new T.Group();
  const chest = group(world, 0, 1.072, 0);
  const neck = group(chest, 0, .923, .055);
  const head = group(neck, 0, .73, .015);
  head.scale.set(1.082, 1.07, 1.06);
  const skull = egg(head, skin, [0, 0, 0], faceRadii, .901, .94, .09, 112, 76, 'Face');
  const face = sides.map(s => ({ ear: ear(head, s), brow: brow(head, s) }));
  const crest = hair(head);
  const { trunk, tip } = nose(head);

  // Smooth high-res torso with soft lighter cream-lavender plush belly oval
  const body = egg(chest, skin, [0, .096, 0], [.802, .78, .707], .95, .98, .1, 56, 36, 'Skin',
    (_u, _v, x, y, z) => {
      const bellyFront = smooth(.10, .58, z / .707);
      const bellyOval = 1 - smooth(.36, .74, sqrt((x / .56) ** 2 + ((y - .02) / .58) ** 2));
      const lift = bellyFront * bellyOval;
      return [1 + .16 * lift, 1 + .15 * lift, 1 + .10 * lift];
    });

  const { scarf, ribbon, clasp } = kerchief(chest);
  const { belt, buckle } = fighterBelt(chest);

  const tail = group(chest, 0, -.22, -.553);
  tail.rotation.y = .56;
  const tailStem = curve(tail, skin, [[0, 0, 0], [0, -.13, -.3], [0, -.43, -.427], [0, -.495, -.59]],
    t => .050 - .015 * t, [1, 0, 0], 22, null, 'Skin');
  // Multi-tuft sculpted teardrop tail brush
  const tailTuft = group(tail, 0, -.498, -.611);
  egg(tailTuft, blue, [0, 0, -.02], [.086, .072, .145], .82, .88, -.15, 24, 18, 'Hair');
  egg(tailTuft, blue, [.038, .022, -.05], [.054, .050, .105], .85, .9, -.12, 20, 14, 'Hair');
  egg(tailTuft, blue, [-.036, .018, -.05], [.054, .050, .105], .85, .9, -.12, 20, 14, 'Hair');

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
  attach('Belt', belt);
  attach('Buckle', buckle);
  attach('Head', skull);
  attach('Hair', crest);
  attach('Scarf', scarf);
  attach('Clasp', clasp);
  attach('Tail', tailStem);
  attach('TailTuft', tailTuft);
  attach('Trunk', trunk);
  attach('Tip', tip);
  sides.forEach((s, i) => {
    const suffix = s < 0 ? '.R' : '.L';
    attach('Ear' + suffix, face[i].ear);
    attach('Arm' + suffix, arms[i].arm);
    attach('Wrist' + suffix, arms[i].wrist);
    attach('Hand' + suffix, arms[i].hand);
    attach('Brow' + suffix, face[i].brow);
    attach('Foot' + suffix, legs[i].foot);
    attach('Leg' + suffix, legs[i].leg);
    attach('Ankle' + suffix, legs[i].ankleWrap);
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
    const { part, geometry, matrixWorld, base, matOverride } = node;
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
    const material = matOverride || (part === 'Head' ? 'Face' : 'Skin');
    meshes.push({ name: part + '_' + meshes.length, part, material, positions, indices, colors });
  });
  return { meshes, pivots, trunk: rings.map(rounded) };
}

const model = exportModel(buildModel());
writeFileSync(output, JSON.stringify(model));
console.log('Tuantuan:', model.meshes.length, 'meshes,', model.meshes.reduce((n, m) => n + m.positions.length / 3, 0), 'vertices');
