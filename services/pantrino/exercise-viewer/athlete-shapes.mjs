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
// average-muscle, average-weight target is empty, so it never needs a file. A value below 0
// extrapolates past the min target (the average weight goes negative).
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

// Skin vertex to MakeHuman base vertex, through identical texture coordinates (-1 for clothes).
function skinToBase(skin, base) {
  const n = skin.position.length / 3, uvCell = 1 / 200, uvCells = new Map();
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
  return toBase;
}

/**
 * Fits a MakeHuman proxy (hair, eyebrows: an .mhclo binding and its .obj) onto the athlete, as
 * MakeHuman does: each proxy vertex is a weighted sum of three base vertices of the athlete's
 * MakeHuman shape plus a scaled offset. One scale, turn and shift fitted on the bound vertices
 * then carries the result into the athlete's space. Returns { position, uv, index } flat arrays,
 * one glTF vertex per distinct obj vertex and texture coordinate.
 */
export function fitProxy({ skin, makehuman, mhclo, obj }) {
  const { base } = makehuman, toBase = skinToBase(skin, base);
  const athleteShape = macroShape(makehuman.targets, base.v.length, ATHLETE);
  const mh = (v) => add(base.v[v], at(athleteShape, v));
  const scale = [1, 1, 1], bindings = [];
  let inVerts = false;
  for (const line of mhclo.split("\n")) {
    const words = line.trim().split(/\s+/);
    if (!words[0] || words[0][0] === "#") continue;
    const axis = ["x_scale", "y_scale", "z_scale"].indexOf(words[0]);
    if (axis >= 0) { const [, a, b, d] = words.map(Number); scale[axis] = Math.abs(mh(a)[axis] - mh(b)[axis]) / d; continue; }
    // Like MakeHuman's reader: numbers after "verts" bind vertices until another numbered section starts.
    if (words[0] === "verts" || words[0] === "delete_verts") { inVerts = words[0] === "verts"; continue; }
    if (!inVerts || !/^\d/.test(words[0])) continue;
    const numbers = words.map(Number);
    bindings.push(numbers.length === 1 ? { v: [numbers[0]], w: [1], o: [0, 0, 0] } : { v: numbers.slice(0, 3), w: numbers.slice(3, 6), o: numbers.slice(6, 9) });
  }
  const mesh = parseObj(obj);
  if (bindings.length !== mesh.v.length) throw new Error(`The proxy binds ${bindings.length} vertices, its mesh has ${mesh.v.length}`);
  const fitted = bindings.map(({ v, w, o }) => v.reduce((p, id, k) => add(p, mul(mh(id), w[k])), [o[0] * scale[0], o[1] * scale[1], o[2] * scale[2]]));
  // MakeHuman space to the athlete's space, fitted on every base vertex the proxy binds to.
  const athletePosition = new Map();
  toBase.forEach((v, i) => { if (v >= 0 && !athletePosition.has(v)) athletePosition.set(v, at(skin.position, i)); });
  const bound = [...new Set(bindings.flatMap((b) => b.v))].filter((v) => athletePosition.has(v));
  const from = bound.map(mh), to = bound.map((v) => athletePosition.get(v)), { s, R } = similarity(from, to);
  const centre = (points) => mul(points.reduce(add, [0, 0, 0]), 1 / points.length), cf = centre(from), ct = centre(to);
  const place = (p) => add(ct, mul(rotate(R, sub(p, cf)), s));
  // Skin weights, as MakeHuman gives them: the bound base vertices' weights, by binding weight.
  // A base vertex the athlete has no skin for (covered by clothes or a helper) takes its closest one's.
  const skinVertex = new Map();
  toBase.forEach((v, i) => { if (v >= 0 && !skinVertex.has(v)) skinVertex.set(v, i); });
  const present = [...skinVertex.keys()], closest = new Map();
  const skinOf = (id) => {
    if (skinVertex.has(id)) return skinVertex.get(id);
    if (!closest.has(id)) {
      let best = Infinity, found = -1;
      for (const v of present) { const d = Math.hypot(...sub(mh(v), mh(id))); if (d < best) { best = d; found = v; } }
      closest.set(id, skinVertex.get(found));
    }
    return closest.get(id);
  };
  const influence = bindings.map(({ v, w }) => {
    const sum = new Map();
    v.forEach((id, k) => {
      const i = skinOf(id);
      for (let c = 0; c < 4; c++) { const j = skin.joints[4 * i + c], x = Math.abs(w[k]) * skin.weights[4 * i + c]; if (x) sum.set(j, (sum.get(j) ?? 0) + x); }
    });
    const top = [...sum].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 4), total = top.reduce((s, [, x]) => s + x, 0);
    return [0, 1, 2, 3].map((c) => top[c] ? [top[c][0], top[c][1] / total] : [0, 0]);
  });
  const ids = new Map(), position = [], uv = [], joints = [], weights = [], index = [];
  for (const f of mesh.faces) {
    const corners = f.v.map((v, k) => {
      const key = `${v}/${f.t[k]}`;
      if (!ids.has(key)) {
        ids.set(key, ids.size);
        position.push(...place(fitted[v]));
        const [u, w] = mesh.vt[f.t[k]];
        uv.push(u, 1 - w);
        joints.push(...influence[v].map(([j]) => j));
        weights.push(...influence[v].map(([, x]) => x));
      }
      return ids.get(key);
    });
    for (let k = 1; k + 1 < corners.length; k++) index.push(corners[0], corners[k], corners[k + 1]);
  }
  return { position: Float32Array.from(position), uv: Float32Array.from(uv), joints: Uint8Array.from(joints), weights: Float32Array.from(weights), index: Uint32Array.from(index) };
}

/**
 * Ties long hair up. Lying on a bench or the floor puts the back of the head on it, and the hair
 * moves with the head bone only, so anything that hangs behind the skull would go through the pad.
 * This drops every part of the hair that stays behind the back of the skull (a ponytail's tail) and
 * puts a bun on the crown, tilted back 20 degrees: lying on a pad touches the back of the skull,
 * not the crown. hair: a fitProxy() result. head: the head bone's joint index. uvBox:
 * [u0, v0, u1, v1], where the hair texture has strands to wrap around the bun.
 */
export function tieUp(hair, { skin, head, uvBox }) {
  const scalp = [];
  for (let i = 0; i < skin.position.length / 3; i++) {
    if (skin.garment[i] !== 0) continue;
    let best = 0;
    for (let k = 1; k < 4; k++) if (skin.weights[4 * i + k] > skin.weights[4 * i + best]) best = k;
    if (skin.joints[4 * i + best] === head) scalp.push(at(skin.position, i));
  }
  const back = Math.min(...scalp.map((p) => p[2])); // the model faces +z

  // Parts: faces joined through shared or coincident vertices.
  const n = hair.position.length / 3, root = Int32Array.from({ length: n }, (_, i) => i), seen = new Map();
  const find = (i) => { while (root[i] !== i) i = root[i] = root[root[i]]; return i; };
  const join = (a, b) => { root[find(a)] = find(b); };
  for (let i = 0; i < n; i++) { const key = at(hair.position, i).join(); if (seen.has(key)) join(i, seen.get(key)); else seen.set(key, i); }
  for (let t = 0; t < hair.index.length; t += 3) { join(hair.index[t], hair.index[t + 1]); join(hair.index[t + 1], hair.index[t + 2]); }
  const front = new Map();
  for (let i = 0; i < n; i++) front.set(find(i), Math.max(front.get(find(i)) ?? -Infinity, hair.position[3 * i + 2]));
  // Hanging parts go; a knot (below) covers their root, where they lie on the scalp.
  const onScalp = (p) => scalp.some((q) => Math.hypot(...sub(p, q)) < 0.015);
  const keep = Array.from({ length: n }, (_, i) => front.get(find(i)) > back + 0.01);

  const position = [], uv = [], joints = [], weights = [], index = [], id = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) if (keep[i]) {
    id[i] = position.length / 3;
    position.push(...at(hair.position, i));
    uv.push(hair.uv[2 * i], hair.uv[2 * i + 1]);
    for (let k = 0; k < 4; k++) { joints.push(hair.joints[4 * i + k]); weights.push(hair.weights[4 * i + k]); }
  }
  for (let t = 0; t < hair.index.length; t += 3) if ([0, 1, 2].every((k) => keep[hair.index[t + k]])) index.push(...[0, 1, 2].map((k) => id[hair.index[t + k]]));

  // A coiled dome of hair on the head, its open base (where phi = start) hidden in the hair.
  const [u0, v0, u1, v1] = uvBox;
  const dome = ({ axis, foot, width, height, start, turns = 24, rings = 8 }) => {
    const side = Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], first = position.length / 3;
    const across = sub(side, mul(axis, dot(side, axis))), unit = mul(across, 1 / Math.hypot(...across)), centre = add(foot, mul(axis, height * Math.cos(start)));
    for (let r = 0; r <= rings; r++) for (let s = 0; s <= turns; s++) {
      const phi = start + ((Math.PI - start) * r) / rings, theta = (2 * Math.PI * s) / turns;
      const coil = 1 + 0.07 * Math.sin(2 * theta + 3 * phi), ring = width * Math.sin(phi) * coil;
      position.push(...add(centre, add(add(mul(unit, ring * Math.cos(theta)), mul(cross(unit, axis), ring * Math.sin(theta))), mul(axis, -height * Math.cos(phi)))));
      uv.push(u0 + ((u1 - u0) * s) / turns, v0 + ((v1 - v0) * r) / rings);
      joints.push(head, 0, 0, 0);
      weights.push(1, 0, 0, 0);
    }
    for (let r = 0; r < rings; r++) for (let s = 0; s < turns; s++) {
      const a = first + r * (turns + 1) + s, b = a + 1, c = a + turns + 1, d = c + 1;
      index.push(a, c, b, b, c, d);
    }
  };
  // The bun on the crown.
  const tilt = Math.PI / 9, axis = [0, Math.cos(tilt), -Math.sin(tilt)];
  const top = scalp.reduce((a, b) => (dot(b, axis) > dot(a, axis) ? b : a));
  dome({ axis, foot: add([0, top[1], top[2]], mul(axis, 0.004)), width: 0.034, height: 0.026, start: 1.2 });
  // A small knot over the root of the hanging hair, where the scalp would show.
  const stub = [...Array(n).keys()].filter((i) => !keep[i] && onScalp(at(hair.position, i))).map((i) => at(hair.position, i));
  if (stub.length) {
    const middle = mul(stub.reduce(add, [0, 0, 0]), 1 / stub.length), inside = mul(scalp.reduce(add, [0, 0, 0]), 1 / scalp.length);
    const out = sub(middle, inside), outward = mul(out, 1 / Math.hypot(...out));
    const width = Math.max(...stub.map((p) => { const d = sub(p, middle); return Math.hypot(...sub(d, mul(outward, dot(d, outward)))); })) + 0.003;
    dome({ axis: outward, foot: sub(middle, mul(outward, 0.003)), width, height: 0.008, start: Math.PI / 2 });
  }
  return { position: Float32Array.from(position), uv: Float32Array.from(uv), joints: Uint8Array.from(joints), weights: Float32Array.from(weights), index: Uint32Array.from(index) };
}

/**
 * Prepares body types for the skin mesh (body, shirt and shorts in one mesh) and each attached mesh
 * (hair, eyes, brows, shoes). Returns shape(name, share), which gives one body type's offsets, and contactGroups().
 * skin: { position, uv, garment, joints, weights, index } flat arrays; garment 0 is skin, 1 shirt, 2 shorts.
 * skeleton: [{ name, parent, position }] in bind pose, in the mesh's space.
 * attached: { name: position }. makehuman: { base: parseObj result, targets: { name: Float32Array } }.
 * shapes: { name: { gender, muscle, weight } } in MakeHuman's macro values.
 */
export function bodyTypes({ skin, skeleton, attached, makehuman, shapes }) {
  const { base } = makehuman, count = base.v.length, n = skin.position.length / 3;

  // 1. Skin vertex to MakeHuman base vertex.
  const toBase = skinToBase(skin, base);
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
  const bind = (position, ids) => ids.map((i) => {
    const hit = onBody(at(position, i), 40);
    if (!hit) throw new Error(`Vertex ${i} is more than a metre from the body`);
    return [i, hit.tri, hit.w];
  });
  const follow = (binding, body, out) => {
    for (const [i, tri, w] of binding) for (let c = 0; c < 3; c++) out[3 * i + c] = w[0] * body[3 * tri[0] + c] + w[1] * body[3 * tri[1] + c] + w[2] * body[3 * tri[2] + c];
    return out;
  };
  const garmentIds = [...Array(n).keys()].filter((i) => skin.garment[i] !== 0), ofGarment = (g) => garmentIds.filter((i) => skin.garment[i] === g);
  const clothes = bind(skin.position, garmentIds);
  const attachedBinding = Object.fromEntries(Object.entries(attached).map(([mesh, position]) => [mesh, bind(position, [...Array(position.length / 3).keys()])]));
  const trisOf = (g) => {
    const out = [];
    for (let t = 0; t < skin.index.length; t += 3) if ([0, 1, 2].every((k) => skin.garment[skin.index[t + k]] === g)) out.push([skin.index[t], skin.index[t + 1], skin.index[t + 2]]);
    return out;
  };
  const layer = { skin: trisOf(0), shirt: trisOf(1), shorts: trisOf(2) };
  const shirtRing = neighbourRing(skin.position, layer.shirt, ofGarment(1));
  const shirtNormal = vertexNormals(skin.position, layer.shirt.flat()), shirtDip = hollows(shirtRing, skin.position, new Float32Array(skin.position.length), shirtNormal);
  // Only the lower front and back of the shirt may slide (the lowest 15 cm, fading out over the
  // next 10 cm); the sides and everything above follow the skin.
  const hem = Math.min(...ofGarment(1).map((i) => skin.position[3 * i + 1]));
  const clamp = (v) => Math.min(1, Math.max(0, v));
  const panel = shirtRing.map(({ members: [i] }) => clamp((Math.abs(shirtNormal[3 * i + 2]) - 0.4) / 0.3) * clamp((hem + 0.25 - skin.position[3 * i + 1]) / 0.1));
  // Skin the shirt covers in the athlete's own shape, with its depth under the shirt.
  const underShirt = covered(skin.position, layer.shirt, [...Array(n).keys()].filter((i) => skin.garment[i] !== 1));

  // Hands and feet keep the athlete's shape, so grips and foot contacts stay exact. Contact
  // limits flatten the body where a motion puts it against a pad, a bar or the floor.
  const extremity = skeleton.map((bone) => /hand|index|middle|ring|pinky|thumb|foot|ball/.test(bone.name));
  const near = within(skin.position, 0.04);

  // Layers keep their clearance: shorts over skin, shirt over skin and shorts, the rest over skin.
  const layered = (body) => {
    const attachedOffsets = Object.fromEntries(Object.entries(attachedBinding).map(([mesh, binding]) => [mesh, follow(binding, body, new Float32Array(attached[mesh].length))]));
    const under = (tris) => ({ position: skin.position, offsets: body, tris });
    keepOutside(under(layer.skin), { position: skin.position, offsets: body, ids: ofGarment(2) });
    keepOutside(under(layer.skin), { position: skin.position, offsets: body, ids: ofGarment(1) });
    keepOutside(under(layer.shorts), { position: skin.position, offsets: body, ids: ofGarment(1) });
    coverSkin(skin.position, body, underShirt);
    for (const [mesh, position] of Object.entries(attached))
      keepOutside(under(layer.skin), { position, offsets: attachedOffsets[mesh], ids: [...Array(position.length / 3).keys()] });
    return { skin: body, attached: attachedOffsets };
  };
  const whole = (name) => {
    const keep = Float32Array.from({ length: n }, (_, i) => { let kept = 1; for (let k = 0; k < 4; k++) if (extremity[skin.joints[4 * i + k]]) kept -= skin.weights[4 * i + k]; return Math.max(0, kept); });
    const body = skinOffsets[name].map((v, i) => v * keep[Math.floor(i / 3)]);
    follow(clothes, body, body);
    for (const i of garmentIds) for (let c = 0; c < 3; c++) body[3 * i + c] *= keep[i];
    // The skin also slides along its surface, which would shear and fold the shirt (at the lower
    // back, the hem would fold up over the row above it). A shirt spans hollows such as the
    // cleavage and the crease under the breasts instead of following the skin into them.
    smoothSliding(shirtRing, body, shirtNormal, panel, 30);
    fillHollows(shirtRing, skin.position, body, shirtNormal, shirtDip, 24);
    return layered(body);
  };
  // A layer keeps no more of its offset than the layers over it within keepOutside()'s reach.
  // Otherwise skin that keeps more than the shirt over it ends up outside the shirt, and layered()
  // pushes the shirt out over it, into the pad the shirt's share kept it out of.
  const GARMENT = { skin: 0, shirt: 1, shorts: 2 }, outward = [GARMENT.skin, GARMENT.shorts, GARMENT.shirt];
  const layerOf = (garment) => outward.indexOf(garment);
  const stacked = (share) => {
    const out = Float32Array.from(share);
    for (const outer of [GARMENT.shirt, GARMENT.shorts]) for (const i of ofGarment(outer))
      for (const j of near[i]) if (layerOf(skin.garment[j]) < layerOf(outer)) out[j] = Math.min(out[j], out[i]);
    return out;
  };
  const full = new Map();
  /**
   * Offsets of one body type: { skin, attached: { mesh: offsets } }. share (optional): per skin
   * vertex (clothes included), the share of the full offset to keep, from contactGroups().
   * contactLimits() in render.js measures shares of the full offset, so the share scales the
   * finished shape; only layer clearance runs again after it.
   */
  const finished = (name) => { if (!full.has(name)) full.set(name, whole(name)); return full.get(name); };
  const shape = (name, share) => {
    if (!share) return finished(name);
    const kept = stacked(share), scaled = finished(name).skin.map((v, i) => v * kept[Math.floor(i / 3)]);
    // contactLimits() keeps 2 mm under the depth collisions() reports, so layer clearance may
    // move a vertex 1.5 mm at most.
    const result = layered(Float32Array.from(scaled));
    for (let i = 0; i < n; i++) {
      const moved = sub(at(result.skin, i), at(scaled, i)), length = Math.hypot(...moved);
      if (length > 0.0015) result.skin.set(add(at(scaled, i), mul(moved, 0.0015 / length)), 3 * i);
    }
    return result;
  };

  /**
   * How much of a body type each motion keeps. perMotion: { motion: limits } from contactLimits()
   * in render.js, per skin vertex the share of the offset that adds no contact with equipment or
   * the floor in that motion. Every motion takes a little: the body type itself gives up to
   * `common` (12 mm) of its offset wherever any motion needs it. A motion that needs more gets a
   * group of motions that flatten about the same parts: each group keeps the smallest share of
   * its motions, and a motion joins a group only when that takes at most `spread` (3 cm) more off
   * any vertex than the motion or the group needs on its own.
   * Returns { share, groups: [{ motions, share }] }, shares smoothed and ready for shape().
   */
  const contactGroups = (name, perMotion, { common = 0.012, spread = 0.03 } = {}) => {
    // The finished shape: clothes have no MakeHuman offsets of their own, only the ones they follow.
    const size = Float32Array.from({ length: n }, (_, i) => Math.hypot(...at(finished(name).skin, i)));
    const needs = Object.entries(perMotion).map(([motion, limits]) => [motion, smallerNearby(limits, near)]);
    const share = Float32Array.from(size, (length, i) => Math.max(Math.min(1, ...needs.map(([, need]) => need[i])), length ? 1 - common / length : 1));
    const groups = [];
    for (const [motion, need] of needs) {
      const own = need.map((s, i) => Math.min(s, share[i]));
      if (own.every((s, i) => (share[i] - s) * size[i] < 0.0005)) continue;
      // most: per vertex, the largest share any motion of the group needs, so the test holds for each of them.
      const fits = (group) => group.share.every((g, i) => (Math.max(group.most[i], own[i]) - Math.min(g, own[i])) * size[i] <= spread);
      const group = groups.find(fits);
      if (!group) groups.push({ motions: [motion], share: own, most: own });
      else Object.assign(group, { motions: [...group.motions, motion], share: group.share.map((g, i) => Math.min(g, own[i])), most: group.most.map((m, i) => Math.max(m, own[i])) });
    }
    return { share, groups: groups.map(({ motions, share }) => ({ motions, share })) };
  };
  return { shape, contactGroups };
}

// For each of `ids`, the other ids it shares a triangle with; vertices at one position count as one.
function neighbourRing(position, tris, ids) {
  const weld = new Map(), id = new Map();
  for (const i of ids) { const key = at(position, i).join(); if (!weld.has(key)) weld.set(key, []); weld.get(key).push(i); id.set(i, key); }
  const links = new Map([...weld.keys()].map((key) => [key, new Set()])), edges = new Map();
  for (const t of tris) for (let k = 0; k < 3; k++) {
    const a = id.get(t[k]), b = id.get(t[(k + 1) % 3]), edge = [a, b].sort().join("|");
    links.get(a).add(b); links.get(b).add(a); edges.set(edge, (edges.get(edge) ?? 0) + 1);
  }
  const edge = new Set([...edges].flatMap(([key, uses]) => (uses === 1 ? key.split("|") : [])));
  return [...weld].map(([key, members]) => ({ members, around: [...links.get(key)].map((other) => weld.get(other)[0]), edge: edge.has(key) }));
}

// Smooths the part of each ring vertex's offset along the surface (normal: rest normals) and keeps
// the part along the normal: up to half a step per pass, scaled by the vertex's weight.
function smoothSliding(ring, offsets, normal, weight, passes) {
  const along = (i) => { const o = at(offsets, i), n = at(normal, i); return sub(o, mul(n, dot(o, n))); };
  for (let pass = 0; pass < passes; pass++) {
    const next = ring.map(({ members, around }, k) => {
      const i = members[0], n = at(normal, i), o = at(offsets, i), w = weight[k] / 2;
      if (!around.length || !w) return o;
      const mean = mul(around.reduce((sum, j) => add(sum, along(j)), [0, 0, 0]), 1 / around.length);
      const slide = add(mul(along(i), 1 - w), mul(sub(mean, mul(n, dot(mean, n))), w));
      return add(mul(n, dot(o, n)), slide);
    });
    ring.forEach(({ members }, k) => { for (const i of members) offsets.set(next[k], 3 * i); });
  }
}

// How deep each ring vertex lies under the mean of its neighbours, along its normal.
function hollows(ring, position, offsets, normal) {
  const moved = (i) => add(at(position, i), at(offsets, i));
  return ring.map(({ members, around }) => {
    if (!around.length) return 0;
    const mean = mul(around.reduce((sum, j) => add(sum, moved(j)), [0, 0, 0]), 1 / around.length);
    return dot(sub(mean, moved(members[0])), at(normal, members[0]));
  });
}

// Moves ring vertices on the front and back out, never in, except on the garment's edges, where they lie deeper under their neighbours than in the rest
// shape (dip from hollows()): half the extra depth per pass.
function fillHollows(ring, position, offsets, normal, dip, passes) {
  for (let pass = 0; pass < passes; pass++) {
    const depth = hollows(ring, position, offsets, normal);
    ring.forEach(({ members, edge }, k) => {
      const extra = depth[k] - dip[k];
      if (edge || extra <= 0 || Math.abs(normal[3 * members[0] + 2]) < 0.5) return;
      const out = mul(at(normal, members[0]), extra / 2);
      for (const i of members) offsets.set(add(at(offsets, i), out), 3 * i);
    });
  }
}

// Vertices within 3 cm under a garment's surface: the garment triangle above each, where on
// it, and the depth under it (at most 3 mm).
function covered(position, tris, ids) {
  const onGarment = surface(position, tris);
  return ids.flatMap((i) => { const hit = onGarment(at(position, i)); return hit && hit.signed < 0 && hit.distance < 0.03 ? [{ i, tri: hit.tri, w: hit.w, depth: Math.min(-hit.signed, 0.003) }] : []; });
}

// Skin or shorts can rise through a garment between the garment's vertices, where no vertex test
// sees it. Each covered vertex keeps its depth under its garment triangle: the triangle moves out.
function coverSkin(position, offsets, under, passes = 4) {
  const moved = (i) => add(at(position, i), at(offsets, i));
  for (let pass = 0; pass < passes; pass++) {
    let pushed = 0;
    for (const { i, tri, w, depth } of under) {
      const [a, b, c] = tri.map(moved), normal = cross(sub(b, a), sub(c, a)), length = Math.hypot(...normal);
      if (!length) continue;
      const q = add(add(mul(a, w[0]), mul(b, w[1])), mul(c, w[2])), signed = dot(sub(moved(i), q), normal) / length;
      if (-signed >= depth - 1e-4) continue;
      const lift = mul(normal, Math.min(depth + signed, 0.02) / length);
      tri.forEach((v, k) => offsets.set(add(at(offsets, v), mul(lift, w[k])), 3 * v));
      pushed++;
    }
    if (!pushed) break;
  }
}

/**
 * Where each hair vertex lies on the head: the closest point of the skin, 3 mm out. hairLimits() in
 * render.js finds how much of the way from there out to the vertex stays clear of equipment.
 */
export function scalpAnchors(skin, position) {
  const tris = [];
  for (let t = 0; t < skin.index.length; t += 3) if ([0, 1, 2].every((k) => skin.garment[skin.index[t + k]] === 0)) tris.push([skin.index[t], skin.index[t + 1], skin.index[t + 2]]);
  const onSkin = surface(skin.position, tris, 0.03), out = new Float32Array(position.length);
  for (let i = 0; i < position.length / 3; i++) {
    const p = at(position, i), hit = onSkin(p, 4);
    if (!hit) throw new Error(`Hair vertex ${i} is more than 12 cm from the skin`);
    out.set(sub(p, mul(hit.normal, hit.signed - 0.003)), 3 * i);
  }
  return out;
}

/** Hair pulled toward its anchors by the shares hairLimits() found, smoothed over 2 cm. */
export function pullIn(position, anchors, share) {
  const kept = smallerNearby(share, within(position, 0.02));
  return position.map((v, i) => anchors[i] + kept[Math.floor(i / 3)] * (v - anchors[i]));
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
