function muscleKey(){
  const stops=Fig3D.DEMAND_COLORS.map((color,i)=>
    `<span><i style="background:${color}"></i>${Fig3D.demandLabel(i/4)}</span>`).join("");
  return `<strong class="demand-title">Typical muscle demand</strong><div class="demand-scale">${stops}</div>`;
}
function selectedDemand(m,info,id){
  if(!m.targetRoles.primary.includes(id)&&!m.targetRoles.support.includes(id))return "Location only";
  const side=Fig3D.targetSide(m,id);
  const level=s=>Fig3D.demandLabel(Fig3D.demandAt(m,info,id,s));
  if(side==="right"||side==="left")return level(side)+" demand";
  const left=level("left"),right=level("right");
  return left===right?left+" demand":`Left · ${left} / Right · ${right}`;
}
