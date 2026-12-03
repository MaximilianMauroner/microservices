const neckKeys = ["neck", "neckBack"];

export function trunkMotions({body, feet, trunk, standingHip, add}) {
  function position(key, effort) {
    const rightHand = {neck:[.10,1.70,.13], neckBack:[-.15,1.69,.13], breathing:[.13,1.64,.05]}[key];
    const b = body({
      P:[0,standingHip,0], ...trunk(0), feet:feet(.135), legPole:()=>[1,0,0],
      hands:key==="pelvic" ? [[.015,1.18,.194],[.015,1.18,-.194]] : [rightHand, [.095,.94,-.28]],
      armPole:s=>s===1 && rightHand ? [key==="neckBack"?-1:1,.14,.85] : [-1,-.22,s*.27],
      kit:{type:"none"}
    });
    b.trunkTraining = {key,effort};
    return b;
  }
  const exercises={};
  for(const key of neckKeys){
    const back=key==="neckBack", contact=back?"back of your head":"forehead";
    exercises[key]={name:back?"Neck extension isometric":"Gentle neck isometric",kitLabel:"Hand resistance",exerciseSource:"https://my.clevelandclinic.org/health/body/21670-neck-muscles",
      targetRoles:{primary:[key],support:[]},roleNote:back?"The neck extensors press back into the hand while the head stays still.":"The neck flexors press the forehead into the hand while the head stays still.",
      yaw:back?-2.35:-1.08,el:.11,focus:[-.01,1.57,.015],zoom:2.45,
      muscles:back?{traps:.45}:{},gear:"pressureCue",
      phases:[["Set your hand",.95,0,0,.15,"Place one palm against the "+contact+". Keep your eyes level."],
        ["Build pressure",1.4,0,1,.72,"Press gently into your palm. The arrow shows the direction of head pressure."],
        ["Hold steady",1.5,1,1,.9,"Match the pressure with your hand. Keep breathing with your head still."],
        ["Ease off",1.5,1,0,.25,"Ease the pressure gradually. Keep your hand in contact."]],
      pose:u=>position(key,u)};
  }
  exercises.breathing={name:"Resisted inhalation",kitLabel:"Inspiratory trainer",exerciseSource:"https://my.clevelandclinic.org/health/articles/9445-diaphragmatic-breathing",targetRoles:{primary:["breathing"],support:[]},
    roleNote:"The diaphragm draws down and the inspiratory intercostals help expand the rib cage. The model shows rib movement during the breath.",gear:"breathTrainer",
    yaw:-.82,el:.08,focus:[.035,1.38,.025],zoom:1.95,muscles:{abs:.35},
    phases:[["Set the trainer",.4,0,0,.2,"Seal your lips around the mouthpiece. Start after a comfortable exhale."],
      ["Breathe in",2.4,0,1,1,"Draw air through the trainer. Let your lower ribs expand and keep your shoulders relaxed."],
      ["Breathe out",3.2,1,0,.35,"Exhale comfortably and let your ribs settle."]],
    pose:u=>position("breathing",u)};
  exercises.pelvic={name:"Breathing and pelvic-floor coordination",kitLabel:"Bodyweight",exerciseSource:"https://teachmeanatomy.info/pelvis/muscles/pelvic-floor/",targetRoles:{primary:["pelvic"],support:["breathing"]},
    roleNote:"The diaphragm and pelvic floor coordinate with the breath. The internal diagram shows the pelvic floor yielding during inhalation and lifting gently with exhalation.",gear:"pelvicOverlay",
    yaw:.19,el:.14,focus:[0,.913,0],zoom:4.2,muscles:{abs:.4},
    phases:[["Inhale and relax",2.8,1,0,.3,"Let your lower ribs widen and the pelvic floor soften. Watch the gold dot lower between the fixed edges of the pelvic floor."],
      ["Exhale and gently lift",3.4,0,1,.85,"As the breath leaves, gently lift the pelvic floor. The gold dot rises as the center lifts. Keep your hips still and relax on the next inhale."]],
    pose:u=>position("pelvic",u)};
  return exercises;
}

// These shape changes belong to the athlete's existing skin. Each rig has its
// own influences so a ghost pose can show the other end of the breath cycle.
function breathingSkin(r,THREE) {
  if(r.trunkSkin)return r.trunkSkin;
  const mesh=r.armSkin;
  if(!mesh)return null;
  const g=mesh.geometry.clone(),source=g.attributes.position;
  const zero=new THREE.Float32BufferAttribute(new Float32Array(source.count*3),3);
  const at={};
  for(const channel of ["ribs","neck","neckBack"]){
    const values=new Float32Array(source.count*3);
    for(let i=0;i<source.count;i++){
      const x=source.getX(i),y=source.getY(i),z=source.getZ(i);
      if(channel==="ribs"){
        if(y<1.02||y>1.51||Math.abs(x)>.235)continue;
        const region=Math.exp(-(((y-1.294)/.123)**2))*(1-THREE.MathUtils.smoothstep(Math.abs(x),.15,.225));
        values[3*i]=x*.115*region;
        values[3*i+1]=.004*region;
        values[3*i+2]=(z+.044)*.115*region;
      }else{
        const back=channel==="neckBack", height=(y-1.568)/.039;
        if(Math.abs(height)>2.3||Math.abs(x)>.084)continue;
        const region=Math.exp(-(height**2+((Math.abs(x)-.036)/.027)**2+((z-(back?-.076:-.013))/.044)**2));
        values[3*i]=Math.sign(x)*.0035*region;
        values[3*i+2]=(back?-.003:.003)*region;
      }
    }
    at[channel]=g.morphAttributes.position.length;
    const delta=new THREE.Float32BufferAttribute(values,3);
    delta.name="training_"+channel;
    mesh.morphTargetDictionary[delta.name]=at[channel];
    g.morphAttributes.position.push(delta);
    g.morphAttributes.normal?.push(zero);
    mesh.morphTargetInfluences.push(0);
  }
  mesh.geometry=g;
  r.trunkSkin={mesh,at};
  return r.trunkSkin;
}

const headPins={neck:[-.017,1.749,.051],neckBack:[-.016,1.71,-.144],breathing:[0,1.636,.066]};
function headPoint(r,key,THREE){
  const mesh=r.armSkin, p=new THREE.Vector3(),goal=new THREE.Vector3(...headPins[key]);
  r.trunkPins??={};
  if(r.trunkPins[key]===undefined){
    const pos=mesh.geometry.attributes.position;
    let best=Infinity;
    for(let i=0;i<pos.count;i++){
      p.fromBufferAttribute(pos,i);
      const d=p.distanceToSquared(goal);
      if(d<best){best=d;r.trunkPins[key]=i}
    }
  }
  mesh.getVertexPosition(r.trunkPins[key],p);
  return mesh.localToWorld(p);
}

export function trunkPose(r,b,{THREE,aim,limb,grip,turnBone,wp,sub,add,mul,norm}) {
  const state=b.trunkTraining;
  if(!state&&!r.trunkSkin)return;
  const skin=breathingSkin(r,THREE);
  if(!skin)return;
  const {key,effort}=state||{};
  const influences=skin.mesh.morphTargetInfluences;
  influences[skin.mesh.morphTargetDictionary.training_ribs]=key==="breathing"?effort:key==="pelvic"?1-effort:0;
  influences[skin.mesh.morphTargetDictionary.training_neck]=key==="neck"?effort:0;
  influences[skin.mesh.morphTargetDictionary.training_neckBack]=key==="neckBack"?effort:0;
  if(!state)return;
  const s=r.side[1],a=b.arms[0];
  if(key==="pelvic"){
    for(const side of [1,-1])aim(r.side[side].handFrame,[.22,-.97,-side*.05],[-1,0,0]);
    return;
  }
  const base=headPoint(r,key,THREE);
  if(key==="breathing"){
    const fingers=[.73,0,-.68], knuckles=[0,-1,0];
    const object=base.clone().add(new THREE.Vector3(.062,-.047,0));
    const knuckle=object.clone().add(new THREE.Vector3(.006,.008,.039));
    aim(s.handFrame,fingers,knuckles);
    const wrist=sub(knuckle.toArray(),sub(wp(s.fingers[3]),wp(s.hand)));
    limb(s.arm,s.fore,wrist,[.45,-.30,.76],Math.hypot(...s.arm.d),Math.hypot(...s.fore.d));
    aim(s.handFrame,fingers,knuckles);grip(s,.55);
    // Wrap each phalanx tangentially around the vertical handle.
    function curl(bone,clockwise){
      const [x,,z]=sub(wp(bone),object.toArray()),distance=Math.hypot(x,z);
      const tangent=Math.min(1,.033/Math.max(.001,distance)),radial=-Math.sqrt(1-tangent*tangent);
      turnBone(bone,[radial*x+clockwise*tangent*z,0,radial*z-clockwise*tangent*x]);
    }
    for(const finger of s.fingers)curl(finger,1);
    const thumb=s.thumb[0].b;
    const pad=object.clone().add(new THREE.Vector3(-.026,.028,.027));
    turnBone(thumb,sub(pad.toArray(),wp(thumb)));
    curl(thumb.children[0],-1);curl(thumb.children[0].children[0],-1);
    return;
  }
  const back=key==="neckBack";
  const fingers=back?norm([.22,.13,-.97]):norm([-.053,.235,-.97]);
  const knuckles=back?[.02,1,.13]:[-.318,-.944,-.20];
  aim(s.handFrame,fingers,knuckles);
  const palm=mul(sub(wp(s.fingers[3]),wp(s.hand)),.62);
  const wrist=sub(add(base.toArray(),back?[-.044,.006,0]:[.051,.0073,-.001]),palm);
  limb(s.arm,s.fore,wrist,a.pole,Math.hypot(...s.arm.d),Math.hypot(...s.fore.d));
  aim(s.handFrame,fingers,knuckles);
  const thumb=back?[-.13,-.36,-.92]:[.393,.297,-.87];
  for(const segment of s.thumb)aim(segment,thumb,knuckles);
}

export function trunkGear(key,gear,{M},THREE){
  const V=(x,y,z)=>new THREE.Vector3(x,y,z);
  if(neckKeys.includes(key)){
    const back=key==="neckBack",sign=back?-1:1;
    const arrow=new THREE.ArrowHelper(V(sign,0,0),V(sign*.14,1.70,-.03),.064,0xd17527,.023,.019);
    gear.add(arrow);
    const shaft=new THREE.Mesh(new THREE.CylinderGeometry(.0025,.0025,.053,10),new THREE.MeshStandardMaterial({color:0xc36a22}));
    shaft.rotation.z=Math.PI/2;gear.add(shaft);
    return (b,center,r)=>{
      const side=r.side[1];
      const p=side.hand.getWorldPosition(new THREE.Vector3()).lerp(side.fingers[3].getWorldPosition(new THREE.Vector3()),.62);
      p.x+=sign*.024;
      const amount=b.trunkTraining.effort,length=.023+.066*amount;
      arrow.position.copy(p);arrow.setLength(length,.018,.017);
      shaft.position.copy(p);shaft.position.x+=sign*(length-.013)/2;shaft.scale.y=(length-.013)/.053;
      arrow.visible=shaft.visible=amount>.018;
    };
  }
  if(key==="breathing"){
    const pieces=[];
    function cylinder(radius,height,offset,dir,material){
      const c=new THREE.Mesh(new THREE.CylinderGeometry(radius,radius,height,24),material);
      c.quaternion.setFromUnitVectors(V(0,1,0),new THREE.Vector3(...dir).normalize());
      c.userData.offset=new THREE.Vector3(...offset);pieces.push(c);gear.add(c);return c;
    }
    cylinder(.010,.055,[.026,0,0],[1,0,0],M.pad);
    cylinder(.018,.024,[.055,0,0],[1,0,0],M.frame);
    cylinder(.016,.086,[.062,-.041,0],[0,1,0],M.inset);
    cylinder(.019,.016,[.062,-.083,0],[0,1,0],M.pad);
    return (b,center,r)=>{
      const lip=headPoint(r,key,THREE);
      for(const p of pieces)p.position.copy(lip).add(p.userData.offset);
    };
  }
  if(key==="pelvic"){
    const diagram=new THREE.Group();gear.add(diagram);
    const rings=9,segments=40,vertices=[],indices=[];
    for(let j=0;j<=rings;j++)for(let i=0;i<=segments;i++){
      const angle=2*Math.PI*i/segments,rad=j/rings;
      vertices.push(.088*rad*Math.cos(angle),.035*(rad**1.7),.085*rad*Math.sin(angle));
      if(j<rings&&i<segments){const a=j*(segments+1)+i, c=a+segments+1;indices.push(a,c,a+1,a+1,c,c+1)}
    }
    const geo=new THREE.BufferGeometry();
    geo.setAttribute("position",new THREE.Float32BufferAttribute(vertices,3));geo.setIndex(indices);geo.computeVertexNormals();
    const layer=new THREE.Mesh(geo,new THREE.MeshBasicMaterial({color:0xec9e48,transparent:true,opacity:.87,side:THREE.DoubleSide,depthTest:false,depthWrite:false}));
    layer.position.set(-.01,.875,0);layer.renderOrder=6;layer.name="pelvic-floor";diagram.add(layer);
    const rim=new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(Array.from({length:segments},(_,i)=>V(.088*Math.cos(i*2*Math.PI/segments),.035,.085*Math.sin(i*2*Math.PI/segments)))),new THREE.LineBasicMaterial({color:0xf9e8d3,depthTest:false,depthWrite:false,transparent:true,opacity:.83}));
    rim.position.copy(layer.position);rim.renderOrder=7;diagram.add(rim);
    const centerMarker=new THREE.Mesh(new THREE.SphereGeometry(.006,12,8),new THREE.MeshBasicMaterial({color:0xffe79b,depthTest:false,depthWrite:false}));
    centerMarker.renderOrder=8;diagram.add(centerMarker);
    const strands=[];
    for(const across of [-.78,-.54,-.28,0,.28,.54,.78]){
      const points=[];
      for(let n=0;n<=24;n++){
        const x=(n/12-1)*Math.sqrt(1-across*across),z=across+Math.sign(across)*.12*(1-x*x);
        points.push(V(.088*x,0,.085*z));
      }
      const fiber=new THREE.Line(new THREE.BufferGeometry().setFromPoints(points),new THREE.LineBasicMaterial({color:0x673e32,transparent:true,opacity:.94,depthTest:false,depthWrite:false}));
      fiber.renderOrder=7;diagram.add(fiber);strands.push(fiber);
    }
    return (b,center,r)=>{
      const hip=r.hips.b.getWorldPosition(new THREE.Vector3());
      layer.position.copy(hip).add(V(.003,-.116,0));rim.position.copy(layer.position);
      const data=geo.attributes.position,effort=b.trunkTraining.effort;
      for(let j=0;j<=rings;j++){
        const rad=j/rings,y=.035*(rad**1.7)+.026*effort*(1-rad*rad);
        for(let i=0;i<=segments;i++)data.setY(j*(segments+1)+i,y);
      }
      data.needsUpdate=true;
      centerMarker.position.copy(layer.position);centerMarker.position.y+=.026*effort;
      for(const fiber of strands){
        fiber.position.copy(layer.position);
        const p=fiber.geometry.attributes.position;
        for(let i=0;i<p.count;i++){
          const radius=Math.min(1,Math.hypot(p.getX(i)/.088,p.getZ(i)/.085));
          p.setY(i,.035*radius**1.7+.026*effort*(1-radius*radius));
        }
        p.needsUpdate=true;
      }
    };
  }
}
