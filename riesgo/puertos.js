/* Portal del pronóstico portuario de MeteoIA: lógica compartida por el editor y la vista cliente.
   Criterios de viento y marejadas: los mismos de meteoia.cl/minera.html (PD OPE-07 y O.P.I. N° 1107).
   Límites de cierre: resoluciones de cada Capitanía de Puerto. */
"use strict";
const $=id=>document.getElementById(id);
const esc=s=>String(s??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const nf=(v,d=0)=>v==null||!isFinite(v)?"–":Number(v).toLocaleString("es-CL",{minimumFractionDigits:d,maximumFractionDigits:d});
const TZ="America/Santiago",DIAS_N=10,HORAS_MIN=3,LARGO_T=14,LARGO_H=0.7;
const MODO=document.body.dataset.modo;   // "editor" o "cliente"
const PUERTOS=[
 {id:"ant",nombre:"Antofagasta",zona:"Referencia logística",pos:[-23.645,-70.405],bahia:77,res:"C.P. Antofagasta N° 12.250/49 de 2024",man:14,cierre:20,ola:1.5,lado:"left",
  norma:["Atraque: 10 a 14 kt según sitio, eslora y dirección","Desatraque: 20 kt del S-SW, 14 kt con componente norte","Permanencia y carga: 20 kt del S-SW","Acceso a la dársena: ola de 1,50 a 1,65 m según eslora y maniobra"]},
 {id:"col",nombre:"Coloso",zona:"Antofagasta",pos:[-23.757,-70.464],bahia:78,res:"C.P. Antofagasta N° 12.000/112 de 2020",man:14,cierre:20,ola:2.0,tmax:10,lado:"right",
  norma:["Atraque: 14 kt","Desatraque, permanencia y carga: 20 kt","Ola: 2,0 m, con período de hasta 10 s","Mal tiempo: sobre 20 kt y 2,0 m. Temporal: sobre 25 kt y 2,0 m"]},
 {id:"pad",nombre:"Punta Padrones",zona:"Caldera",pos:[-27.051,-70.839],bahia:81,inst:/PADRONES/i,res:"C.P. Caldera N° 12.530/7 de 2012",man:15,cierre:20,ola:1.0,lado:"right",
  norma:["Atraque: 15 kt","Desatraque y corrida: 20 kt","Carga: 15 kt de componente norte, 20 kt de componente sur","Ola: 1,0 m"]},
 {id:"tot",nombre:"Totoralillo",zona:"Norte de Caldera",pos:[-26.848,-70.815],bahia:83,res:"C.P. Caldera N° 12.000/1695 de 2020",man:15,cierre:20,ola:1.0,lado:"left",
  norma:["Atraque: 15 kt; 10 kt sin correntómetro","Desatraque y corrida: 15 o 18 kt según tonelaje","Carga: 20 kt","Ola: 1,0 m"]},
 {id:"sai",nombre:"San Antonio",zona:"Región de Valparaíso",pos:[-33.592,-71.618],bahia:93,central:true,res:"C.P. San Antonio N° 12.000/697 de 2024 y N° 12.000/565 de 2023",man:20,cierre:25,ola:1.8,tmax:12,lado:"right",
  norma:["Maniobras: 10 a 20 kt según nave, eslora y dirección","Ola: 1,8 a 2,0 m, con período de hasta 12 s","Carga: 25 kt. Permanencia: 30 kt","Naves menores: tiempo variable 15–20 kt, mal tiempo 21–30 kt, temporal sobre 30 kt"]}
];
// Riesgo de restricción (experimental, minera.html): regresión logística [constante, altura²·período/10, viento kt]
const RIESGO={ant:[-7.82,.705,.207],col:[-8.08,.767,.128],pad:[-5.87,.801,.039],tot:[-5.87,.801,.039],sai:[-6.37,.424,.156]};
const ST_TXT=["Operativo","Restringido","Cierre probable"],ST_HEX=["#1e9e57","#e8b400","#d33a2c"];
const CAT={T:[4,"Temporal"],VF:[3,"Viento fuerte"],MT:[2,"Mal tiempo"],E:[1,"Aviso especial"],MA:[3,"Marejadas anormales"],M:[2,"Marejadas"],L:[1,"Mar de fondo largo"]};
const TR=["00–06","06–12","12–18","18–24"];
const rosa=d=>d==null?"":["N","NE","E","SE","S","SW","W","NW"][Math.round(((d%360)+360)%360/45)%8];
const fmtCL=new Intl.DateTimeFormat("en-CA",{timeZone:TZ,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",hour12:false});
function partesCL(ms){const f=fmtCL.formatToParts(new Date(ms)),g=k=>f.find(x=>x.type===k).value;return{dia:`${g("year")}-${g("month")}-${g("day")}`,h:+g("hour")%24}}
const diaTxt=(d,largo)=>new Intl.DateTimeFormat("es-CL",{weekday:largo?"long":"short",day:"numeric",month:largo?"short":undefined,timeZone:"UTC"}).format(new Date(d+"T12:00Z")).replace(".","");
const horaCL=ms=>new Intl.DateTimeFormat("es-CL",{hour:"2-digit",minute:"2-digit",hour12:false,timeZone:TZ}).format(new Date(ms));
const fechaHoraCL=ms=>new Intl.DateTimeFormat("es-CL",{weekday:"short",day:"numeric",month:"short",hour:"2-digit",minute:"2-digit",hour12:false,timeZone:TZ}).format(new Date(ms)).replace(/\./g,"");
function toast(t){const d=document.createElement("div");d.className="toast";d.textContent=t;document.body.appendChild(d);setTimeout(()=>d.remove(),2600)}
async function api(ruta,op){const r=await fetch("api/"+ruta,Object.assign({headers:{"Content-Type":"application/json"}},op||{}));
  if(r.status===401){location.replace("login");throw new Error("Sesión vencida")}
  const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||("Error "+r.status));return j}

/* ===== Reglas (minera.html) ===== */
function catViento(v,d){if(v==null||d==null)return[];const norte=Math.cos(d*Math.PI/180)>=-1e-9;
  if(!norte)return v>=34?["VF"]:[];return[...(v>=34?["T"]:[]),...(v>=20?["MT"]:[]),...(v>=15?["E"]:[])]}
function catMar(o,central){let r=0;
  for(const p of["1","2"]){const h=o["h"+p],t=o["t"+p];if(h==null||o["d"+p]==null)continue;const d=((o["d"+p]%360)+360)%360;
    if(d>=202.5&&d<292.5)r=Math.max(r,h>4?2:h>=3?1:0);
    if(d>=247.5&&d<337.5)r=Math.max(r,t!=null&&((t>=18&&h>=2)||(t>=14&&t<18&&h>=2.5))?2:h>=2?1:0)}
  if(o.hw>3&&o.dw!=null){const d=((o.dw%360)+360)%360;if(d>=247.5&&d<337.5)r=2;else if(central&&d>=157.5&&d<247.5)r=Math.max(r,1)}
  return r===2?["MA","M"]:r===1?["M"]:[]}
function trenLargo(o){return["1","2"].map(p=>({h:o["h"+p],t:o["t"+p],d:o["d"+p]})).filter(x=>{if(x.h==null||x.t==null||x.d==null)return false;const d=((x.d%360)+360)%360;return x.t>=LARGO_T&&d>=247.5&&d<337.5}).sort((a,b)=>b.h-a.h)[0]||null}
function sostener(listas,orden){const out=listas.map(()=>null);
  for(const k of orden)for(let i=0;i<listas.length;i++){if(!listas[i].includes(k))continue;let j=i;while(j+1<listas.length&&listas[j+1].includes(k))j++;
    if(j-i+1>=HORAS_MIN)for(let n=i;n<=j;n++)if(!out[n])out[n]=k;i=j}
  return out}
function riesgo(id,v,h,t){if(h==null||t==null||v==null)return null;const[a,b,c]=RIESGO[id],kt=Math.round(v),piso=kt>(id==="sai"?30:25)?.7:kt>20?.5:0;
  return Math.max(piso,1/(1+Math.exp(-(a+b*h*h*t/10+c*v))))}
const nivelR=(r,n)=>r==null?null:r>=.6&&n<=5?"A":r>=.3?"M":"B";
const NIVEL={A:"Alto",M:"Medio",B:"Bajo"};

/* ===== Procesamiento ===== */
let RAW=null,D=null,DIAS=[],SEL=null,DIA=null,OFI=null,WRF=null,SES=null,EMI=null,NOTAS={},GENERAL="",map=null,MK={};
const visibles=()=>PUERTOS.filter(p=>RAW&&RAW[p.id]);
function procesar(){
  D={};DIAS=[];const hoy=partesCL(Date.now()).dia;
  for(const p of visibles()){const q=RAW[p.id],n=q.t.length,oo=i=>({h1:q.h1[i],t1:q.t1[i],d1:q.d1[i],h2:q.h2[i],t2:q.t2[i],d2:q.d2[i],hw:q.hw[i],dw:q.dw[i]});
    const cv=sostener(q.t.map((_,i)=>catViento(q.vel[i],q.dir[i])),["T","VF","MT","E"]);
    const cm=sostener(q.t.map((_,i)=>catMar(oo(i),p.central)),["MA","M"]);
    const cl=sostener(q.t.map((_,i)=>{const x=trenLargo(oo(i));return x&&x.h>=LARGO_H?["L"]:[]}),["L"]);
    const grupos={};
    for(let i=0;i<n;i++){const c=partesCL(q.t[i]);if(c.dia<hoy)continue;const k=c.dia+"|"+Math.floor(c.h/6);(grupos[k]=grupos[k]||[]).push(i);if(!DIAS.includes(c.dia))DIAS.push(c.dia)}
    D[p.id]={};
    for(const[k,ii]of Object.entries(grupos)){
      const ok=ii.filter(i=>q.vel[i]!=null);if(ok.length<3)continue;
      const mx=a=>{const v=ii.map(i=>a[i]).filter(x=>x!=null);return v.length?Math.max(...v):null};
      const iv=ok.reduce((a,i)=>q.vel[i]>q.vel[a]?i:a,ok[0]),ih=ii.filter(i=>q.hs[i]!=null).reduce((a,i)=>a<0||q.hs[i]>q.hs[a]?i:a,-1);
      const x={v:Math.round(mx(q.vel)),d:q.dir[iv],r:mx(q.raf)!=null?Math.round(mx(q.raf)):null,h:mx(q.hs),tp:ih<0?null:Math.round(q.tp[ih]),dp:ih<0?null:q.dp[ih],
        z:[Math.min(...ii.map(i=>q.z[i]).filter(v=>v!=null)),mx(q.z)]};
      if(!isFinite(x.z[0]))x.z=null;
      x.c=[...new Set(ii.flatMap(i=>[cv[i],cm[i],cl[i]].filter(Boolean)))].sort((a,b)=>CAT[b][0]-CAT[a][0]);
      x.rg=riesgo(p.id,x.v,x.h,x.tp);
      estado(p,x);D[p.id][k]=x}}
  DIAS=DIAS.sort().slice(0,DIAS_N);
  DIAS.forEach((d,n)=>visibles().forEach(p=>[0,1,2,3].forEach(b=>{const x=tramo(p.id,d,b);if(x){x.nv=nivelR(x.rg,n);if(x.nv==="A"){if(x.s<2)x.mot.unshift("riesgo de restricción alto");x.s=2}else if(x.nv==="M"&&x.s<1){x.s=1;x.mot.push("riesgo de restricción medio")}}})));
  if(!DIAS.includes(DIA))DIA=DIAS[0];
  if(!SEL||!visibles().some(p=>p.id===SEL))SEL=(visibles()[0]||{}).id;
}
function estado(p,x){let s=0;const mot=[];
  if(x.v>=p.cierre){s=2;mot.push(`viento ${rosa(x.d)} ${x.v} kt (cierre ${p.cierre} kt)`)}
  else if(x.v>=p.man){s=1;mot.push(`viento ${rosa(x.d)} ${x.v} kt (maniobras ${p.man} kt)`)}
  // La ola del modelo es mar afuera y el límite de la Capitanía vale en el muelle: no se comparan directamente.
  // El oleaje entra por las categorías de marejadas (O.P.I. N° 1107) y por el riesgo de restricción, como en meteoia.cl/minera.html.
  const ofi=x.c.filter(c=>c!=="L");
  if(ofi.includes("T")||ofi.includes("MA")){if(s<2)mot.push(CAT[ofi[0]][1].toLowerCase());s=2}
  else if(ofi.length&&s<1){s=1;mot.push(CAT[ofi[0]][1].toLowerCase()+" (modelo)")}
  x.s=s;x.mot=mot}
const tramo=(id,d,b)=>D&&D[id]&&D[id][d+"|"+b];
const peorDia=(id,d)=>{const s=[0,1,2,3].map(b=>tramo(id,d,b)).filter(Boolean).map(x=>x.s);return s.length?Math.max(...s):-1};

/* ===== Oficial: SITPORT y avisos ===== */
const limpio=s=>String(s??"").replace(/&GT;/gi,">").replace(/&LT;/gi,"<").replace(/&AMP;/gi,"&").replace(/\s+/g," ").replace(/\s*-\s*$/,"").trim();
function restricciones(p){const S=OFI&&OFI.sitport;if(!S||!Array.isArray(S.bahias)||!S.bahias.some(b=>b.IDBahia===p.bahia))return null;const vistas=new Set();
  return(S.restricciones||[]).filter(r=>{if(r.bahia!==p.bahia)return false;const inst=limpio(r.NombreInstalacion),todo=!inst||/^(TODAS|TODOS|-)$/i.test(inst);
    if(p.inst&&!todo&&!p.inst.test(inst))return false;const k=[inst,r.Detalle,r.MotivoRestriccion,r.tiporestriccion,r.NaveRecibe].join("|");return!vistas.has(k)&&vistas.add(k)})}
const paraliza=r=>r.paralizar==1||/PARALIZ|CERRAD/i.test(r.tiporestriccion||"");
function dentro(la,lo,g){if(!g)return false;return(g.type==="Polygon"?[g.coordinates]:g.type==="MultiPolygon"?g.coordinates:[]).some(pol=>{let c=false;
  for(const an of pol)for(let i=0,j=an.length-1;i<an.length;j=i++){const[x1,y1]=an[i],[x2,y2]=an[j];if((y1>la)!==(y2>la)&&lo<(x2-x1)*(la-y1)/(y2-y1)+x1)c=!c}return c})}
const PUNTO_MOD={ant:[-23.76,-70.55],col:[-23.76,-70.55],pad:[-27.05,-70.95],tot:[-26.85,-70.95],sai:[-33.58,-71.70]};
function avisosDe(p){const A=OFI&&OFI.avisos;if(!A||!Array.isArray(A.avisos))return null;const ahora=Date.now(),m=PUNTO_MOD[p.id];
  return A.avisos.flatMap(a=>(a.zonas||[]).filter(z=>dentro(m[0],m[1],z.geom)&&!(Date.parse(z.hasta)<=ahora)).slice(0,1).map(z=>({tipo:a.tipo||"Aviso",codigo:a.codigo||"",desde:Date.parse(z.desde),hasta:Date.parse(z.hasta),url:a.url})))}
function bloqueOficial(p){
  let sit;const r=restricciones(p);
  if(!OFI)sit="cargando…";else if(!r)sit=`<span style="color:var(--muted)">sin datos de SITPORT${OFI.sitport&&OFI.sitport.error?" ("+esc(OFI.sitport.error)+")":""}</span>`;
  else if(!r.length)sit="sin restricciones publicadas";
  else sit=r.map(x=>`<b style="color:${paraliza(x)?"#b3261e":"#8a6200"}">${paraliza(x)?"Faenas paralizadas":"Con restricción"}</b> · ${esc(limpio(x.NombreInstalacion).replace(/^TODAS$/i,"todo el puerto")||"todo el puerto")}: ${esc(limpio(x.Detalle||x.MotivoRestriccion||x.tiporestriccion))}`).join("<br>");
  let av;const a=avisosDe(p);
  if(!OFI)av="cargando…";else if(!a)av='<span style="color:var(--muted)">sin datos de avisos</span>';
  else if(!a.length)av="ninguno para este puerto";
  else av=a.map(x=>`<b>${esc(x.tipo)}</b>${x.codigo?" "+esc(x.codigo):""} ${x.desde>Date.now()?"desde "+fechaHoraCL(x.desde):"hasta "+fechaHoraCL(x.hasta)}`).join("<br>");
  return `<div class="oficial"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3 2 21h20L12 3Z"/><path d="M12 10v5M12 18h.01"/></svg><div><b>Estado SITPORT:</b> ${sit}<br><b>Avisos oficiales:</b> ${av}<br><small>Los avisos y restricciones de la Autoridad Marítima siempre prevalecen sobre esta estimación.</small></div></div>`}

/* ===== Permisos de vista (los define el administrador por cliente) ===== */
const ver=k=>MODO==="editor"||!SES||!Array.isArray(SES.pver)||SES.pver.includes(k);
/* ===== Interfaz ===== */
function render(){
  if(!D||!DIAS.length){$("pnl").classList.add("hidden");$("vacio").classList.remove("hidden");return}
  $("pnl").classList.remove("hidden");$("vacio").classList.add("hidden");
  $("rango").textContent=`${diaTxt(DIAS[0],true)} al ${diaTxt(DIAS[DIAS.length-1],true)} · ${DIAS.length} días`;
  $("dTabs").innerHTML=DIAS.map((d,n)=>{const w=Math.max(-1,...visibles().map(p=>peorDia(p.id,d)));
    return `<button data-d="${d}" class="${d===DIA?"on":""}"><i style="background:${w<0?"#b8c2cc":ST_HEX[w]}"></i>${diaTxt(d)}${n>=5?" <small>tend.</small>":""}</button>`}).join("");
  $("dTabs").querySelectorAll("button").forEach(b=>b.onclick=()=>{DIA=b.dataset.d;render()});
  const L=[...visibles()].sort((a,b)=>peorDia(b.id,DIA)-peorDia(a.id,DIA));
  $("prioList").innerHTML=L.map(p=>{const w=peorDia(p.id,DIA),tt=[0,1,2,3].map(b=>tramo(p.id,DIA,b));
    const bi=tt.findIndex(x=>x&&x.s===w),x=tt[bi],txt=w>0&&x?`${x.mot[0]||""} · ${TR[bi]} h`:w<0?"Sin datos":"Dentro de los límites";
    const r=restricciones(p),sit=r&&r.length?` <b style="color:#b3261e">· SITPORT con restricción</b>`:"";
    return `<div class="prow${p.id===SEL?" sel":""}" data-p="${p.id}" role="button" tabindex="0"><div class="pn"><span>${esc(p.nombre)}</span></div><div></div><div class="pc">${esc(txt)}${sit} <small>· ${esc(p.zona)}</small></div><span class="bdg b${Math.max(w,0)}">${w<0?"Sin datos":ST_TXT[w]}</span></div>`}).join("");
  $("prioList").querySelectorAll(".prow").forEach(r=>r.onclick=()=>elegirPuerto(r.dataset.p));
  const conMapa=ver("mapa");document.querySelector(".mapCard").classList.toggle("hidden",!conMapa);$("pnl").classList.toggle("sinMapa",!conMapa);
  ficha();if(conMapa)mapa();
}
function ficha(){const p=PUERTOS.find(x=>x.id===SEL);if(!p){$("ficha").innerHTML="";return}
  const w=peorDia(p.id,DIA),tt=[0,1,2,3].map(b=>tramo(p.id,DIA,b)),n=DIAS.indexOf(DIA);
  const fila=(nom,f)=>`<tr><th scope="row">${nom}</th>${tt.map(x=>{if(!x)return"<td>–</td>";const[v,c]=f(x);return`<td${c||""}>${v}</td>`}).join("")}</tr>`;
  const seg=[];tt.forEach((x,b)=>{if(!x)return;const pr=seg[seg.length-1];if(pr&&pr.s===x.s)pr.b2=b;else seg.push({s:x.s,b1:b,b2:b,mot:x.mot})});
  const frase=seg.length?seg.map((g,k)=>`${(k?["operable","restringido","cierre probable"]:["Operable","Restringido","Cierre probable"])[g.s]} de ${TR[g.b1].slice(0,2)} a ${TR[g.b2].slice(3)} h${g.s&&g.mot.length?" por "+g.mot[0]:""}`).join("; ")+".":"Sin datos para este día.";
  const cel=[];DIAS.forEach(d=>[0,1,2,3].forEach(b=>{const x=tramo(p.id,d,b);cel.push({d,b,s:x?x.s:null})}));
  const nota=MODO==="editor"?`<label class="note" for="nota">Nota del pronosticador para ${esc(p.nombre)} (va en la emisión)</label><textarea id="nota" class="nota" maxlength="600" placeholder="Opcional">${esc(NOTAS[p.id]||"")}</textarea>`
    :(NOTAS[p.id]?`<div class="notaCli"><b>Nota del pronosticador:</b> ${esc(NOTAS[p.id])}</div>`:"");
  $("ficha").innerHTML=`<div class="fe">${esc(diaTxt(DIA,true))} / ${esc(p.zona)}${n>=5?" · tendencia":""}</div>
   <div class="ft"><h3>${esc(p.nombre)}</h3><span class="bdg b${Math.max(w,0)}">${w<0?"Sin datos":ST_TXT[w]}</span></div>
   ${ver("oficial")?bloqueOficial(p):""}
   <div class="motivo m${Math.max(w,0)}"><span>${esc(frase)}</span></div>
   ${ver("notas")||MODO==="editor"?nota:""}
   ${ver("tabla")?`<table class="pt"><thead><tr><th></th>${TR.map(t=>`<th>${t} h</th>`).join("")}</tr></thead><tbody>
    ${fila("Viento, kt",x=>[`${rosa(x.d)} ${x.v}`,x.v>=p.cierre?' class="x"':x.v>=p.man?' class="a"':""])}
    ${fila("Ráfaga, kt",x=>[x.r??"–",""])}
    ${fila("Ola mar afuera, m",x=>[nf(x.h,1),""])}
    ${fila("Período, s",x=>[x.tp==null?"–":`${x.tp} ${rosa(x.dp)}`,""])}
    ${fila("Marea, m",x=>[x.z?`${nf(x.z[0],1)} / ${nf(x.z[1],1)}`:"–",""])}
    ${fila("Aviso (modelo)",x=>[x.c.length?x.c.map(c=>`<b class="pill p${c==="M"?"M":c}" title="${CAT[c][1]}">${c}</b>`).join(""):"–",""])}
    ${ver("riesgo")?fila("Riesgo restricción",x=>[x.nv?NIVEL[x.nv]:"–",x.nv==="A"?' class="x"':x.nv==="M"?' class="a"':""]):""}
    ${fila("Estado",x=>[`<span class="st st${x.s}">${ST_TXT[x.s]}</span>`,""])}
   </tbody></table>`:""}
   ${ver("ventanas")?`<div class="vent"><div class="vh"><b style="color:var(--ink)">Ventanas para operar · ${DIAS.length} días</b><span>tramos de 6 h, hora de Chile</span></div>
    <div class="vb" style="grid-template-columns:repeat(${cel.length},1fr)">${cel.map(o=>`<i class="${o.s==null?"sn":"s"+o.s}${o.d===DIA?" on":""}" data-d="${o.d}" title="${diaTxt(o.d)} ${TR[o.b]} h: ${o.s==null?"sin datos":ST_TXT[o.s]}"></i>`).join("")}</div>
    <div class="vd" style="grid-template-columns:repeat(${DIAS.length},1fr)">${DIAS.map((d,k)=>`<span>${diaTxt(d)}${k>=5?"*":""}</span>`).join("")}</div>
    <div class="note" style="margin-top:4px">* Desde el sexto día, solo tendencia.</div></div>`:""}
   ${ver("wrf")?wrfBloque(p):""}
   ${ver("limites")?`<div class="norma"><b>Límites de la Capitanía de Puerto</b> · ${esc(p.res)}<ul>${p.norma.map(x=>`<li>${esc(x)}</li>`).join("")}</ul>
    <div class="lims"><span>Cierre por viento: <b>${p.cierre} kt</b></span><span>Maniobras: <b>${p.man} kt</b></span><span>Ola en el muelle: <b>${nf(p.ola,1)} m</b>${p.tmax?` (período hasta ${p.tmax} s)`:""}</span></div>
    <div class="note" style="margin-top:6px">El viento se compara con los límites de la Capitanía. La ola del modelo es mar afuera y no se compara con el límite del muelle; el oleaje se evalúa con las categorías de marejadas y el riesgo de restricción, calibrado con los cierres de SITPORT.</div></div>`:""}`;
  $("ficha").querySelectorAll(".vb i").forEach(i=>i.onclick=()=>{DIA=i.dataset.d;render()});
  if($("nota"))$("nota").oninput=e=>{NOTAS[p.id]=e.target.value};
}
function wrfBloque(p){if(!WRF||!WRF.puertos||!WRF.puertos[p.id])return"";const q=WRF.puertos[p.id],ii=q.t.map((t,i)=>[Date.parse(t),i]).filter(([t])=>partesCL(t).dia===DIA).map(x=>x[1]);
  if(!ii.length)return"";const v=ii.map(i=>q.vel[i]).filter(x=>x!=null),g=ii.map(i=>q.raf[i]).filter(x=>x!=null);if(!v.length)return"";
  const im=ii.reduce((a,i)=>q.vel[i]>q.vel[a]?i:a,ii[0]);
  return `<div class="note" style="margin:-4px 0 12px"><b>WRF MeteoIA 3 km</b> (ciclo ${esc(String(WRF.ciclo||"").replace(/^(\d{4})(\d\d)(\d\d)(\d\d)$/,"$3-$2 $4 UTC"))}, referencial): viento de ${Math.round(Math.min(...v))} a ${Math.round(Math.max(...v))} kt, máximo del ${rosa(q.dir[im])} hacia las ${horaCL(Date.parse(q.t[im]))}${g.length?`; ráfagas hasta ${Math.round(Math.max(...g))} kt`:""}.</div>`}
function mapa(){if(!window.L)return;setTimeout(()=>map&&map.invalidateSize(),0);
  if(!map){map=L.map("rmap",{zoomControl:false}).fitBounds([[-22.8,-72.6],[-34.2,-69.6]]);
    const VT=L.Control.extend({options:{position:"topright"},onAdd(){const b=L.DomUtil.create("button","btnTodos");b.type="button";b.textContent="Ver todos";b.title="Ver los cinco terminales";L.DomEvent.disableClickPropagation(b);b.onclick=verTodos;return b}});new VT().addTo(map);
    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",{attribution:"Imagen © Esri",maxZoom:16}).addTo(map);
    L.control.zoom({position:"topright"}).addTo(map)}
  visibles().forEach(p=>{const w=Math.max(peorDia(p.id,DIA),0);if(MK[p.id])map.removeLayer(MK[p.id]);
    MK[p.id]=L.circleMarker(p.pos,{radius:p.id===SEL?11:8,color:"#fff",weight:2,fillColor:ST_HEX[w],fillOpacity:1}).addTo(map)
      .bindTooltip(p.nombre,{permanent:true,direction:p.lado,className:"mtip"}).on("click",()=>elegirPuerto(p.id))})}
// Al elegir un terminal el mapa se acerca a él; "Ver todos" vuelve a la vista de los cinco.
const TODOS=[[-22.8,-72.6],[-34.2,-69.6]];
function elegirPuerto(id){SEL=id;render();const p=PUERTOS.find(x=>x.id===id);if(map&&p)map.flyTo(p.pos,12,{duration:.8})}
function verTodos(){if(map)map.flyToBounds(TODOS,{duration:.8})}

/* ===== WhatsApp ===== */
function textoWA(ids){const fe=EMI?fechaHoraCL(Date.parse(EMI.emitido)):fechaHoraCL(Date.now());
  let m=`*PRONÓSTICO PORTUARIO · TERMINALES*\n${MODO==="editor"&&!EMI?"_Borrador sin emitir_\n":""}Emisión: ${fe} (Chile)\nPeríodo: ${diaTxt(DIAS[0],true)} al ${diaTxt(DIAS[DIAS.length-1],true)}\n`;
  for(const p of visibles().filter(p=>ids.has(p.id))){
    const malos=DIAS.slice(0,5).map(d=>({d,w:peorDia(p.id,d)})).filter(x=>x.w>0);
    m+=`\n*${p.nombre}*\n`;
    if(!malos.length)m+="🟢 Dentro de los límites los próximos 5 días\n";
    else malos.forEach(({d,w})=>{const tt=[0,1,2,3].map(b=>tramo(p.id,d,b)),bs=tt.map((x,b)=>x&&x.s===w?b:-1).filter(b=>b>=0),x=tt[bs[0]];
      m+=`${w===2?"🔴":"🟡"} ${diaTxt(d)}: ${ST_TXT[w].toLowerCase()} ${TR[bs[0]].slice(0,2)}–${TR[bs[bs.length-1]].slice(3)} h${x.mot[0]?" · "+x.mot[0]:""}\n`});
    const r=restricciones(p);if(r&&r.length)m+=`⚠️ SITPORT: ${r.some(paraliza)?"faenas paralizadas":"con restricción"}\n`;
    if(NOTAS[p.id])m+=`📝 ${NOTAS[p.id]}\n`}
  m+=`\nEstimación referencial; prevalecen los avisos y restricciones de la Autoridad Marítima.\nElaborado por MeteoIA Pro`;return m}
function compartirWA(){const host=$("modalHost"),A=visibles(),sel=new Set(A.map(p=>p.id));
  host.innerHTML=`<div class="mbg" id="wbg"><div class="modal"><h3>Compartir por WhatsApp</h3><div class="note">Elija los terminales y revise el mensaje.</div>
   <div class="wsel-l">${A.map(p=>`<label><input type="checkbox" value="${p.id}" checked> ${esc(p.nombre)}</label>`).join("")}</div>
   <textarea id="wTxt" rows="14"></textarea><div class="btns"><button class="btn" id="wNo">Cancelar</button><button class="btn" id="wCp">Copiar texto</button><button class="btn pri" id="wOk" style="background:#1fa855;border-color:#1fa855">Abrir WhatsApp</button></div></div></div>`;
  const re=()=>$("wTxt").value=textoWA(sel);re();
  host.querySelectorAll(".wsel-l input").forEach(c=>c.onchange=()=>{c.checked?sel.add(c.value):sel.delete(c.value);re()});
  const cerrar=()=>host.innerHTML="";$("wNo").onclick=cerrar;$("wbg").onclick=e=>{if(e.target.id==="wbg")cerrar()};
  $("wCp").onclick=async()=>{try{await navigator.clipboard.writeText($("wTxt").value);toast("Texto copiado")}catch(e){$("wTxt").select();document.execCommand("copy");toast("Texto copiado")}};
  $("wOk").onclick=()=>{if(!sel.size){toast("Elija al menos un terminal");return}window.open("https://wa.me/?text="+encodeURIComponent($("wTxt").value),"_blank","noopener");cerrar()}}

/* ===== PDF ===== */
async function pdf(){if(!window.jspdf){toast("No se pudo cargar el generador de PDF");return}
  const{jsPDF}=window.jspdf,doc=new jsPDF({orientation:"landscape",unit:"pt",format:"a4"}),W=doc.internal.pageSize.getWidth(),H=doc.internal.pageSize.getHeight(),M=36;
  const fe=EMI?fechaHoraCL(Date.parse(EMI.emitido)):fechaHoraCL(Date.now())+" (borrador)";
  doc.setFont("helvetica","bold");doc.setFontSize(16);doc.text("Pronóstico portuario por terminal",M,44);
  doc.setFont("helvetica","normal");doc.setFontSize(10);doc.text(`Emisión: ${fe} · Período: ${diaTxt(DIAS[0],true)} al ${diaTxt(DIAS[DIAS.length-1],true)}`,M,60);
  const col=s=>s==null?[220,225,232]:[[30,158,87],[232,180,0],[211,58,44]][s];
  const head=[["Terminal",...DIAS.map((d,k)=>diaTxt(d)+(k>=5?"*":""))]];
  const body=visibles().map(p=>[p.nombre,...DIAS.map(d=>{const w=peorDia(p.id,d);return w<0?"–":ST_TXT[w]})]);
  doc.autoTable({head,body,startY:72,margin:{left:M,right:M},styles:{fontSize:8.5,halign:"center"},columnStyles:{0:{halign:"left",fontStyle:"bold"}},headStyles:{fillColor:[11,37,69]},
    didParseCell:c=>{if(c.section==="body"&&c.column.index>0){const p=visibles()[c.row.index],w=peorDia(p.id,DIAS[c.column.index-1]);if(w>=0){c.cell.styles.fillColor=col(w);c.cell.styles.textColor=w===1?[40,30,0]:[255,255,255];c.cell.styles.fontStyle="bold"}}}});
  let y=doc.lastAutoTable.finalY+18;
  for(const p of visibles()){
    const rows=DIAS.slice(0,5).flatMap(d=>[0,1,2,3].map(b=>{const x=tramo(p.id,d,b);return x?[`${diaTxt(d)} ${TR[b]} h`,`${rosa(x.d)} ${x.v}`,nf(x.h,1),x.tp==null?"–":`${x.tp} ${rosa(x.dp)}`,x.c.join(" ")||"–",x.nv?NIVEL[x.nv]:"–",ST_TXT[x.s],x.mot[0]||""]:null}).filter(Boolean));
    if(y>H-120){doc.addPage();y=44}
    doc.setFont("helvetica","bold");doc.setFontSize(11);doc.text(`${p.nombre} · límites: cierre ${p.cierre} kt, maniobras ${p.man} kt, ola ${nf(p.ola,1)} m (${p.res})`,M,y);
    if(NOTAS[p.id]){doc.setFont("helvetica","italic");doc.setFontSize(9);y+=13;doc.text(doc.splitTextToSize("Nota: "+NOTAS[p.id],W-2*M),M,y)}
    doc.autoTable({head:[["Tramo","Viento kt","Ola m","Período s","Aviso modelo","Riesgo restr.","Estado","Motivo"]],body:rows,startY:y+6,margin:{left:M,right:M},styles:{fontSize:7.5},headStyles:{fillColor:[11,37,69]},
      didParseCell:c=>{if(c.section==="body"&&c.column.index===6){const s=ST_TXT.indexOf(c.cell.raw);c.cell.styles.fillColor=col(s);c.cell.styles.textColor=s===1?[40,30,0]:[255,255,255];c.cell.styles.fontStyle="bold"}}});
    y=doc.lastAutoTable.finalY+18}
  const n=doc.getNumberOfPages();
  for(let i=1;i<=n;i++){doc.setPage(i);doc.setFont("helvetica","normal");doc.setFontSize(7.5);doc.setTextColor(90);
    doc.text("Elaborado por MeteoIA Pro · Viento ECMWF IFS 0,25°, olas NOAA GFS-Wave 0,25°, nivel del mar Météo-France/Copernicus (Open-Meteo). Estimación referencial: prevalecen los avisos y restricciones de la Autoridad Marítima. * tendencia.",M,H-18);
    doc.text(`Página ${i} de ${n}`,W-M,H-18,{align:"right"})}
  doc.save(`Pronostico_portuario_${DIAS[0]}.pdf`)}

/* ===== Carga ===== */
async function cargarOficial(){try{OFI=await api("puertos/oficial")}catch(e){OFI={sitport:{error:e.message},avisos:{error:e.message}}}if(D)render()}
async function cargarWrf(){try{WRF=await api("puertos/wrf");if(WRF.error)WRF=null}catch(e){WRF=null}if(D)render()}
function reloj(){$("hora").textContent=new Intl.DateTimeFormat("es-CL",{hour:"2-digit",minute:"2-digit",hour12:false,timeZone:"UTC"}).format(new Date())+" UTC · "+horaCL(Date.now())+" Chile"}
async function salir(){try{await api("logout",{method:"POST"})}catch(e){}location.replace("login")}
async function iniciarComun(){
  reloj();setInterval(reloj,30000);
  SES=await api("sesion");
  $("ubar").innerHTML=`<span>${esc(SES.usuario)} · ${SES.rol==="admin"?"Administrador":SES.rol==="editor"?"Editor":esc(SES.nombre||"Cliente")}</span><button id="bSalir">Cerrar sesión</button>`;
  $("bSalir").onclick=salir;
  if(SES.rol!=="cliente")$("seg").classList.remove("hidden");
  if((SES.lineas||[]).includes("riesgo"))$("linea").classList.remove("hidden");
  if($("btnWa")){if(SES.wa===false)$("btnWa").classList.add("hidden");$("btnWa").onclick=()=>{if(!D||!DIAS.length)return toast("No hay pronóstico cargado");compartirWA()}}
  if($("btnPdf")){if(!(SES.informes||[]).includes("pdf"))$("btnPdf").classList.add("hidden");$("btnPdf").onclick=()=>{if(!D||!DIAS.length)return toast("No hay pronóstico cargado");pdf()}}
  cargarOficial();setInterval(cargarOficial,10*60e3);cargarWrf();
}
