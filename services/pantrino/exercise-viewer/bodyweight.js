export function bodyweightMotions({ body, feet, trunk, L, add, mul, norm, mix, MOTIONS }) {
  const kit = { type: "none" };
  const sides = [1, -1];
  const press = (u) => {
    const angle = mix(.224, -.054, u), up = [Math.cos(angle), Math.sin(angle), 0];
    const ankle = [-.68, .217, 0], P = add(ankle, mul(up, L.thigh + L.shin - .001));
    return body({ P, up, front: [up[1], -up[0], 0], feet: sides.map(s => ({
      ankle: add(ankle, [0, 0, s * L.hipW]), toe: [-.66, .037, s * L.hipW]
    })), legPole: () => [0,-1,0], hands: sides.map(s => [.61,.032,s*.27]),
      armPole: s => [-1,0,s*.63], kit: { ...kit, palmDirection: [1,0,0] } });
  };
  const squat = (u) => {
    const base = MOTIONS.squat.pose(u), { P, up, front, S } = base;
    return body({ P, up, front, feet: feet(.16), legPole: s => [1,0,s*.35],
      hands: sides.map(s => add(S, [mix(.17,.45,u),mix(-.44,-.055,u),s*.20])),
      armPole: s => [-1,-1,s*.2], kit });
  };
  return {
    pushup: { name: "Push-up",
      targetRoles:{primary:["midPec","upperPec","tricepsLong","tricepsOuter","tricepsDeep"],support:["frontDelt","serratus","rectusAbs","oblique"]},
      roleNote:"The chest brings the upper arms inward and the triceps straighten the elbows. The abdominal wall holds the trunk in line.",
      exerciseSource:"https://www.strengthlog.com/push-up/", kitLabel: "Bodyweight", yaw: 1.21, el: .31,
      muscles: { chest: 1, triceps: .85, delts: .55, abs: .45 },
      phases: [["Set",.5,0,0,.45,"Plant your palms just outside shoulder width. Keep one straight line from head to heels."],["Lower",1.7,0,1,.75,"Bend your elbows and lower your chest between your hands."],["Press",1.2,1,0,1,"Push the floor away. Lift your shoulders and hips together."]], pose: press },
    plank: { name: "High plank",
      targetRoles:{primary:["rectusAbs","oblique","deepAbs"],support:["serratus","frontDelt","tricepsOuter","gluteMax"]},
      roleNote:"The abdominal wall resists arching while the shoulders and elbows support your weight. Hold the position and breathe.",
      exerciseSource:"https://health.clevelandclinic.org/plank-exercise-benefits", kitLabel: "Bodyweight", yaw: 1.3, el: .27,
      muscles: { abs: 1, delts: .55, glutes: .45, quads: .3 },
      phases: [["Hold",6,0,0,.8,"Press through your palms and keep one straight line from head to heels. Squeeze your glutes, brace your stomach and breathe steadily."]], pose: () => press(0) },
    airSquat: { name: "Bodyweight squat",
      exerciseSource:"https://www.strengthlog.com/air-squat/", kitLabel: "Bodyweight", yaw: 1.0, el: .27,
      muscles: { quads: 1, glutes: .9, adductors: .55, abs: .35, calves: .2 },
      phases: [["Set",.5,0,0,.35,"Stand with feet shoulder width apart."],["Lower",1.8,0,1,.75,"Push your hips back and down and reach your arms forward. Keep your heels down and your knees over your toes."],["Stand",1.2,1,0,1,"Press through both feet and stand tall."]], pose: squat },
    reverseLunge: { name: "Reverse lunge", drivingLeg:"right",
      targetRoles:{primary:["vastLat","vastMed","vastInt","gluteMax"],support:["rectusFem","adduct","hipAbd","deepAbs"]},
      roleNote:"The planted front leg supplies most of the drive. The lateral glutes help keep the pelvis level. Repeat with the other leg.",
      exerciseSource:"https://www.strengthlog.com/reverse-body-weight-lunges/", kitLabel: "Bodyweight", yaw: 1.27, el: .25,
      muscles: { quads: 1, glutes: 1, adductors: .45, hamstrings: .3, abs: .3 },
      phases: [["Step back",.9,0,.44,.4,"Keep your front foot planted and step back."],["Lower",1.1,.44,1,.75,"Lower your rear knee toward the floor. Keep your chest tall."],["Stand",1,1,.44,1,"Press through the front foot to rise."],["Step in",.9,.44,0,.45,"Bring your rear foot back under your hip."]],
      pose(u) {
        const step = Math.min(1,u/.44), lower = Math.max(0,(u-.44)/.56);
        const P = [mix(0,-.33,step)+.04*lower,.964-.164*step-.30*lower,0], torso = trunk(.07), S = add(P,mul(torso.up,L.trunk));
        const lift = .09*Math.sin(Math.PI*step), ankle = [-.86*step,L.ank+.078*step+lift,-.13];
        const b = body({ P,...torso,feet: [{ankle:[0,L.ank,.13]},{ankle,toe:add(ankle,[mix(.20,.11,step),mix(-.08,-.14,step),-.01])}],
          hands: sides.map(s=>add(S,[.17,-.40,s*.27])), armPole: s=>[-1,-1,s*.25],
          legPole: s=>s>0?[1,0,.15]:[1,-.3,0], kit });
        if(step>0 && step<1)b.airborneFeet=["foot_l"];
        return b;
      } },
    gluteBridge: { name: "Glute bridge",
      targetRoles:{primary:["gluteMax"],support:["innerHam","outerHam","adduct","deepAbs"]},
      roleNote:"The glutes extend the hips. The hamstrings assist, including the long head of biceps femoris. Stop when shoulders, hips and knees form a line.",
      exerciseSource:"https://www.strengthlog.com/glute-bridge/", kitLabel: "Bodyweight", yaw: 1.25, el: .26,
      muscles: { glutes: 1, hamstrings: .65, abs: .4 },
      phases: [["Set",.5,0,0,.35,"Lie on your back with feet flat and knees bent."],["Lift",1.2,0,1,.9,"Press through your heels and lift your hips."],["Hold",.6,1,1,1,"Squeeze your glutes and keep your ribs down."],["Lower",1.5,1,0,.6,"Lower your hips slowly to the floor."]],
      pose(u) {
        const rise=mix(.022,.944,u), a=.025-rise, up=[-Math.cos(a),Math.sin(a),0];
        // Work back from the supported upper spine using the athlete's two trunk segments.
        const rot=(x,y,v)=>[x*Math.cos(v)-y*Math.sin(v),x*Math.sin(v)+y*Math.cos(v),0];
        const thoracicFlexion=-rise-.027-.045*u-.017*u*u;
        const P=add([-.0231,.1589,0],add(rot(.122,-.0196,rise+thoracicFlexion*.5),rot(.2105,-.0483,rise)));
        const b=body({P,up,front:[0,1,0],headTilt:-a+mix(.134,.0725,u),feet:sides.map(s=>({ankle:[.63,L.ank+.0015,s*.145]})),legPole:s=>[0,1,s*.03],
          hands:sides.map(s=>[.26,.046,s*.285]),armPole:s=>[0,-.05,s*.55],kit:{...kit,palmDirection:[1,-.16,0],backOnFloor:true}});
        // The rib cage, neck and arms stay at the resting shoulder line.
        const shoulders=[-.180,.111,0], offset=add(shoulders,mul(b.S,-1));
        b.S=shoulders;b.neck=add(shoulders,[-.030,.001,0]);b.head=add(b.head,offset);
        for(const arm of b.arms)arm.sh=add(arm.sh,offset);
        b.thoracicFlexion=thoracicFlexion;
        return b;
      } }
  };
}
