export function freeweightMotions({body, feet, trunk, standingHip, R, L, DEG, add, sub, mul, norm, mix, MOTIONS}) {
  const upright = () => ({P: [0, standingHip, 0], ...trunk(0), feet: feet(.13), legPole: s => [1, 0, s * .15]});
  const hinge = u => ({
    P: [-.25 * u, standingHip - .15 * u, 0], ...trunk((4 + 61 * u) * DEG),
    feet: feet(.13), legPole: s => [1, 0, s * .12], headTilt: -.1 * u
  });
  function lift(frame, offset, armPole = s => [-1, -.2, s * .25]) {
    const shoulder = add(frame.P, mul(frame.up, L.trunk));
    const hands = [1, -1].map(s => {
      const [x, y, width] = offset(s);
      return add(shoulder, [x, y, s * width]);
    });
    return body({...frame, hands, armPole, kit: {type: "db", at: hands}});
  }
  function motion(name, muscles, phases, pose, yaw = .84, el = .22) {
    return {name, kitLabel: "Dumbbell", yaw, el, muscles, phases, pose};
  }
  function raise(u, lateral) {
    const a = (12 + 77 * u) * DEG;
    const arc = .555 * Math.sin(a);
    return lift(upright(), () => [
      lateral ? .22 * arc : arc, -.555 * Math.cos(a),
      L.shW + (lateral ? .96 * arc : .085)
    ], s => lateral ? [-1, 0, s * .2] : [-.5, -.7, s * .5]);
  }
  const motions = {
    rdl: motion("Dumbbell Romanian deadlift", {hamstrings:1, glutes:.9, lowerBack:.55, forearms:.35}, [
      ["Stand", .5, 0, 0, .35, "Hold the weights beside your thighs. Soften your knees."],
      ["Hinge", 2.3, 0, 1, .8, "Keep a slight bend in the knees. Push the hips back and lower the weights close to the legs."],
      ["Stand up", 1.3, 1, 0, 1, "Press through both feet and bring your hips forward."]
    ], u => {
      const frame=hinge(u), hipX=-.25*u;
      const legReach=mix(standingHip-L.ank,.871,u);
      frame.P=[hipX,L.ank+Math.sqrt(legReach*legReach-hipX*hipX),0];
      Object.assign(frame,trunk((4+69*u)*DEG));
      return lift(frame,()=>[.025-.11*u,-.552,.345]);
    }, 1.07),
    dbShoulderPress: motion("Dumbbell shoulder press", {delts:1,triceps:.7,traps:.45,abs:.3}, [
      ["Set", .45, 0, 0, .4, "Hold a weight beside each shoulder. Keep your ribs down."],
      ["Press", 1.25, 0, 1, 1, "Press up with your elbows slightly forward."],
      ["Lower", 1.8, 1, 0, .7, "Bring the weights back to shoulder height."]
    ], u => lift({...upright(),shoulderLift: .07 * u}, () => [mix(.14,.045,u),mix(.09,.618,u),mix(.37,.3,u)], s => [.2,-1,s*.8])),
    dbChestPress: {...motion("Dumbbell bench press", {chest:1,triceps:.65,delts:.85}, [
      ["Set", .5, 0, 0, .4, "Plant both feet. Hold the weights above your chest."],
      ["Lower", 2.1, 0, 1, .7, "Lower the weights to either side of your chest."],
      ["Press", 1.2, 1, 0, 1, "Press up and slightly inward, keeping your wrists over your elbows."]
    ], u => {
      const p = MOTIONS.bench.pose(u);
      return lift({P:p.P, up:p.up, front:p.front, headTilt:.09, feet:p.legs, legPole:s=>[0,1,s*.3]},
        () => [mix(.018,.14,u), mix(.565,.105,u), mix(.31,.45,u)], s=>[.6,-.8,s*.7]);
    }, -.65,.57), gear:"bench"},
    lateralRaise: motion("Dumbbell lateral raise", {delts:1,traps:.45}, [
      ["Raise", 1.35, 0, 1, 1, "Lift the weights out to the sides with a slight bend in your elbows."],
      ["Hold", .35, 1, 1, .9, "Pause near shoulder height."],
      ["Lower", 2, 1, 0, .6, "Lower the weights without swinging."]
    ], u => raise(u,true), .55),
    frontRaise: motion("Dumbbell front raise", {delts:1,chest:.25,abs:.25}, [
      ["Raise", 1.4, 0, 1, 1, "Lift both weights forward. Keep your torso still."],
      ["Pause", .35, 1, 1, .85, "Stop when your hands reach shoulder height."],
      ["Lower", 1.8, 1, 0, .6, "Lower the weights in the same arc."]
    ], u => raise(u,false), 1.05),
    dbSquat: motion("Dumbbell squat", {quads:1,glutes:.9,adductors:.55,abs:.35}, [
      ["Brace", .45, 0, 0, .35, "Stand with a weight outside each thigh. Brace your stomach."],
      ["Squat", 1.9, 0, 1, .8, "Bend your hips and knees together. Keep the weights outside your knees."],
      ["Stand", 1.2, 1, 0, 1, "Press through both feet to stand tall."]
    ], u => {
      const p=MOTIONS.squat.pose(.8*u);
      return lift({P:p.P, up:p.up, front:p.front, feet:p.legs, legPole:s=>[1,0,s*.35]}, () => [.015,-.55,.37]);
    }),
    hammerCurl: motion("Hammer curl", {biceps:1,forearms:.85}, [
      ["Curl", 1.2, 0, 1, 1, "Keep your thumbs up as you bend both elbows."],
      ["Hold", .3, 1, 1, .85, "Pause with your upper arms close to your sides."],
      ["Lower", 1.7, 1, 0, .65, "Straighten your elbows slowly."]
    ], u => {
      const a=(10+114*u)*DEG;
      return lift(upright(), () => [.035 + L.farm*Math.sin(a),-.235-L.farm*Math.cos(a),.335], s=>[-1,-1,s*(.3-.49*u)]);
    }),
    dbRow: motion("Bent-over dumbbell row", {lats:1,traps:.85,biceps:.5,lowerBack:.45}, [
      ["Hinge", .5, 0, 0, .45, "Stay bent forward from the hips and let the weights hang below your shoulders."],
      ["Row", 1.1, 0, 1, 1, "Pull your elbows toward your hips."],
      ["Reach", 1.8, 1, 0, .65, "Let your arms straighten while staying bent forward."]
    ], u => lift(hinge(.84), () => [mix(.025,-.19,u),mix(-.55,-.185,u),mix(.32,.34,u)], s=>[-1,.45,s*.45]), 2.04),
    reverseFly: motion("Bent-over reverse fly", {delts:1,traps:.65,lowerBack:.35}, [
      ["Hinge", .5, 0, 0, .4, "Bend forward from the hips with a soft bend in your elbows."],
      ["Open", 1.4, 0, 1, 1, "Lift the weights apart until your upper arms line up with your back."],
      ["Lower", 2, 1, 0, .65, "Bring your hands back beneath your shoulders."]
    ], u => {
      const a=(12+73*u)*DEG;
      return lift(hinge(1), () => [-.06*u,-.55*Math.cos(a),L.shW+.55*Math.sin(a)], s=>[-1,.2,s*.4]);
    }, 2.45),
    dbTricepsExtension: motion("Lying dumbbell triceps extension", {triceps:1}, [
      ["Set", .5, 0, 0, .4, "Lie on the bench with the weights above your shoulders."],
      ["Bend", 1.8, 0, 1, .75, "Bend your elbows and lower the weights beside your head."],
      ["Extend", 1.25, 1, 0, 1, "Straighten your elbows while keeping your upper arms still."]
    ], u => {
      // The upper arms stay fixed, tilted 10 degrees toward the head. Only the elbows bend.
      const p=MOTIONS.bench.pose(0), a=(6+100*u)*DEG, hands=[];
      const b=body({P:p.P,up:p.up,front:p.front,headTilt:.09,feet:p.legs,legPole:s=>[0,1,s*.3],armPole:s=>[1,.9,s*.35],
        arm(sh,s){
          const el=add(sh,mul(norm([-.176,1,s*.2]),L.uarm)), hand=add(el,mul(norm([-Math.sin(a),Math.cos(a),s*.12]),L.farm));
          hands.push(hand);return [el,hand];
        }});
      for(const arm of b.arms)arm.pole=norm(sub(arm.el,mix(arm.sh,arm.hand,.5)));
      b.kit={type:"db",at:hands};
      return b;
    }, -1,.49)
  };
  motions.dbTricepsExtension.gear="bench";
  return motions;
}
