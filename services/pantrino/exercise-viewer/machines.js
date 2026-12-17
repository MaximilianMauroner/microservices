export function machineMotions({body, feet, trunk, standingHip, L, DEG, add, mul, norm, mix}) {
  const high = [.46, 1.92, 0], low = [.58, .16, 0], row = [1.2, .70, 0];
  const standing = (pulley, start, end, underhand = false) => u => {
    const angle = mix(start, end, u) * DEG;
    const b = body({
      P: [0, standingHip, 0], ...trunk(underhand ? 0 : .08), feet: feet(.14),
      legPole: side => [1, 0, side * .12], armPole: side => [-1, -.25, side * (.14 - (underhand ? .2*u : 0))],
      arm(sh, side) {
        const elbow = add(sh, mul(norm([.14, -1, side * .09]), L.uarm));
        const reach = L.farm + .012 * (underhand ? 1-u : u);
        return [elbow, add(elbow, [reach * Math.sin(angle), -reach * Math.cos(angle), 0])];
      },
    });
    const [x,y] = b.arms[0].hand;
    b.kit = {type: 'cable', c: [x,y,0], pulley, underhand};
    return b;
  };
  return {
    pullUp: {
      name: "Pull-up", kitLabel: "Pull-up bar", gear: "pullupRack", yaw: 2.79, el: .09,
      muscles: {lats: 1, biceps: .65, traps: .55, forearms: .55, abs: .3},
      phases: [["Hang", .55, 0, 0, .4, "Hang with an overhand grip just outside shoulder width."], ["Pull", 1.25, 0, 1, 1, "Drive your elbows down and bring your chin above the bar."], ["Hold", .35, 1, 1, .95, "Keep your neck in line with your spine."], ["Lower", 1.8, 1, 0, .65, "Lower to a controlled hang."]],
      pose(u) {
        const c=[.15,2.29,0], P=[mix(.06,-.005,u),mix(1.191,1.72,u),0];
        const pose=body({P,...trunk(-.03*u), shoulderLift:.10*(1-u), feet:[1,-1].map(side=>({ankle:add(P,[-.212,-.80,side*.106])})),
          legPole:side=>[1,0,side*.015], armPole:side=>[-.5,-.9,side*.85],
          hands:[1,-1].map(side=>add(c,[0,0,side*.33])), kit:{type:"fixedBar",c}});
        for(const leg of pose.legs){
          const shinPitch=Math.atan2(leg.ankle[0]-leg.knee[0],leg.knee[1]-leg.ankle[1]);
          const pitch=shinPitch-9*DEG;
          leg.toe=add(leg.ankle,[.20*Math.cos(pitch)+.08*Math.sin(pitch),
            .20*Math.sin(pitch)-.08*Math.cos(pitch),leg.side*.009]);
        }
        return pose;
      },
    },
    cableRow: {
      name: "Seated cable row", kitLabel: "Cable", gear: "rowStation", pulley: row, yaw: 2.36, el: .24,
      muscles: {lats: 1, traps: .85, biceps: .55, delts: .45, forearms: .3},
      phases: [["Set", .5, 0, 0, .3, "Sit tall with your feet planted and knees bent."], ["Row", 1.2, 0, 1, 1, "Draw the bar toward your lower ribs. Keep your chest up."], ["Hold", .4, 1, 1, .85, "Pause with your elbows behind you."], ["Reach", 1.6, 1, 0, .55, "Straighten your arms under control."]],
      pose(u) {
        const c = [mix(.612, .16, u), mix(.91, .79, u), 0];
        return body({gripLength: L.farm + .026, P: [0,.607,0], ...trunk(mix(.09,-.04,u)), feet: feet(.17,.56),
          legPole: side => [.2,1,side*.12], armPole: side => [-.8,-.8,side*.43],
          hands: [1,-1].map(s => add(c,[0,0,s*.245])), kit: {type: "cable",c,pulley:row}});
      },
    },
    pushdown: {
      name: "Triceps pushdown", kitLabel: "Cable", gear: "cableTower", pulley: high, yaw: 1.93, el: .18,
      muscles: {triceps: 1, forearms: .35, abs: .2},
      phases: [["Set", .5, 0, 0, .3, "Stand close to the pulley with your elbows at your sides."], ["Extend", 1, 0, 1, 1, "Press the bar toward your thighs. Keep your upper arms still."], ["Hold", .35, 1, 1, .85, "Pause with your elbows straight."], ["Return", 1.6, 1, 0, .55, "Bend your elbows slowly until your forearms are about level with the floor."]],
      pose: standing(high, 103, 17),
    },
    cableCurl: {
      name: "Cable curl", kitLabel: "Cable", gear: "cableTower", pulley: low, yaw: 1.93, el: .18,
      muscles: {biceps: 1, forearms: .55},
      phases: [["Set", .45, 0, 0, .3, "Face the low pulley and take an underhand grip."], ["Curl", 1.1, 0, 1, 1, "Bend your elbows and bring the bar toward your shoulders. Keep your elbows at your sides."], ["Hold", .35, 1, 1, .9, "Pause at the top. Keep your shoulders still."], ["Lower", 1.65, 1, 0, .55, "Lower the bar slowly until your arms are nearly straight."]],
      pose: standing(low, 20, 139, true),
    },
  };
}

export function cableStation(m, gear, kit, {box, disc, M, obstructions}) {
  const [x,y] = m.pulley, seated = m.gear === "rowStation", h = seated ? 1.24 : 2.01;
  for(const z of [-.2,.2]) {
    box(gear,M.frame,[x+.14,h/2,z],[.065,h,.055]);
    box(gear,M.frame,[x+.1,.035,z],[.49,.07,.085]);
    box(gear,M.metal,[x+.055,h/2,z*.64],[.012,h-.08,.012]);
  }
  box(gear,M.frame,[x+.14,h,0],[.07,.05,.445]);
  box(gear,M.frame,[x+.14,.065,0],[.07,.06,.445]);
  const loaded = [];
  for(let i=0;i<9;i++) {
    const plate = box(gear,M.plate,[x+.055,.11+i*.037,0],[.13,.030,.33]);
    if(i>=5) loaded.push(plate);
  }
  const liftLine = box(gear,M.metal,[x+.055,.5,0],[.006,1,.006]);
  box(gear,M.frame,[x+.065,y,0],[.18,.055,.035]);
  const wheel=disc(.055,.048,M.plate,0,32);
  wheel.position.set(x,y,0);gear.add(wheel);
  obstructions.push(...gear.children);
  if(seated) {
    const seat=box(gear,M.pad,[-.025,.4665,0],[.42,.087,.34]);
    seat.rotation.z=-.05;
    for(const sx of [-.17,.19]) {
      box(gear,M.frame,[sx,.24,0],[.055,.43,.065]);
      box(gear,M.frame,[sx,.025,0],[.07,.05,.41]);
    }
  }
  kit.add(disc(.014,.65,M.metal,0,16));
  for(const z of [-.235,.235])kit.add(disc(.016,.135,M.knurl,z,16));
  const initial = m.pose(0).kit.c;
  const initialLength = Math.hypot(initial[0]-x,initial[1]-y);
  return function liftStack(handle) {
    const rise = Math.hypot(handle.x-x,handle.y-y) - initialLength;
    loaded.forEach((plate,i) => { plate.position.y=.11+(i+5)*.037+rise; });
    const top=.421+rise;
    liftLine.position.y=(h+top)/2;
    liftLine.scale.y=h-top;
  };
}

export function pullupRack(gear, {box, disc, M}) {
  for(const z of [-.58,.58]) {
    box(gear,M.frame,[.40,1.145,z],[.065,2.29,.065]);
    box(gear,M.frame,[.32,.03,z],[.83,.06,.085]);
    box(gear,M.frame,[.275,2.29,z],[.315,.055,.055]);
  }
  const shaft=disc(.015,1.22,M.metal,0,24);
  shaft.position.set(.15,2.29,0);gear.add(shaft);
  for(const z of [-.33,.33]){
    const sleeve=disc(.016,.18,M.knurl,z,16);
    sleeve.position.set(.15,2.29,z);gear.add(sleeve);
  }
}
