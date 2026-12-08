export function guideMotions({body, feet, trunk, standingHip, L, add, sub, mul, norm, mix, MOTIONS}) {
  const sides=[1,-1], empty={type:"none"};
  const repeat=(work,start,effort,hold,end)=>[
    ["Set up",.75,0,0,.3,start],[work,1.65,0,1,.9,effort],["Hold",.65,1,1,1,hold],["Return",1.8,1,0,.55,end]
  ];
  function upright(P,arm,kit=empty) {
    return body({P,...trunk(0),feet:feet(.135),legPole:()=>[1,0,0],arm,armPole:s=>[-1,-.15,s*.15],kit});
  }
  function hanging(sh,s) {
    const el=add(sh,[.018,-.244,s*.059]);
    return [el,add(el,[.026,-.308,s*.105])];
  }
  function seated(key,u) {
    const P=[0,.582,0];
    const b=upright(P,(sh,s)=>[add(sh,[-.095,-.206,s*.105]),add(sh,[.05,-.36,s*.135])]);
    b.airborneFeet=[];
    for(const leg of b.legs){
      const s=leg.side,working=s===1||key==="rectusFem";
      const theta=key==="rectusFem"?1.34*u:0;
      const tilt=working&&key==="sartorius"?.52*u:0,turn=working&&key==="sartorius"?.42*u:0;
      const knee=add(leg.hip,mul([Math.cos(tilt)*Math.cos(turn),Math.sin(tilt),Math.sin(turn)*Math.cos(tilt)+(s<0&&key==="hipRot"?-.33:0)],L.thigh));
      const inward=working&&(key==="hipRot"||key==="sartorius")?.41*u:0;
      const shin=norm([Math.sin(theta)+.11*tilt,-Math.cos(theta)*Math.cos(inward),-Math.sin(inward)]);
      leg.knee=knee;leg.ankle=add(knee,mul(shin,L.shin));
      leg.pole=norm(sub(knee,mix(leg.hip,leg.ankle,.5)));
      const toe=norm([Math.cos(theta-.33),Math.sin(theta-.33),-Math.sin(inward)*.55+s*.06]);
      leg.toe=add(leg.ankle,mul(toe,.218));
      b.airborneFeet.push(s===1?"foot_r":"foot_l");
    }
    if(key==="rectusFem")b.kit={type:"none",handleGrip:true,gripClosure:.68};
    return b;
  }
  function sidePose(b,P,pitch) {
    const c=Math.cos(pitch),s=Math.sin(pitch);
    const rotate=([x,y,z])=>[y*c-z*s,y*s+z*c,x];
    const p0=b.P,point=p=>add(P,rotate(sub(p,p0)));
    for(const k of ["P","S","neck","head"]) b[k]=point(b[k]);
    for(const k of ["up","front"]) b[k]=rotate(b[k]);
    for(const limb of [...b.legs,...b.arms]){
      for(const k of ["hip","knee","ankle","toe","sh","el","hand"])if(limb[k])limb[k]=point(limb[k]);
      limb.pole=rotate(limb.pole);
    }
    b.footUp=rotate([0,1,0]);
    return b;
  }
  return {
    levator:{name:"Dumbbell shrug",
      targetRoles:{primary:["upperTrap","levator"],support:["grip"]},
      roleNote:"The upper trapezius and levator scapulae elevate the shoulder blades. The finger flexors hold the dumbbells.",
      exerciseSource:"https://www.strengthlog.com/dumbbell-shrug/",kitLabel:"Dumbbell",yaw:2.6,el:.13,focus:[0,1.36,0],zoom:1.9,muscles:{traps:1,forearms:.35},
      phases:repeat("Shrug","Stand tall with the weights at your sides.","Lift both shoulders toward your ears. Keep your arms straight and relaxed and your head still.","Pause at the top for a second.","Lower your shoulders slowly."),
      pose(u){const lift=.052*u,b=upright([0,standingHip,0],(sh,s)=>hanging(add(sh,[0,lift,0]),s));b.clavicleAngle=.31*u;b.kit={type:"db",at:b.arms.map(a=>a.hand)};return b}},
    lumbar:{name:"Suitcase carry",get strideLength(){return MOTIONS.walk.strideLength},targetSides:{lumbar:"left",oblique:"left",grip:"right",upperTrap:"right"},
      targetRoles:{primary:["oblique","lumbar"],support:["grip","hipAbd","erector","upperTrap"]},
      roleNote:"The load pulls the trunk toward the weight. The opposite side of the trunk helps keep you upright as the legs alternate support.",
      exerciseSource:"https://www.strengthlog.com/best-kettlebell-exercises/#h-suitcase-carry",kitLabel:"Dumbbell",yaw:.63,el:.19,linear:true,muscles:{lowerBack:1,abs:.85,forearms:.65,glutes:.45},
      phases:[["Right step",.7,0,.5,.76,"Hold one weight at your right side. Brace your stomach and keep both shoulders level."],["Left step",.7,.5,1,.76,"Take even steps without leaning. Change hands on the next length."]],
      pose(u){
        const b=MOTIONS.walk.pose(u),arm=b.arms[0];
        const swing=.15*Math.atan2(arm.el[0]-arm.sh[0],arm.sh[1]-arm.el[1]);
        const c=Math.cos(swing),s=Math.sin(swing);
        const pendulum=([x,y,z])=>[c*x-s*y,s*x+c*y,z];
        const [elbow,grip]=hanging([0,0,0],1);
        arm.el=add(arm.sh,pendulum(elbow));
        arm.gripOffset=pendulum(grip);
        arm.hand=add(arm.sh,arm.gripOffset);
        arm.pole=[-1,-.15,.12];
        b.kit={type:"db",loadSide:1,at:[arm.hand]};
        return b;
      }},
    pecMinor:{name:"Scapular dip",
      targetRoles:{primary:["lowerTrap","pecMinor","lat"],support:["serratus","tricepsOuter"]},
      roleNote:"The shoulder blades move down relative to the ribs. The elbows stay straight. Pectoralis minor lies under pectoralis major.",
      exerciseSource:"https://www.kenhub.com/en/library/anatomy/pectoralis-minor-muscle",kitLabel:"Parallel bars",gear:"dipRails",yaw:.22,el:.19,focus:[0,1.05,0],zoom:1.25,muscles:{chest:.85,traps:.7,triceps:.45,abs:.35},
      phases:repeat("Press down","Support yourself on parallel bars with elbows straight and feet clear.","Push down through the bars. Lift your trunk a few centimetres while keeping your elbows straight.","Hold your shoulders down for a second.","Let your shoulders rise toward your ears under control without bending your elbows. Stop before it hurts."),
      pose(u){const lift=.046*u,P=[0,1.055+lift,0];const b=body({P,...trunk(.03),feet:sides.map(s=>({ankle:[-.36,.5+lift,s*.12],toe:[-.33,.29+lift,s*.13]})),legPole:()=>[1,0,0],
        arm:(sh,s)=>hanging(add(sh,[0,-lift,0]),s),armPole:s=>[-1,-.15,s*.12],kit:{type:"none",handleGrip:true}});
        b.clavicleAngle=-.27*u;b.airborneFeet=["foot_r","foot_l"];return b}},
    rectusFem:{name:"Leg extension",
      targetRoles:{primary:["rectusFem","vastLat","vastMed","vastInt"],support:[]},
      roleNote:"All four heads of the quadriceps straighten the knee. The seated position holds the hip angle steady.",
      exerciseSource:"https://www.strengthlog.com/leg-extension/",kitLabel:"Machine",gear:"legExtension",trace:b=>b.legs[0].ankle,yaw:1.03,el:.21,muscles:{quads:1},
      phases:repeat("Extend","Sit back against the pad and hold the handles. Line your knees up with the machine's turning point and set the roller above your ankles.","Straighten both knees while your thighs stay on the seat.","Hold your knees straight and squeeze your thighs for a second.","Bend the knees slowly and lower the roller."),pose:u=>seated("rectusFem",u)},
    sartorius:{name:"Seated diagonal hip lift",
      targetRoles:{primary:["hipFlex","sartorius"],support:["hipAbd","hipRot"]},
      roleNote:"Iliopsoas helps lift the thigh. Sartorius assists the combined hip flexion, abduction and outward rotation.",
      exerciseSource:"https://teachmeanatomy.info/lower-limb/muscles/thigh/anterior-compartment/",workingRight:true,kitLabel:"Bench",gear:"guideSeat",trace:b=>b.legs[0].knee,yaw:.39,el:.23,muscles:{quads:.85,glutes:.4,adductors:.3},
      phases:repeat("Lift diagonally","Sit tall with your knees bent.","Raise the right knee up and out and bring the right foot toward the left shin. Keep the pelvis still and do not lean back.","Pause with the knee up and out.","Lower the leg along the same diagonal. Repeat on the left."),pose:u=>seated("sartorius",u)},
    hipRot:{name:"Seated hip external rotation",
      targetRoles:{primary:["hipRot"],support:["gluteMax"]},
      roleNote:"The thigh turns outward as the foot travels inward. The leverage of the short hip rotators changes with hip angle.",
      exerciseSource:"https://doi.org/10.1016/S0021-9290(99)00032-9",workingRight:true,kitLabel:"Resistance band",gear:"hipBand",trace:b=>b.legs[0].ankle,yaw:.25,el:.19,focus:[.43,.36,.07],zoom:2.2,muscles:{glutes:1},
      phases:repeat("Rotate","Sit tall. Fasten the cuff above your right ankle and anchor the band to your right.","Keep the knee still and the thigh flat on the seat. The thigh rolls outward as the foot swings in.","Pause with the foot turned in.","Let the band draw the foot back slowly. Repeat on the left."),pose:u=>seated("hipRot",u)},
    cuffFront:{name:"Band internal rotation",
      targetRoles:{primary:["cuffFront","midPec"],support:["lat","teres","frontDelt"]},
      roleNote:"Subscapularis and pectoralis major turn the upper arm inward. The deep cuff region is projected onto the shoulder surface.",
      exerciseSource:"https://www.orthoinfo.org/bodypart/shoulder/rotator-cuff-and-shoulder-conditioning-program/",workingRight:true,kitLabel:"Resistance band",gear:"armBand",trace:b=>b.arms[0].hand,yaw:.43,el:.34,muscles:{delts:.8,chest:.35,lats:.25},
      phases:repeat("Rotate inward","Anchor the band on your right at elbow height. Bend your right elbow to a right angle.","Keep the elbow tucked and rotate your forearm toward your abdomen.","Pause with your hand at your stomach.","Slowly return your hand outward. Repeat on the left."),
      pose(u){const a=.77-1.53*u;const b=upright([0,standingHip,0],(sh,s)=>{if(s<0)return hanging(sh,s);const el=add(sh,[.05,-.241,.038]);return [el,add(el,[L.farm*Math.cos(a),0,L.farm*Math.sin(a)])]});b.kit={type:"none",handleGrip:true,loadSide:1};b.arms[0].pole=norm(sub(b.arms[0].el,mix(b.arms[0].sh,b.arms[0].hand,.5)));return b}},
    cuffBack:{name:"Side-lying external rotation",
      targetRoles:{primary:["cuffBack"],support:["rearDelt"]},
      roleNote:"Infraspinatus and teres minor turn the upper arm outward. The posterior deltoid assists as the elbow stays tucked.",
      exerciseSource:"https://www.orthoinfo.org/bodypart/shoulder/rotator-cuff-and-shoulder-conditioning-program/",workingRight:true,kitLabel:"Dumbbell",gear:"sidePillow",yaw:1.04,el:.55,muscles:{delts:.85,traps:.35},
      phases:repeat("Rotate outward","Lie on your left side. Tuck your right elbow against your ribs, bent at a right angle.","Turn the forearm up like a door opening. The elbow stays on your ribs.","Pause with the forearm up.","Lower slowly. Repeat on the other side."),
      pose(u){const a=-.25+1.22*u,P=[0,0,0];const b=body({P,...trunk(0),feet:sides.map(s=>({ankle:[-.12,-.78,.13+s*.072]})),legPole:()=>[1,0,0],arm(sh,s){
        if(s<0){const el=add(sh,[.215,.12,-.012]);return [el,add(el,[.235,.085,.036])]}
        const el=add(sh,[.03,-.245,.046]);return [el,add(el,[L.farm*Math.cos(a),.014,L.farm*Math.sin(a)])]
      },armPole:s=>s>0?[0,-1,.34]:[1,-.35,-.1],kit:empty});
      sidePose(b,[-.05,.179,0],.18);b.kit={type:"db",loadSide:1,at:[b.arms[0].hand]};b.airborneFeet=["foot_r","foot_l"];return b}},
    oblique:{name:"Side plank",targetSides:{lumbar:"left",oblique:"left",hipAbd:"left",serratus:"left"},
      targetRoles:{primary:["oblique","lumbar"],support:["hipAbd","deepAbs","serratus"]},
      roleNote:"The lower-side obliques and quadratus lumborum lift and support the trunk. The hip abductors help support the pelvis.",
      exerciseSource:"https://www.strengthlog.com/dynamic-side-plank/",kitLabel:"Bodyweight",yaw:.55,el:.42,muscles:{abs:1,glutes:.7,delts:.55},
      phases:repeat("Lift hips","Lie on your left side with your left elbow below your shoulder and your forearm on the floor. Stagger your feet for balance.","Push through your forearm and lift the hips until shoulders, hips and ankles form a line.","Hold the straight line and keep breathing.","Lower your hips with control. Repeat on the other side."),
      pose(u){const ankle=[-.81,.071,.08],hipHeight=.171+.14*u;
        const tilt=Math.atan2(L.shW,L.trunk)+Math.asin((.289-hipHeight)/Math.hypot(L.trunk,L.shW));
        const P=[.555-L.trunk*Math.cos(tilt)-L.shW*Math.sin(tilt),hipHeight,0];
        const b=upright([0,0,0],(sh,s)=>hanging(sh,s));sidePose(b,P,tilt);
        b.footUp=[.90,.435,0];
        for(const l of b.legs){l.ankle=add(ankle,[l.side>0?.028:.038,l.side>0?-.003:0,l.side*.18]);l.toe=add(l.ankle,[-.05,0,.20]);l.pole=[0,l.side>0?.04:-.12,1]}
        for(const a of b.arms){if(a.side<0){a.el=add(a.sh,[.006,-.247,.019]);a.hand=add(a.el,[0,0,.251]);a.pole=[0,-1,0]}else{a.el=add(a.sh,[-.21,-.11,.077]);a.hand=add(a.el,[-.20,-.12,.08]);a.pole=[0,1,-.3]}}
        return b}}
  };
}

export function guideEquipment(key,gear,{box,disc,M},THREE) {
  const seat=["rectusFem","sartorius","hipRot"].includes(key);
  if(seat){
    box(gear,M.pad,[-.014,.454,0],[.42,.075,.38]);
    for(const x of [-.15,.25]){box(gear,M.frame,[x,.214,0],[.052,.42,.052]);box(gear,M.frame,[x,.025,0],[.07,.05,.52])}
  }
  if(key==="pecMinor"){
    for(const s of [1,-1]){
      const z=s*.356,y=.955;
      const rail=disc(.02,.63,M.knurl,0);rail.rotation.set(0,0,Math.PI/2);rail.position.set(.04,y,z);gear.add(rail);
      for(const x of [-.23,.31]){box(gear,M.frame,[x,y/2,z],[.046,y-.025,.046]);box(gear,M.frame,[x,.023,z],[.08,.046,.23])}
    }
  }
  if(key==="cuffBack") box(gear,M.pad,[.754,.1095,-.034],[.236,.219,.214]);
  if(key==="rectusFem"){
    const pivot=new THREE.Vector3(.429,.582,-.265);
    box(gear,M.frame,[pivot.x,pivot.y/2,pivot.z],[.047,pivot.y,.047]);box(gear,M.frame,[.25,.027,pivot.z],[.42,.054,.054]);
    // Backrest, and a handle beside each hip.
    box(gear,M.pad,[-.18,.82,0],[.07,.5,.36]);box(gear,M.frame,[-.235,.43,0],[.045,.82,.045]);box(gear,M.frame,[-.19,.025,0],[.14,.05,.52]);
    const handles=[1,-1].map(()=>{const grip=disc(.012,.15,M.knurl,0,16),post=box(gear,M.frame,[0,0,0],[.03,1,.03]);gear.add(grip);return {grip,post}});
    const arm=box(gear,M.frame,[0,0,0],[.041,1,.041]),pad=disc(.052,.45,M.pad,0),axle=disc(.015,.56,M.metal,0);gear.add(pad,axle);
    const index=new THREE.Vector3(),little=new THREE.Vector3(),along=new THREE.Vector3(),toFingers=new THREE.Vector3(),palm=new THREE.Vector3(),wrist=new THREE.Vector3(),tip=new THREE.Vector3(),yAxis=new THREE.Vector3(0,1,0);
    return (b,handCenter,rig)=>{
      for(const [i,side] of [1,-1].entries()){
        // Seat each handle in the closed fist the way the wrist-curl weight sits (hand-training.js),
        // and stand its post at the lower end, clear of the hand.
        const {grip,post}=handles[i],hand=rig.side[side];
        hand.fingers[0].getWorldPosition(index);hand.fingers[9].getWorldPosition(little);
        along.subVectors(little,index).normalize();
        toFingers.subVectors(hand.fingers[3].getWorldPosition(tip),hand.hand.getWorldPosition(wrist)).projectOnPlane(along).normalize();
        palm.crossVectors(toFingers,along).multiplyScalar(hand.palmSign);
        grip.position.copy(index).lerp(little,.5).addScaledVector(toFingers,-.0107).addScaledVector(palm,.041);
        grip.quaternion.setFromUnitVectors(yAxis,along);
        tip.copy(grip.position).addScaledVector(along,along.y>0?-.065:.065);
        post.position.set(tip.x,tip.y/2,tip.z);post.scale.y=tip.y;
      }
      const l=b.legs[0],dx=l.ankle[0]-l.knee[0],dy=l.ankle[1]-l.knee[1];
      const x=l.knee[0]+.72*dx-.198*dy,y=l.knee[1]+.72*dy+.198*dx;
      pad.position.set(x,y,0);axle.position.copy(pad.position);const end=new THREE.Vector3(x,y,pivot.z),v=end.clone().sub(pivot);
      arm.scale.y=v.length();arm.position.copy(pivot).lerp(end,.5);arm.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),v.normalize())}
  }
  if(key==="hipRot"||key==="cuffFront"){
    const isArm=key==="cuffFront",anchor=new THREE.Vector3(isArm?.37:.42,isArm?1.22:.228,isArm?.81:.61);
    box(gear,M.frame,[anchor.x,anchor.y/2,anchor.z],[.043,anchor.y,.043]);
    box(gear,M.frame,[anchor.x,.021,anchor.z],[.27,.042,.17]);
    const up=new THREE.Vector3(0,1,0),end=new THREE.Vector3(),direction=new THREE.Vector3();
    function cord(radius,material){
      const mesh=new THREE.Mesh(new THREE.CylinderGeometry(radius,radius,1,12),material);
      gear.add(mesh);
      return (from,to)=>{
        direction.subVectors(to,from);
        mesh.position.copy(from).lerp(to,.5);
        mesh.scale.y=direction.length();
        mesh.quaternion.setFromUnitVectors(up,direction.normalize());
      };
    }
    const band=cord(.007,new THREE.MeshStandardMaterial({color:0xc06c18}));
    if(isArm){
      const grip=cord(.013,M.knurl),topStrap=cord(.005,M.pad),bottomStrap=cord(.005,M.pad);
      const top=new THREE.Vector3(),bottom=new THREE.Vector3(),axis=new THREE.Vector3();
      return (b,handCenter,rig)=>{
        const hand=handCenter(1),fingers=rig.side[1].fingers;
        axis.subVectors(fingers[9].getWorldPosition(top),fingers[0].getWorldPosition(bottom)).normalize();
        top.copy(hand).addScaledVector(axis,.090);
        bottom.copy(hand).addScaledVector(axis,-.068);
        end.subVectors(anchor,hand).projectOnPlane(axis).normalize().multiplyScalar(.132).addScaledVector(axis,.014).add(hand);
        grip(top,bottom);topStrap(top,end);bottomStrap(bottom,end);band(anchor,end);
      };
    }
    const cuff=new THREE.Mesh(new THREE.CylinderGeometry(1,1,.026,40,1,true),new THREE.MeshStandardMaterial({color:0xb96b30,roughness:.9,side:THREE.DoubleSide}));
    cuff.scale.set(.057,1,.050);gear.add(cuff);
    return (b,handCenter,rig)=>{
      const shin=rig.side[1],ankle=shin.foot.b.getWorldPosition(end);
      direction.subVectors(shin.leg.b.getWorldPosition(direction),ankle).normalize();
      cuff.quaternion.setFromUnitVectors(up,direction);
      cuff.position.set(-.014,.105,.005).applyQuaternion(cuff.quaternion).add(ankle);
      end.set(0,0,.050).applyQuaternion(cuff.quaternion).add(cuff.position);
      band(anchor,end);
    }
  }
}
