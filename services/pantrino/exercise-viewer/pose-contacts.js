import { Box3, BufferAttribute, BufferGeometry, CylinderGeometry, Matrix4, Mesh, Vector3 } from "three";
import { MeshBVH } from "three-mesh-bvh";

const identity = new Matrix4();
const options = { maxLeafTris: 6 };
const digit = /^(?:index|middle|ring|pinky|thumb|hand)_/;

function region(bone) {
  if (digit.test(bone)) return bone;
  if (bone.startsWith("forearm_roll")) return "lowerarm_" + bone.slice(-1);
  if (bone.startsWith("ball_")) return "foot_" + bone.slice(-1);
  if (/Head|neck/.test(bone)) return "head";
  if (bone.startsWith("spine")) return bone;
  return bone;
}

// Keep the GPU's skinning inputs and calculate each bone matrix once per trial pose.
function bodySurface(mesh) {
  const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
  const points = new Float32Array(position.count * 3);
  const attr = new BufferAttribute(points, 3);
  const names = mesh.skeleton.bones.map(b => region(b.name));
  const indices = mesh.geometry.index.array;
  const groups = new Map(), dominant = [];
  for (let i = 0; i < position.count; i++) {
    let best = 0;
    for (let j = 1; j < 4; j++) if (skinWeight.getComponent(i,j) > skinWeight.getComponent(i,best)) best = j;
    dominant.push(names[skinIndex.getComponent(i,best)]);
  }
  points.set(position.array);
  const matrices = mesh.skeleton.bones.map(() => new Matrix4());
  for (let i = 0; i < indices.length; i += 3) {
    const [a,b,c] = [indices[i],indices[i+1],indices[i+2]];
    const name = dominant[b] === dominant[c] ? dominant[b] : dominant[a];
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(a,b,c);
  }
  const targets=mesh.geometry.morphAttributes.position || [];
  const parts = [...groups].map(([name, index]) => {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", attr); geometry.setIndex(index);
    const tree = new MeshBVH(geometry, options);
    const used=[...new Set(index)], bones=new Set();
    for (const i of used) for(let j=0;j<4;j++) if(skinWeight.getComponent(i,j)>0) bones.add(skinIndex.getComponent(i,j));
    const activeTargets=targets.map((target,k)=>used.some(i=>target.getX(i)||target.getY(i)||target.getZ(i))?k:-1).filter(k=>k>=0);
    return { activeTargets, lastWeights:[], name, tree, box: new Box3(), matrix: identity, rest: position, geometry, used, positions:points,
      bones:[...bones], transforms:[...bones].map(i=>matrices[i]), previous:[] };

  });
  const toWorld = new Matrix4();
  const ids = skinIndex.array, weights = skinWeight.array;
  return { parts, update() {
    toWorld.multiplyMatrices(mesh.matrixWorld, mesh.bindMatrixInverse);
    mesh.skeleton.bones.forEach((bone,i) => matrices[i].multiplyMatrices(toWorld, bone.matrixWorld)
      .multiply(mesh.skeleton.boneInverses[i]).multiply(mesh.bindMatrix));
    for(const part of parts)part.shape=part.activeTargets.map(k=>mesh.morphTargetInfluences[k]);
    const changed = parts.filter(p=>p.shape.some((v,i)=>v!==p.lastWeights[i]) || !sameTransforms(p.transforms,p.previous));
    if(!changed.length) return;
    for (const part of changed) for (const i of part.used) {
      const p = 3*i;
      let x=position.getX(i), y=position.getY(i), z=position.getZ(i);
      for(const k of part.activeTargets){
        const target=targets[k], weight=mesh.morphTargetInfluences[k];
        x+=weight*target.getX(i); y+=weight*target.getY(i); z+=weight*target.getZ(i);
      }
      let X=0,Y=0,Z=0;
      for (let j=4*i;j<4*i+4;j++) {
        const w=weights[j]; if (!w) continue;
        const m=matrices[ids[j]].elements;
        X+=w*(m[0]*x+m[4]*y+m[8]*z+m[12]);
        Y+=w*(m[1]*x+m[5]*y+m[9]*z+m[13]);
        Z+=w*(m[2]*x+m[6]*y+m[10]*z+m[14]);
      }
      points[p]=X;points[p+1]=Y;points[p+2]=Z;
    }
    for (const part of changed) {
      part.tree.refit(); part.tree.getBoundingBox(part.box);
      part.lastWeights=part.shape;
      part.previous=part.transforms.map(m=>m.clone());
    }
  }};
}

function sameTransforms(matrices, saved) {
  return matrices.length===saved.length && matrices.every((m,i)=>{
    const a=m.elements,b=saved[i].elements;
    for(let j=0;j<16;j++) if(Math.abs(a[j]-b[j])>1e-7) return false;
    return true;
  });
}

function rigidPart(o, name, moving) {
  const geometry = o.geometry.clone();
  const tree = new MeshBVH(geometry, options), local = new Box3();
  tree.getBoundingBox(local);
  const g=o.geometry.parameters;
  const shaft=g?.radiusTop<=.023 && g.height>.14 ? {radius:g.radiusTop, half:g.height/2} : null;
  return { name, tree, geometry, source:o.geometry.attributes.position, version:o.geometry.attributes.position.version, box: new Box3(), local, matrix:o.matrixWorld, transforms:[o.matrixWorld], moving, shaft };
}

function nearSeam(a,i,b,j) {
  // Connected triangles meet at a seam even in the rest pose. Exclude only its neighborhood.
  if (a.rest !== b.rest) return false;
  const ai=a.geometry.index.array, bi=b.geometry.index.array, rest=a.rest.array;
  for(let x=3*i;x<3*i+3;x++) for(let y=3*j;y<3*j+3;y++){
    const p=3*ai[x],q=3*bi[y];
    if ((rest[p]-rest[q])**2+(rest[p+1]-rest[q+1])**2+(rest[p+2]-rest[q+2])**2 < .024**2) return true;
  }
  return false;
}

export function poseContacts(model, materials) {
  const skins=[];
  model.traverse(mesh=>{ if(mesh.isSkinnedMesh) skins.push({mesh,cache:new WeakMap()}); });
  function visibleSurfaces(){
    return skins.filter(({mesh})=>mesh.visible).map(({mesh,cache})=>{
      const {geometry}=mesh, index=geometry.index;
      let entry=cache.get(index);
      if(entry?.geometry!==geometry){
        entry={geometry,surface:bodySurface(mesh)};
        cache.set(index,entry);
      }
      return entry.surface;
    });
  }
  const equipment=new WeakMap(), relative=new Matrix4();
  const cableMesh=new Mesh(new CylinderGeometry(.003,.003,1,8));
  const up=new Vector3(0,1,0), delta=new Vector3(), start=new Vector3();
  function getGear(k) {
    if (!equipment.has(k)) {
      const parts=[];
      k.gear.traverse(o=>{
        if (!o.isMesh || o.material===materials.xray || o.material===materials.xrayRim) return;
        let moving=null;
        for(let p=o;p && p!==k.gear;p=p.parent) if(p===k.kit || k.dbs.includes(p)) moving=p;
        parts.push(rigidPart(o, Object.keys(materials).find(n=>materials[n]===o.material) || "equipment",moving));
      });
      if(k.cable) parts.push(rigidPart(cableMesh,"cable",k.kit));
      equipment.set(k,parts);
    }
    if(k.cable) {
      const position=k.cable.geometry.attributes.position;
      start.fromBufferAttribute(position,0);delta.fromBufferAttribute(position,1).sub(start);
      cableMesh.position.copy(start).addScaledVector(delta,.5);
      cableMesh.scale.y=delta.length(); cableMesh.quaternion.setFromUnitVectors(up,delta.normalize());
      cableMesh.updateMatrixWorld();
    }
    const parts=equipment.get(k);
    for(const part of parts){
      if(part.source.version!==part.version){
        part.geometry.attributes.position.copyArray(part.source.array);
        part.tree.refit();
        part.tree.getBoundingBox(part.local);
        part.version=part.source.version;
      }
      part.box.copy(part.local).applyMatrix4(part.matrix);
    }
    return parts;
  }
  const v0=new Vector3(),v1=new Vector3(),localNow=new Matrix4(),sweptBody=new Box3(),sweptGear=new Box3();
  function checkShaft(a,b,history,base,key) {
    // Sweep each skin vertex relative to the handle, including a handle moving past a still hand.
    const current=a.positions, past=history.previous.get(current);
    const oldMatrix=history.inverses.get(b);
    localNow.copy(b.matrix).invert();
    const {radius,half}=b.shaft;
    let depths=history.depths.get(key);
    for(const id of a.used){
      v1.fromArray(current,id*3).applyMatrix4(localNow);
      if(base){
        const depth=Math.min(radius-Math.hypot(v1.x,v1.z),half-Math.abs(v1.y));
        if(depth>0){if(!depths)history.depths.set(key,depths=new Map());depths.set(id,depth);}
        continue;
      }
      v0.fromArray(past,id*3).applyMatrix4(oldMatrix);
      const allowance=(depths?.get(id)||0)+.0008;
      const r=radius-allowance,h=half-allowance;
      if(r<=0 || h<=0 || Math.min(v0.x,v1.x)>r || Math.max(v0.x,v1.x)<-r ||
        Math.min(v0.z,v1.z)>r || Math.max(v0.z,v1.z)<-r || Math.min(v0.y,v1.y)>h || Math.max(v0.y,v1.y)<-h)continue;
      const dx=v1.x-v0.x,dy=v1.y-v0.y,dz=v1.z-v0.z;
      let lo=0,hi=1;
      if(Math.abs(dy)>1e-12){
        const a=(-h-v0.y)/dy,b=(h-v0.y)/dy;
        lo=Math.max(0,Math.min(a,b));hi=Math.min(1,Math.max(a,b));
      }
      if(lo>hi)continue;
      const t=Math.max(lo,Math.min(hi,-(v0.x*dx+v0.z*dz)/(dx*dx+dz*dz || 1)));
      if((v0.x+t*dx)**2+(v0.z+t*dz)**2 < r*r) return true;
    }
    return false;
  }
  const readable=n=>n.replace(/_[lr]$/,"").replace(/_0[123]$/,"").replace("spine","torso").replace("clavicle","shoulder").replace("upperarm","upper arm").replace("lowerarm","forearm").replace("calf","shin");
  function examine(k, baseline) {
    const contacts=baseline || {pairs:new Map(),frames:[],floorVertices:[],depths:new Map(),previous:new Map(),inverses:new Map(),boxes:[]}, gear=k?getGear(k):[];
    const surfaces=baseline?.surfaces || visibleSurfaces();
    if(!baseline) contacts.surfaces=surfaces;
    surfaces.forEach(s=>s.update());
    const body=surfaces.flatMap(surface=>surface.parts);
    const parts=[...body,...gear];
    if(!baseline) {
      contacts.frames=parts.map(p=>p.transforms.map(m=>m.clone()));
      contacts.shapes=parts.map(p=>p.shape || []);
      contacts.versions=parts.map(p=>p.version);
    }
    const dirty=parts.map((p,i)=>!baseline || p.version!==contacts.versions[i] || !sameTransforms(p.transforms,contacts.frames[i]) || p.shape?.some((v,j)=>v!==contacts.shapes[i][j]));
    for(let i=0;i<parts.length;i++){
      const a=parts[i];
      if(dirty[i] && (i<body.length || a.moving)){
        if(a.box.min.y < .001){
          const local=a.geometry.attributes.position, m=a.matrix.elements, prior=contacts.floorVertices[i];
          if(!baseline) contacts.floorVertices[i]=new Map();
          for(const id of a.used || Array.from({length:local.count},(_,j)=>j)){
            const y=m[1]*local.getX(id)+m[5]*local.getY(id)+m[9]*local.getZ(id)+m[13];
            if(!baseline && y<0) contacts.floorVertices[i].set(id,y);
            if(baseline && y< (prior?.get(id)||0)-.0005) return readable(a.name)+" meets the floor";
          }
        }
      }
      for(let j=i+1;j<parts.length;j++){
        const b=parts[j], self=j<body.length;
        if(!dirty[i] && !dirty[j]) continue;
        if((self && a.name===b.name) || (i>=body.length && a.moving===b.moving)) continue;
        if(i<body.length && b.shaft){
          sweptBody.copy(a.box);sweptGear.copy(b.box);
          if(baseline){sweptBody.union(contacts.boxes[i]);sweptGear.union(contacts.boxes[j]);}
          if(sweptBody.intersectsBox(sweptGear) && checkShaft(a,b,contacts,!baseline,i*parts.length+j))
            return readable(a.name)+" meets the "+(b.name==="cable"?"cable":"handle");
        }
        if(!a.box.intersectsBox(b.box)) continue;
        relative.copy(a.matrix).invert().multiply(b.matrix);
        const pair=i*parts.length+j;
        let allowed=contacts.pairs.get(pair);
        const hit=a.tree.bvhcast(b.tree,relative,{intersectsTriangles(t1,t2,ia,ib){
          if(self && nearSeam(a,ia,b,ib)) return false;
          // Keep the authored contact patch at a grip, joint or support.
          const key=ia*65536+ib;
          if(baseline && allowed?.has(key)) return false;
          if(!t1.intersectsTriangle(t2)) return false;
          if(!baseline) { if(!allowed) contacts.pairs.set(pair,allowed=new Set()); allowed.add(key); return false; }
          return true;
        }});
        if(hit) return readable(a.name)+" meets "+readable(b.name);
      }
    }
    for(const points of new Set(body.map(part=>part.positions))){
      if(!contacts.previous.has(points))contacts.previous.set(points,new Float32Array(points.length));
      contacts.previous.get(points).set(points);
    }
    contacts.boxes=parts.map(p=>p.box.clone());
    for(const p of gear) if(p.shaft) contacts.inverses.set(p,new Matrix4().copy(p.matrix).invert());
    return baseline ? "" : contacts;
  }
  return examine;
}
