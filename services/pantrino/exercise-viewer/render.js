import { handPose, handGear } from "./hand-training.js";
import { footPose, footGear } from "./foot-training.js";
import { trunkPose, trunkGear } from "./trunk-training.js";
import { guideEquipment } from "./guide-motions.js";
import { TARGET_MASKS } from "./target-masks.js";
const targetNumbers=Object.fromEntries(Object.keys(TARGET_MASKS).map((k,i)=>[k,i+1]));
import { cableStation, pullupRack } from "./machines.js";
// Renders exercises on one shared, rigged body. Each exercise only supplies joint targets
// (motion.js); the skeleton is aimed at them every frame. Muscles are drawn by the GPU (muscles.js).
import { poseContacts } from "./pose-contacts.js";
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import { MOTIONS, MUSCLE_NAMES, timeline, L, DEG, add, sub, mul, norm, len, mix } from "./motion.js";
import { demandAt, demandLevel, DEMAND_COLORS } from "./demand.js";
import { bodyMaterial, SHADER_MUSCLES, demandRampGLSL, setDemandColor } from "./muscles.js";

const V = (a) => new THREE.Vector3(a[0], a[1], a[2]);
const A = (v) => [v.x, v.y, v.z];
const FWD = [1, 0, 0], UPW = [0, 1, 0];

// Rotation that takes basis (dir, hint) to world axes; used to carry a bone from bind to target.
const basisQ = (dir, hint) => {
  const y = norm(dir), x = norm(sub(hint, mul(y, y[0] * hint[0] + y[1] * hint[1] + y[2] * hint[2]))), z = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(V(x), V(y), V(z)));
};

// The body ships gzipped; browsers unpack it natively.
async function gunzip(bytes) {
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

function cameraViews(m){
  const {up,front}=m.pose(0);
  const sideLying=Math.abs(front[2])>.9;
  const facing=sideLying?Math.atan2(front[2],front[0]):0;
  const lyingFlat=Math.abs(up[0])>.94 && Math.abs(front[1])>.9;
  return {
    "3/4":{label:"angle",yaw:m.yaw,el:m.el},
    Side:{label:sideLying?(up[0]*Math.cos(facing+Math.PI/2)>0?"head":"foot"):"side",yaw:m.sideYaw??facing+Math.PI/2,el:0},
    Front:{label:lyingFlat?(up[0]>0?"head":"foot"):"front",yaw:facing,el:0},
    Back:{label:lyingFlat?(up[0]>0?"foot":"head"):"back",yaw:facing+Math.PI,el:0}
  };
}
function targetSide(m,key){
  if(m.drivingLeg && m.targetRoles?.primary.includes(key))return m.drivingLeg+"-lead";
  return m.targetSides?.[key] || (m.workingRight?"right":"both");
}
// teal: true draws the equipment in the Train teal for dark tiles; the default is gym black for light tiles.
// grid: false leaves out the floor grid, for a plain studio tile.
export async function createFigures(gzBody, { teal = false, grid: showGrid = true, editable = false } = {}) {
  const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(await gunzip(gzBody), "");
  const model = gltf.scene;
  model.updateMatrixWorld(true);
  // No mesh uses the female skin; setBody() swaps it in (optimize-athlete.mjs adds it).
  const femaleSkin = (await gltf.parser.getDependencies("material")).find((m) => m.name === "MakeHuman Skin female")?.map ?? null;
  // The skin gets the muscle shader; hair, eyes and brows keep their own materials. Bind space is
  // taken before the model is turned, so muscle regions stay in T-pose metres.
  const mats = [], footDemand={value:new THREE.Vector2(-1,-1)};
  let skin = null;
  model.traverse((o) => {
    if (!o.isSkinnedMesh) return;
    o.castShadow = true; o.frustumCulled = false;
    const isSkin = o.material.name === "MakeHuman Skin";
    if (o.material.alphaTest > 0) o.material.alphaToCoverage = true;
    if(o.name==="shoes05"){
      o.material=o.material.clone();
      o.material.onBeforeCompile=shader=>{
        shader.uniforms.uFootDemand=footDemand;
        shader.vertexShader=shader.vertexShader.replace("#include <common>","#include <common>\nvarying vec3 vFoot;").replace("#include <begin_vertex>","#include <begin_vertex>\nvFoot=position;");
        shader.fragmentShader=shader.fragmentShader
          .replace("#include <common>",`#include <common>
uniform vec2 uFootDemand;
varying vec3 vFoot;
${demandRampGLSL}`)
          .replace("#include <color_fragment>",`#include <color_fragment>
float archDemand=vFoot.x<0.?uFootDemand.x:uFootDemand.y;
if(archDemand!=-1.){
  float area=(1.-smoothstep(.065,.100,vFoot.y))*smoothstep(-.105,-.065,vFoot.z);
  vec3 color=archDemand<0.?vec3(.81,.86,.87):demandColor(archDemand);
  diffuseColor.rgb=mix(diffuseColor.rgb,color,smoothstep(.15,.55,area));
}`);

      };
    }
    if (!isSkin) return;
    o.material = bodyMaterial({ map: o.material.map, normalMap: o.material.normalMap });
    mats.push(o.material);
    skin = o;
  });
  model.rotation.y = Math.PI / 2; // model faces +Z; exercises face +X
  model.updateMatrixWorld(true);
  // The rig code uses descriptive names; the body uses the Unreal-style skeleton (thigh_l, hand_r...).
  const PART = { UpLeg: "thigh", Leg: "calf", Foot: "foot", ToeBase: "ball", Arm: "upperarm", ForeArm: "lowerarm", Hand: "hand" };
  const boneName = (n) => {
    if (n === "Hips") return "pelvis";
    if (n === "Neck") return "neck_01";
    const [, side, rest] = n.match(/^(Left|Right)(.*)$/) ?? [, null, n];
    if (!side) return n;
    const s = side === "Left" ? "_l" : "_r", finger = rest.match(/^Hand(Index|Middle|Ring|Pinky|Thumb)(\d)$/);
    return finger ? `${finger[1].toLowerCase()}_0${finger[2]}${s}` : PART[rest] + s;
  };
  const bone0 = (o, n) => o.getObjectByName(boneName(n));
  const wp = (o) => A(o.getWorldPosition(new THREE.Vector3()));

  // Bind-pose record per bone, so a bone can be turned from its bind direction to a target.
  function rig(root) {
    const bone = (n) => bone0(root, n);
    root.updateMatrixWorld(true);
    const rec = (n, childN, hint) => { const b = bone(n); return { b, q: b.getWorldQuaternion(new THREE.Quaternion()), d: sub(wp(bone(childN)), wp(b)), h: hint }; };
    const mid = (a, b) => mul(add(wp(bone(a)), wp(bone(b))), 0.5);
    const hipMid = mid("LeftUpLeg", "RightUpLeg"), shMid = mid("LeftArm", "RightArm");
    const r = { root, hips: { b: bone("Hips"), q: bone("Hips").getWorldQuaternion(new THREE.Quaternion()), d: sub(shMid, hipMid), h: FWD, off: sub(wp(bone("Hips")), hipMid) }, neck: rec("Neck", "Head", FWD), side: {} };
    r.chest = bone("spine_02");
    r.chestRest = r.chest.quaternion.clone();
    r.upperChest = bone("spine_03");
    r.upperChestRest = r.upperChest.quaternion.clone();
    // Exercise side +1 is +z. The model's right side ends up at +z after turning it to face +X.
    for (const [s, n] of [[1, "Right"], [-1, "Left"]]) {
      r.side[s] = {
        up: rec(n + "UpLeg", n + "Leg", FWD), leg: rec(n + "Leg", n + "Foot", FWD), foot: rec(n + "Foot", n + "ToeBase", UPW),
        arm: rec(n + "Arm", n + "ForeArm", [-1, 0, 0]), fore: rec(n + "ForeArm", n + "Hand", [-1, 0, 0]),
        fingers: ["Index", "Middle", "Ring", "Pinky"].flatMap((f) => [1, 2, 3].map((k) => bone(n + "Hand" + f + k))), sign: s,
      };
      // Hand frame at bind: f along the fingers, h along the knuckles (index to pinky), palm = the
      // side the palm faces (down in the T-pose). The thumb is aimed in this frame.
      const o = r.side[s], hand = bone(n + "Hand"), h = norm(sub(wp(o.fingers[9]), wp(o.fingers[0]))), f = norm(sub(wp(o.fingers[3]), wp(hand)));
      const c = [f[1] * h[2] - f[2] * h[1], f[2] * h[0] - f[0] * h[2], f[0] * h[1] - f[1] * h[0]];
      o.roll = root.getObjectByName("forearm_roll_" + (s > 0 ? "r" : "l"));
      o.clavicle = o.arm.b.parent;
      o.clavicleRest = o.clavicle.quaternion.clone();
      o.wristRestInverse = hand.quaternion.clone().invert();
      o.foreAxis = hand.position.clone().normalize();
      o.standingAnkleHeight = wp(o.foot.b)[1];
      o.foreRest = o.fore.b.quaternion.clone();
      o.handFrame = { b: hand, q: hand.getWorldQuaternion(new THREE.Quaternion()), d: f, h };
      const gripBasis = new THREE.Matrix4().lookAt(V(h), new THREE.Vector3(), V(f));
      o.dumbbellGrip = o.handFrame.q.clone().invert().multiply(new THREE.Quaternion().setFromRotationMatrix(gripBasis));
      o.handRest = [];
      hand.traverse(joint => { if (joint.isBone) o.handRest.push([joint, joint.quaternion.clone()]); });
      o.hand = hand; o.palmSign = c[1] < 0 ? 1 : -1;
      o.thumb = [rec(n + "HandThumb1", n + "HandThumb2", h), rec(n + "HandThumb2", n + "HandThumb3", h)];
      // Hip helper (glute_l, glute_r): follows half of the thigh's turn from the pelvis, so buttock skin keeps its volume.
      const glute = root.getObjectByName("glute_" + (s > 0 ? "r" : "l"));
      if (glute) o.glute = { b: glute, origin: glute.position.clone(), rest: glute.quaternion.clone(), pelvis: r.hips.q.clone().invert(), thigh: o.up.q.clone().invert() };
    }
    root.traverse(mesh => {
      if (mesh.morphTargetDictionary?.biceps_l !== undefined) r.armSkin = mesh;
    });
    return r;
  }
  function aim(r, dir, hint) {
    const q = basisQ(dir, hint).multiply(basisQ(r.d, r.h).invert()).multiply(r.q);
    r.b.quaternion.copy(r.b.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(q));
    r.b.updateMatrixWorld(true);
  }
  // Two-bone IK from the model's own shoulder or hip, then aim both bones.
  function limb(upper, lower, target, pole, l1, l2, rackGrip = false) {
    const a = wp(upper.b), d = sub(target, a), dist = Math.min(Math.max(len(d), 1e-4), l1 + l2 - 1e-4), dir = norm(d);
    const cosA = (l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist), sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
    const p = norm(sub(pole, mul(dir, dir[0] * pole[0] + dir[1] * pole[1] + dir[2] * pole[2])));
    const mid = add(add(a, mul(dir, l1 * cosA)), mul(p, l1 * sinA));
    const thigh = sub(mid, a), shin = sub(add(a, mul(dir, dist)), mid);
    // The bend plane stays defined when a limb segment points straight at its pole.
    const hinge = V(dir).cross(V(p)).normalize();
    aim(upper, thigh, rackGrip ? pole : A(hinge.clone().cross(V(thigh))));
    aim(lower, shin, rackGrip ? pole : A(hinge.cross(V(shin))));
  }
  // Fingers bend about their local X axis on both hands. The thumb wraps the handle from the other
  // side: out of the palm first, then forward over the fingers.
  const xAxis = new THREE.Vector3(1, 0, 0), tmpQ = new THREE.Quaternion();
  function grip(s, amount) {
    s.fingers.forEach((f, i) => f.quaternion.copy(f.userData.bind ??= f.quaternion.clone()).multiply(tmpQ.setFromAxisAngle(xAxis, amount * [1.05, 1.7, 1.05][i % 3])));
    s.hand.updateMatrixWorld(true);
    const h = norm(sub(wp(s.fingers[9]), wp(s.fingers[0]))), f = norm(sub(wp(s.fingers[3]), wp(s.hand)));
    const palm = mul([f[1] * h[2] - f[2] * h[1], f[2] * h[0] - f[0] * h[2], f[0] * h[1] - f[1] * h[0]], s.palmSign);
    const dir = (a, b, c) => norm(add(add(mul(palm, a), mul(f, b)), mul(h, c)));
    aim(s.thumb[0], dir(0.8, 0.35, 0.2), h);
    aim(s.thumb[1], dir(0.35, 0.9, 0.25), h);
  }
  function turnBone(bone, direction) {
    const from = V(wp(bone.children[0])).sub(V(wp(bone))).normalize();
    const turn = new THREE.Quaternion().setFromUnitVectors(from, V(direction).normalize());
    const world = turn.multiply(bone.getWorldQuaternion(new THREE.Quaternion()));
    bone.quaternion.copy(bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(world));
    bone.updateMatrixWorld(true);
  }
  function wrapFinger(bone, bar, clockwise, across = 0) {
    const p = sub(wp(bone), bar), distance = Math.hypot(p[0], p[1]);
    const tangent = Math.min(1, 0.019 / Math.max(distance, 1e-5));
    const inward = -Math.sqrt(1 - tangent * tangent);
    turnBone(bone, [inward * p[0] + clockwise * tangent * p[1],
      inward * p[1] - clockwise * tangent * p[0], across * distance]);
  }
  function gripBar(side, arm, body) {
    for (const [joint, rest] of side.handRest) joint.quaternion.copy(rest);
    side.hand.updateMatrixWorld(true);
    const turn = body.kit.underhand ? -1 : 1;
    const bar = arm.hand, across = [0, 0, arm.side * turn];
    const forearm = sub(bar, arm.el);
    const along = body.kit.backRack ? body.up : norm([forearm[0], forearm[1], 0]);
    const front = [along[1] * turn, -along[0] * turn, 0];
    const palm = body.kit.backRack ? norm(sub(bar, arm.el)) : along;
    const knuckle = add(add(bar, mul(along, .019)), mul(front, -.019));
    aim(side.handFrame, palm, across);
    const wrist = sub(knuckle, sub(wp(side.fingers[3]), wp(side.hand)));
    limb(side.arm, side.fore, wrist, arm.pole, len(side.arm.d), len(side.fore.d), body.kit.backRack);
    aim(side.handFrame, palm, across);
    // The distal forearm follows pronation. Wrist flexion stays in the hand.
    const wristRotation = side.hand.quaternion.clone().multiply(side.wristRestInverse);
    const twist = side.foreAxis.clone().multiplyScalar(side.foreAxis.dot(new THREE.Vector3(wristRotation.x, wristRotation.y, wristRotation.z)));
    side.roll.quaternion.set(twist.x, twist.y, twist.z, wristRotation.w).normalize();
    for (const bone of side.fingers) wrapFinger(bone, bar, turn);
    const thumb = side.thumb[0].b;
    const index = wp(side.fingers[0]);
    const pad = add(add(bar, mul(front, .008)), mul(along, -.023));
    pad[2] = index[2] - arm.side * turn * .008;
    turnBone(thumb, sub(pad, wp(thumb)));
    wrapFinger(thumb.children[0], bar, -turn, turn * arm.side * .60);
    wrapFinger(thumb.children[0].children[0], bar, -turn, turn * arm.side * .85);
  }
  // Hip helper drive. With D a bone's world turn from bind, the hip turn is X = Dpelvis⁻¹·Dthigh (bind
  // frame). The helper, bound in the pelvis's frame, takes half of X: local = pelvisBind⁻¹·½X·pelvisBind.
  const half = new THREE.Quaternion(), turnP = new THREE.Quaternion(), turnT = new THREE.Quaternion();
  function correctHip(r, s) {
    const g = s.glute; if (!g) return;
    r.hips.b.getWorldQuaternion(turnP).multiply(g.pelvis);
    s.up.b.getWorldQuaternion(turnT).multiply(g.thigh);
    turnT.premultiply(half.copy(turnP).invert());
    half.identity().slerp(turnT, 0.5);
    g.b.quaternion.copy(g.pelvis).multiply(half).multiply(r.hips.q).multiply(g.rest);
    const towardKnee = V(wp(s.leg.b)).sub(V(wp(s.up.b))).normalize();
    const trunk = V(r.hips.d).normalize().applyQuaternion(turnP);
    const bend = THREE.MathUtils.smoothstep(towardKnee.dot(trunk), -.65, .55);
    const inward = trunk.add(towardKnee).normalize().multiplyScalar(.054 * bend);
    const parent = g.b.parent;
    g.b.position.copy(parent.worldToLocal(parent.localToWorld(g.origin.clone()).add(inward)));
    g.b.updateMatrixWorld(true);
  }
  function updateHipCorrectives(r) {
    correctHip(r, r.side[-1]);
    correctHip(r, r.side[1]);
  }
  function updateElbowCorrectives(r) {
    const mesh = r.armSkin;
    if (!mesh) return;
    for (const [side, suffix] of [[1, "r"], [-1, "l"]]) {
      const arm = r.side[side];
      const elbow = V(wp(arm.fore.b));
      const upper = elbow.clone().sub(V(wp(arm.arm.b))).normalize();
      const lower = V(wp(arm.hand)).sub(elbow).normalize();
      const flexion = upper.angleTo(lower);
      mesh.morphTargetInfluences[mesh.morphTargetDictionary["biceps_" + suffix]] =
        THREE.MathUtils.smoothstep(flexion, .52, 2.35);
    }
  }
  const poseTools={THREE,limb,aim,grip,wp,turnBone,add,sub,norm,mul};
  function pose(r, b) {
    const R = basisQ(b.up, b.front).multiply(basisQ(r.hips.d, r.hips.h).invert());
    r.hips.b.position.copy(r.hips.b.parent.worldToLocal(V(b.P).add(V(r.hips.off).applyQuaternion(R))));
    r.hips.b.quaternion.copy(r.hips.b.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(R.clone().multiply(r.hips.q)));
    r.hips.b.updateMatrixWorld(true);
    r.chest.quaternion.copy(r.chestRest);
    if (b.chestYaw) {
      const axis = V(b.up).applyQuaternion(r.chest.parent.getWorldQuaternion(new THREE.Quaternion()).invert());
      r.chest.quaternion.premultiply(tmpQ.setFromAxisAngle(axis, b.chestYaw));
    }
    r.upperChest.quaternion.copy(r.upperChestRest);
    if (b.thoracicFlexion) {
      const axis = V(b.front).cross(V(b.up)).normalize();
      for(const joint of [r.chest,r.upperChest]){
        const local = axis.clone().applyQuaternion(joint.parent.getWorldQuaternion(new THREE.Quaternion()).invert());
        joint.quaternion.premultiply(tmpQ.setFromAxisAngle(local,b.thoracicFlexion*.5));
        joint.updateMatrixWorld(true);
      }
    }
    r.chest.updateMatrixWorld(true);
    aim(r.neck, sub(b.head, b.S), b.headFront || b.front);
    for (const l of b.legs) { const s = r.side[l.side]; limb(s.up, s.leg, l.ankle, l.pole, L.thigh, L.shin); aim(s.foot, sub(l.toe, l.ankle), b.footUp || UPW); }
    updateHipCorrectives(r);
    for (const a of b.arms) {
      const s = r.side[a.side];
      s.clavicle.quaternion.copy(s.clavicleRest);
      const elevation = Math.max(0, V(sub(a.hand, a.sh)).dot(V(b.up)));
      if (b.clavicleAngle || elevation > .10) {
        const axis = V(b.front).applyQuaternion(s.clavicle.parent.getWorldQuaternion(new THREE.Quaternion()).invert());
        s.clavicle.quaternion.premultiply(tmpQ.setFromAxisAngle(axis, -a.side * (b.clavicleAngle || Math.min(.26, (elevation - .10) * .55))));
      }
      s.clavicle.updateMatrixWorld(true);
      if ((b.kit.type === "none" && !b.kit.handleGrip) || (b.kit.loadSide && b.kit.loadSide!==a.side)) {
        s.roll.quaternion.identity();
        for (const [joint, rest] of s.handRest) joint.quaternion.copy(rest);
        limb(s.arm, s.fore, a.hand, a.pole, len(s.arm.d), len(s.fore.d));
        if (b.relaxedHands) {
          for (const [i, finger] of s.fingers.entries()) {
            finger.rotateX([.27,.33,.15][i % 3]);
          }
        }
        if (b.kit.palmDirection) {
          aim(s.handFrame, b.kit.palmDirection, [0, 0, a.side]);
          const spread = norm(add(b.kit.palmDirection, [0, .13, -.8*a.side]));
          for (const thumb of s.thumb) aim(thumb, spread, UPW);
        }
        continue;
      }
      if (b.kit.type !== "db" && !b.kit.handleGrip) {
        gripBar(s, a, b);
        continue;
      }
      s.roll.quaternion.identity();
      for (const [joint, rest] of s.handRest) joint.quaternion.copy(rest);
      s.hand.updateMatrixWorld(true);
      if (b.kit.supinated) {
        aim(s.arm, sub(a.el, a.sh), [-1, 0, 0]);
        const axis = norm(sub(a.hand, a.el));
        s.fore.b.quaternion.copy(s.foreRest);
        s.fore.b.updateMatrixWorld(true);
        turnBone(s.fore.b, axis);
        const along = V(axis);
        const knuckles = V(sub(wp(s.fingers[9]), wp(s.fingers[0]))).projectOnPlane(along).normalize();
        const target = V([0, 0, -a.side]).projectOnPlane(along).normalize();
        const angle = Math.atan2(along.dot(new THREE.Vector3().crossVectors(knuckles, target)), knuckles.dot(target));
        s.roll.quaternion.setFromAxisAngle(s.hand.position.clone().normalize(), angle);
        s.hand.quaternion.premultiply(s.roll.quaternion);
        s.fore.b.updateMatrixWorld(true);
      } else {
        const target=a.gripOffset ? add(wp(s.arm.b),a.gripOffset) : a.hand;
        limb(s.arm, s.fore, target, a.pole, L.uarm, L.farm);
      }
      grip(s, b.kit.gripClosure ?? 0.95);
    }
    handPose(r,b,poseTools);
    footPose(r,b,poseTools);
    trunkPose(r,b,poseTools);
    r.root.updateMatrixWorld(true);
    updateElbowCorrectives(r);
  }

  // Neutral studio light with a soft real shadow (from the Sol example), a faint grid, and a contact shadow.
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0xbebbb7, 1.57));
  const key = new THREE.DirectionalLight(0xfffdfa, 1.92);
  key.position.set(1.8, 6.1, -2.5); key.castShadow = true;
  Object.assign(key.shadow.camera, { left: -2, right: 2, top: 2.4, bottom: -1.6, near: 1, far: 14 });
  key.shadow.mapSize.setScalar(1024); key.shadow.normalBias = 0.016; key.shadow.bias = -0.0001; key.shadow.radius = 4;
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xffffff, 0.91); rim.position.set(-2.8, 2.9, 3.5); scene.add(rim);
  const tex = (draw) => { const c = document.createElement("canvas"); c.width = c.height = 512; draw(c.getContext("2d")); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t; };
  const radial = (g, a) => { const r = g.createRadialGradient(256, 256, 0, 256, 256, 256); r.addColorStop(0, `rgba(0,0,0,${a})`); r.addColorStop(1, "rgba(0,0,0,0)"); return r; };
  const grid = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 4.4), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, map: tex((g) => {
    g.strokeStyle = teal ? "rgb(190,210,230)" : "rgb(128,136,146)"; g.lineWidth = 2;
    for (let i = 0; i <= 512; i += 46.5) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i, 512); g.moveTo(0, i); g.lineTo(512, i); g.stroke(); }
    g.globalCompositeOperation = "destination-in"; g.fillStyle = radial(g, 0.15); g.fillRect(0, 0, 512, 512);
  }) }));
  grid.rotation.x = -Math.PI / 2; scene.add(grid);
  const trackingFloor = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 3.2), new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { progress: {value: 0}, stride: {value: 1} },
    vertexShader: `varying vec2 ground;
      void main(){ ground=position.xy; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `varying vec2 ground; uniform float progress, stride;
      void main(){
        vec2 ticks=vec2(ground.x*4./stride + progress*4., ground.y/.32);
        vec2 dist=abs(fract(ticks+.5)-.5)/max(fwidth(ticks),vec2(.001));
        float line=1.-smoothstep(.35,1.25,min(dist.x,dist.y));
        float fade=1.-smoothstep(.28,1.,length(ground/vec2(2.14,1.5)));
        gl_FragColor=vec4(.39,.43,.46,.22*line*fade);
      }`
  }));
  trackingFloor.rotation.x = -Math.PI / 2; scene.add(trackingFloor);
  const contact = new THREE.Mesh(new THREE.PlaneGeometry(.57, .32), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, map: tex((g) => { g.fillStyle = radial(g, 0.21); g.fillRect(0, 0, 512, 512); }) }));
  contact.rotation.x = -Math.PI / 2; contact.position.y = 0.001; const footShadows = [contact, contact.clone()]; footShadows[1].material = contact.material.clone(); scene.add(...footShadows);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(5, 5), new THREE.ShadowMaterial({ opacity: showGrid ? 0.18 : 0.085 }));
  floor.rotation.x = -Math.PI / 2; floor.position.y = 0.002; floor.receiveShadow = true; scene.add(floor);

  const main = rig(model); scene.add(model);
  // Body types are morph targets named sex-build (female-average). A target named body~n flattens
  // that body type where some motions put it against a pad, a bar or the floor; the skin's
  // extras list which motions (optimize-athlete.mjs makes both).
  const bodies = Object.keys(skin.morphTargetDictionary ?? {}).filter((name) => /^(female|male)-[a-z]+$/.test(name));
  const contacts = skin.userData.contacts ?? {}, maleSkin = skin.material.map;
  let body = "male-average", shownShape = null;
  function shapeFor(key) {
    const flattened = contacts[body]?.[key], shape = `${body} ${flattened}`;
    if (shape === shownShape) return;
    shownShape = shape;
    scene.traverse((o) => {
      if (!o.morphTargetDictionary) return;
      for (const [name, i] of Object.entries(o.morphTargetDictionary)) if (/^(female|male)-/.test(name)) o.morphTargetInfluences[i] = name === body || name === flattened ? 1 : 0;
    });
  }
  // Hair and eyebrows marked wornBy "female" or "male" show only on that sex's body types.
  function setBody(name) {
    body = bodies.includes(name) ? name : "male-average";
    const sex = femaleSkin && body.startsWith("female-") ? "female" : "male";
    scene.traverse((o) => { if (o.userData.wornBy) o.visible = o.userData.wornBy === sex; });
    for (const mat of mats) mat.map = sex === "female" ? femaleSkin : maleSkin;
    shapeFor(null);
  }
  const bind = new Map();
  if (editable) model.traverse((bone) => {
    if (bone.isBone) bind.set(bone.name, { bone, rotation: bone.quaternion.clone(), position: bone.position.clone() });
  });
  const adjustment = new THREE.Quaternion(), angles = new THREE.Euler();

  const ghostMat = new THREE.MeshBasicMaterial({ color: 0x8d96a0, transparent: true, opacity: 0.16, depthWrite: false });
  const ghosts = [0, 1].map(() => { const g = cloneSkinned(model); g.traverse((o) => { if (o.isSkinnedMesh) { o.material = ghostMat; o.castShadow = false; } }); scene.add(g); return rig(g); });
  setBody("male-average");

  // Equipment as in a gym: black rubber bumper plates with a steel hub, a steel bar, black pads on a
  // light frame. Plates are layered discs (from the Sol example).
  const M = {
    plate: new THREE.MeshStandardMaterial({ color: teal ? 0x139aa6 : 0x263238, roughness: teal ? 0.45 : 0.82 }), inset: new THREE.MeshStandardMaterial({ color: teal ? 0x0b6f78 : 0x0e7c86, roughness: teal ? 0.5 : 0.9 }),
    metal: new THREE.MeshStandardMaterial({ color: 0xc9ced4, roughness: 0.28, metalness: 0.52 }),
    knurl: new THREE.MeshStandardMaterial({ color: 0x8f969e, roughness: 0.55, metalness: 0.46 }), frame: new THREE.MeshStandardMaterial({ color: teal ? 0x3b444f : 0xe6e1d8, roughness: 0.45, metalness: 0.2 }),
    pad: new THREE.MeshStandardMaterial({ color: 0x24343a, roughness: 0.75 }),
    xray: new THREE.MeshBasicMaterial({ color: 0x8d96a0, transparent: true, opacity: 0.18, depthWrite: false }), xrayRim: new THREE.MeshBasicMaterial({ color: 0x5f6873, transparent: true, opacity: 0.6, depthWrite: false }),
  };
  const shadowed = (m) => { m.castShadow = true; m.receiveShadow = true; return m; };
  const disc = (r, w, mat, z, seg = 48) => { const m = shadowed(new THREE.Mesh(new THREE.CylinderGeometry(r, r, w, seg), mat)); m.rotation.x = Math.PI / 2; m.position.z = z; return m; };
  const box = (group, material, center, size) => {
    const geometry = material === M.pad ? new RoundedBoxGeometry(...size, 3, .023) : new THREE.BoxGeometry(...size);
    geometry.computeBoundingBox();
    const mesh = shadowed(new THREE.Mesh(geometry, material));
    mesh.position.set(...center);
    group.add(mesh);
    return mesh;
  };
  const translucent = new Map([M.plate, M.inset, M.metal, M.frame, M.pad].map(material => {
    const faded = material.clone();
    faded.transparent = true;
    return [material, faded];
  }));
  function plateStack(r, z, scale = 1) {
    const solid = new THREE.Group(), xray = new THREE.Group(), s = Math.sign(z);
    [[1, 0.068, M.plate], [0.86, 0.071, M.inset], [0.39, 0.079, M.plate], [0.205, 0.084, M.metal]].forEach(([k, w, mat]) => solid.add(disc(r * k, w * scale, mat, z)));
    solid.add(disc(0.03, 0.2 * scale, M.metal, z + s * 0.07 * scale, 16));
    xray.add(disc(r, 0.065 * scale, M.xray, z)); const ring = new THREE.Mesh(new THREE.TorusGeometry(r * 0.995, 0.004, 6, 64), M.xrayRim); ring.position.z = z + s * 0.034 * scale; xray.add(ring);
    xray.visible = false;
    return { solid, xray, side: s, materials: solid.children.map(mesh => mesh.material) };
  }
  function equipment(k) {
    const m = MOTIONS[k], gear = new THREE.Group(), kit = new THREE.Group(), stacks = [];
    if (m.gear === "bench") {
      box(gear, M.pad, [0.08, 0.41, 0], [1.2, 0.07, 0.3]);
      for (const x of [-0.38, 0.52]) {
        box(gear, M.frame, [x, 0.20, 0], [0.065, 0.38, 0.065]);
        box(gear, M.frame, [x, 0.037, 0], [0.072, 0.055, 0.48]);
        for (const z of [-.236, .236]) box(gear, M.pad, [x,.035,z], [.079,.066,.044]);
      }
      box(gear, M.frame, [0.07, 0.345, 0], [1.00, 0.06, 0.072]);
      if (m.plates) for (const z of [-0.52, 0.52]) { box(gear, M.frame, [-0.32, 0.6, z], [0.05, 1.2, 0.05]); box(gear, M.metal, [-0.27, 1.12, z], [0.1, 0.025, 0.05]); box(gear, M.frame, [-0.32, 0.02, z], [0.4, 0.04, 0.06]); }
    }
    const obstructions=[];
    const props={box,disc,M,obstructions};
    const updateGuide=guideEquipment(k,gear,props,THREE) || handGear(k,gear,props,THREE) || footGear(k,gear,props,THREE) || trunkGear(k,gear,props,THREE);
    let liftStack;
    if (m.gear === "station") {
      box(gear, M.frame, [-.59, 1.08, 0], [.085, 2.16, .11]);
      box(gear, M.frame, [-.21, 2.16, 0], [.83, .074, .095]);
      for (const x of [-.60,.31]) box(gear, M.frame, [x,.025,0], [.077,.05,.61]);
      box(gear, M.frame, [-.14,.037,0], [.98,.068,.09]);
      box(gear, M.pad, [.02,.467,0], [.42,.07,.34]);
      box(gear, M.frame, [0,.24,0], [.065,.41,.065]);
      box(gear, M.pad, [.36,.692,0], [.11,.08,.46]);
      box(gear, M.frame, [.36,.36,0], [.048,.624,.048]);
      for (const z of [-.115,.115]) box(gear, M.metal, [-.49,1.03,z], [.012,1.94,.012]);
      const plates = [];
      for (let i=0;i<7;i++) {
        const plate=box(gear, M.plate, [-.49,.105+i*.036,0], [.12,.030,.29]);
        if(i>=3) plates.push(plate);
      }
      const pin=box(gear,M.metal,[-.49,1,0],[.007,1,.007]);
      const anchor=new THREE.Vector3(.16,2.117,0), rest=anchor.distanceTo(V(m.pose(0).kit.c));
      liftStack=handle=>{
        const rise=anchor.distanceTo(handle)-rest;
        plates.forEach((plate,i)=>plate.position.y=.105+(i+3)*.036+rise);
        const top=.336+rise;
        pin.scale.y=2.117-top;pin.position.y=(2.117+top)/2;
      };
      const pulley = disc(.055,.045,M.plate,0,32);
      pulley.position.set(.16,2.117,0);
      gear.add(pulley);
    }
    if (m.gear === "pullupRack") pullupRack(gear, {box, disc, M});
    if(m.pulley) liftStack=cableStation(m,gear,kit,props);
    if (m.plates) {
      kit.add(disc(0.014, 1.86, M.metal, 0, 12));
      for (const z of [-0.32, 0.32]) kit.add(disc(0.015, 0.22, M.knurl, z, 12));
      for (const z of [-0.65, 0.65]) kit.add(disc(0.042, 0.024, M.metal, z * 0.995, 16));
      for (const z of [-0.72, 0.72]) { const st = plateStack(m.plates, z); kit.add(st.solid, st.xray); stacks.push(st); }
    } else if (m.gear === "station") {
      kit.add(disc(0.014, 1.15, M.metal, 0, 12)); for (const z of [-0.5, 0.5]) kit.add(disc(0.022, 0.16, M.pad, z, 16));
    }
    const dbs = m.pose(0).kit.type !== "db" ? [] : [1,-1].map(side => { if(m.pose(0).kit.loadSide && m.pose(0).kit.loadSide!==side)return null; const d = new THREE.Group(); d.add(disc(0.015, 0.27, M.knurl, 0, 12)); for (const z of [-0.1, 0.1]) { d.add(disc(0.068, 0.07, M.plate, z, 6)); d.add(disc(0.022, 0.074, M.metal, z, 12)); } gear.add(d); return d; });
    const cable = m.pulley || m.gear === "station" ? new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), new THREE.LineBasicMaterial({ color: 0x5f6873 })) : null;
    if (cable) gear.add(cable);
    gear.add(kit); scene.add(gear);
    const trail = [];
    for (let i = 0; i <= 48; i++) { const b = m.pose(i / 48); trail.push(V(m.trace ? m.trace(b) : ["none","fixedBar"].includes(b.kit.type) ? b.P : b.kit.type === "db" ? b.kit.at[0] : add(b.kit.c, [0, 0, m.plates ? 0.8 : 0]))); }
    const path = trail.every(p => p.distanceToSquared(trail[0]) < 1e-10) ? new THREE.Group() : new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(trail), 96, 0.008, 8), new THREE.MeshBasicMaterial({ color: 0xf2a516 }));
    scene.add(path);
    // Framing points: the body, the bar ends with their plates, and the equipment, over the whole rep.
    const pts3 = [];
    for (const u of [0, 0.25, 0.5, 0.75, 1]) {
      const b = m.pose(u);
      [add(b.head, mul(norm(sub(b.head, b.S)), 0.165)), b.S, b.P, ...b.legs.flatMap((l) => [l.knee, l.ankle, l.toe]), ...b.arms.flatMap((a) => [a.el, a.hand])].forEach((p) => pts3.push(p));
      const skull=add(b.head,mul(norm(sub(b.head,b.S)),.078));
      for(const axis of [[.115,0,0],[0,.115,0],[0,0,.095]]) pts3.push(add(skull,axis),sub(skull,axis));
      for(const leg of b.legs){
        const sole=norm(sub(leg.toe,leg.ankle));
        const heel=sub(leg.ankle,mul(sole,.085)),tip=add(leg.toe,mul(sole,.035));
        pts3.push(heel,tip);
        if(b.kit.type!=="fixedBar" && !b.airborneFeet?.includes(leg.side>0?"foot_r":"foot_l")){
          pts3.push([heel[0],0,heel[2]],[tip[0],0,tip[2]]);
        }
      }
      if (b.kit.type === "none") for(const arm of b.arms) {
        const fingers = b.kit.palmDirection || norm(sub(arm.hand,arm.el));
        pts3.push(add(arm.hand,mul(fingers,.18)));
      }
      if (b.kit.c && m.plates) for (const z of [-0.8, 0.8]) for (const [dx, dy] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) pts3.push(add(b.kit.c, [dx * m.plates, dy * m.plates, z]));
      if (b.kit.type === "db") for(const h of b.kit.at) {
        for(const axis of [[.15,0,0],[0,.15,0],[0,0,.15]]) pts3.push(add(h,axis),sub(h,axis));
      }
    }
    if (m.gear) { gear.updateMatrixWorld(true); const g = new THREE.Box3(); for (const part of gear.children) if (part !== kit && part.isMesh) g.expandByObject(part); if(!g.isEmpty()) for (const x of [g.min.x, g.max.x]) for (const y of [g.min.y, g.max.y]) for (const z of [g.min.z, g.max.z]) pts3.push([x, y, z]); }
    const bb = new THREE.Box3(); pts3.forEach((p) => bb.expandByPoint(V(p)));
    const center = bb.getCenter(new THREE.Vector3()), pts = pts3.map((p) => V(p).sub(center));
    const foreground=obstructions.map(mesh=>({mesh,material:mesh.material}));
    return { gear, foreground, pelvicLayer:gear.getObjectByName("pelvic-floor"), guideOnly:m.gear==="pelvicOverlay" || m.gear==="pressureCue", kit, dbs, updateGuide, cable, liftStack, pulley: m.pulley || [.16,2.117,0], path, stacks, center, pts };
  }
  const kits = {};
  const kitOf = (k) => (kits[k] ??= equipment(k));

  const camera = new THREE.PerspectiveCamera(22, 1, 0.1, 60);
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(1); renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const tiles = [], byId = {};
  const idx = Object.fromEntries(SHADER_MUSCLES.map((n, i) => [n, i]));

  const contactCheck = editable ? poseContacts(model, M) : null;
  let accepted = {}, editContext = "", neutralContacts = null;
  const bendAxis = new THREE.Vector3(), bendTurn = new THREE.Quaternion();
  function bend(joint, proximal, distal, degrees, max, fallback) {
    const incoming = wv(joint).sub(wv(proximal)).normalize();
    const outgoing = wv(distal).sub(wv(joint)).normalize();
    const current = incoming.angleTo(outgoing) / DEG;
    bendAxis.crossVectors(incoming, outgoing);
    if (bendAxis.lengthSq() < .0001) bendAxis.crossVectors(incoming, fallback);
    bendAxis.normalize().applyQuaternion(joint.getWorldQuaternion(bendTurn).invert());
    const permitted = Math.min(max-current, Math.max(-current, degrees));
    joint.quaternion.multiply(bendTurn.setFromAxisAngle(bendAxis, permitted*DEG));
    return permitted;
  }
  function hipAngles(side){
    const q=main.hips.b.getWorldQuaternion(new THREE.Quaternion()).multiply(main.hips.q.clone().invert());
    const dir=wv(side.leg.b).sub(wv(side.up.b)).normalize().applyQuaternion(q.invert());
    return [Math.atan2(dir.x,-dir.y)/DEG,Math.asin(THREE.MathUtils.clamp(side.sign*dir.z,-1,1))/DEG];
  }
  function applyEdits(tile, k, b, rotations) {
    const loaded = !tile.bindPose && tile.equipment !== false && b.kit.type !== "none";
    const rack = loaded && tile.key === "squat";
    const barHeld = loaded && b.kit.type !== "db";
    const soles = new Map(), hips = new Map();
    for(const [side,suffix] of [[1,"r"],[-1,"l"]]){
      if(rotations["thigh_"+suffix])hips.set(main.side[side],hipAngles(main.side[side]));
      if((rotations["thigh_"+suffix] || rotations["calf_"+suffix]) && !rotations["foot_"+suffix]){
        const ankle=main.side[side].foot.b;
        soles.set(main.side[side],ankle.getWorldQuaternion(new THREE.Quaternion()));
      }
    }
    const chest = rack ? bind.get("spine_03").bone : null;
    const before = chest?.matrixWorld.clone();
    for(const [name,entry] of bind){
      const values=rotations[name]; if(!values)continue;
      if(barHeld && /^(upperarm|lowerarm|hand)_/.test(name)) continue;
      if(rack && name.startsWith("clavicle_"))continue;
      const joint = entry.bone;
      if (/^(calf|lowerarm)_/.test(name)) {
        const side=main.side[name.endsWith("_r") ? 1 : -1];
        const leg=name.startsWith("calf");
        const applied=bend(joint,leg?side.up.b:side.arm.b,leg?side.foot.b:side.hand,values[0],leg?145:150, V(leg?[-1,0,0]:FWD));
        if (Math.abs(applied-values[0])>.51) return "joint reaches its bend limit";
        if(!leg && values[1]){
          const twist=bendTurn.setFromAxisAngle(side.hand.position.clone().normalize(),values[1]*DEG);
          side.roll.quaternion.multiply(twist);
          side.hand.quaternion.premultiply(twist);
        }
      } else {
        const finger=/^(thumb|index|middle|ring|pinky)_/.test(name);
        const rest=finger && bind.get(name).rotation.clone().invert();
        const flex=()=>THREE.MathUtils.radToDeg(angles.setFromQuaternion(adjustment.copy(rest).multiply(joint.quaternion)).x);
        const start=finger ? flex() : 0;
        joint.quaternion.multiply(adjustment.setFromEuler(angles.set(...values.map(v=>v*DEG))));
        if(finger){
          const end=flex(), min=name.includes("_01_")?-18:0, max=name.includes("_02_")?105:90;
          if(end<Math.min(min,start)-.5 || end>Math.max(max,start)+.5)return "finger reaches its bend limit";
        }
      }
      joint.updateMatrixWorld(true);
    }
    updateHipCorrectives(main);
    for(const [side,start] of hips){
      const [flex,spread]=hipAngles(side);
      if(flex<Math.min(-30,start[0])-.5 || flex>Math.max(135,start[0])+.5 ||
        spread<Math.min(-35,start[1])-.5 || spread>Math.max(65,start[1])+.5)return "hip reaches its movement limit";
    }
    for(const [side,world] of soles){
      const ankle=side.foot.b, floorHeight=side.standingAnkleHeight;
      const clearance=THREE.MathUtils.smoothstep(wv(ankle).y,floorHeight,floorHeight+len(side.foot.d));
      const planted=ankle.parent.getWorldQuaternion(bendTurn).invert().multiply(world);
      ankle.quaternion.slerp(planted,1-clearance);
      ankle.updateMatrixWorld(true);
    }
    if(barHeld && !rack && Object.keys(rotations).some(name=>/^(pelvis|spine_|clavicle_)/.test(name))){
      for(const arm of b.arms)gripBar(main.side[arm.side],arm,b);
    }
    if(barHeld) for(const [side,suffix] of [[1,"r"],[-1,"l"]]){
      const angle=rotations["upperarm_"+suffix]?.[0] || 0;
      if(angle) swivelElbow(main.side[side],side*angle*DEG);
    }
    updateElbowCorrectives(main);
    placeKit(k,b);
    if(before){
      const delta=chest.matrixWorld.clone().multiply(before.invert());
      k.kit.position.applyMatrix4(delta);
      k.kit.quaternion.setFromRotationMatrix(new THREE.Matrix4().extractRotation(delta));
    } else if(barHeld && Object.keys(rotations).length) {
      for(const arm of b.arms) {
        const grip=gripCenter(main.side[arm.side]);
        if(grip.distanceTo(V(arm.hand))>.018)return "arm reaches its grip limit";
      }
    }
    if(k.cable) { k.cable.geometry.setFromPoints([V(k.pulley),k.kit.position]); k.liftStack?.(k.kit.position); }
    k.gear.updateMatrixWorld(true);
    return "";
  }
  function setEditorPose(tile,k,b) {
    const context=[tile.key,tile.time,tile.bindPose,tile.equipment,tile.resetSerial].join("/");
    if(context!==editContext){accepted={};neutralContacts=null;editContext=context;}
    function restore(){
      for(const {bone,rotation,position} of bind.values()){bone.quaternion.copy(rotation);bone.position.copy(position);}
      model.updateMatrixWorld(true);
      if(!tile.bindPose) pose(main,b);else{footPose(main,{},poseTools);trunkPose(main,{},poseTools);}
    }
    const requested=tile.rotations || {}, gear=!tile.bindPose && tile.equipment!==false && !k.guideOnly ? k : null;
    const names=[...new Set([...Object.keys(accepted),...Object.keys(requested)])];
    const origin=accepted;
    const zero=[0,0,0];
    const distance=names.reduce((total,name)=>total+Math.max(...zero.map((_,i)=>Math.abs((origin[name]||zero)[i]-(requested[name]||zero)[i]))),0);
    if(!distance || !Object.keys(requested).length) {
      if(distance)neutralContacts=null;
      restore();applyEdits(tile,k,b,requested);accepted=requested;tile.accepted=accepted;return;
    }
    if(!neutralContacts){restore();applyEdits(tile,k,b,{});neutralContacts=contactCheck(gear);}
    tile.blocked="";
    // Reconstruct every trial from the authored pose. Never draw a failed trial.
    const steps=Math.ceil(distance/2);
    function trial(t) {
      const edits={};
      for(const name of names){
        const from=origin[name]||zero,to=requested[name]||zero;
        const values=from.map((v,i)=>Math.round(v+(to[i]-v)*t));
        if(values.some(Boolean)) edits[name]=values;
      }
      restore();
      const blocked=applyEdits(tile,k,b,edits) || contactCheck(gear,neutralContacts);
      if(!blocked) accepted=edits;
      return blocked;
    }
    for(let i=1;i<=steps;i++){
      const blocked=trial(i/steps);
      if(blocked){
        trial((i-.5)/steps);
        tile.blocked=blocked;
        restore();applyEdits(tile,k,b,accepted);break;
      }
    }
    tile.accepted=accepted;
  }

  function draw(tile) {
    const m = MOTIONS[tile.key], k = kitOf(tile.key), info = timeline(m, tile.time), b = m.pose(info.u);
    shapeFor(tile.key);
    for (const x in kits) { const on = x === tile.key; kits[x].gear.visible = on; kits[x].path.visible = on && tile.show.path; }
    if(editable) setEditorPose(tile,k,b);
    else if(!tile.bindPose) pose(main,b);else{footPose(main,{},poseTools);trunkPose(main,{},poseTools);}
    const roles=m.targetRoles,selected=tile.targetMuscle,overlay=tile.show.muscles;
    const named=roles?[...roles.primary,...roles.support]:[];
    const surfaceTargets=selected?[selected]:named;
    footDemand.value.set(-1,-1);
    if(k.pelvicLayer){
      const showInternal=overlay && (!selected || selected==="pelvic");
      k.pelvicLayer.parent.visible=showInternal;
      if(showInternal)setDemandColor(k.pelvicLayer.material.color,demandAt(m,info,"pelvic","right"));
    }
    for(const mat of mats){
      const u=mat.userData.u,values=u.uDemand.value;
      u.uFootCloseup.value=Boolean(b.footTraining);
      u.uOverlay.value=overlay?1:0;
      values.fill(-1);u.uCoarse.value.fill(0);
      if(!overlay)continue;
      for(const id of surfaceTargets){
        if(k.pelvicLayer && id==="pelvic")continue;
        const offset=2*(targetNumbers[id]-1);
        if(!Number.isFinite(offset))continue;
        const side=targetSide(m,id),active=named.includes(id);
        // -1 omits the side. -2 locates a selected muscle outside this exercise's targets.
        if(side!=="left")values[offset]=active?demandAt(m,info,id,"right"):-2;
        if(side!=="right")values[offset+1]=active?demandAt(m,info,id,"left"):-2;
        if(id==="arch")footDemand.value.fromArray(values,offset);
      }
      if(!roles && !selected){
        for(const [id,weight] of Object.entries(m.muscles)){
          if(!tile.only || tile.only===id)u.uCoarse.value[idx[id]]=weight*(.42+.58*info.effort);
        }
      }
    }
    ghosts.forEach((g, i) => { g.root.visible = !!tile.show.ghosts; if (tile.show.ghosts) pose(g, m.pose(m.linear ? m.phases[i][2] + (tile.key === "march" ? .25 : 0) : i)); });
    if (editable) k.gear.visible = !tile.bindPose && tile.equipment !== false;
    if(!editable) {
      placeKit(k,b);
      if(k.cable) { k.cable.geometry.setFromPoints([V(k.pulley),k.kit.position]); k.liftStack?.(k.kit.position); }
    }
    const width = tile.canvas.clientWidth || 256, height = tile.canvas.clientHeight || 256;
    const scale = Math.min(devicePixelRatio, 2, 1024 / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
    if (tile.canvas.width !== w || tile.canvas.height !== h) { tile.canvas.width = w; tile.canvas.height = h; }
    if(renderer.domElement.width!==w || renderer.domElement.height!==h) renderer.setSize(w,h,false);
    const aspect=w/h;
    if(camera.aspect!==aspect){camera.aspect=aspect;camera.updateProjectionMatrix();}
    const el=tile.el ?? m.el, c=tile.focus ? V(tile.focus) : k.center;
    const direction=(yaw,pitch)=>new THREE.Vector3(Math.cos(yaw)*Math.cos(pitch),Math.sin(pitch),Math.sin(yaw)*Math.cos(pitch));
    const fwd=direction(tile.yaw,el);
    // Close-ups orbit the joint at a fixed radius. Fit whole-body views to the current angle.
    const fit=tile.focus && m.focus ? direction(m.yaw,m.el) : fwd;
    const right=new THREE.Vector3().crossVectors(new THREE.Vector3(0,1,0),fit).normalize();
    const upv=new THREE.Vector3().crossVectors(fit,right);
    const ty=Math.tan(11*DEG)*.86,tx=ty*aspect;
    let dist=0;
    for(const p of k.pts)dist=Math.max(dist,p.dot(fit)+Math.max(Math.abs(p.dot(upv))/ty,Math.abs(p.dot(right))/tx));
    dist/=tile.zoom;
    camera.position.copy(c).addScaledVector(fwd, dist);
    camera.lookAt(c);
    const side = Math.sin(tile.yaw);
    const reveal = THREE.MathUtils.smoothstep(Math.abs(side), .90, .985);
    M.xray.opacity = .18 * reveal;
    M.xrayRim.opacity = .6 * reveal;
    for (const stack of k.stacks) {
      const near = Math.sign(side) === stack.side;
      stack.solid.visible = !near || reveal < 1;
      stack.xray.visible = near && reveal > 0;
    }
    trackingFloor.visible = Boolean(m.strideLength) && !tile.bindPose;
    if (trackingFloor.visible) {
      trackingFloor.material.uniforms.progress.value = info.t / info.T;
      trackingFloor.material.uniforms.stride.value = m.strideLength;
    }
    grid.visible = !trackingFloor.visible && (showGrid || Boolean(b.footTraining));
    b.legs.forEach((leg, i) => {
      const midFoot = mix(leg.ankle, leg.toe, .44);
      const height = Math.max(0, Math.min(leg.ankle[1] - L.ank, leg.toe[1]));
      footShadows[i].visible = !tile.bindPose && height < .18;
      footShadows[i].material.opacity = 1 - THREE.MathUtils.smoothstep(height, 0, .18);
      footShadows[i].position.set(midFoot[0], .003, midFoot[2]);
    });
    const fading = reveal > 0 && reveal < 1 && k.stacks.find(stack => stack.xray.visible);
    if (fading) {
      for (const material of translucent.values()) material.opacity = 1 - reveal;
      for (const mesh of fading.solid.children) mesh.material = translucent.get(mesh.material);
    }
    const foregroundFade=m.pulley ? THREE.MathUtils.smoothstep(fwd.x,.89,.98)
      : b.footTraining && tile.focus ? THREE.MathUtils.smoothstep(-fwd.x,.65,.95) : 0;
    if(foregroundFade) for(const {mesh,material} of k.foreground){
      mesh.material=translucent.get(material);
      mesh.material.opacity=1-.92*foregroundFade;
    }
    renderer.render(scene, camera);
    if(foregroundFade) for(const {mesh,material} of k.foreground) mesh.material=material;
    if (fading) fading.solid.children.forEach((mesh, index) => { mesh.material = fading.materials[index]; });
    tile.ctx.clearRect(0, 0, w, h); tile.ctx.drawImage(renderer.domElement, 0, 0, w, h);
    tile.onTick?.(info);
  }
  // Large viewers redraw every frame; small thumbnails at about 20 fps. Off-screen tiles never draw.
  let last = 0, frame = 0, stopped = false;
  function loop(ms) {
    if (stopped) return;
    const dt = last ? Math.min(0.1, (ms - last) / 1000) : 0; last = ms; frame++;
    for(const t of tiles){
      if(t.playing)t.time+=dt*t.speed;
      if(t.visible && (t.canvas.clientWidth>200 || frame%3===0))draw(t);
      else if(t.onTick && t.canvas.isConnected)t.onTick(timeline(MOTIONS[t.key],t.time));
    }
    requestAnimationFrame(loop);
  }
  const io = new IntersectionObserver((es) => es.forEach((e) => { const t = tiles.find((x) => x.canvas === e.target); if (t) t.visible = e.isIntersecting; }));

  // A dumbbell sits in the posed hand: centred inside the curled middle finger, handle along the
  // knuckle line. A bar stays where the motion puts it; the hands reach for it.
  const wv = (o) => o.getWorldPosition(new THREE.Vector3());
  function gripCenter(side) {
    return wv(side.fingers[3]).lerp(wv(side.fingers[5]), 0.5);
  }
  function swivelElbow(side, radians) {
    // Rotating around the shoulder-to-wrist line preserves the wrist position and elbow bend.
    const upper = side.arm.b, wrist = side.hand;
    const wristRotation = wrist.getWorldQuaternion(new THREE.Quaternion());
    const axis = wv(wrist).sub(wv(upper)).normalize();
    const turn = new THREE.Quaternion().setFromAxisAngle(axis, radians);
    const rotated = turn.multiply(upper.getWorldQuaternion(new THREE.Quaternion()));
    upper.quaternion.copy(upper.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(rotated));
    upper.updateMatrixWorld(true);
    wrist.quaternion.copy(wrist.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(wristRotation));
    wrist.updateMatrixWorld(true);
  }
  function placeKit(k, b) {
    k.updateGuide?.(b,side=>gripCenter(main.side[side]),main);
    if (b.kit.type === "none") return;
    k.kit.quaternion.identity();
    if (b.kit.type !== "db") { k.kit.position.copy(V(b.kit.c)); return; }
    b.arms.forEach((a, i) => {
      const hand = main.side[a.side], d = k.dbs[i];
      if (!d) return;
      d.position.copy(gripCenter(hand));
      hand.hand.getWorldQuaternion(d.quaternion).multiply(hand.dumbbellGrip);
    });
  }

  // Collision check for authoring: poses the real skinned body through the rep and lists body
  // vertices inside equipment (boxes and discs), under the floor, and body parts that overlap
  // (joint capsules). Hands on a bar or handle are expected and reported as grip depth only.
  const capsule = (a, b, c, d) => {
    const u = sub(b, a), v = sub(d, c), w = sub(a, c), A = u[0] * u[0] + u[1] * u[1] + u[2] * u[2], B = u[0] * v[0] + u[1] * v[1] + u[2] * v[2], C = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
    const D = u[0] * w[0] + u[1] * w[1] + u[2] * w[2], E = v[0] * w[0] + v[1] * w[1] + v[2] * w[2], den = A * C - B * B;
    let sc = den > 1e-9 ? Math.min(1, Math.max(0, (B * E - C * D) / den)) : 0, tc = (B * sc + E) / C;
    if (tc < 0) { tc = 0; sc = Math.min(1, Math.max(0, -D / A)); } else if (tc > 1) { tc = 1; sc = Math.min(1, Math.max(0, (B - D) / A)); }
    return len(sub(add(a, mul(u, sc)), add(c, mul(v, tc))));
  };
  const matName = new Map(Object.entries(M).map(([n, m]) => [m, n]));
  function collisions(key, samples = 24) {
    shapeFor(key);
    const m = MOTIONS[key], k = kitOf(key), hits = {}, note = (id, u, depth) => { const h = (hits[id] ??= { id, count: 0, depth: 0, at: u }); h.count++; if (depth > h.depth) { h.depth = depth; h.at = u; } };
    const solids = []; k.gear.traverse((o) => { if (o.isMesh && o.visible !== false && matName.has(o.material) && !/xray/.test(matName.get(o.material)) && o.geometry.parameters) solids.push(o); });
    const pos = new THREE.Vector3(), loc = new THREE.Vector3(), inv = new THREE.Matrix4(), si = skin.geometry.attributes.skinIndex, sw = skin.geometry.attributes.skinWeight;
    const region = (i) => { let best = 0; for (let j = 1; j < 4; j++) if (sw.getComponent(i, j) > sw.getComponent(i, best)) best = j; return skin.skeleton.bones[si.getComponent(i, best)].name; };
    const regions = Array.from({ length: si.count }, (_, i) => region(i));
    const shoes = model.getObjectByName("shoes05");
    const shoeVertices = new Set(shoes.geometry.index.array);
    let skinVertices;
    for (let n = 0; n <= samples; n++) {
      const u = n / samples, b = m.pose(u);
      pose(main, b);
      placeKit(k, b);
      if (["bar","cable","fixedBar"].includes(b.kit.type)) {
        for (const arm of b.arms) {
          const center = gripCenter(main.side[arm.side]);
          const distance = Math.hypot(center.x - k.kit.position.x, center.y - k.kit.position.y);
          if (distance > .014) note("off handle × hand " + arm.side, u, distance - .014);
        }
      }
      k.gear.updateMatrixWorld(true); skin.updateMatrixWorld(true);
      skinVertices ??= new Set(skin.geometry.index.array);
      const world = [];
      for (const i of skinVertices) world[i] = skin.getVertexPosition(i, pos).applyMatrix4(skin.matrixWorld).clone();
      world.forEach((w, i) => { if (w.y < -0.01) note(`floor × ${regions[i]}`, u, -w.y); });
      if (b.kit.palmDirection) {
        const supports = new Map([["hand_l", Infinity], ["hand_r", Infinity]]);
        if (b.kit.backOnFloor) {
          supports.set("spine_03", Infinity);
          supports.set("Head", Infinity);
        }
        world.forEach((v, i) => {
          const name = regions[i];
          if (supports.has(name)) supports.set(name, Math.min(supports.get(name), v.y));
        });
        for (const [name, gap] of supports) if (gap > .012) note("gap floor × " + name, u, gap);
      }
      // Contact: each foot touches the floor, and a body resting on a pad touches it.
      const soles = {foot_l: Infinity, foot_r: Infinity};
      if(!shoes.visible){
        world.forEach((p,i)=>{
          if(!/^(foot|ball)_[lr]$/.test(regions[i]))return;
          const key="foot_"+regions[i].slice(-1);soles[key]=Math.min(soles[key],p.y);
        });
      }else{
      const shoeJoints = shoes.geometry.attributes.skinIndex;
      for (const i of shoeVertices) {
        const foot = "foot_" + shoes.skeleton.bones[shoeJoints.getX(i)].name.slice(-1);
        const height = shoes.getVertexPosition(i, pos).applyMatrix4(shoes.matrixWorld).y;
        soles[foot] = Math.min(soles[foot], height);
      }
      }
      const contactLabel=shoes.visible?"shoe ":"";
      for (const [foot, height] of Object.entries(soles)) {
        if (height < -.01) note("floor × " + contactLabel + foot, u, -height);
        if (b.kit.type !== "fixedBar" && height > .012 && !b.airborneFeet?.includes(foot)) note("gap floor × " + contactLabel + foot, u, height);
      }
      for (const o of solids) {
        inv.copy(o.matrixWorld).invert(); const g = o.geometry.parameters, what = matName.get(o.material), bounds = o.geometry.boundingBox?.max;
        world.forEach((w, i) => {
          loc.copy(w).applyMatrix4(inv); let depth;
          if (g.radiusTop != null) { const r = Math.hypot(loc.x, loc.z); depth = Math.min(g.radiusTop - r, g.height / 2 - Math.abs(loc.y)); }
          else depth = Math.min(bounds.x - Math.abs(loc.x), bounds.y - Math.abs(loc.y), bounds.z - Math.abs(loc.z));
          if (depth > 0.004) { const hand = /hand|index|middle|ring|pinky|thumb/.test(regions[i]); note(`${hand && g.radiusTop <= .022 && (what === "knurl" || g.height > .15) ? "grip" : "inside"} ${what}${what === "pad" && g.radiusTop == null ? ` (${o.position.x.toFixed(2)}, ${o.position.y.toFixed(2)})` : ""} × ${regions[i]}`, u, depth); }
        });
      }
      for (const o of solids) {
        if (matName.get(o.material) !== "pad" || o.geometry.parameters.radiusTop != null) continue;
        inv.copy(o.matrixWorld).invert(); const bounds = o.geometry.boundingBox.max, gaps = {};
        const part = (r) => (m.gear === "bench" && /spine_0[23]|clavicle|neck|Head|upperarm/.test(r) ? "upper back" : /pelvis|spine_01|thigh|glute/.test(r) ? "hips and thighs" : null);
        world.forEach((w, i) => { const pt = part(regions[i]); if (!pt) return; loc.copy(w).applyMatrix4(inv); if (Math.abs(loc.x) < bounds.x && Math.abs(loc.z) < bounds.z && loc.y > -bounds.y) gaps[pt] = Math.min(gaps[pt] ?? Infinity, loc.y - bounds.y); });
        for (const [pt, gap] of Object.entries(gaps)) if (gap > 0.012 && gap < 0.3) note(`gap pad (${o.position.x.toFixed(2)}, ${o.position.y.toFixed(2)}) × ${pt}`, u, gap);
      }
      // A thin bar slips between body vertices, so it gets rays: along its axis and just inside
      // its surface. A hit on anything but a hand means the bar runs through the body there.
      skin.computeBoundingBox(); skin.computeBoundingSphere();
      for (const o of solids) {
        const g = o.geometry.parameters; if (g.radiusTop == null || g.radiusTop > 0.02 || g.height < 0.2) continue;
        const axis = new THREE.Vector3(0, 1, 0).transformDirection(o.matrixWorld), mid = o.getWorldPosition(new THREE.Vector3()), side = new THREE.Vector3(1, 0, 0).transformDirection(o.matrixWorld), up2 = new THREE.Vector3().crossVectors(axis, side);
        for (const [a, c] of [[0, 0], [0.7, 0], [-0.7, 0], [0, 0.7], [0, -0.7]]) for (const dir of [1, -1]) {
          const from = mid.clone().addScaledVector(side, a * g.radiusTop).addScaledVector(up2, c * g.radiusTop).addScaledVector(axis, -dir * g.height / 2);
          for (const hit of new THREE.Raycaster(from, axis.clone().multiplyScalar(dir), 0, g.height).intersectObject(skin, false)) {
            const r = regions[hit.face.a]; if (/hand|index|middle|ring|pinky|thumb/.test(r)) continue;
            note(`bar through ${r}`, u, a || c ? 0.3 * g.radiusTop : g.radiusTop); break;
          }
        }
      }
      // Body parts against each other, as joint capsules (radius in metres).
      const legs = [], arms = [];
      for (const side of [1, -1]) {
        const limb = main.side[side], hip = wp(limb.up.b), knee = wp(limb.leg.b);
        const shoulder = wp(limb.arm.b), elbow = wp(limb.fore.b);
        legs.push({ side, thigh: [hip, knee, .075], shin: [knee, wp(limb.foot.b), .055] });
        arms.push({ side, upper: [mix(shoulder, elbow, .35), elbow, .05], fore: [elbow, wp(limb.hand), .042] });
      }
      const torso = [mix(b.P, b.S, 0.1), mix(b.P, b.S, 0.85), 0.12];
      const parts = [["torso", torso], ...legs.flatMap((l) => [[`thigh ${l.side}`, l.thigh], [`shin ${l.side}`, l.shin]]), ...arms.flatMap((a) => [[`upper arm ${a.side}`, a.upper], [`forearm ${a.side}`, a.fore]])];
      const skip = (x, y) => (x === "torso" && /thigh|upper arm/.test(y)) || (x.split(" ").pop() === y.split(" ").pop() && /thigh|shin/.test(x) && /thigh|shin/.test(y)) || (x.split(" ").pop() === y.split(" ").pop() && /arm/.test(x) && /arm/.test(y));
      for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) {
        const [na, A] = parts[i], [nb, B] = parts[j]; if (skip(na, nb)) continue;
        const depth = A[2] + B[2] - capsule(A[0], A[1], B[0], B[1]); if (depth > 0.01) note(`body ${na} × ${nb}`, u, depth);
      }
    }
    return Object.values(hits).sort((a, b) => b.depth - a.depth).map((h) => ({ ...h, depth: +h.depth.toFixed(3), at: +h.at.toFixed(2) }));
  }

  // Build steps (optimize-athlete.mjs). The skeleton is the same for every body, so a fuller body
  // would sink into pads, the floor and bars, and so would hair that stands off the head. For each
  // vertex of a skinned mesh at `base` (bind pose) and each of `offsets`, this finds the largest
  // share (0 to 1, in 32 steps) of the offset that, in every motion, keeps the vertex out of
  // equipment and the floor where collisions() would see a new hit. The result for all motions is
  // the smallest share over any split of them, so a build can run the motions in parallel.
  function contactShares(mesh, base, offsets, keys, samples) {
    const g = mesh.geometry, si = g.attributes.skinIndex, sw = g.attributes.skinWeight, n = base.length / 3, steps = 32;
    const limits = offsets.map(() => new Float32Array(n).fill(1));
    const hand = Array.from({ length: n }, (_, i) => { let best = 0; for (let j = 1; j < 4; j++) if (sw.getComponent(i, j) > sw.getComponent(i, best)) best = j; return /hand|index|middle|ring|pinky|thumb/.test(mesh.skeleton.bones[si.getComponent(i, best)].name); });
    const bones = mesh.skeleton.bones, K = new Float32Array(16 * bones.length), m4 = new THREE.Matrix4(), M = new Float32Array(12);
    const p0 = new THREE.Vector3(), d = new THREE.Vector3(), loc = new THREE.Vector3(), dir = new THREE.Vector3();
    // Largest t on the 32-step grid with f(t) <= allowed for every step up to t; f is concave in t.
    const largest = (f, allowed) => { for (let s = 1; s <= steps; s++) if (f(s / steps) > allowed) return (s - 1) / steps; return 1; };
    for (const key of keys) {
      const m = MOTIONS[key], k = kitOf(key);
      const solids = []; k.gear.traverse((o) => { if (o.isMesh && o.visible !== false && matName.has(o.material) && !/xray/.test(matName.get(o.material)) && o.geometry.parameters) solids.push(o); });
      for (let s = 0; s <= samples; s++) {
        const b = m.pose(s / samples);
        pose(main, b); placeKit(k, b);
        k.gear.updateMatrixWorld(true); model.updateMatrixWorld(true);
        bones.forEach((bone, j) => m4.copy(mesh.matrixWorld).multiply(mesh.bindMatrixInverse).multiply(bone.matrixWorld).multiply(mesh.skeleton.boneInverses[j]).multiply(mesh.bindMatrix).toArray(K, 16 * j));
        const shapes = solids.map((o) => {
          const p = o.geometry.parameters, inv = o.matrixWorld.clone().invert(), box = !(p.radiusTop != null) && (o.geometry.boundingBox ?? (o.geometry.computeBoundingBox(), o.geometry.boundingBox)).max;
          const cyl = (r) => (x, y, z) => Math.min(r - Math.hypot(x, z), p.height / 2 - Math.abs(y));
          const depth = box ? (x, y, z) => Math.min(box.x - Math.abs(x), box.y - Math.abs(y), box.z - Math.abs(z)) : cyl(p.radiusTop);
          // collisions() casts rays along thin bars; a vertex that stays 15 mm off the bar keeps them clear.
          const bar = p.radiusTop != null && p.radiusTop <= 0.02 && p.height >= 0.2 ? cyl(p.radiusTop + 0.015) : null;
          return { inv, depth, bar, pad: box && matName.get(o.material) === "pad" ? box : null, centre: o.getWorldPosition(new THREE.Vector3()), reach: (box ? Math.hypot(box.x, box.y, box.z) : Math.hypot(p.radiusTop + 0.015, p.height / 2)) * o.getWorldScale(new THREE.Vector3()).length() };
        });
        for (let i = 0; i < n; i++) {
          M.fill(0);
          for (let c = 0; c < 4; c++) { const w = sw.getComponent(i, c); if (!w) continue; const o = 16 * si.getComponent(i, c); for (let r = 0; r < 3; r++) for (let q = 0; q < 4; q++) M[4 * r + q] += w * K[o + 4 * q + r]; }
          const x = base[3 * i], y = base[3 * i + 1], z = base[3 * i + 2];
          p0.set(M[0] * x + M[1] * y + M[2] * z + M[3], M[4] * x + M[5] * y + M[6] * z + M[7], M[8] * x + M[9] * y + M[10] * z + M[11]);
          offsets.forEach((o, t) => {
            if (!limits[t][i]) return;
            const ox = o[3 * i], oy = o[3 * i + 1], oz = o[3 * i + 2];
            d.set(M[0] * ox + M[1] * oy + M[2] * oz, M[4] * ox + M[5] * oy + M[6] * oz, M[8] * ox + M[9] * oy + M[10] * oz);
            let limit = limits[t][i];
            // collisions() reports the floor below -1 cm; keep 3 mm of that margin.
            const floor = Math.min(p0.y, -0.007);
            if (d.y < 0 && p0.y + d.y < floor) limit = Math.min(limit, Math.floor(((p0.y - floor) / -d.y) * steps) / steps);
            // collisions() reports a body part more than 12 mm off the floor or a pad it rests on.
            // A thinner body would lift off them, so a vertex that touches one moves at most 8 mm away.
            const away = (height, rise) => (height < 0.008 && rise > 0 ? Math.floor(((0.008 - height) / rise) * steps) / steps : 1);
            limit = Math.min(limit, away(p0.y, d.y));
            for (const sh of shapes) {
              if (p0.distanceTo(sh.centre) - d.length() > sh.reach) continue;
              loc.copy(p0).applyMatrix4(sh.inv); dir.copy(p0).add(d).applyMatrix4(sh.inv).sub(loc);
              if (sh.pad && Math.abs(loc.x) < sh.pad.x && Math.abs(loc.z) < sh.pad.z && loc.y > -sh.pad.y) limit = Math.min(limit, away(loc.y - sh.pad.y, dir.y));
              const along = (f) => (u) => f(loc.x + u * dir.x, loc.y + u * dir.y, loc.z + u * dir.z);
              // collisions() reports a vertex deeper than 4 mm; keep 2 mm of that margin.
              limit = Math.min(limit, largest(along(sh.depth), Math.max(sh.depth(loc.x, loc.y, loc.z), 0.002)));
              if (sh.bar && !hand[i]) limit = Math.min(limit, largest(along(sh.bar), Math.max(sh.bar(loc.x, loc.y, loc.z), 0)));
            }
            limits[t][i] = limit;
          });
        }
      }
    }
    return limits;
  }
  const flat = (attribute) => Float32Array.from({ length: 3 * attribute.count }, (_, j) => attribute.getComponent(Math.floor(j / 3), j % 3));
  // Body types: the share of each body type's offset per skin vertex.
  function contactLimits(keys = Object.keys(MOTIONS), samples = 96) {
    const g = skin.geometry;
    const names = bodies.filter((name) => skin.morphTargetDictionary[name] !== undefined);
    const offsets = names.map((name) => flat(g.morphAttributes.position[skin.morphTargetDictionary[name]]));
    const limits = contactShares(skin, flat(g.attributes.position), offsets, keys, samples);
    return Object.fromEntries(names.map((name, t) => [name, limits[t]]));
  }
  // Hair: the share of each vertex's way out from `anchors` (its point on the scalp) to where it is.
  function hairLimits(name, anchors, keys = Object.keys(MOTIONS), samples = 96) {
    const mesh = model.getObjectByName(name), position = flat(mesh.geometry.attributes.position);
    return contactShares(mesh, anchors, [position.map((v, i) => v - anchors[i])], keys, samples)[0];
  }

  return {
    // <canvas data-fig="squat" data-drag data-show="muscles,path,ghosts" data-id="v1"> becomes a live figure.
    // Drag turns it (sideways) and tilts it (up and down); pinch or the mouse wheel zooms.
    mount(canvas) {
      const key = canvas.dataset.fig, show = canvas.dataset.show ?? "muscles", m = MOTIONS[key];
      const tile = { canvas, key, ctx: canvas.getContext("2d"), yaw: canvas.dataset.yaw ? +canvas.dataset.yaw : m.yaw, el: null, zoom: 1, only: null, time: tiles.length * 0.37, speed: 1, playing: true, visible: true, show: Object.fromEntries(["muscles", "path", "ghosts"].map((x) => [x, show.includes(x)])) };
      tiles.push(tile); io.observe(canvas);
      if (canvas.dataset.id) byId[canvas.dataset.id] = tile;
      if (canvas.dataset.drag != null) {
        const pts = new Map();
        let pinch = 0;
        const full = !!canvas.dataset.id;
        canvas.style.touchAction = full ? "none" : "pan-y"; canvas.style.cursor = "grab";
        canvas.addEventListener("pointerdown", (e) => { pts.set(e.pointerId, [e.clientX, e.clientY]); canvas.setPointerCapture(e.pointerId); });
        canvas.addEventListener("pointermove", (e) => {
          const p = pts.get(e.pointerId); if (!p) return;
          if (pts.size === 1 && (e.clientX!==p[0] || e.clientY!==p[1])) {
            tile.onOrbit?.();
            tile.yaw += (e.clientX - p[0]) * 0.012;
            if (full) tile.el = Math.min(1.25, Math.max(0.02, (tile.el ?? MOTIONS[tile.key].el) + (e.clientY - p[1]) * 0.008));
          }
          pts.set(e.pointerId, [e.clientX, e.clientY]);
          if (pts.size === 2) { const [a, c] = [...pts.values()], d = Math.hypot(a[0] - c[0], a[1] - c[1]); if (pinch) tile.zoom = Math.min(tile.focus?Math.max(2.4,(MOTIONS[tile.key].zoom||1)*1.6):2.4, Math.max(0.7, tile.zoom * (d / pinch))); pinch = d; }
        });
        const up = (e) => { pts.delete(e.pointerId); pinch = 0; };
        canvas.addEventListener("pointerup", up); canvas.addEventListener("pointercancel", up);
        if (full) canvas.addEventListener("wheel", (e) => { e.preventDefault(); tile.zoom = Math.min(tile.focus?Math.max(2.4,(MOTIONS[tile.key].zoom||1)*1.6):2.4, Math.max(0.7, tile.zoom * Math.exp(-e.deltaY * 0.0015))); }, { passive: false });
      }
      if (tiles.length === 1) requestAnimationFrame(loop);
      return tile;
    },
    tile: (id) => byId[id],
    bodies,
    // Shows one body type from the model's morph targets; an unknown name shows the base body.
    setBody,
    drawAll() { tiles.forEach(draw); },
    stop() { stopped = true; },
    collisions,
    contactLimits,
    hairLimits,
  };
}
export { MOTIONS, MUSCLE_NAMES, TARGET_MASKS, targetSide, cameraViews, timeline, demandAt, demandLevel, DEMAND_COLORS };
