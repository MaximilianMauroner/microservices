import { handMotions } from "./hand-training.js";
import { footMotions } from "./foot-training.js";
import { trunkMotions } from "./trunk-training.js";
import { guideMotions } from "./guide-motions.js";
import { bodyweightMotions } from "./bodyweight.js";
import { freeweightMotions } from "./freeweights.js";
import { machineMotions } from "./machines.js";
import { conditioningMotions } from "./conditioning.js";
// Exercise motion: definitions and the math that turns them into joint positions.
// The app ships one body and one renderer. Each exercise is a short definition: form rules
// (where the bar must stay, which joints move, how far), a tempo with phase cues, and which
// muscles work. At runtime the motion is generated from that definition with fixed bone
// lengths and two-joint IK, so a new exercise costs a few hundred bytes, not a video or model.

// ---------- Motion model: plain math, no three.js ----------
// Bone lengths match the shipped body model (metres). farm runs from elbow to the middle of the grip.
export const L = { shin: 0.459, thigh: 0.429, trunk: 0.485, uarm: 0.251, farm: 0.328, hipW: 0.114, shW: 0.212, ank: 0.086 };
const DEG = Math.PI / 180;
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => mul(a, 1 / (len(a) || 1));
const mix = (a, b, t) => (Array.isArray(a) ? a.map((v, i) => v + (b[i] - v) * t) : a + (b - a) * t);
const smooth = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
const trunk = (k) => ({ up: [Math.sin(k), Math.cos(k), 0], front: [Math.cos(k), -Math.sin(k), 0] });
function bisect(f, lo, hi) { for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; (f(lo) < 0) === (f(m) < 0) ? (lo = m) : (hi = m); } return (lo + hi) / 2; }

// Two-bone IK: joint between a and target, bending toward pole. Bone lengths never change.
function ik2(a, target, l1, l2, pole) {
  const d = sub(target, a), dist = Math.min(Math.max(len(d), 1e-4), l1 + l2 - 1e-4), dir = norm(d);
  const cosA = (l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist), sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
  const p = norm(sub(pole, mul(dir, dot(pole, dir))));
  return [add(add(a, mul(dir, l1 * cosA)), mul(p, l1 * sinA)), add(a, mul(dir, dist))];
}
// Hip position from knee and shoulder: the posterior intersection of two circles.
function hinge(K, S) {
  const d = sub(S, K), dl = Math.hypot(d[0], d[1]);
  if (dl >= L.thigh + L.trunk) return add(K, mul(d, L.thigh / dl));
  const a = (L.thigh ** 2 - L.trunk ** 2 + dl * dl) / (2 * dl), h = Math.sqrt(Math.max(0, L.thigh ** 2 - a * a));
  const base = add(K, mul(d, a / dl)), perp = [-d[1] / dl, d[0] / dl, 0];
  const p1 = add(base, mul(perp, h)), p2 = add(base, mul(perp, -h));
  return p1[0] < p2[0] ? p1 : p2;
}
const feet = (w, x = 0) => [{ ankle: [x, L.ank, w] }, { ankle: [x, L.ank, -w] }];

function body(o) {
  const up = norm(o.up), front = norm(sub(o.front, mul(up, dot(o.front, up))));
  const S = add(o.P, mul(up, L.trunk));
  const legs = [1, -1].map((side, i) => {
    const hip = add(o.P, [0, 0, side * L.hipW]), f = o.feet[i], pole = norm(o.legPole(side));
    const [knee, ankle] = ik2(hip, f.ankle, L.thigh, L.shin, pole);
    return { side, hip, knee, ankle, toe: f.toe || add(ankle, [0.2, -0.08, side * 0.03]), pole };
  });
  const arms = [1, -1].map((side, i) => {
    const sh = add(S, [0, 0, side * L.shW]), pole = norm(o.armPole(side));
    const [el, hand] = o.arm ? o.arm(sh, side) : ik2(add(sh, mul(up, o.shoulderLift || 0)), o.hands[i], L.uarm, o.gripLength || L.farm, pole);
    return { side, sh, el, hand, pole };
  });
  const tilt = o.headTilt || 0, hd = norm(add(mul(up, Math.cos(tilt)), mul(front, Math.sin(tilt))));
  return { P: o.P, S, up, front, neck: add(S, mul(up, 0.03)), head: add(S, mul(hd, 0.2)), legs, arms, kit: o.kit };
}

const MID = 0.08; // mid-foot: halfway between heel and toe ball, 8 cm in front of the ankle joint
const standingHip = L.ank + L.shin + L.thigh - .002;
const R = L.uarm + L.farm - 0.005; // straight-arm reach, shoulder to grip
export const MOTIONS = {
  squat: {
    name: "Squat", kitLabel: "Barbell", yaw: 0.95, el: 0.3, plates: 0.225,
    muscles: { quads: 1, glutes: 0.9, adductors: 0.6, lowerBack: 0.45, abs: 0.35, calves: 0.2 },
    phases: [["Brace", 0.6, 0, 0, 0.35, "Big breath, brace your core. Bar over mid-foot."], ["Descend", 2, 0, 1, 0.75, "Hips back and down, knees track over your toes."], ["Bottom", 0.3, 1, 1, 1, "Thighs at least level with the floor, back straight."], ["Drive up", 1.2, 1, 0, 1, "Push the floor away. Chest and hips rise together."]],
    pose(u) {
      const stance = .16, kneeTravel = 30 * DEG;
      // Project both leg segments into the sagittal plane for this stance width.
      const sagittal = Math.sqrt(1 - ((stance - L.hipW) / (L.thigh + L.shin)) ** 2);
      const shin = L.shin * sagittal, thigh = L.thigh * sagittal;
      const shinAngle = kneeTravel * u;
      const bottom = Math.acos((.45 - L.ank - shin * Math.cos(kneeTravel)) / thigh);
      const thighAngle = mix(5 * DEG, bottom, u + .47 * u * (1-u));
      const P = [shin * Math.sin(shinAngle) - thigh * Math.sin(thighAngle),
        L.ank + shin * Math.cos(shinAngle) + thigh * Math.cos(thighAngle), 0];
      const barOf = (k) => { const t = trunk(k); return add(add(P, mul(t.up, L.trunk + 0.05)), mul(t.front, -0.088)); };
      const k = bisect((k) => barOf(k)[0] - 0.025, -0.2, 1.4), bar = barOf(k);
      const torso = trunk(k);
      const grip = 0.395;
      return body({ P, ...torso, feet: feet(stance), legPole: (s) => [1, 0, s * 0.35], hands: [add(bar, [0, 0, grip]), add(bar, [0, 0, -grip])], armPole: (side) => add(add(mul(torso.up, -1), mul(torso.front, -0.55)), [0, 0, side * 0.8]), headTilt: 0.08, kit: { type: "bar", c: bar, backRack: true } });
    },
  },
  deadlift: {
    name: "Deadlift", kitLabel: "Barbell", yaw: 2.07, el: 0.24, plates: 0.225,
    muscles: { glutes: 1, hamstrings: 0.7, lowerBack: 0.7, quads: 0.5, traps: 0.6, lats: 0.5, forearms: 0.5, abs: 0.4 },
    phases: [["Set up", 0.7, 0, 0, 0.4, "Bar over mid-foot, shins touching the bar, flat back. Hips higher than your knees, lower than your shoulders."], ["Pull", 1.5, 0, 1, 1, "Push the floor away. Keep the bar close to your legs."], ["Lockout", 0.5, 1, 1, 0.6, "Stand tall and squeeze your glutes. Don't lean back."], ["Lower", 1.6, 1, 0, 0.7, "Hips back first, bar close to your thighs. Bend your knees once the bar passes them."]],
    pose(u) {
      const barX = .087 + .044 * smooth(.5, 1, u), halfGrip = .31, gripLength = .341, reach = L.uarm + gripLength - .001, lateral = halfGrip - L.shW;
      const lockout = L.ank + L.shin + L.thigh + L.trunk - Math.sqrt(reach**2 - lateral**2 - barX**2) - .0006;
      // Set-up: shins forward to the bar, shoulders 6 cm in front of it. This body's arm reach keeps the
      // hip angle near 35 degrees, so the hips sit about 10 cm above the knees with a 21 degree torso.
      const by = mix(.225, lockout, u), s = 14 * DEG * (1 - smooth(0, 0.55, u)), K = [L.shin * Math.sin(s), L.ank + L.shin * Math.cos(s), 0];
      const sx = mix(barX + 0.06, 0, smooth(0, 1, u)), S = [sx, by + Math.sqrt(Math.max(0, reach**2 - (sx - barX)**2 - lateral**2)), 0];
      const P = hinge(K, S), up = norm(sub(S, P));
      return body({ P, up, gripLength, front: [up[1], -up[0], 0], feet: feet(0.12), legPole: (s) => [1, 0, s * 0.035], hands: [[barX, by, halfGrip], [barX, by, -halfGrip]], armPole: (s) => [-1, -0.2, s * 0.5], headTilt: 0.15, kit: { type: "bar", c: [barX, by, 0] } });
    },
  },
  bench: {
    name: "Bench press", kitLabel: "Barbell", yaw: -0.65, el: 0.57, plates: 0.225, gear: "bench",
    muscles: { chest: 1, triceps: 0.65, delts: 0.85 },
    phases: [["Set", 0.5, 0, 0, 0.4, "Shoulder blades back and down, feet planted."], ["Lower", 2, 0, 1, 0.7, "Elbows about 45–60° from your body. Bar to the lower chest."], ["Touch", 0.4, 1, 1, 1, "Light touch on the chest, stay tight."], ["Press", 1, 1, 0, 1, "Drive up and slightly back, over the shoulders."]],
    pose(u) {
      const P = [0.33, 0.542, 0], up = norm([-1, .0365, 0]), S = add(P, mul(up, L.trunk)); // glutes and upper back on the pad
      const top = [S[0], S[1] + Math.sqrt(R * R - (0.4 - L.shW) ** 2) + .015], bot = [S[0] + 0.1, S[1] + 0.15];
      const c = [mix(top[0], bot[0], Math.pow(u, 0.7)), mix(top[1], bot[1], u), 0];
      return body({ P, up, gripLength: L.farm + .025, headTilt: .09, front: [0, 1, 0], feet: [{ ankle: [0.82, L.ank, 0.3] }, { ankle: [0.82, L.ank, -0.3] }], legPole: (s) => [0, 1, s * 0.3], hands: [add(c, [0, 0, 0.4]), add(c, [0, 0, -0.4])], armPole: (s) => [0.6, -0.8, s * 0.7], kit: { type: "bar", c } });
    },
  },
  row: {
    name: "Barbell row", kitLabel: "Barbell", yaw: 2.22, el: 0.3, plates: 0.225,
    muscles: { lats: 1, traps: 0.85, delts: 0.85, biceps: 0.5, lowerBack: 0.55, hamstrings: 0.3, forearms: 0.4 },
    phases: [["Brace", 0.5, 0, 0, 0.5, "Bend forward from the hips until your upper body is halfway between upright and flat. Back flat, knees slightly bent."], ["Pull", 1, 0, 1, 1, "Elbows back, bar to your lower ribs."], ["Squeeze", 0.5, 1, 1, 0.9, "Squeeze your shoulder blades together."], ["Lower", 1.5, 1, 0, 0.6, "Lower under control. Stay bent forward from the hips."]],
    pose(u) {
      const s = 8 * DEG, K = [L.shin * Math.sin(s), L.ank + L.shin * Math.cos(s), 0], tk = trunk(47 * DEG);
      const t = bisect((t) => K[0] + L.thigh * Math.sin(t) + L.trunk * tk.up[0] - MID, -1.5, 0);
      const P = [K[0] + L.thigh * Math.sin(t), K[1] + L.thigh * Math.cos(t), 0], S = add(P, mul(tk.up, L.trunk));
      const hang = [S[0], S[1] - R + .009, 0], top = add(add(S, mul(tk.up, -0.24)), mul(tk.front, 0.15)); // lower ribs
      const c = add(mix(hang, top, u), [0.045 + 0.063 * Math.sin(Math.PI * u), 0, 0]); // clears the thighs on the way up
      return body({ P, ...tk, feet: feet(0.13), legPole: (s) => [1, 0, s * 0.07], hands: [add(c, [0, 0, 0.29]), add(c, [0, 0, -0.29])], armPole: (s) => [-tk.front[0], -tk.front[1], s * 0.5], headTilt: 0.2, kit: { type: "bar", c } });
    },
  },
  ohp: {
    name: "Overhead press", kitLabel: "Barbell", yaw: 0.8, el: 0.22, plates: 0.2,
    muscles: { delts: 1, triceps: 0.7, traps: 0.5, chest: 0.3, abs: 0.45, glutes: 0.3 },
    phases: [["Set", 0.5, 0, 0, 0.4, "Bar on the front of the shoulders, glutes tight."], ["Press", 1.1, 0, 1, 1, "Pull your chin back just enough for the bar to pass. Then move your head forward so it is under the bar."], ["Lockout", 0.4, 1, 1, 0.6, "Bar above the middle of your foot, lower ribs pulled in."], ["Lower", 1.5, 1, 0, 0.7, "Lower to the front of the shoulders."]],
    pose(u) {
      const k = -0.06 * (1 - u), t = trunk(k), P = [0, standingHip, 0], S = add(P, mul(t.up, L.trunk));
      const bot = add(add(S, mul(t.front, 0.13)), mul(t.up, 0.03)), top = [0.04, S[1] + Math.sqrt(R * R - (0.25 - L.shW) ** 2 - 0.0016) + .065, 0];
      const c = [u < 0.5 ? bot[0] : mix(bot[0], top[0], smooth(0.5, 1, u)), mix(bot[1], top[1], u), 0];
      return body({ P, ...t, feet: feet(0.13), legPole: (s) => [1, 0, s * 0.2], shoulderLift: .065 * u, hands: [add(c, [0, 0, 0.25]), add(c, [0, 0, -0.25])], armPole: (s) => mix([0.35, -1, s * 0.48], [0, -0.2, s], u), headTilt: -0.1 * (1 - smooth(0.4, 0.65, u)), kit: { type: "bar", c } });
    },
  },
  curl: {
    name: "Dumbbell curl", kitLabel: "Dumbbell", yaw: 0.9, el: 0.2,
    muscles: { biceps: 1, forearms: 0.6, delts: 0.15 },
    phases: [["Set", 0.4, 0, 0, 0.3, "Stand tall, shoulders back."], ["Curl", 1, 0, 1, 1, "Elbows stay at your sides."], ["Squeeze", 0.3, 1, 1, 0.9, "Squeeze at the top."], ["Lower", 1.8, 1, 0, 0.7, "Lower slowly to a full stretch."]],
    pose(u) {
      const P = [0, standingHip, 0], phi = (12 + 128 * u) * DEG;
      const hands = [];
      const b = body({
        P, ...trunk(0), feet: feet(0.13), legPole: (s) => [1, 0, s * 0.2], armPole: (s) => [-0.25, -1, s * 0.15],
        arm: (sh, s) => { const el = add(sh, mul(norm([0.11, -1, s * 0.25]), L.uarm)); const hand = add(el, mul(norm([Math.sin(phi), -Math.cos(phi), s * 0.17]), L.farm)); hands.push(hand); return [el, hand]; },
      });
      b.kit = { type: "db", at: hands, supinated: true };
      return b;
    },
  },
  pulldown: {
    name: "Lat pulldown", kitLabel: "Cable", yaw: .72, el: 0.24, gear: "station",
    muscles: { lats: 1, biceps: 0.6, traps: 0.45, delts: 0.3, forearms: 0.35 },
    phases: [["Set", 0.5, 0, 0, 0.4, "Thighs under the pad, chest up."], ["Pull", 1, 0, 1, 1, "Elbows down and back, bar to the upper chest."], ["Squeeze", 0.4, 1, 1, 0.9, "Hold for a moment."], ["Return", 1.8, 1, 0, 0.7, "Let your arms straighten under control."]],
    pose(u) {
      const t = trunk(-(8 + 8 * u) * DEG), P = [0, 0.607, 0], S = add(P, mul(t.up, L.trunk));
      const c = mix(add(S, [0.08, .583, 0]), add(add(S, mul(t.up, 0.05)), mul(t.front, 0.15)), u);
      return body({ P, ...t, shoulderLift: .09 * (1-u), feet: [{ ankle: [0.45, L.ank, 0.17] }, { ankle: [0.45, L.ank, -0.17] }], legPole: (s) => [0.2, 1, s * 0.2], hands: [add(c, [0, 0, 0.42]), add(c, [0, 0, -0.42])], armPole: (s) => [-0.4, -1, s * 0.9], kit: { type: "cable", c, pulley: [S[0] + 0.08, 2.2, 0] } });
    },
  },
  split: {
    name: "Split squat", drivingLeg:"right", kitLabel: "Dumbbell", yaw: 1.25, el: 0.25,
    muscles: { quads: 1, glutes: 0.9, adductors: 0.5, hamstrings: 0.3, calves: 0.3, abs: 0.3 },
    phases: [["Set", 0.5, 0, 0, 0.3, "Long stance, weight on the front foot."], ["Lower", 1.8, 0, 1, 0.8, "Torso upright, back knee straight down."], ["Bottom", 0.3, 1, 1, 1, "Back knee just above the floor."], ["Drive", 1, 1, 0, 1, "Press through the whole front foot to stand. Switch legs after the set."]],
    pose(u) {
      const t = trunk(4 * DEG), P = [mix(0, 0.04, u), mix(0.8, 0.5, u), 0], S = add(P, mul(t.up, L.trunk));
      const hands = [1, -1].map((s) => add(add(S, [0, 0, s * L.shW]), mul(norm([0.03, -1, s * 0.26]), R - 0.01))); // a little out from the thighs
      return body({ P, ...t, feet: [{ ankle: [0.36, L.ank, 0.11] }, { ankle: [-0.5, 0.1644, -0.11], toe: [-0.39, 0.0244, -0.11] }], legPole: (s) => (s > 0 ? [1, 0, 0.2] : [1, -0.3, 0]), hands, armPole: (s) => [-1, 0, s * 0.2], kit: { type: "db", at: hands } });
    },
  },
};

const api = {body, feet, trunk, standingHip, R, L, DEG, add, sub, mul, norm, len, mix, MOTIONS};
Object.assign(MOTIONS,bodyweightMotions(api), freeweightMotions(api), machineMotions(api), conditioningMotions(api), guideMotions(api), handMotions(api), footMotions(api), trunkMotions(api));

const liftingTargets = {
  split: ["vastLat vastMed vastInt gluteMax", "adduct hipAbd deepAbs grip", "https://barbend.com/split-squat/", "The front leg supplies most of the drive. Its lateral glutes help keep the pelvis level."],
  deadlift: ["gluteMax innerHam outerHam erector", "vastLat vastMed vastInt adduct lat upperTrap midTrap rhomboid deepAbs grip", "deadlift", "The quadriceps extend the knees, especially off the floor. The erectors resist spinal flexion. Only the long head of biceps femoris crosses the hip."],
  rdl: ["gluteMax innerHam outerHam", "adduct erector grip deepAbs", "dumbbell-romanian-deadlift", "Semitendinosus, semimembranosus and the long head of biceps femoris extend the hip. The short head of biceps femoris acts only at the knee."],
  bench: ["midPec upperPec frontDelt", "tricepsLong tricepsOuter tricepsDeep", "bench-press", "Both regions of pectoralis major act on the upper arm. The triceps extend the elbows."],
  dbChestPress: ["midPec upperPec frontDelt", "tricepsLong tricepsOuter tricepsDeep", "dumbbell-chest-press"],
  ohp: ["frontDelt tricepsLong tricepsOuter tricepsDeep", "sideDelt upperTrap lowerTrap serratus deepAbs rectusAbs oblique gluteMax", "overhead-press", "The triceps extend the elbows. Serratus anterior and the trapezius help rotate the shoulder blades upward."],
  dbShoulderPress: ["frontDelt tricepsLong tricepsOuter tricepsDeep", "sideDelt upperTrap lowerTrap serratus deepAbs", "dumbbell-shoulder-press"],
  row: ["lat midTrap rhomboid rearDelt", "teres biceps bicepsShort brachialis grip erector deepAbs", "barbell-row"],
  dbRow: ["lat midTrap rhomboid", "rearDelt teres biceps bicepsShort brachialis grip erector deepAbs", "https://barbend.com/bent-over-row/", "The elbows travel close to the body. Keep the torso steady as the upper arms draw back."],
  cableRow: ["lat midTrap rhomboid", "rearDelt teres biceps bicepsShort brachialis grip", "cable-wide-grip-seated-row"],
  pulldown: ["lat", "teres midTrap lowerTrap rhomboid biceps bicepsShort brachialis rearDelt grip", "lat-pulldown-with-pronated-grip"],
  pullUp: ["lat", "teres midTrap lowerTrap rhomboid biceps bicepsShort brachialis rearDelt grip deepAbs", "pull-up", "The lats draw the upper arms toward the ribs. The elbow flexors bend the elbows while the trapezius and rhomboids help control the shoulder blades."],
  curl: ["biceps bicepsShort brachialis", "brachioradialis grip", "dumbbell-curl", "The palms stay up during this curl. Both biceps heads and brachialis flex the elbows."],
  cableCurl: ["biceps bicepsShort brachialis", "brachioradialis grip", "cable-curl-with-bar"],
  hammerCurl: ["brachialis brachioradialis biceps bicepsShort", "grip", "hammer-curl", "The palms face each other. Brachioradialis flexes the elbow while the finger flexors hold the weight."],
  lateralRaise: ["sideDelt", "cuffTop frontDelt upperTrap lowerTrap serratus", "dumbbell-lateral-raise"],
  frontRaise: ["frontDelt", "sideDelt upperPec upperTrap lowerTrap serratus", "dumbbell-front-raise"],
  reverseFly: ["rearDelt", "midTrap rhomboid cuffBack erector", "reverse-dumbbell-flyes"],
  pushdown: ["tricepsLong tricepsOuter tricepsDeep", "grip", "tricep-pushdown-with-bar"],
  dbTricepsExtension: ["tricepsLong tricepsOuter tricepsDeep", "grip", "dumbbell-lying-triceps-extension"]
};
for (const [key, [primary, support, source, note]] of Object.entries(liftingTargets)) {
  const motion = MOTIONS[key];
  motion.targetRoles = {primary: primary.split(" "), support: support.split(" ")};
  motion.exerciseSource = source.startsWith("https://") ? source : "https://www.strengthlog.com/" + source + "/";
  if (note) motion.roleNote = note;
}

const squatSupport = {
  "Control the hips and knees": ["rectusFem", "hipAbd", "innerHam", "outerHam"],
  "Brace the trunk": ["erector", "lumbar", "rectusAbs", "oblique", "deepAbs"],
  "Steady the ankles and feet": ["soleus", "gastroc", "shin", "arch"]
};
for (const [key, extraGroup, extraTargets] of [
  ["squat", "Secure the bar", ["upperTrap", "midTrap", "rhomboid", "grip"]],
  ["dbSquat", "Carry the dumbbells", ["upperTrap", "grip"]],
  ["airSquat", "Reach forward for balance", ["frontDelt"]]
]) {
  const m = MOTIONS[key];
  m.supportGroups = {...squatSupport, [extraGroup]: extraTargets};
  m.targetRoles = {primary: ["vastLat", "vastMed", "vastInt", "gluteMax", "adduct"], support: Object.values(m.supportGroups).flat()};
  m.roleNote = "The three vasti extend the knees. Rectus femoris also helps at the knee, but crosses the hip as well. Gluteus maximus and the hip-extending fibers of adductor magnus help you rise from depth. The inner-thigh highlight approximates that region. Hamstrings help steady the knees. The soleus controls forward shin travel as you descend.";
  m.biomechanicsSource = "https://pubmed.ncbi.nlm.nih.gov/20182386/";
}
MOTIONS.squat.exerciseSource = "https://www.strengthlog.com/squat/";
MOTIONS.dbSquat.exerciseSource = "https://www.strengthlog.com/dumbbell-squat/";

// Where in the rep a moment falls: phase, progress u (0 = start position), and effort.
export function timeline(m, sec) {
  const T = m.phases.reduce((n, p) => n + p[1], 0);
  let t = ((sec % T) + T) % T, start = 0;
  for (let i = 0; i < m.phases.length; i++) {
    const [name, dur, from, to, effort, cue] = m.phases[i];
    if (t <= start + dur || i === m.phases.length - 1) {
      const p = Math.min(1, (t - start) / dur), e = m.linear ? p : p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2;
      const prev = m.phases[(i + m.phases.length - 1) % m.phases.length][4];
      return { i, name, cue, dur, p, t, T, u: from + (to - from) * e, effort: mix(prev, effort, Math.min(1, p * 3)) };
    }
    start += dur;
  }
}

export const MUSCLE_NAMES = { quads: "Quads", glutes: "Glutes", hamstrings: "Hamstrings", adductors: "Adductors", calves: "Calves", lowerBack: "Lower back", abs: "Core", chest: "Chest", lats: "Lats", traps: "Upper back", delts: "Shoulders", biceps: "Biceps", triceps: "Triceps", forearms: "Forearms" };
export { DEG, add, sub, mul, dot, cross, len, norm, mix };
