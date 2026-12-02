import { TARGET_MASKS } from "./target-masks.js";
import * as THREE from "three";
import { DEMAND_COLORS } from "./demand.js";

const palette=DEMAND_COLORS.map(hex=>new THREE.Color(hex));
const rgb=palette.map(color=>"vec3("+color.toArray().map(c=>c.toFixed(6)).join(",")+")");
export const demandRampGLSL=`vec3 demandColor(float value){
  float stop=clamp(value,0.,1.)*4.;
  if(stop<1.)return mix(${rgb[0]},${rgb[1]},stop);
  if(stop<2.)return mix(${rgb[1]},${rgb[2]},stop-1.);
  if(stop<3.)return mix(${rgb[2]},${rgb[3]},stop-2.);
  return mix(${rgb[3]},${rgb[4]},stop-3.);
}`;
export function setDemandColor(color,value){
  const stop=Math.max(0,Math.min(1,value))*4, i=Math.min(3,Math.floor(stop));
  color.lerpColors(palette[i],palette[i+1],stop-i);
}

export const SHADER_MUSCLES = ["quads", "glutes", "hamstrings", "calves", "lowerBack", "lats", "traps", "chest", "delts", "triceps", "abs", "forearms", "biceps", "adductors"];
const targetCount=Object.keys(TARGET_MASKS).length;
const count = SHADER_MUSCLES.length;

export function bodyMaterial({ map, normalMap }) {
  const uniforms = {
    uOverlay: {value:0}, uFootCloseup:{value:false},
    uDemand:{value:new Float32Array(targetCount*2).fill(-1)},
    uCoarse:{value:new Float32Array(count)},
  };
  const mat = new THREE.MeshStandardMaterial({map, normalMap, normalScale: new THREE.Vector2(.91, .91), roughness: .65, metalness: 0});
  mat.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
attribute float _garment;
attribute vec3 _anatomy;
varying vec3 vBind;
varying vec3 vFabric;
varying float vGarment;`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
vBind=_anatomy;vFabric=position;vGarment=_garment;`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
varying vec3 vBind;
varying vec3 vFabric;
varying float vGarment;
uniform float uOverlay;
uniform bool uFootCloseup;
uniform vec2 uDemand[${targetCount}];
uniform float uCoarse[${count}];
${demandRampGLSL}
// A tapered oval follows each muscle from one attachment to the other.
// Overlapping lobes keep the quadriceps and hamstrings readable when the knee bends.
float lobe(vec2 p, vec2 a, vec2 b, float w, float taper){
  vec2 d=b-a;
  float t=dot(p-a,d)/dot(d,d);
  float v=abs(dot(p-a,normalize(vec2(-d.y,d.x))));
  float edge=w*sqrt(max(0.,4.*t*(1.-t)))*mix(1.+taper,1.-taper,clamp(t,0.,1.));
  float belly=clamp(1.-v/max(edge,.001),0.,1.);
  return (.68+.32*sqrt(belly))*smoothstep(-.010,.014,edge-v)*smoothstep(0.,.07,t)*smoothstep(0.,.07,1.-t);
}
float oval(vec3 p,vec3 c,vec3 r){float d=length((p-c)/r);return (1.-.19*clamp(d,0.,1.))*(1.-smoothstep(.78,1.12,d));}
`)
      .replace("#include <color_fragment>", `#include <color_fragment>
vec3 p=vec3(abs(vBind.x),vBind.yz);
vec2 xy=p.xy;
float x=p.x,y=p.y,z=p.z;
float front=smoothstep(-.038,.020,z);
float back=1.-smoothstep(-.100,-.047,z);
float muscle[${count}];
float rectus=lobe(xy,vec2(.093,.884),vec2(.123,.562),.043,.12);
float lateral=lobe(xy,vec2(.149,.868),vec2(.146,.545),.053,.13);
float medial=lobe(xy,vec2(.079,.766),vec2(.085,.53),.031,-.24);
muscle[0]=max(max(rectus,medial)*front,lateral*smoothstep(-.077,-.023,z));
muscle[1]=oval(p,vec3(.088,.94,-.121),vec3(.099,.112,.108))*back;
float outerHam=lobe(xy,vec2(.114,.913),vec2(.15,.555),.053,.15);
float innerHam=lobe(xy,vec2(.074,.884),vec2(.096,.532),.049,-.08);
muscle[2]=max(outerHam,innerHam)*back;
muscle[3]=max(lobe(xy,vec2(.106,.516),vec2(.123,.221),.043,.32),
             lobe(xy,vec2(.146,.496),vec2(.143,.252),.044,.21))*back;
muscle[4]=lobe(xy,vec2(.06,1.34),vec2(.032,1.035),.039,.12)*(1.-smoothstep(-.075,-.035,z));
vec2 axilla=vec2(.196,1.425);
float iliacLat=lobe(xy,vec2(.081,1.099),axilla,.055,.22);
float lumbarLat=lobe(xy,vec2(.038,1.178),axilla,.054,-.10);
float thoracicLat=lobe(xy,vec2(.058,1.283),axilla,.039,-.08);
muscle[5]=max(iliacLat,max(lumbarLat,thoracicLat))*(1.-smoothstep(-.073,.001,z));
muscle[6]=max(lobe(xy,vec2(.034,1.562),vec2(.167,1.467),.048,.02),
              lobe(xy,vec2(.096,1.487),vec2(.016,1.275),.061,.39))*back;
// The upper and lower borders narrow into the tendon at the shoulder.
float pecX=clamp(x/.21,0.,1.);
float pecLow=1.310-.018*sin(pecX*3.14159)+.104*pow(pecX,2.25);
float pecHigh=1.477+.024*sin(pecX*3.14159)-.03*pecX;
muscle[7]=smoothstep(.002,.02,x)*(1.-smoothstep(.19,.216,x))*
          smoothstep(pecLow-.012,pecLow+.012,y)*(1.-smoothstep(pecHigh-.012,pecHigh+.012,y))*smoothstep(.01,.040,z);
muscle[8]=oval(p,vec3(.234,1.475,-.072),vec3(.100,.085,.115));
muscle[9]=lobe(xy,vec2(.281,1.465),vec2(.461,1.435),.063,.23)*(1.-smoothstep(-.09,-.065,z));
float rectusAbs=lobe(xy,vec2(.040,1.304),vec2(.035,1.025),.050,.04);
float divisions=1.-.23*max(exp(-pow(abs(y-1.218)/.008,2.)),exp(-pow(abs(y-1.136)/.008,2.)));
float obliques=lobe(xy,vec2(.131,1.255),vec2(.081,1.046),.034,.19);
muscle[10]=max(rectusAbs*divisions,obliques*.86)*smoothstep(.02,.062,z);
muscle[11]=lobe(xy,vec2(.471,1.441),vec2(.675,1.45),.061,.33);
muscle[12]=lobe(xy,vec2(.281,1.442),vec2(.462,1.432),.06,.06)*smoothstep(-.083,-.048,z);
muscle[13]=lobe(xy,vec2(.052,.915),vec2(.076,.627),.036,.14)*(1.-smoothstep(.076,.090,x));
float coverage=0.,heat=0.,located=0.;
for(int i=0;i<${count};i++){
  if(uCoarse[i]>0.){
    coverage=max(coverage,muscle[i]);
    heat=max(heat,uCoarse[i]*smoothstep(.06,.26,muscle[i]));
  }
}
${Object.entries(TARGET_MASKS).map(([id,expr],i)=>`
  {
    float demand=vBind.x<0. ? uDemand[${i}].x : uDemand[${i}].y;
    if(demand!=-1.){
      float region=${id==="arch"?"uFootCloseup ? oval(p,vec3(.097,.026,-.035),vec3(.040,.038,.084)) : ":""}${expr};
      if(demand<0.)located=max(located,region);
      else{
        coverage=max(coverage,region);
        heat=max(heat,demand*smoothstep(.06,.26,region));
      }
    }
  }`).join("\n")}
float shirt=float(vGarment>.5 && vGarment<1.5);
float shorts=float(vGarment>1.5);
float sock=(uFootCloseup?0.:1.)*smoothstep(.06,.09,y)*(1.-smoothstep(.196,.200,y));

vec3 skinColor=diffuseColor.rgb;
float skinLight=dot(skinColor,vec3(.2126,.7152,.0722));
vec3 subduedSkin=mix(skinColor,vec3(skinLight),.60);
diffuseColor.rgb=mix(skinColor,subduedSkin,.72*uOverlay*(1.-smoothstep(1.56,1.63,y)));

// Contrasting cloth panels and bindings stay visible through the projected anatomy.
float fx=abs(vFabric.x),fy=vFabric.y,fz=vFabric.z;
float sidePanel=smoothstep(.126,.175,fx)*(1.-smoothstep(.044,.075,abs(fz+.055)));
float shoulderPanel=smoothstep(1.435,1.45,fy+.15*fx);
vec3 jersey=mix(vec3(.32,.40,.44),vec3(.16,.24,.28),sidePanel);
jersey=mix(jersey,vec3(.38,.46,.49),shoulderPanel*.55);
vec3 trunks=mix(vec3(.018,.034,.052),vec3(.031,.055,.076),sidePanel);
diffuseColor.rgb=mix(diffuseColor.rgb,jersey,shirt);
diffuseColor.rgb=mix(diffuseColor.rgb,trunks,shorts);
diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.69,.74,.76),sock);
float cuff=shirt*smoothstep(.302,.316,fx);
float hem=shirt*(1.-smoothstep(1.023,1.035,fy));
float waist=shorts*smoothstep(.997,1.011,fy);
float legHem=shorts*(1.-smoothstep(.646,.653,fy));
float sideStripe=shorts*smoothstep(.13,.16,fx)*(1.-smoothstep(.003,.007,abs(fz+.047)));
float rise=shorts*(1.-smoothstep(.015,.028,fx));
float backYoke=shorts*back*(1.-smoothstep(.002,.006,abs(fy-(.941+.24*fx))));
float binding=max(max(waist,hem),max(cuff,max(legHem,sideStripe)));
float printArea=1.-max(binding,max(rise,backYoke));
float ink=1.-.12*shorts;
// Lat fibers converge at the humerus. Keep the directional texture inside its highlighted region.
float fiberAngle=atan(1.435-y,.205-x)*42.;
float fiber=cos(fiberAngle)*exp(-1.2*fwidth(fiberAngle));
float bellyLight=.78+.22*smoothstep(.48,.94,coverage);
float fiberRidge=.5+.5*fiber;
vec3 heatInk=demandColor(heat)*bellyLight;
heatInk=mix(heatInk,vec3(1.,.66,.41),.18*fiberRidge*muscle[5]);
float heatPrint=ink*printArea*smoothstep(.17,.87,coverage);
float field=max(coverage,located);
diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.019,.032,.044),.20*printArea*smoothstep(.07,.21,field));
diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.81,.86,.87),ink*printArea*smoothstep(.17,.43,located));
diffuseColor.rgb=mix(diffuseColor.rgb,heatInk,heatPrint);
diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.009,.017,.036),waist);
diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.099,.201,.239),max(cuff,hem));
diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.138,.234,.306),max(legHem,sideStripe));
diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.063,.093,.131),backYoke);
diffuseColor.rgb*=1.-.42*oval(p,vec3(.034,1.697,.074),vec3(.021,.011,.022));`)
      .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance+=.20*heatPrint*heatInk;");
  };
  mat.userData.u = uniforms;
  return mat;
}
