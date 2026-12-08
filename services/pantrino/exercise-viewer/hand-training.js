const descriptions = {
  wristFlex: ["Wrist curl", "Dumbbell", "Palm up", "Curl", "Support the forearm with the wrist clear of the pad, palm up. Let the weight lower until the wrist bends back.", "Curl the palm toward the forearm. Keep the elbow on the pad.", "Pause at the top. Keep the elbow on the pad.", "https://www.strengthlog.com/dumbbell-wrist-curl/"],
  wristExt: ["Reverse wrist curl", "Dumbbell", "Palm down", "Extend", "Support the forearm palm down, with the hand clear of the pad.", "Lift the knuckles with the wrist. Keep the forearm still.", "Pause with the knuckles up. Keep the forearm still.", "https://www.strengthlog.com/dumbbell-wrist-extension/"],
  pronation: ["Resisted pronation", "Offset weight", "Thumb up", "Turn palm down", "Rest the elbow beside your body. Hold the handle near one end so the weighted end hangs below your little finger.", "Turn the forearm palm down against the off-centre weight. Keep the wrist straight.", "Pause with the palm down.", "https://teachmeanatomy.info/upper-limb/muscles/anterior-forearm/"],
  fingerExt: ["Finger-band extension", "Elastic loop", "Set the loop", "Open the hand", "Place a light elastic loop around your fingers and thumb.", "Spread and straighten the fingers and thumb against the loop.", "Pause with the hand fully open.", "https://teachmeanatomy.info/upper-limb/muscles/posterior-forearm/"]
};

export function handMotions({body,trunk,standingHip,feet,add}) {
  const motions={};
  for(const [key,[name,kitLabel,set,action,setup,cue,hold,exerciseSource]] of Object.entries(descriptions)){
    const fingers=key==="fingerExt",pronation=key==="pronation";
    const note=fingers?"The finger and thumb extensors open the hand. The finger abductors help spread the digits.":pronation?"The forearm pronators turn the radius over the ulna. The finger flexors keep the offset handle in the hand.":"The wrist "+(key==="wristFlex"?"flexors curl the palm up":"extensors lift the knuckles")+". The finger flexors hold the dumbbell.";
    motions[key]={name,kitLabel,exerciseSource,targetRoles:{primary:[key],support:fingers?[]:key==="wristExt"?["grip","fingerExt"]:["grip"]},workingRight:true,roleNote:note,gear:"handStand",yaw:fingers?-.12:key==="wristFlex"?-.45:pronation?.45:.55,el:fingers?.72:pronation?.27:.34,
      focus:[fingers?.317:pronation?.31:.275,1.199,.273],zoom:fingers?6.25:pronation?4.9:4.7,muscles:{forearms:1},
      phases:[[set,.8,0,0,.4,setup],[action,1.7,0,1,.9,cue],["Hold",.55,1,1,1,hold],["Release",1.9,1,0,.55,"Return slowly to the starting position."]],
      pose(u){
        const b=body({P:[0,standingHip,0],...trunk(0),feet:feet(.135),legPole:()=>[1,0,0],armPole:s=>[-1,-.4,s*.17],
          arm(sh,s){const el=add(sh,[.022,-.244,s*.052]);return [el,add(el,s===1?[.245,0,.006]:[.025,-.242,-.047])]},kit:{type:"none"}});
        b.handTraining={key,u};return b;
      }
    };
  }
  return motions;
}

export function handPose(r,b,{THREE,aim,grip,wp,turnBone,add,sub,norm,mul}){
  if(!b.handTraining)return;
  const {key,u}=b.handTraining,s=r.side[1];
  const angle=(key==="wristFlex"?-.85+1.55*u:key==="wristExt"?-.40+1.27*u:0);
  const forward=[Math.cos(angle),Math.sin(angle),0];
  const twist=key==="pronation"?u*Math.PI*.46:key==="wristFlex"?-Math.PI/2:Math.PI/2;
  const palm=[Math.sin(angle)*Math.sin(twist),-Math.cos(angle)*Math.sin(twist),-Math.cos(twist)];
  const across=new THREE.Vector3(...palm).cross(new THREE.Vector3(...forward)).multiplyScalar(s.palmSign).toArray();
  aim(s.handFrame,forward,across);
  const wrist=s.hand.quaternion.clone().multiply(s.wristRestInverse);
  const rotation=new THREE.Vector3(wrist.x,wrist.y,wrist.z).projectOnVector(s.foreAxis);
  s.roll.quaternion.set(rotation.x,rotation.y,rotation.z,wrist.w).normalize();
  if(key!=="fingerExt"){
    grip(s,.68);
    // The longer middle and ring fingers close slightly farther around the shaft.
    for(let i=3;i<9;i++)s.fingers[i].rotateX([.042,.068,.042][i%3]);
    const index=wp(s.fingers[1]);
    const base=s.thumb[0],tip=s.thumb[1];
    aim(base,sub(add(index,add(mul(across,-.021),mul(palm,.010))),wp(base.b)),across);
    aim(tip,sub(add(index,mul(palm,.007)),wp(tip.b)),across);
    return;
  }
  const bend=.42*(1-u)+.025;
  grip(s,bend);
  const spread=[-.23,-.07,.10,.27];
  for(let i=0;i<4;i++){
    const first=s.fingers[3*i];
    const current=norm(sub(wp(first.children[0]),wp(first)));
    turnBone(first,norm(add(current,mul(across,spread[i]*u))));
  }
  const thumbBase=norm(add(mul(forward,.84),add(mul(across,-(.38+.73*u)),mul(palm,.60-.52*u))));
  const thumbTip=norm(add(mul(forward,.86),add(mul(across,-(.29+.74*u)),mul(palm,.43-.36*u))));
  aim(s.thumb[0],thumbBase,across);aim(s.thumb[1],thumbTip,across);
}

export function handGear(key,gear,{box,disc,M},THREE){
  if(!Object.hasOwn(descriptions,key))return;
  const padHeight=key==="pronation"?.079:key==="wristFlex"?.083:.082;
  box(gear,M.pad,[.112,1.105+padHeight/2,.267],[.256,padHeight,.151]);
  box(gear,M.frame,[.114,.555,.365],[.046,1.11,.045]);
  box(gear,M.frame,[.114,.027,.392],[.29,.052,.19]);
  box(gear,M.frame,[.114,1.094,.310],[.05,.025,.15]);
  const center=new THREE.Vector3(),axis=new THREE.Vector3(),origin=new THREE.Vector3(),gripBasis=new THREE.Matrix4();
  if(key==="fingerExt")return fingerBand(gear,THREE);
  const weight=new THREE.Group(),offset=key==="pronation";gear.add(weight);
  weight.add(disc(.012,offset?.17:.145,M.knurl,offset?.012:0));
  for(const z of offset?[.102]:[-.077,.077]){
    weight.add(disc(offset?.038:.042,.029,M.plate,z,16));
    weight.add(disc(.013,.032,M.metal,z,16));
  }
  const along=new THREE.Vector3(),normal=new THREE.Vector3(),wrist=new THREE.Vector3();
  return (b,_,r)=>{
    const s=r.side[1];
    axis.subVectors(s.fingers[9].getWorldPosition(center),s.fingers[0].getWorldPosition(new THREE.Vector3())).normalize();
    along.subVectors(s.fingers[3].getWorldPosition(center),s.hand.getWorldPosition(wrist)).projectOnPlane(axis).normalize();
    normal.crossVectors(axis,along);
    weight.position.copy(s.fingers[0].getWorldPosition(center)).lerp(s.fingers[9].getWorldPosition(wrist),.5);
    // Seat the 24 mm shaft across the palm on the diagonal of the closed grip.
    weight.position.addScaledVector(axis,-.0035).addScaledVector(along,-.0107).addScaledVector(normal,-.041);
    axis.addScaledVector(along,.184).addScaledVector(normal,.238).normalize();
    weight.quaternion.setFromRotationMatrix(gripBasis.lookAt(axis,origin,along));
  };
}

// A taut flat band wraps the convex outline of a cross-section of the posed digits.
function fingerBand(gear,THREE){
  const count=96,vertices=new Float32Array(count*6),indices=[];
  for(let i=0;i<count;i++){
    const j=(i+1)%count;
    indices.push(2*i,2*j,2*i+1,2*j,2*j+1,2*i+1);
  }
  const geometry=new THREE.BufferGeometry(),position=new THREE.BufferAttribute(vertices,3);
  geometry.setAttribute("position",position);geometry.setIndex(indices);
  const band=new THREE.Mesh(geometry,new THREE.MeshStandardMaterial({color:0xd4752a,side:THREE.DoubleSide,roughness:.8}));
  band.frustumCulled=false;gear.add(band);
  let digitMesh=null;
  function digitTriangles(mesh){
    const g=mesh.geometry,joints=g.attributes.skinIndex,weights=g.attributes.skinWeight,index=g.index.array;
    const relevant=mesh.skeleton.bones.map(b=>/^(?:thumb|index|middle|ring|pinky)_0[123]_r$/.test(b.name));
    const active=Array.from({length:joints.count},(_,i)=>{
      for(let j=0;j<4;j++)if(weights.getComponent(i,j)>.1 && relevant[joints.getComponent(i,j)])return true;
      return false;
    });
    const tris=[],ids=new Set();
    for(let i=0;i<index.length;i+=3){
      const a=index[i],b=index[i+1],c=index[i+2];
      if(active[a]||active[b]||active[c]){tris.push(a,b,c);ids.add(a);ids.add(b);ids.add(c)}
    }
    const points=new Map([...ids].map(id=>[id,new THREE.Vector3()]));
    return {tris,points};
  }
  const normal=new THREE.Vector3(),across=new THREE.Vector3(),up=new THREE.Vector3(),center=new THREE.Vector3(),p=new THREE.Vector3();
  return (b,_,r)=>{
    const s=r.side[1],mesh=r.armSkin;
    digitMesh??=digitTriangles(mesh);
    const thumb=s.thumb[1].b.children[0].getWorldPosition(center);
    const little=s.fingers[11].getWorldPosition(p);
    across.subVectors(little,thumb).normalize();
    normal.subVectors(s.fingers[5].getWorldPosition(p),s.hand.getWorldPosition(new THREE.Vector3())).projectOnPlane(across).normalize();
    up.crossVectors(normal,across);
    center.addScaledVector(normal,-.003);
    for(const [id,v] of digitMesh.points)mesh.getVertexPosition(id,v).applyMatrix4(mesh.matrixWorld).sub(center);
    const section=[],get=id=>digitMesh.points.get(id);
    function intersect(a,b,da,db){
      if((da>0)===(db>0))return;
      p.copy(a).lerp(b,da/(da-db));section.push([p.dot(across),p.dot(up)]);
    }
    const t=digitMesh.tris;
    for(let i=0;i<t.length;i+=3){
      const a=get(t[i]),b=get(t[i+1]),c=get(t[i+2]);
      const da=a.dot(normal),db=b.dot(normal),dc=c.dot(normal);
      for(const w of [-.0024,.0024]){
        intersect(a,b,da-w,db-w);intersect(b,c,db-w,dc-w);intersect(c,a,dc-w,da-w);
      }
    }
    if(!section.length){band.visible=false;return}
    band.visible=true;
    // Sample the outer support in angular order. A 1.4 mm margin rounds the
    // turns where the elastic changes contact from one fingertip to the next.
    for(let i=0;i<count;i++){
      const angle=2*Math.PI*i/count,x=Math.cos(angle),y=Math.sin(angle);
      let best=section[0],dist=-Infinity;
      for(const pt of section){const d=pt[0]*x+pt[1]*y;if(d>dist){dist=d;best=pt}}
      p.copy(center).addScaledVector(across,best[0]+.0014*x).addScaledVector(up,best[1]+.0014*y);
      p.addScaledVector(normal,-.0024).toArray(vertices,i*6);
      p.addScaledVector(normal,.0048).toArray(vertices,i*6+3);
    }
    position.needsUpdate=true;geometry.computeVertexNormals();
  };
}
