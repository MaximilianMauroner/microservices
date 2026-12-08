// Body types for the athlete, as morph targets built from MakeHuman 1.x macro targets.
// Build-time geometry only (optimize-athlete.mjs calls it); the app never loads this file.
//
// The athlete is MakeHuman's young caucasian male (gender 1, muscle 0.5, weight 0.5), posed into a
// T and rigged. For another body, MakeHuman gives an offset per base-mesh vertex. Three steps carry
// that offset onto the athlete without touching the skeleton:
// 1. Match each athlete vertex to its MakeHuman base vertex through identical texture coordinates.
// 2. In MakeHuman space, scale the new body to the athlete's height, lay each of its bones onto the
//    athlete's bone (turn it and stretch it to the athlete's length), and move its vertices with the
//    athlete's skin weights.
//    What is left is flesh, not proportions: limb lengths, height and joint spacing stay the same.
// 3. Turn and scale the remaining offset into the athlete's pose with a local fit around each vertex.
// Clothes, hair, eyes and shoes follow the closest point of the body surface, as MakeHuman's
// clothing bindings do, and then move back out wherever they would sink into the layer below.

export function parseObj(text) {
  const v = [], vt = [], faces = [];
  let group = "";
  for (const line of text.split("\n")) {
    const [type, ...rest] = line.trim().split(/\s+/);
    if (type === "v") v.push(rest.slice(0, 3).map(Number));
    else if (type === "vt") vt.push(rest.slice(0, 2).map(Number));
    else if (type === "g") group = rest.join(" ");
    else if (type === "f") faces.push({ group, v: rest.map((s) => Number(s.split("/")[0]) - 1), t: rest.map((s) => Number(s.split("/")[1]) - 1) });
  }
  return { v, vt, faces };
}

export function parseTarget(text, count) {
  const offsets = new Float32Array(count * 3);
  for (const line of text.split("\n")) {
    if (!line || line[0] === "#") continue;
    const [i, x, y, z] = line.trim().split(/\s+/).map(Number);
    if (Number.isInteger(i)) offsets.set([x, y, z], i * 3);
  }
  return offsets;
}

// MakeHuman's macro modifier splits each slider into min, average and max weights. The
// average-muscle, average-weight target is empty, so it never needs a file.
const split = (value) => {
  const max = Math.max(0, value * 2 - 1), min = Math.max(0, 1 - value * 2);
  return { min, average: 1 - max - min, max };
};
function macroWeights({ gender, muscle, weight }) {
  const out = {};
  for (const [g, gk] of [["female", 1 - gender], ["male", gender]]) {
    if (!gk) continue;
    out[`caucasian-${g}-young`] = gk;
    for (const [m, mk] of Object.entries(split(muscle))) for (const [w, wk] of Object.entries(split(weight)))
      if (mk * wk && (m !== "average" || w !== "average")) out[`universal-${g}-young-${m}muscle-${w}weight`] = gk * mk * wk;
  }
  return out;
}
/** The MakeHuman target files that a set of body types needs. */
export const macroTargetsFor = (shapes) => [...new Set(shapes.flatMap((shape) => Object.keys(macroWeights(shape))))].sort();
function macroShape(targets, count, shape) {
  const offsets = new Float32Array(count * 3);
  for (const [name, k] of Object.entries(macroWeights(shape))) {
    if (!targets[name]) throw new Error(`Missing MakeHuman target ${name}`);
    for (let i = 0; i < offsets.length; i++) offsets[i] += k * targets[name][i];
  }
  return offsets;
}
export const ATHLETE = { gender: 1, muscle: 0.5, weight: 0.5 };

// ---------- vector helpers ----------
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const at = (array, i) => [array[3 * i], array[3 * i + 1], array[3 * i + 2]];
const rotate = (R, v) => [R[0] * v[0] + R[1] * v[1] + R[2] * v[2], R[3] * v[0] + R[4] * v[1] + R[5] * v[2], R[6] * v[0] + R[7] * v[1] + R[8] * v[2]];

// Eigenvector of the largest eigenvalue of a symmetric 4x4 matrix (Jacobi rotations).
function topEigenvector(a) {
  const v = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
  for (let sweep = 0; sweep < 30; sweep++) {
    let off = 0;
    for (let p = 0; p < 4; p++) for (let q = p + 1; q < 4; q++) off += a[p][q] ** 2;
    if (off < 1e-22) break;
    for (let p = 0; p < 4; p++) for (let q = p + 1; q < 4; q++) {
      if (Math.abs(a[p][q]) < 1e-30) continue;
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 4; k++) { const kp = a[k][p], kq = a[k][q]; a[k][p] = c * kp - s * kq; a[k][q] = s * kp + c * kq; }
      for (let k = 0; k < 4; k++) { const pk = a[p][k], qk = a[q][k]; a[p][k] = c * pk - s * qk; a[q][k] = s * pk + c * qk; }
      for (let k = 0; k < 4; k++) { const kp = v[k][p], kq = v[k][q]; v[k][p] = c * kp - s * kq; v[k][q] = s * kp + c * kq; }
    }
  }
  let best = 0;
  for (let k = 1; k < 4; k++) if (a[k][k] > a[best][best]) best = k;
  return v.map((row) => row[best]);
}

// Scale and rotation that best map points a onto points b (Horn 1987, unit quaternions).
function similarity(a, b) {
  const n = a.length, ca = [0, 0, 0], cb = [0, 0, 0];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { ca[k] += a[i][k] / n; cb[k] += b[i][k] / n; }
  const S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  let spread = 0;
  for (let i = 0; i < n; i++) {
    const x = sub(a[i], ca), y = sub(b[i], cb);
    spread += dot(x, x);
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) S[r][c] += x[r] * y[c];
  }
  const [[xx, xy, xz], [yx, yy, yz], [zx, zy, zz]] = S;
  const [w, x, y, z] = topEigenvector([
    [xx + yy + zz, yz - zy, zx - xz, xy - yx],
    [yz - zy, xx - yy - zz, xy + yx, zx + xz],
    [zx - xz, xy + yx, -xx + yy - zz, yz + zy],
    [xy - yx, zx + xz, yz + zy, -xx - yy + zz],
  ]);
  const R = [
    1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
    2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
    2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
  ];
  let fit = 0;
  for (let i = 0; i < n; i++) fit += dot(sub(b[i], cb), rotate(R, sub(a[i], ca)));
  return { s: fit / spread, R };
}

// Closest point on triangle abc to p, as barycentric weights (Ericson, Real-Time Collision Detection 5.1.5).
function closestBarycentric(p, a, b, c) {
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a), d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return [1, 0, 0];
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return [0, 1, 0];
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return [1 - v, v, 0]; }
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return [0, 0, 1];
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return [1 - w, 0, w]; }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); return [0, 1 - w, w]; }
  const scale = 1 / (va + vb + vc), v = vb * scale, w = vc * scale;
  return [1 - v - w, v, w];
}

// Triangles of a surface, found by the cells their corners fall in.
function surface(position, tris, cell = 0.04) {
  const cells = new Map(), key = (p) => p.map((x) => Math.floor(x / cell)).join();
  tris.forEach((t, k) => { for (const v of t) { const id = key(at(position, v)); if (!cells.has(id)) cells.set(id, new Set()); cells.get(id).add(k); } });
  // Closest surface point within `rings` cells: triangle, weights, signed distance and unit normal.
  return (p, rings = 2) => {
    const g = p.map((x) => Math.floor(x / cell));
    let best = null;
    for (let r = 1; r <= rings; r++) {
      const seen = new Set();
      for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) for (let k = -r; k <= r; k++) for (const t of cells.get([g[0] + i, g[1] + j, g[2] + k].join()) ?? []) {
        if (seen.has(t)) continue;
        seen.add(t);
        const [a, b, c] = tris[t], A = at(position, a), B = at(position, b), C = at(position, c);
        const w = closestBarycentric(p, A, B, C), q = add(add(mul(A, w[0]), mul(B, w[1])), mul(C, w[2]));
        const n = cross(sub(B, A), sub(C, A)), area = Math.hypot(...n), d = Math.hypot(...sub(p, q));
        if (area && (!best || d < best.distance)) best = { tri: tris[t], w, distance: d, normal: mul(n, 1 / area), signed: Math.sign(dot(sub(p, q), n)) * d };
      }
      // Cells one ring further out can only hold a closer triangle when the best is farther than r cells.
      if (best && best.distance <= r * cell) break;
    }
    return best;
  };
}

/**
 * Position offsets per body type for the skin mesh (body, shirt and shorts in one mesh) and for
 * each attached mesh (hair, eyes, brows, shoes).
 * skin: { position, uv, garment, joints, weights, index } flat arrays; garment 0 is skin, 1 shirt, 2 shorts.
 * skeleton: [{ name, parent, position }] in bind pose, in the mesh's space.
 * attached: { name: position }. makehuman: { base: parseObj result, targets: { name: Float32Array } }.
 * shapes: { name: { gender, muscle, weight } } in MakeHuman's macro values.
 * limits (optional): { name: Float32Array } per skin vertex, the share of the offset that adds no
 * contact with equipment or the floor (contactLimits() in render.js).
 * Returns { skin: { shape: Float32Array }, attached: { mesh: { shape: Float32Array } } }.
 */
export function bodyTypeOffsets({ skin, skeleton, attached, makehuman, shapes, limits = {} }) {
  const { base } = makehuman, count = base.v.length, n = skin.position.length / 3;

  // 1. Skin vertex to MakeHuman base vertex, through identical texture coordinates.
  const uvCell = 1 / 200, uvCells = new Map();
  for (const f of base.faces) if (f.group === "body") f.v.forEach((v, k) => {
    const [u, w] = base.vt[f.t[k]], id = `${Math.floor(u / uvCell)},${Math.floor((1 - w) / uvCell)}`;
    if (!uvCells.has(id)) uvCells.set(id, []);
    uvCells.get(id).push([u, 1 - w, v]);
  });
  const toBase = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    if (skin.garment[i] !== 0) continue;
    const u = skin.uv[2 * i], v = skin.uv[2 * i + 1], gu = Math.floor(u / uvCell), gv = Math.floor(v / uvCell);
    let best = Infinity;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const c of uvCells.get(`${gu + a},${gv + b}`) ?? []) {
      const d = Math.hypot(c[0] - u, c[1] - v);
      if (d < best) { best = d; toBase[i] = c[2]; }
    }
    if (best > 2e-4) throw new Error(`Skin vertex ${i} has no MakeHuman base vertex with its texture coordinates`);
  }
  const athletePosition = new Map();
  for (let i = 0; i < n; i++) if (toBase[i] >= 0) athletePosition.set(toBase[i], at(skin.position, i));

  // 3 (prepared first). A scale and rotation per base vertex, fitted on its two rings of neighbours,
  // carries an offset from MakeHuman space into the athlete's T-pose.
  const athleteShape = macroShape(makehuman.targets, count, ATHLETE);
  const mh = (v) => add(base.v[v], at(athleteShape, v));
  const neighbours = new Map();
  const link = (a, b) => { if (!neighbours.has(a)) neighbours.set(a, new Set()); neighbours.get(a).add(b); };
  for (const f of base.faces) if (f.group === "body") f.v.forEach((a, k) => { const b = f.v[(k + 1) % f.v.length]; link(a, b); link(b, a); });
  const frames = new Map();
  for (const v of athletePosition.keys()) {
    const ring = new Set([v]);
    for (const a of neighbours.get(v) ?? []) { ring.add(a); for (const b of neighbours.get(a) ?? []) ring.add(b); }
    const ids = [...ring].filter((j) => athletePosition.has(j));
    frames.set(v, similarity(ids.map(mh), ids.map((j) => athletePosition.get(j))));
  }
  const toAthlete = (v, offset) => { const f = frames.get(v); return mul(rotate(f.R, offset), f.s); };

  // MakeHuman marks joints with small helper cubes. Carry each cube centre into the athlete's space
  // through the frame of the closest body vertex, to pair it with the athlete's bones.
  const helpers = new Map();
  for (const f of base.faces) if (f.group.startsWith("joint-")) for (const v of f.v) { if (!helpers.has(f.group)) helpers.set(f.group, new Set()); helpers.get(f.group).add(v); }
  const bodyVertices = [...athletePosition.keys()];
  const centre = (ids, shape, k = 1) => mul(ids.reduce((s, v) => add(s, add(base.v[v], at(shape, v))), [0, 0, 0]), k / ids.length);
  const mhJoints = [...helpers].map(([name, set]) => {
    const ids = [...set], c = centre(ids, athleteShape);
    let anchor = -1, best = Infinity;
    for (const v of bodyVertices) { const d = Math.hypot(...sub(mh(v), c)); if (d < best) { best = d; anchor = v; } }
    return { name, ids, athlete: add(athletePosition.get(anchor), toAthlete(anchor, sub(c, mh(anchor)))) };
  });
  // Limb bones pair with the closest helper. The athlete's spine runs further forward than
  // MakeHuman's, so the pelvis, spine, neck and head take MakeHuman's spine at their height.
  const spine = ["joint-pelvis", "joint-spine-4", "joint-spine-3", "joint-spine-2", "joint-spine-1", "joint-neck", "joint-head"].map((name) => mhJoints.find((m) => m.name === name));
  const axial = new Set(["pelvis", "spine_01", "spine_02", "spine_03", "neck_01", "Head"]);
  const pairing = skeleton.map((bone) => {
    if (axial.has(bone.name)) {
      const y = bone.position[1], k = Math.max(0, Math.min(spine.length - 2, spine.findLastIndex((m) => m.athlete[1] <= y)));
      const t = Math.max(0, Math.min(1, (y - spine[k].athlete[1]) / (spine[k + 1].athlete[1] - spine[k].athlete[1])));
      return [[spine[k], 1 - t], [spine[k + 1], t]];
    }
    let best = null, distance = Infinity;
    for (const m of mhJoints) { const d = Math.hypot(...sub(m.athlete, bone.position)); if (d < distance) { distance = d; best = m; } }
    if (distance > 0.1) throw new Error(`No MakeHuman joint near bone ${bone.name} (${distance.toFixed(3)} m)`);
    return [[best, 1]];
  });
  const jointsOf = (shape, size = 1) => pairing.map((parts) => parts.reduce((s, [m, k]) => add(s, mul(centre(m.ids, shape, size), k)), [0, 0, 0]));
  // A body type keeps its build at the athlete's height: a shorter body is first scaled up.
  const height = (shape) => { let lo = Infinity, hi = -Infinity; for (const v of bodyVertices) { const y = base.v[v][1] + shape[3 * v + 1]; lo = Math.min(lo, y); hi = Math.max(hi, y); } return hi - lo; };
  // Each bone runs from its joint to its main child. A tip bone (no child) only moves.
  const tailName = { pelvis: "spine_01", spine_03: "neck_01", hand_l: "middle_01_l", hand_r: "middle_01_r", forearm_roll_l: "hand_l", forearm_roll_r: "hand_r", glute_l: "calf_l", glute_r: "calf_r" };
  const tails = skeleton.map((bone, j) => {
    if (tailName[bone.name]) return skeleton.findIndex((s) => s.name === tailName[bone.name]);
    return skeleton.findIndex((s) => s.parent === j && !/roll|glute/.test(s.name));
  });
  const athleteJoints = jointsOf(athleteShape);

  // 2. Per body type: lay each bone onto the athlete's and keep only the flesh.
  const skinOffsets = {};
  for (const [name, shape] of Object.entries(shapes)) {
    const shaped = macroShape(makehuman.targets, count, shape), size = height(athleteShape) / height(shaped), joints = jointsOf(shaped, size);
    const boneMaps = skeleton.map((_, j) => {
      const from = joints[j], to = athleteJoints[j], tail = tails[j];
      if (tail < 0) return (p) => add(to, sub(p, from));
      const a = sub(joints[tail], from), b = sub(athleteJoints[tail], to);
      const la = Math.hypot(...a), lb = Math.hypot(...b), ua = mul(a, 1 / la), ub = mul(b, 1 / lb);
      // Spine bones only stretch: the new body's posture (how the chest and belly sit) is its shape.
      const axis = axial.has(skeleton[j].name) ? [0, 0, 0] : cross(ua, ub), c = axial.has(skeleton[j].name) ? 1 : dot(ua, ub), k = 1 / (1 + c);
      const R = [ // shortest turn from ua to ub
        c + axis[0] * axis[0] * k, axis[0] * axis[1] * k - axis[2], axis[0] * axis[2] * k + axis[1],
        axis[1] * axis[0] * k + axis[2], c + axis[1] * axis[1] * k, axis[1] * axis[2] * k - axis[0],
        axis[2] * axis[0] * k - axis[1], axis[2] * axis[1] * k + axis[0], c + axis[2] * axis[2] * k,
      ];
      return (p) => { const q = sub(p, from); return add(to, rotate(R, add(q, mul(ua, dot(q, ua) * (lb / la - 1))))); };
    });
    const offsets = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const v = toBase[i];
      if (v < 0) continue;
      const p = mul(add(base.v[v], at(shaped, v)), size);
      let laid = [0, 0, 0];
      for (let k = 0; k < 4; k++) { const w = skin.weights[4 * i + k]; if (w) laid = add(laid, mul(boneMaps[skin.joints[4 * i + k]](p), w)); }
      offsets.set(toAthlete(v, sub(laid, mh(v))), 3 * i);
    }
    skinOffsets[name] = offsets;
  }

  // Hands and feet keep the athlete's shape, so grips and foot contacts stay exact. The limits
  // flatten the body where a motion puts it against a pad, a bar or the floor.
  // Clothes take the share too, after they follow the body.
  const extremity = skeleton.map((bone) => /hand|index|middle|ring|pinky|thumb|foot|ball/.test(bone.name));
  const near = within(skin.position, 0.04);
  const keep = Object.fromEntries(Object.keys(skinOffsets).map((name) => {
    const share = limits[name] ? smallerNearby(limits[name], near) : new Float32Array(n).fill(1);
    return [name, share.map((s, i) => { let kept = s; for (let k = 0; k < 4; k++) if (extremity[skin.joints[4 * i + k]]) kept -= skin.weights[4 * i + k] * s; return Math.max(0, kept); })];
  }));
  const scale = (offsets, kept, ids) => { for (const i of ids) for (let c = 0; c < 3; c++) offsets[3 * i + c] *= kept[i]; };
  for (const name of Object.keys(skinOffsets)) scale(skinOffsets[name], keep[name], [...Array(n).keys()]);

  // Everything that is not skin follows the closest point of the whole body surface, including
  // skin that clothes cover and the export left out.
  const first = new Map();
  for (let i = 0; i < n; i++) if (toBase[i] >= 0 && !first.has(toBase[i])) first.set(toBase[i], i);
  const bodyTris = [];
  for (const f of base.faces) if (f.group === "body") {
    const ids = f.v.map((v) => first.get(v));
    if (ids.some((v) => v === undefined)) continue;
    for (let k = 1; k + 1 < ids.length; k++) bodyTris.push([ids[0], ids[k], ids[k + 1]]);
  }
  const onBody = surface(skin.position, bodyTris, 0.03);
  const follow = (position, ids) => {
    const binding = ids.map((i) => {
      const hit = onBody(at(position, i), 40);
      if (!hit) throw new Error(`Vertex ${i} is more than a metre from the body`);
      return hit;
    });
    return Object.fromEntries(Object.entries(skinOffsets).map(([name, body]) => {
      const out = new Float32Array(position.length);
      ids.forEach((i, k) => { const { tri, w } = binding[k]; for (let c = 0; c < 3; c++) out[3 * i + c] = w[0] * body[3 * tri[0] + c] + w[1] * body[3 * tri[1] + c] + w[2] * body[3 * tri[2] + c]; });
      return [name, out];
    }));
  };
  const garmentIds = [...Array(n).keys()].filter((i) => skin.garment[i] !== 0);
  const clothes = follow(skin.position, garmentIds);
  for (const name of Object.keys(skinOffsets)) for (const i of garmentIds) skinOffsets[name].set(at(clothes[name], i), 3 * i);
  for (const name of Object.keys(skinOffsets)) scale(skinOffsets[name], keep[name], garmentIds);
  const attachedOffsets = Object.fromEntries(Object.entries(attached).map(([mesh, position]) => [mesh, follow(position, [...Array(position.length / 3).keys()])]));

  // Layers keep their clearance: shorts over skin, shirt over skin and shorts, the rest over skin.
  const trisOf = (g) => {
    const out = [];
    for (let t = 0; t < skin.index.length; t += 3) if ([0, 1, 2].every((k) => skin.garment[skin.index[t + k]] === g)) out.push([skin.index[t], skin.index[t + 1], skin.index[t + 2]]);
    return out;
  };
  const layer = { skin: trisOf(0), shorts: trisOf(2) };
  const ofGarment = (g) => garmentIds.filter((i) => skin.garment[i] === g);
  for (const name of Object.keys(skinOffsets)) {
    const body = skinOffsets[name], under = (tris) => ({ position: skin.position, offsets: body, tris });
    keepOutside(under(layer.skin), { position: skin.position, offsets: body, ids: ofGarment(2) });
    keepOutside(under(layer.skin), { position: skin.position, offsets: body, ids: ofGarment(1) });
    keepOutside(under(layer.shorts), { position: skin.position, offsets: body, ids: ofGarment(1) });
    for (const [mesh, position] of Object.entries(attached))
      keepOutside(under(layer.skin), { position, offsets: attachedOffsets[mesh][name], ids: [...Array(position.length / 3).keys()] });
  }
  return { skin: skinOffsets, attached: attachedOffsets };
}

// For each point, the points within `radius` (itself included).
function within(position, radius) {
  const n = position.length / 3, cells = new Map(), key = (i, a, b, c) => [0, 1, 2].map((k) => Math.floor(position[3 * i + k] / radius) + [a, b, c][k]).join();
  for (let i = 0; i < n; i++) { const id = key(i, 0, 0, 0); if (!cells.has(id)) cells.set(id, []); cells.get(id).push(i); }
  return Array.from({ length: n }, (_, i) => {
    const out = [];
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) for (const j of cells.get(key(i, a, b, c)) ?? [])
      if (Math.hypot(position[3 * i] - position[3 * j], position[3 * i + 1] - position[3 * j + 1], position[3 * i + 2] - position[3 * j + 2]) <= radius) out.push(j);
    return out;
  });
}

// A smooth version of `value` that is nowhere larger: the smallest value nearby, then the mean of
// that nearby. Each mean only takes minimums over areas that hold the point itself.
function smallerNearby(value, near) {
  const low = Float32Array.from(near, (ids) => Math.min(...ids.map((j) => value[j])));
  return Float32Array.from(near, (ids) => ids.reduce((sum, j) => sum + low[j], 0) / ids.length);
}

// An outer vertex within 3 cm of the inner surface keeps at least its starting clearance (at most
// 3 mm): if the new shape brings it closer, it moves back out along the surface normal.
function keepOutside(inner, outer, clearance = 0.003, reach = 0.03) {
  const before = surface(inner.position, inner.tris), after = surface(inner.position.map((v, i) => v + inner.offsets[i]), inner.tris);
  for (const i of outer.ids) {
    const start = at(outer.position, i), near = before(start);
    if (!near || near.distance > reach) continue;
    const want = Math.min(near.signed, clearance);
    for (let pass = 0; pass < 6; pass++) {
      const now = after(add(start, at(outer.offsets, i)));
      if (!now || now.signed >= want - 1e-4) break;
      outer.offsets.set(add(at(outer.offsets, i), mul(now.normal, want - now.signed)), 3 * i);
    }
  }
}

/** Smooth vertex normals; vertices at the same position (texture seams) share one normal. */
export function vertexNormals(position, index) {
  const n = position.length / 3, weld = new Map(), id = new Int32Array(n);
  for (let i = 0; i < n; i++) { const key = `${position[3 * i]},${position[3 * i + 1]},${position[3 * i + 2]}`; if (!weld.has(key)) weld.set(key, weld.size); id[i] = weld.get(key); }
  const sum = new Float64Array(weld.size * 3);
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [index[t], index[t + 1], index[t + 2]];
    const face = cross(sub(at(position, b), at(position, a)), sub(at(position, c), at(position, a)));
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) sum[3 * id[v] + k] += face[k];
  }
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { const v = at(sum, id[i]), l = Math.hypot(...v) || 1; out.set(mul(v, 1 / l), 3 * i); }
  return out;
}
