function muscleKey(ui){
  const stops=Fig3D.DEMAND_COLORS.map((color,i)=>
    `<span><i style="background:${color}"></i>${ui.levels[i]}</span>`).join("");
  return `<strong class="demand-title">${ui.demandTitle}</strong><div class="demand-scale">${stops}</div>`;
}
function selectedDemand(m,info,id,ui){
  if(!m.targetRoles.primary.includes(id)&&!m.targetRoles.support.includes(id))return "";
  const side=Fig3D.targetSide(m,id);
  const level=s=>ui.levels[Fig3D.demandLevel(Fig3D.demandAt(m,info,id,s))];
  if(side==="right"||side==="left")return ui.now+": "+level(side);
  const left=level("left"),right=level("right");
  return ui.now+": "+(left===right?left:`${ui.left} ${left}, ${ui.right} ${right}`);
}
