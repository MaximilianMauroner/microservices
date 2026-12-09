export function conditioningMotions({body, trunk, L, add, mul}) {
  const sides = [1,-1], kit = {type:"none"};
  const walkingStrideLength=1.13, joggingStrideLength=1.35;
  // Heel, ball and toe contact points in the sole's sagittal profile, relative to the ankle.
  const soleProfile=[[-.061,-.0816],[-.0375,-.0857],[.1005,-.0866],[.1382,-.0843],[.1588,-.0816],[.1949,-.0745],[.2072,-.0695]];
  function rollingFoot(x, lift, pitch, sideOffset, toeOut, forefoot){
    const c=Math.cos(pitch), sn=Math.sin(pitch);
    const pivot=pitch>0?-.070:forefoot;
    // Roll the ankle around the contacting heel or forefoot while the floor passes beneath it.
    const soleHeight=Math.min(...soleProfile.map(([along,up])=>along*sn+up*c));
    const ankle=[x+pivot*(1-c)-L.ank*sn, lift-soleHeight, sideOffset];
    return {ankle,toe:add(ankle,[.20*c+.08*sn,.20*sn-.08*c,toeOut])};
  }
  function walkingPose(u){
    const angle=2*Math.PI*u, stance=.60, travel=walkingStrideLength;
    const cycle=s=>(u+(s>0?0:.5))%1;
    const ease=v=>{const t=Math.max(0,Math.min(1,v));return t*t*(3-2*t)};
    const leg=s=>{
      const t=cycle(s), swing=(t-stance)/(1-stance);
      let x=.31-travel*t, pitch, lift=0;
      if(t<=stance){
        pitch=.26*(1-ease(t/.12))-.52*ease((t-.43)/(.60-.43));
      }else{
        // Match the belt velocity at toe-off and heel strike. The airborne foot passes
        // the body quickly, then slows and moves backward before it takes weight.
        x+=travel*ease(swing);
        pitch=-.52*(1-ease((swing-.06)/.56))+.26*ease((swing-.60)/.38);
        lift=.092*Math.sin(Math.PI*swing)**2*(1.4-.85*swing);
      }
      const width=.094+.012*Math.max(0,Math.sin(Math.PI*Math.max(0,swing)));
      return rollingFoot(x,lift,pitch,s*width,s*.012,.183);
    };
    const stanceSide=Math.sin(angle-.12), pelvisYaw=.075*Math.cos(angle-.06);
    const P=[0,.941-.016*Math.cos(2*angle-.48),.028*stanceSide];
    const frame=trunk(.035+.008*Math.cos(2*angle-.5));
    frame.up[2]=.026*stanceSide;
    frame.front=[Math.cos(pelvisYaw),frame.front[1],-Math.sin(pelvisYaw)];
    const b=body({P,...frame,feet:sides.map(leg),legPole:s=>[1,0,s*.025],kit,
      arm(sh,s){
        const swing=-s*Math.cos(angle-.17),upper=.32*swing-.035;
        const elbow=add(sh,[Math.sin(upper)*L.uarm-s*.010*Math.cos(angle),-Math.cos(upper)*L.uarm,s*.022]);
        const fore=upper+.41+.13*swing;
        return [elbow,add(elbow,[Math.sin(fore)*.239,-Math.cos(fore)*.239,s*.009])];
      },armPole:s=>[-1,-.04,s*.11]});
    b.relaxedHands=true;
    b.chestYaw=-pelvisYaw-.060*Math.cos(angle-.12);
    b.headFront=[1,-.012,0];
    b.airborneFeet=sides.filter(s=>cycle(s)>stance).map(s=>s>0?"foot_r":"foot_l");
    return b;
  }
  function gait(running){
    const duration=running?.38:.57;
    return {name:running?"Jogging":"Walking",strideLength:running?joggingStrideLength:walkingStrideLength,trace:b=>b.legs[0].ankle,kitLabel:"Bodyweight",yaw:1.22,el:.15,linear:true,
      targetRoles:{primary:["soleus","gastroc","gluteMax","vastLat","vastMed","vastInt","hipFlex"],support:["hipAbd","innerHam","outerHam","shin","dorsiflex"]},
      roleNote:"Muscle roles change through each stride. The knee and hip extensors support the body, the calves push off and the hip flexors advance the swing leg.",
      exerciseSource:running?"https://doi.org/10.1242/jeb.064527":"https://teachmeanatomy.info/lower-limb/misc/walking-and-gaits/",
      muscles:{calves:1,quads:.85,glutes:.8,hamstrings:.6,abs:.35},
      phases:[["Right stride",duration,0,.5,.7,running?"Take short, comfortable strides and swing the opposite arm forward.":"Roll through the stance foot, then push off through the forefoot."],["Left stride",duration,.5,1,.7,"Keep your shoulders relaxed as you change sides."]],
      pose(u){
        if(!running)return walkingPose(u);
        const stance=.40;
        const cycle=(s)=>(u+(s>0?0:.5))%1;
        // Each half stride is a stance, then a short flight with both feet off the floor.
        // The body sinks a little through stance and rises through the flight.
        const half=(2*u)%1,contact=2*stance,flight=half<contact?-1:(half-contact)/(1-contact);
        const bounce=flight<0?-.018*Math.sin(Math.PI*half/contact):.045*Math.sin(Math.PI*flight);
        const leg=(s)=>{
          const t=cycle(s),ground=t<stance,f=ground?t/stance:(t-stance)/(1-stance);
          const ease=v=>v*v*(3-2*v);
          const x=.27-joggingStrideLength*t+(ground?0:joggingStrideLength*ease(f));
          const lift=ground?0:.220*Math.sin(Math.PI*f)**2*(1.3-.6*f)+Math.max(0,bounce);
          const heel=.08, push=.39;
          const pitch=ground ? heel*(1-ease(Math.min(1,f/.24)))-push*ease(Math.max(0,(f-.52)/.48))
            : -push+(push+heel)*ease(f);
          return rollingFoot(x,lift,pitch,s*.103,s*.023,.176);
        };
        const angle=2*Math.PI*u, height=.904+bounce;
        const P=[0,height,.015*Math.cos(angle-1.2)],yaw=.063*Math.cos(angle+.15);
        const frame=trunk(.12);
        frame.front=[Math.cos(yaw),frame.front[1],-Math.sin(yaw)];
        const b=body({P,...frame,feet:sides.map(leg),legPole:()=>[1,0,0],
          arm(sh,s){const a=-Math.cos(2*Math.PI*cycle(s))*.60;
            const el=add(sh,[Math.sin(a)*L.uarm,-Math.cos(a)*L.uarm,s*.012]),bend=a+1.30;
            return [el,add(el,[Math.sin(bend)*.25,-Math.cos(bend)*.25,0])]},
          armPole:s=>[-1,0,s*.15],kit});
        b.chestYaw=-yaw-.09*Math.cos(angle+.06);
        b.headFront=[1,-.03,0];
        b.relaxedHands=true;
        b.airborneFeet=sides.filter(s=>cycle(s)>stance).map(s=>s>0?"foot_r":"foot_l");
        return b;
      }};
  }
  return {
    walk:gait(false),jog:gait(true),
    march: {name:"March in place",trace:b=>b.legs[0].knee,
      targetRoles:{primary:["hipFlex"],support:["rectusFem","hipAbd","shin","deepAbs"]},
      roleNote:"The hip flexors lift the swing leg. The opposite hip abductors steady the pelvis over the planted foot.",
      exerciseSource:"https://spotebi.com/exercise-guide/march-in-place/", kitLabel:"Bodyweight", yaw:1.1, el:.19,
      muscles:{quads:.85,calves:.8,abs:.45,delts:.3}, linear:true,
      phases:[["Right step",.6,0,.5,.7,"Raise your right knee and swing your left arm forward."],["Left step",.6,.5,1,.7,"Plant your right foot and change sides."]],
      pose(u){
        const wave=Math.sin(u*2*Math.PI), P=[0,.956,-.037*wave], torso=trunk(.035);
        const b=body({P,...torso,feet:sides.map(s=>{const lift=Math.max(0,s*wave)**2;return {ankle:[.10*lift,L.ank+.22*lift,s*.13]}}),
          legPole:()=>[1,0,0],arm(sh,s){const a=-s*wave*.58,el=add(sh,[Math.sin(a)*L.uarm,-Math.cos(a)*L.uarm,s*.018]);return [el,add(el,[Math.cos(.6-a)*.25,-Math.sin(.6-a)*.25,0])]},armPole:s=>[-1,0,s*.2],kit});
        b.airborneFeet=Math.abs(wave)<.001?[]:[wave>0?"foot_r":"foot_l"];return b;
      }},
    jumpingJack:{name:"Jumping jack",
      targetRoles:{primary:["gastroc","soleus","hipAbd","sideDelt"],support:["adduct","vastLat","vastMed","vastInt","gluteMax","upperTrap","serratus"]},
      roleNote:"The calves push off, the hip abductors open the legs and the adductors bring them back. The deltoids raise the arms.",
      exerciseSource:"https://spotebi.com/exercise-guide/jumping-jacks/",kitLabel:"Bodyweight",yaw:.34,el:.17,linear:true,
      muscles:{calves:1,delts:.85,quads:.65,glutes:.55},phases:[["Jump out",.55,0,.5,.9,"Jump your feet apart as both arms rise out to the sides."],["Jump in",.55,.5,1,.8,"Bring your feet together and lower your arms. Land with soft knees."]],
      pose(u){
        const cycle=u%1, outward=cycle<.5, phase=(cycle*2)%1, contact=.41;
        const air=Math.max(0,(phase-contact)/(1-contact)), height=.108*Math.sin(Math.PI*air)**2;
        const travel=air*air*(3-2*air), open=outward?travel:1-travel;
        const width=.12+.215*open, ankleY=L.ank+height;
        // Keep the pelvis moving down through touchdown and up through takeoff as the feet settle.
        const jump=.085, landingDepth=4*jump*contact/(Math.PI*(1-contact));
        const compression=phase<contact?landingDepth*Math.sin(Math.PI*phase/contact):0;
        const pelvisLift=jump*4*air*(1-air)-compression;
        const reach=L.thigh+L.shin-.027;
        const armAngle=.16+1.395*(1-Math.cos(2*Math.PI*cycle-.55)); // peaks near 170 degrees while the feet are wide on the floor
        const P=[-.32*compression,L.ank+pelvisLift+Math.sqrt(reach*reach-(width-L.hipW)**2),0];
        const b=body({P,...trunk(.024+compression),feet:sides.map(s=>{
          const ankle=[0,ankleY,s*width];
          return {ankle,toe:add(ankle,[.20,-.08-height*.39,s*.025])};
        }),legPole:s=>[1,0,s*.12],
          arm(sh,s){
            const upper=[0,-Math.cos(armAngle),s*Math.sin(armAngle)];
            const el=add(sh,mul(upper,L.uarm));
            return [el,add(el,[.03,-Math.cos(armAngle+.14)*.23,s*Math.sin(armAngle+.14)*.23])];
          },armPole:s=>[-1,0,.16*s],kit});
        b.airborneFeet=height>.001?["foot_r","foot_l"]:[];return b;
      }}
  };
}
