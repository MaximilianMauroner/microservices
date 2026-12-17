import { MOTIONS } from "./motion.js";

export const DEMAND_COLORS = ["#717982", "#fff1a8", "#ffb52e", "#f36a1c", "#cc341b"];
/** The demand step from 0 (minimal) to 4 (very high), one per color in DEMAND_COLORS. */
export const demandLevel = value => Math.round(Math.max(0, Math.min(1, value)) * 4);

const motionKeys = new Map(Object.entries(MOTIONS).map(([key, motion]) => [motion, key]));

// Qualitative teaching curves. Each row samples equal intervals of the pose parameter.
// Sharing a curve means the exercises share that resistance pattern.
const squat = [.20, .44, .69, .87, .92];
const chestPress = [.30, .56, .74, .92, .85];
const overheadPress = [.50, .85, .90, .68, .42];
const raise = [.22, .45, .70, .86, .92];
const row = [.28, .52, .74, .87, .84];
const curl = [.22, .58, .88, .90, .60];
const band = [.22, .38, .57, .73, .84];
const gentle = [.08, .22, .38, .50, .58];

const positionCurves = {
  squat, dbSquat: squat, split: squat, reverseLunge: [.14, .31, .54, .79, .90],
  airSquat: [.14, .31, .51, .68, .75],
  bench: chestPress, dbChestPress: chestPress, pushup: chestPress,
  ohp: overheadPress, dbShoulderPress: overheadPress,
  row, dbRow: row, cableRow: [.45, .58, .74, .84, .79],
  curl, hammerCurl: curl, cableCurl: [.50, .73, .85, .72, .54],
  lateralRaise: raise, frontRaise: raise, reverseFly: raise,
  pulldown: [.36, .65, .84, .91, .77], pullUp: [.40, .67, .85, .95, .85],
  rdl: [.23, .45, .71, .86, .92],
  deadlift: [.26, .90, .94, .73, .38],
  gluteBridge: [.12, .48, .68, .78, .82],
  dbTricepsExtension: [.26, .55, .77, .88, .86],
  pushdown: [.57, .85, .90, .74, .55],
  levator: [.41, .61, .76, .81, .77],
  pecMinor: [.51, .64, .73, .81, .78],
  rectusFem: [.29, .51, .73, .84, .86],
  sartorius: [.25, .48, .61, .65, .64],
  hipRot: band, cuffFront: band, ankleSide: band, fingerExt: band,
  cuffBack: [.83, .87, .83, .68, .52],
  oblique: [.40, .61, .76, .82, .85],
  wristFlex: [.72, .81, .83, .77, .66], wristExt: [.69, .78, .82, .80, .72],
  pronation: [.18, .40, .59, .74, .81],
  arch: gentle, neck: gentle, neckBack: gentle,
};

function sample(values, position) {
  const end = values.length - 1;
  const x = Math.max(0, Math.min(1, position)) * end;
  const i = Math.min(end - 1, Math.floor(x));
  return values[i] + (values[i + 1] - values[i]) * (x - i);
}

const abs = new Set(["rectusAbs", "deepAbs", "oblique"]);
const quads = new Set(["vastLat", "vastMed", "vastInt"]);
const scapular = new Set(["serratus", "upperTrap", "lowerTrap"]);
const chestPresses = new Set(["bench", "dbChestPress", "pushup"]);
const overheadPresses = new Set(["ohp", "dbShoulderPress"]);
const hingedRows = new Set(["row", "dbRow", "reverseFly"]);
const elbowExtensors = new Set(["tricepsLong", "tricepsOuter", "tricepsDeep"]);

// Heel strike, weight acceptance, midstance, push-off, toe-off, then swing to next strike.
// Stance occupies 60% of the walking pose and 40% of the jogging pose.
const gaitCurves = {
  calf: [.22, .32, .48, .83, .34, .08, .08, .12, .22],
  extensor: [.63, .82, .43, .18, .13, .09, .11, .33, .63],
  hipFlex: [.13, .11, .13, .24, .66, .77, .43, .18, .13],
  hipAbd: [.45, .70, .61, .42, .20, .15, .15, .25, .45],
  hamstring: [.53, .49, .23, .18, .20, .22, .32, .70, .53],
  ankleFlex: [.64, .41, .12, .10, .24, .60, .53, .60, .64],
};
function gait(key, id, side, u) {
  const stride = (u + (side === "left" ? .5 : 0)) % 1;
  const stance = key === "jog" ? .40 : .60;
  const progress = stride <= stance ? .5 * stride / stance : .5 + .5 * (stride - stance) / (1 - stance);
  const curve = id === "soleus" || id === "gastroc" ? gaitCurves.calf :
    quads.has(id) || id === "gluteMax" ? gaitCurves.extensor :
    id === "innerHam" || id === "outerHam" ? gaitCurves.hamstring :
    id === "shin" || id === "dorsiflex" ? gaitCurves.ankleFlex : gaitCurves[id];
  return sample(curve, progress) * (key === "jog" ? 1.08 : .86);
}

const jackCalf = [.51, .86, .45, .12, .51];
const jackLeg = [.60, .73, .26, .14, .60];
const jackOpen = [.21, .28, .64, .76, .26];
const jackClose = [.26, .22, .19, .22, .21];
function jumpingJack(id, u) {
  const half = (u * 2) % 1;
  if (id === "gastroc" || id === "soleus") return sample(jackCalf, half);
  if (quads.has(id) || id === "gluteMax") return sample(jackLeg, half);
  if (id === "hipAbd") return sample(u < .5 ? jackOpen : jackClose, half);
  if (id === "adduct") return sample(u < .5 ? jackClose : jackOpen, half) * .79;
  const angle = .16 + 1.395 * (1 - Math.cos(2 * Math.PI * u - .55));
  return (.23 + .59 * Math.sin(angle)) * (scapular.has(id) ? .73 : 1);
}

// Offset is the standing demand. The second value scales the movement-dependent load.
const squatSupportDemand = {
  rectusFem:[.12,.40], hipAbd:[.17,.36], innerHam:[.12,.23], outerHam:[.12,.23],
  erector:[.24,.52], lumbar:[.20,.34], rectusAbs:[.14,.14], oblique:[.20,.23], deepAbs:[.22,.24],
  soleus:[.14,.50], gastroc:[.13,.22], shin:[.11,.14], arch:[.19,.13],
  upperTrap:[.37,.06], midTrap:[.31,.05], rhomboid:[.30,.05], grip:[.23,.02], frontDelt:[.08,.32]
};

function lift(key, m, info, id, primary) {
  const { u, p, i } = info;
  const phase = m.phases[i];
  let curve = positionCurves[key];
  if (key === "deadlift" && quads.has(id)) curve = [.25, .80, .58, .34, .22];
  if (chestPresses.has(key) && elbowExtensors.has(id)) curve = [.36, .70, .88, .83, .65];
  if (overheadPresses.has(key) && elbowExtensors.has(id)) curve = [.38, .63, .86, .80, .49];
  if (overheadPresses.has(key) && scapular.has(id)) curve = [.29, .50, .68, .83, .85];
  if (key === "pushup" && id === "serratus") curve = [.87, .75, .68, .64, .60];
  let value = sample(curve, u);
  if (phase[2] !== phase[3]) value += (phase[4] - .75) * .25 * Math.sin(Math.PI * p) ** 2;
  if ((key === "squat" || key === "dbSquat" || key === "airSquat") && !primary) {
    const [standing, moving] = squatSupportDemand[id];
    if (key === "dbSquat" && id === "grip") return .47;
    const supportLoad = key === "airSquat" ? .76 : 1;
    return supportLoad * (standing + moving * value);
  }
  if (id === "grip") return key === "deadlift" ? .24 + value * .35 : key === "pullUp" ? .67 : .44;
  if (abs.has(id) && !primary) return .31 + .21 * value;
  if (id === "erector" && hingedRows.has(key)) return .54;
  return value * (primary ? 1 : .72);
}

export function demandAt(m, info, id, side) {
  const primary = m.targetRoles.primary.includes(id);
  if (!primary && !m.targetRoles.support.includes(id)) return 0;
  const activeSide = m.targetSides?.[id] || (m.workingRight ? "right" : null);
  if ((activeSide === "right" || activeSide === "left") && side !== activeSide) return 0;
  const key = motionKeys.get(m), u = info.u;
  if (key === "walk" || key === "jog") return gait(key, id, side, u);
  if (key === "lumbar") {
    if (id === "hipAbd") return gait("walk", id, side, u);
    if (id === "grip") return .55;
    return (primary ? .73 : .46) - .06 * Math.cos(2 * Math.PI * u);
  }
  if (key === "march") {
    const swing = Math.sin(2 * Math.PI * u) * (side === "right" ? 1 : -1);
    if (id === "deepAbs") return .40;
    if (id === "hipAbd") return .25 + .36 * Math.max(0, -swing);
    return .17 + (primary ? .63 : .37) * Math.max(0, swing);
  }
  if (key === "jumpingJack") return jumpingJack(id, u);
  if (key === "plank") return primary ? .76 : .48;
  if (key === "breathing" || key === "pelvic") {
    // A gentle lift: the pelvic floor and the deep abs work together as the breath leaves.
    if (id === "pelvic") return .10 + .42 * u;
    if (id === "deepAbs") return .10 + .30 * u;
    if (key === "breathing" && info.i === 0) return .12;
    const inhaling = key === "breathing" ? info.i === 1 : info.i === 0;
    return .12 + (inhaling ? (primary ? .66 : .42) : .05) * Math.sin(Math.PI * info.p) ** 2;
  }
  let value = lift(key, m, info, id, primary);
  if (m.drivingLeg && side !== m.drivingLeg && (primary || id === "hipAbd")) {
    value *= .49;
    if (key === "reverseLunge") value *= .28 + .72 * Math.min(1, u / .44);
  }
  return Math.max(0, Math.min(1, value));
}
