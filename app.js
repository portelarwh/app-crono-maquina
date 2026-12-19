'use strict';
(()=>{
// ⚠ Versão: fonte única em app-version.js (carregado antes deste script). Não redefinir aqui.
const APP_VERSION=window.APP_VERSION||'v5.5.2';
const STORAGE_KEY='operix_crono_maquina_v400';
const $=id=>document.getElementById(id);
const state={running:false,startedAt:null,totalElapsedMs:0,mode:'idle',currentCycle:null,lastSegmentStartMs:null,activeDowntime:null,events:[],tickId:null,pendingCycle:null,chartType:'bars',oee:null,oeeConfig:null,sessionStartTs:null,sessionEndTs:null};
const els={equipName:$('equipName'),analystName:$('analystName'),analysisMode:$('analysisMode'),units:$('units'),defaultLapQty:$('defaultLapQty'),defaultLapQtyGroup:$('defaultLapQtyGroup'),timeUnit:$('timeUnit'),takt:$('takt'),target:$('target'),lblTargetText:$('lblTargetText'),lapQtyMode:$('lapQtyMode'),lapQtyModeGroup:$('lapQtyModeGroup'),btnStart:$('btnStart'),btnStop:$('btnStop'),btnReset:$('btnReset'),btnLap:$('btnLap'),btnClearLaps:$('btnClearLaps'),btnDeleteShort:$('btnDeleteShort'),btnExport:$('btnExport'),btnPNG:$('btnPNG'),btnPDF:$('btnPDF'),btnWhatsApp:$('btnWhatsApp'),liveTimer:$('liveTimer'),totalTimer:$('totalTimer'),lapObs:$('lapObs'),lapCauseGrid:$('lapCauseGrid'),downtimeIndicator:$('downtimeIndicator'),valSamples:$('valSamples'),valHourlyCap:$('valHourlyCap'),valLastCycle:$('valLastCycle'),valAvgCycle:$('valAvgCycle'),valMinCycle:$('valMinCycle'),valMaxCycle:$('valMaxCycle'),valStdDev:$('valStdDev'),valEstabilidade:$('valEstabilidade'),valEfficiency:$('valEfficiency'),lblCapTitle:$('lblCapTitle'),lblLastCycleTitle:$('lblLastCycleTitle'),lblAvgCycleTitle:$('lblAvgCycleTitle'),historyListScreen:$('historyListScreen'),historyListPrint:$('historyListPrint'),chartContainer:$('chartContainer'),histogramContainer:$('histogramContainer'),eventTimeline:$('eventTimeline'),paradasCardsGrid:$('paradasCardsGrid'),oeeSavedSummary:$('oeeSavedSummary'),guideModal:$('guideModal'),oeeModal:$('oeeModal'),qtyModal:$('qtyModal'),qtyModalInput:$('qtyModalInput'),confirmModal:$('confirmModal'),confirmModalTitle:$('confirmModalTitle'),confirmModalText:$('confirmModalText'),infoModal:$('infoModal'),modalTitle:$('modalTitle'),modalText:$('modalText'),printDate:$('printDate'),printAnalyst:$('printAnalyst'),printEquipName:$('printEquipName'),printAnalysisMode:$('printAnalysisMode'),printUnits:$('printUnits'),printTimeUnit:$('printTimeUnit'),printTakt:$('printTakt'),printTarget:$('printTarget'),printExecutiveSummary:$('printExecutiveSummary'),appVersion:$('appVersion'),splashScreen:$('splashScreen'),sessionTimesDisplay:$('sessionTimesDisplay'),btnExtract:$('btnExtract'),valMedian:$('valMedian')};


function dismissSplash(){
  const sp=els.splashScreen;
  if(!sp) return;
  const fade=()=>sp.classList.add('sp-out');
  fade();
  window.setTimeout(()=>{sp.style.display='none';},700);
}
function n(el,fb=0){const raw=String(el?.value??'').trim().replace(',','.');const v=parseFloat(raw);return Number.isFinite(v)?v:fb}
function pn(s){const v=parseFloat(String(s??'').trim().replace(',','.'));return Number.isFinite(v)?v:NaN}
function escAttr(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function id(){return (crypto.randomUUID?crypto.randomUUID():`${Date.now()}-${Math.random()}`)}
function fmtClock(ms,cent=false){ms=Math.max(0,Math.floor(ms||0));const s=Math.floor(ms/1000),m=Math.floor(s/60),ss=s%60,c=Math.floor(ms%1000/10);return cent?`${String(m).padStart(2,'0')}:${String(ss).padStart(2,'0')}.${String(c).padStart(2,'0')}`:`${String(m).padStart(2,'0')}:${String(ss).padStart(2,'0')}`}
// Unidade de exibição (s/cmin/min) — fonte: time-units.js. Dados seguem em ms/s.
const OT=window.OperixTime||null;
function fmtS(s){const v=Number.isFinite(s)?s:0;return OT?OT.fmt(v):`${v.toFixed(2)}s`}
function fmtS1(s){const v=Number.isFinite(s)?s:0;return OT?OT.fmt(v,{delta:-1,space:false}):`${v.toFixed(1)}s`}
/* Leitura contínua (cronometragem contínua): total do cronômetro no instante do registro.
   Eventos novos gravam cumMs (exato, pausas excluídas). Estudos antigos sem cumMs são
   reconstruídos pelo intervalo entre horários de registro (aproximação: uma pausa entre
   dois registros antigos entra no acumulado). */
function cumMap(){
  const m=new Map();let last=0,lastEnd=null;
  for(const e of state.events){
    let c;
    if(Number.isFinite(e.cumMs))c=e.cumMs;
    else if(lastEnd&&e.endedAt&&e.endedAt>=lastEnd)c=last+(e.endedAt-lastEnd);
    else if(!lastEnd&&state.sessionStartTs&&e.endedAt&&e.endedAt>=state.sessionStartTs)c=e.endedAt-state.sessionStartTs;
    else c=last+(e.durationMs||0);
    c=Math.max(c,last);m.set(e.id,c);last=c;if(e.endedAt)lastEnd=e.endedAt;
  }
  return m;
}
function fmtHHMMSS(ts){var d=new Date(ts||0),h=d.getHours(),m=d.getMinutes(),s=d.getSeconds();return String(h).padStart(2,'0')+':'+String(m).padStart(2,'0')+':'+String(s).padStart(2,'0')}
function totalMs(now=Date.now()){return state.running&&state.startedAt?state.totalElapsedMs+(now-state.startedAt):state.totalElapsedMs}
function lapMs(now=Date.now()){if(!state.currentCycle)return 0;let v=state.currentCycle.productiveAccumMs||0;if(state.mode==='running_normal'&&state.running&&state.lastSegmentStartMs)v+=now-state.lastSegmentStartMs;return v}
function activeDowntimeDurationMs(now=Date.now()){if(!state.activeDowntime)return 0;let v=state.activeDowntime.accumMs||0;if(state.running&&state.activeDowntime.startMs)v+=now-state.activeDowntime.startMs;return v}
function cycles(){return state.events.filter(e=>e.type==='cycle')}
function downtimesOf(){return state.events.filter(e=>e.type==='downtime')}
function buildTimeline(){
  const timeline=[];
  const cyc=cycles().slice().sort((a,b)=>(a.startedAt||0)-(b.startedAt||0));
  const dts=downtimesOf();
  for(const c of cyc){
    if(!c.startedAt||!c.endedAt)continue;
    const inner=dts.filter(d=>d.startedAt&&d.endedAt&&d.startedAt>=c.startedAt&&d.endedAt<=c.endedAt).sort((a,b)=>(a.startedAt||0)-(b.startedAt||0));
    let cursor=c.startedAt;
    for(const d of inner){
      const prodDur=(d.startedAt||0)-cursor;
      if(prodDur>=300)timeline.push({type:'productive',cause:'Normal',durationMs:prodDur,cycleId:c.id});
      timeline.push({type:'downtime',cause:d.cause,durationMs:d.durationMs,cycleId:c.id,id:d.id});
      cursor=d.endedAt||cursor;
    }
    const finalDur=c.endedAt-cursor;
    if(finalDur>=300)timeline.push({type:'productive',cause:'Normal',durationMs:finalDur,cycleId:c.id});
  }
  return timeline;
}
function qty(c){if(Number.isFinite(Number(c.qty)))return Number(c.qty);const d=n(els.defaultLapQty,NaN);if(Number.isFinite(d)&&d>0)return d;return n(els.units,1)||1}
function avg(a){return a.length?a.reduce((x,y)=>x+y,0)/a.length:0}
function sd(a){if(a.length<2)return 0;const m=avg(a);return Math.sqrt(a.reduce((x,y)=>x+(y-m)**2,0)/a.length)}
function median(a){if(!a.length)return 0;const s=a.slice().sort((x,y)=>x-y),m=Math.floor(s.length/2);return s.length%2?s[m]:(s[m-1]+s[m])/2}
function arrMin(a,d=0){return a.length?a.reduce((x,y)=>x<y?x:y,Infinity):d}
function arrMax(a,d=0){return a.length?a.reduce((x,y)=>x>y?x:y,-Infinity):d}
function stats(){const cyc=cycles();const sec=cyc.map(c=>(c.productiveMs||c.durationMs||0)/1000).filter(Number.isFinite);const totalSec=totalMs()/1000;const cycSec=sec.reduce((a,b)=>a+b,0);const q=cyc.reduce((a,c)=>a+qty(c),0);const base=n(els.timeUnit,3600);const cap=cycSec>0?q/cycSec*base:0;const av=avg(sec),dev=sd(sec),med=median(sec),target=n(els.target,0);return{sec,t:totalSec,q,cap,av,dev,med,min:arrMin(sec),max:arrMax(sec),stab:av>0?Math.max(0,100-dev/av*100):100,eff:target>0?cap/target*100:null}}
function getCronoMachineData(){
  const s=stats();
  return{
    version:APP_VERSION,
    running:state.running,
    mode:state.mode,
    totalElapsedMs:totalMs(),
    sessionStartTs:state.sessionStartTs||null,
    sessionEndTs:state.sessionEndTs||null,
    activeDowntime:state.activeDowntime?{cause:state.activeDowntime.cause,durationMs:activeDowntimeDurationMs(),startedAt:state.activeDowntime.firstStartMs||state.activeDowntime.startMs||null}:null,
    form:{
      equipName:els.equipName?.value||'',
      analystName:els.analystName?.value||'',
      analysisMode:els.analysisMode?.value||'cycle',
      analysisModeLabel:els.analysisMode?.value==='interval'?'Produção por intervalo':'Tempo por ciclo',
      units:n(els.units,1),
      defaultLapQty:n(els.defaultLapQty,0),
      timeUnit:els.timeUnit?.value||'3600',
      timeUnitLabel:els.timeUnit?.value==='60'?'un/min':'un/h',
      takt:n(els.takt,0),
      target:n(els.target,0),
      lapQtyMode:els.lapQtyMode?.value||'durante'
    },
    stats:s,
    laps:(cm=>state.events.map((e,index)=>({
      index:index+1,
      cumMs:cm.get(e.id)??null,
      cumSec:Number.isFinite(cm.get(e.id))?cm.get(e.id)/1000:null,
      id:e.id,
      type:e.type,
      cause:e.cause||'Normal',
      durationMs:e.durationMs,
      durationSec:(e.durationMs||0)/1000,
      productiveMs:e.productiveMs??null,
      productiveSec:Number.isFinite(Number(e.productiveMs))?Number(e.productiveMs)/1000:null,
      qty:e.type==='cycle'?qty(e):null,
      rawQty:e.qty??null,
      obs:e.obs||'',
      startedAt:e.startedAt||null,
      endedAt:e.endedAt||null
    })))(cumMap()),
    oee:state.oee
  };
}
function startTimer(){
  if(state.running)return;
  const now=Date.now();
  state.running=true;
  state.startedAt=now;
  if(state.mode==='idle'){
    state.mode='running_normal';
    if(!state.sessionStartTs)state.sessionStartTs=now;
    if(!state.currentCycle)state.currentCycle={startMs:now,productiveAccumMs:0};
    state.lastSegmentStartMs=now;
  }else if(state.mode==='running_normal'){
    state.lastSegmentStartMs=now;
  }else if(state.mode==='downtime_active'&&state.activeDowntime){
    state.activeDowntime.startMs=now;
  }
  tick();render();persist();
  requestAnimationFrame(()=>els.btnStart?.closest('.card')?.scrollIntoView({behavior:'smooth',block:'start'}));
}
function stopTimer(){
  if(!state.running||!state.startedAt)return;
  const now=Date.now();
  if(state.mode==='running_normal'&&state.currentCycle&&state.lastSegmentStartMs){
    state.currentCycle.productiveAccumMs+=now-state.lastSegmentStartMs;
    state.lastSegmentStartMs=null;
  }
  if(state.mode==='downtime_active'&&state.activeDowntime&&state.activeDowntime.startMs){
    state.activeDowntime.accumMs=(state.activeDowntime.accumMs||0)+(now-state.activeDowntime.startMs);
    state.activeDowntime.startMs=null;
  }
  state.totalElapsedMs+=now-state.startedAt;
  state.startedAt=null;
  state.sessionEndTs=now;
  state.running=false;
  stopTick();render();persist();
}
let confirmCb=null;function resetTimer(){if(state.events.length||totalMs()>0||state.running||state.mode!=='idle'){openConfirm('Zerar medição','Deseja zerar todos os tempos, amostras e histórico?',doReset);return}doReset()}
function doReset(){stopTick();Object.assign(state,{running:false,startedAt:null,totalElapsedMs:0,mode:'idle',currentCycle:null,lastSegmentStartMs:null,activeDowntime:null,events:[],tickId:null,pendingCycle:null,oee:null,sessionStartTs:null,sessionEndTs:null});if(els.lapObs)els.lapObs.value='';render();persist();document.dispatchEvent(new Event('crono:reset'))}
window.loadStudyIntoState=function(study){
  const d=study.data;
  if(!d||!Array.isArray(d.laps))return;
  stopTick();
  state.running=false;state.startedAt=null;state.mode='idle';
  state.currentCycle=null;state.lastSegmentStartMs=null;state.activeDowntime=null;state.pendingCycle=null;
  state.totalElapsedMs=Math.max(0,Number(d.totalElapsedMs)||0);
  state.oee=d.oee||null;
  state.events=d.laps.map(lap=>({
    id:typeof lap.id==='string'&&lap.id?lap.id:id(),
    type:lap.type==='downtime'?'downtime':'cycle',
    cause:typeof lap.cause==='string'?lap.cause:'Normal',
    durationMs:Math.max(0,Number(lap.durationMs)||0),
    productiveMs:Number.isFinite(Number(lap.productiveMs))&&lap.productiveMs!==null?Math.max(0,Number(lap.productiveMs)):undefined,
    qty:Number.isFinite(Number(lap.rawQty))&&lap.rawQty!==null?Number(lap.rawQty):null,
    obs:typeof lap.obs==='string'?lap.obs:'',
    startedAt:Number(lap.startedAt)||null,
    endedAt:Number(lap.endedAt)||null,
    ...(Number.isFinite(Number(lap.cumMs))&&lap.cumMs!==null?{cumMs:Math.max(0,Number(lap.cumMs))}:{})
  }));
  const f=d.form||{};
  ['equipName','analystName','analysisMode','units','defaultLapQty','timeUnit','takt','target','lapQtyMode'].forEach(k=>{
    if(els[k]&&f[k]!==undefined&&f[k]!==null)els[k].value=String(f[k]);
  });
  persist();render();
};
function tick(){stopTick();let last=0;const loop=t=>{if(!state.running)return;if(t-last>=100){renderTimersOnly();last=t}state.tickId=requestAnimationFrame(loop)};state.tickId=requestAnimationFrame(loop)}
function stopTick(){if(state.tickId){cancelAnimationFrame(state.tickId);state.tickId=null}}
function renderTimersOnly(){if(els.liveTimer){const lt=OT&&OT.clockLap(lapMs());els.liveTimer.textContent=lt||fmtClock(lapMs(),true);els.liveTimer.classList.toggle('live-timer-decimal',!!lt)}if(els.totalTimer){const tt=OT&&OT.clockTotal(totalMs());els.totalTimer.textContent=tt||fmtClock(totalMs(),false)}if(els.downtimeIndicator&&state.mode==='downtime_active'&&state.activeDowntime){els.downtimeIndicator.textContent=`⏸ ${state.activeDowntime.cause} · ${fmtClock(activeDowntimeDurationMs(),false)}`};if(els.sessionTimesDisplay){if(state.sessionStartTs){const e=!state.running&&state.sessionEndTs?fmtHHMMSS(state.sessionEndTs):'em andamento';els.sessionTimesDisplay.textContent=fmtHHMMSS(state.sessionStartTs)+' → '+e;}else{els.sessionTimesDisplay.textContent='';}}}
function closeActiveDowntime(now){
  if(!state.activeDowntime)return 0;
  const dt=state.activeDowntime;
  let dur=dt.accumMs||0;
  if(state.running&&dt.startMs)dur+=now-dt.startMs;
  if(dur>=300){
    state.events.push({id:dt.id,type:'downtime',cause:dt.cause,durationMs:dur,startedAt:dt.firstStartMs||dt.startMs||now,endedAt:now,cumMs:totalMs(now)});
  }
  state.activeDowntime=null;
  return dur;
}
function recordNormal(){
  if(!state.running)return;
  const now=Date.now();
  if(state.mode==='running_normal'){
    closeCycle(now);
  }else if(state.mode==='downtime_active'){
    closeActiveDowntime(now);
    state.mode='running_normal';
    state.lastSegmentStartMs=now;
    render();persist();
  }
}
function closeCycle(now){
  if(!state.currentCycle)return;
  if(state.lastSegmentStartMs){state.currentCycle.productiveAccumMs+=now-state.lastSegmentStartMs}
  const productiveMs=state.currentCycle.productiveAccumMs;
  const durationMs=now-state.currentCycle.startMs;
  const cumMs=totalMs(now);
  let q=n(els.units,1)||1;
  if(els.analysisMode.value==='interval'){
    const d=n(els.defaultLapQty,NaN);
    q=Number.isFinite(d)&&d>0?d:null;
    if(els.lapQtyMode.value==='durante'){
      if(state.pendingCycle){els.qtyModalInput.focus();return}
      state.pendingCycle={durationMs,productiveMs,startMs:state.currentCycle.startMs,endedAt:now,cumMs};
      els.qtyModalInput.value=q||'';
      els.qtyModal.style.display='flex';
      els.qtyModalInput.focus();
      return;
    }
  }
  finalizeCycle({durationMs,productiveMs,startMs:state.currentCycle.startMs,endedAt:now,q,cumMs});
}
function finalizeCycle({durationMs,productiveMs,startMs,endedAt,q,cumMs}){
  state.events.push({id:id(),type:'cycle',cause:'Normal',durationMs:Math.max(0,durationMs),productiveMs:Math.max(0,productiveMs),qty:q,obs:(els.lapObs?.value||'').trim(),startedAt:startMs,endedAt,...(Number.isFinite(cumMs)?{cumMs}:{})});
  state.currentCycle={startMs:endedAt,productiveAccumMs:0};
  state.lastSegmentStartMs=endedAt;
  if(els.lapObs)els.lapObs.value='';
  if(cycles().length===26&&state.chartType==='bars')state.chartType='line';
  render();persist();
}
function recordDowntime(t){
  if(!state.running)return;
  const cause=String((t&&t.dataset&&t.dataset.cause)||'').trim();
  if(!cause||cause==='Normal')return;
  const now=Date.now();
  if(state.mode==='running_normal'){
    if(state.lastSegmentStartMs){state.currentCycle.productiveAccumMs+=now-state.lastSegmentStartMs;state.lastSegmentStartMs=null}
    state.mode='downtime_active';
    state.activeDowntime={id:id(),cause,startMs:now,firstStartMs:now,accumMs:0};
  }else if(state.mode==='downtime_active'&&state.activeDowntime){
    if(state.activeDowntime.cause===cause){
      closeActiveDowntime(now);
      state.mode='running_normal';
      state.lastSegmentStartMs=now;
    }else{
      closeActiveDowntime(now);
      state.activeDowntime={id:id(),cause,startMs:now,firstStartMs:now,accumMs:0};
    }
  }
  render();persist();
}
function updateLapQty(eventId,value){const e=state.events.find(x=>x.id===eventId);if(!e||e.type!=='cycle')return;const v=pn(value);e.qty=Number.isFinite(v)&&v>=0?v:null;render();persist()}
function mergeDeleteCycle(idx){
  const ev=state.events[idx];
  for(let i=idx-1;i>=0;i--){
    const prev=state.events[i];
    if(prev.type==='cycle'){
      prev.durationMs=(prev.durationMs||0)+(ev.durationMs||0);
      prev.productiveMs=(prev.productiveMs||0)+(ev.productiveMs||0);
      break;
    }
  }
  state.events.splice(idx,1);
}
function deleteEvent(eventId){
  const idx=state.events.findIndex(e=>e.id===eventId);
  if(idx===-1)return;
  state.events.splice(idx,1);
  selectedIds.delete(eventId);
  render();persist();
}
function clearLaps(){if(!state.events.length)return;state.events=[];selectedIds.clear();if(els.lapObs)els.lapObs.value='';render();persist();if(typeof window.resetSensorCount==='function')window.resetSensorCount()}
function deleteShortCycles(){
  const minMs=typeof window.getSensorMinMs==='function'?window.getSensorMinMs():0;
  if(!minMs||!state.events.length)return;
  let changed=false;
  for(let idx=state.events.length-1;idx>=0;idx--){
    const ev=state.events[idx];
    if(ev.type!=='cycle')continue;
    if((ev.productiveMs||ev.durationMs||0)<minMs){
      if(state.running)mergeDeleteCycle(idx);else state.events.splice(idx,1);
      changed=true;
    }
  }
  if(changed){render();persist()}
}
const selectedIds=new Set();
function toggleSelect(id){if(!id)return;if(selectedIds.has(id))selectedIds.delete(id);else selectedIds.add(id);renderHistory();renderControls()}
function clearSelection(){if(!selectedIds.size)return;selectedIds.clear();renderHistory();renderControls()}
function deleteSelected(){if(!selectedIds.size)return;const ids=new Set(selectedIds);state.events=state.events.filter(e=>!ids.has(e.id));selectedIds.clear();render();persist()}
function selectEventsByCause(cause){
  if(!cause)return;
  const norm=String(cause).trim().toLowerCase();
  const matched=state.events.filter(e=>String(e.cause||'Normal').trim().toLowerCase()===norm);
  if(!matched.length)return;
  selectedIds.clear();matched.forEach(e=>selectedIds.add(e.id));
  renderHistory();renderControls();
  const first=matched[0]&&els.historyListScreen?.querySelector('[data-event-id="'+CSS.escape(matched[0].id)+'"]');
  if(first&&typeof first.scrollIntoView==='function')first.scrollIntoView({block:'nearest',behavior:'smooth'});
}
window.selectEventsByCause=selectEventsByCause;
function render(){renderTimersOnly();renderMode();renderStats();renderHistory();renderCharts();renderEventTimeline();renderParadasCards();renderOeeSaved();renderPrint();renderControls()}
function fmtDur(ms){const s=Math.max(0,Math.floor((ms||0)/1000));if(s<60)return `${s}s`;const m=Math.floor(s/60),ss=s%60;if(m<60)return `${m}m ${String(ss).padStart(2,'0')}s`;const h=Math.floor(m/60),mm=m%60;return `${h}h ${String(mm).padStart(2,'0')}m`}
function renderParadasCards(){
  const cont=els.paradasCardsGrid;
  if(!cont)return;
  const dts=downtimesOf();
  if(!dts.length){cont.innerHTML='';return}
  const grouped={};
  for(const d of dts){const c=d.cause||'—';if(!grouped[c])grouped[c]={cause:c,totalMs:0,count:0};grouped[c].totalMs+=d.durationMs||0;grouped[c].count+=1}
  const total=Object.values(grouped).reduce((a,g)=>a+g.totalMs,0);
  const rows=Object.values(grouped).sort((a,b)=>b.totalMs-a.totalMs);
  cont.innerHTML=rows.map(r=>{const pct=total>0?(r.totalMs/total*100):0;return `<div class="parada-card"><div class="parada-card-cause">${escAttr(r.cause)}</div><div class="parada-card-time">${fmtDur(r.totalMs)}</div><div class="parada-card-pct">${pct.toFixed(1)}% · ${r.count}x</div></div>`}).join('');
}
// 'Falha' é o nome real do botão de parada (general-improvements.js → CAUSES).
// 'Falha de máquina' fica por compatibilidade com eventos de versões antigas.
const OEE_DEFAULT_CFG={failureCauses:['Falha','Falha de máquina'],plannedDowntimeCauses:['Setup']};
const OEE_LEGACY_FAILURE_DEFAULT=['Falha de máquina'];
function oeeConfigGet(){if(!state.oeeConfig)state.oeeConfig={failureCauses:[...OEE_DEFAULT_CFG.failureCauses],plannedDowntimeCauses:[...OEE_DEFAULT_CFG.plannedDowntimeCauses]};return state.oeeConfig}
function fmtMtMs(ms){if(!Number.isFinite(ms))return'--';const s=Math.max(0,Math.floor(ms/1000));const h=Math.floor(s/3600),m=Math.floor((s%3600)/60),ss=s%60;if(h>0)return `${h}h ${String(m).padStart(2,'0')}m`;if(m>0)return `${m}m ${String(ss).padStart(2,'0')}s`;return `${ss}s`}
function oeePct(v){return Number.isFinite(v)?`${(v*100).toFixed(1)}%`:'--'}
function oeeColorClass(v){if(!Number.isFinite(v))return'';if(v>=0.75)return'oee-good';if(v>=0.60)return'oee-warn';return'oee-bad'}
function oeeReadNum(idStr){const v=parseFloat(String($(idStr)?.value||'').replace(',','.'));return Number.isFinite(v)?v:NaN}
function oeePlannedMs(){const min=oeeReadNum('oeePlannedMin');return Number.isFinite(min)&&min>0?min*60*1000:totalMs()}
function oeeRate(){const override=oeeReadNum('oeeRateOverride');const base=n(els.timeUnit,3600);if(Number.isFinite(override)&&override>0)return{ratePerSec:override/base,configuredRate:override};const target=n(els.target,0),takt=n(els.takt,0),units=n(els.units,1)||1;let ratePerSec=target>0?target/base:0;if(!ratePerSec&&takt>0)ratePerSec=units/takt;return{ratePerSec,configuredRate:ratePerSec*base}}
function oeeBase(){
  const cfg=oeeConfigGet();
  const dts=downtimesOf();
  const paradasByCause={};
  for(const d of dts){const c=d.cause||'—';if(!paradasByCause[c])paradasByCause[c]={totalMs:0,count:0};paradasByCause[c].totalMs+=d.durationMs||0;paradasByCause[c].count+=1}
  if(state.activeDowntime){const c=state.activeDowntime.cause||'—';const ms=activeDowntimeDurationMs();if(!paradasByCause[c])paradasByCause[c]={totalMs:0,count:0};paradasByCause[c].totalMs+=ms}
  const plannedRawMs=oeePlannedMs();
  const allDowntimeMs=Object.values(paradasByCause).reduce((a,p)=>a+p.totalMs,0);
  const planned=cfg.plannedDowntimeCauses||[];
  const plannedDowntimeMs=planned.reduce((a,c)=>a+(paradasByCause[c]?.totalMs||0),0);
  const effectivePlannedMs=Math.max(0,plannedRawMs-plannedDowntimeMs);
  const availabilityDowntimeMs=Math.max(0,allDowntimeMs-plannedDowntimeMs);
  const runMs=Math.max(0,effectivePlannedMs-availabilityDowntimeMs);
  const failureCausesList=cfg.failureCauses||[];
  const failures=dts.filter(d=>failureCausesList.includes(d.cause));
  const failureCount=failures.length;
  const totalRepairMs=failures.reduce((a,f)=>a+(f.durationMs||0),0);
  const mtbfMs=failureCount>0?runMs/failureCount:NaN;
  const mttrMs=failureCount>0?totalRepairMs/failureCount:NaN;
  return{plannedRawMs,plannedDowntimeMs,effectivePlannedMs,allDowntimeMs,availabilityDowntimeMs,runMs,failureCount,totalRepairMs,mtbfMs,mttrMs,paradasByCause};
}
function renderOeeCauseCheckboxes(){
  const b=oeeBase();
  const cfg=oeeConfigGet();
  const causes=Object.keys(b.paradasByCause).filter(c=>c!=='Normal').sort();
  const renderList=(containerId,key,inverted)=>{
    const cont=$(containerId);
    if(!cont)return;
    if(causes.length===0){cont.innerHTML='<div class="oee-cause-empty">Nenhuma parada registrada ainda.</div>';return}
    const cfgList=cfg[key]||[];
    cont.innerHTML=causes.map(c=>{
      const inList=cfgList.includes(c);
      const checked=inverted?!inList:inList;
      const info=b.paradasByCause[c];
      return `<label class="oee-cause-item${checked?' on':''}"><input type="checkbox" data-oee-cause-key="${escAttr(key)}" data-oee-cause="${escAttr(c)}" ${checked?'checked':''}><span class="oee-cause-name">${escAttr(c)}</span><span class="oee-cause-info">${info.count}× · ${fmtMtMs(info.totalMs)}</span></label>`;
    }).join('');
  };
  renderList('oeeCausesAvailability','plannedDowntimeCauses',true);
  renderList('oeeCausesFailure','failureCauses',false);
}
function renderOeeCalc(){
  const b=oeeBase();
  const r=oeeRate();
  const expectedQty=r.ratePerSec*(b.runMs/1000);
  const actual=Math.max(0,oeeReadNum('oeeActualQty')||0);
  const scrap=Math.max(0,oeeReadNum('oeeScrapQty')||0);
  const rework=Math.max(0,oeeReadNum('oeeReworkQty')||0);
  const reworkAsLoss=$('oeeReworkAsLoss')?.checked!==false;
  const good=Math.max(0,actual-scrap-(reworkAsLoss?rework:0));
  const availability=b.effectivePlannedMs>0?Math.min(1,b.runMs/b.effectivePlannedMs):NaN;
  const performanceRaw=expectedQty>0?actual/expectedQty:NaN;
  const performance=Number.isFinite(performanceRaw)?Math.min(1,performanceRaw):NaN;
  const quality=actual>0?Math.min(1,good/actual):NaN;
  const oee=[availability,performance,quality].every(Number.isFinite)?availability*performance*quality:NaN;
  const set=(id,v)=>{const el=$(id);if(el)el.textContent=v};
  set('oeeTotalTime',fmtMtMs(b.plannedRawMs));
  set('oeeDowntimeTime',fmtMtMs(b.allDowntimeMs));
  set('oeeRunTime',fmtMtMs(b.runMs));
  const rateBase=els.timeUnit?.value==='60'?'min':'h';
  const unitLabel=`(un/${rateBase})`;
  set('oeeRateUnit',unitLabel);
  const rateInput=$('oeeRateOverride');
  const rateHelp=$('oeeRateHelp');
  if(rateInput){
    if(r.configuredRate>0){
      rateInput.placeholder=`Auto: ${r.configuredRate.toFixed(1).replace('.',',')} un/${rateBase}`;
      if(rateHelp)rateHelp.textContent=`Calculado automaticamente da Meta ou do Takt. Edite se quiser usar outra velocidade.`;
    }else{
      rateInput.placeholder='Informe a velocidade ideal';
      if(rateHelp)rateHelp.textContent='Defina Meta ou Takt no painel principal, ou digite a velocidade ideal aqui.';
    }
  }
  set('oeeValue',oeePct(oee));
  set('oeeAvailability',oeePct(availability));
  set('oeeQuality',oeePct(quality));
  const perfNote=$('oeePerfNote');
  if(Number.isFinite(performanceRaw)&&performanceRaw>1.001){
    set('oeePerformance',`${oeePct(1)} (real ${(performanceRaw*100).toFixed(1)}%)`);
    if(perfNote){perfNote.textContent='⚠ Acima do esperado — revisar takt/meta';perfNote.style.display=''}
  }else{
    set('oeePerformance',oeePct(performance));
    if(perfNote){perfNote.textContent='';perfNote.style.display='none'}
  }
  const main=$('oeeMainResult');
  if(main){main.classList.remove('oee-good','oee-warn','oee-bad');const cls=oeeColorClass(oee);if(cls)main.classList.add(cls)}
  set('oeeMtbf',fmtMtMs(b.mtbfMs));
  set('oeeMttr',fmtMtMs(b.mttrMs));
  set('oeeFailureCount',b.failureCount);
  set('oeeScrapPct',actual>0?`${((scrap/actual)*100).toFixed(1)}%`:'--');
  let diagnosis='';
  if(!b.plannedRawMs)diagnosis='Registre tempo de medição antes de calcular OEE.';
  else if(!r.configuredRate)diagnosis='Informe Meta ou Takt no painel principal (ou Velocidade nominal aqui) para calcular Performance.';
  else if(!actual)diagnosis='Informe a quantidade total produzida (saídas).';
  else{
    const causesArr=Object.entries(b.paradasByCause).filter(([c])=>c!=='Normal').sort((a,b)=>b[1].totalMs-a[1].totalMs);
    const top=causesArr[0];
    const losses=[
      {name:'Disponibilidade',loss:Number.isFinite(availability)?1-availability:-1},
      {name:'Performance',loss:Number.isFinite(performance)?1-performance:-1},
      {name:'Qualidade',loss:Number.isFinite(quality)?1-quality:-1}
    ].sort((a,b)=>b.loss-a.loss);
    const mainGap=losses[0]&&losses[0].loss>0.001?losses[0].name:'Sem gap dominante';
    diagnosis=top?`Maior parada por tempo: <b>${escAttr(top[0])}</b> (${fmtMtMs(top[1].totalMs)}). Maior gap no OEE: <b>${mainGap}</b>.`:`Sem paradas registradas. Maior gap no OEE: <b>${mainGap}</b>.`;
  }
  const diagEl=$('oeeDiagnosis');if(diagEl)diagEl.innerHTML=diagnosis;
  renderOeeEnergy({runMs:b.runMs,allDowntimeMs:b.allDowntimeMs,plannedDowntimeMs:b.plannedDowntimeMs,plannedMs:b.plannedRawMs,performance,quality,good,configuredRate:r.configuredRate,unitLabel:els.timeUnit?.value==='60'?'un/min':'un/h'});
  const cfg=oeeConfigGet();
  return{oee,availability,performance,performanceRaw,quality,actual,expected:expectedQty,scrap,rework,reworkAsLoss,good,plannedMs:b.plannedRawMs,plannedDowntimeMs:b.plannedDowntimeMs,effectivePlannedMs:b.effectivePlannedMs,runMs:b.runMs,allDowntimeMs:b.allDowntimeMs,mtbfMs:b.mtbfMs,mttrMs:b.mttrMs,failureCount:b.failureCount,configuredRate:r.configuredRate,unitLabel:els.timeUnit?.value==='60'?'un/min':'un/h',failureCauses:[...(cfg.failureCauses||[])],plannedDowntimeCauses:[...(cfg.plannedDowntimeCauses||[])],diagnosis};
}
/* Energia × OEE — cálculo em energy.js (OperixEnergy.oeeEnergy); aqui só a apresentação no modal */
function oeeEnergyOf(o){const E=window.OperixEnergy;if(!E||!o)return null;try{return E.oeeEnergy(o,E.getConfig(),n($('shiftHours'),8))}catch(e){console.error('[Energia×OEE]',e);return null}}
function fmtKwh(v){if(!Number.isFinite(v))return'--';return v<1?`${(v*1000).toFixed(1).replace('.',',')} Wh`:`${v.toFixed(v<10?3:1).replace('.',',')} kWh`}
function fmtWh(v){if(!Number.isFinite(v))return'--';return v>=1000?`${(v/1000).toFixed(3).replace('.',',')} kWh`:`${v.toFixed(2).replace('.',',')} Wh`}
function renderOeeEnergy(o){
  const box=$('oeeEnergyBox');if(!box)return;
  const e=oeeEnergyOf(o);
  if(!e){box.innerHTML='<div class="oee-energy-empty">Informe a potência da máquina no Setup (W ou kW) para ver a energia perdida em cada componente do OEE.</div>';return}
  const money=v=>e.tariff>0?` · R$ ${v.toFixed(2).replace('.',',')}`:'';
  const rows=e.losses.map(l=>`<div class="oee-energy-row${l.name===e.topLoss?' top':''}"><span>${l.name}</span><div class="oee-energy-track"><div style="width:${Math.max(1,Math.min(100,l.pct)).toFixed(1)}%"></div></div><b>${fmtKwh(l.kwh)}</b><small>${l.pct.toFixed(1).replace('.',',')}% · ${fmtKwh(l.kwhPerShift)}/turno${money(l.costPerShift)}</small></div>`).join('');
  const eff=Number.isFinite(e.energyEfficiency)?e.energyEfficiency:NaN;
  box.innerHTML=`<div class="oee-aux-grid"><div class="${oeeColorClass(eff)}"><span>Efic. energética</span><strong>${oeePct(eff)}</strong></div><div><span>Energia total</span><strong>${fmtKwh(e.totalKwh)}</strong></div><div><span>Wh/peça boa</span><strong>${fmtWh(e.whPerGood)}</strong></div><div><span>Wh/peça ideal</span><strong>${fmtWh(e.whIdealPerPiece)}</strong></div></div>${rows}<div class="oee-energy-foot">Perdas: <b>${fmtKwh(e.lossKwh)}</b> (${e.lossPct.toFixed(1).replace('.',',')}%) → <b>${fmtKwh(e.lossKwhPerShift)}/turno</b>${money(e.lossCostPerShift)}${e.plannedKwh>0?` · paradas planejadas ${fmtKwh(e.plannedKwh)} (fora do OEE)`:''}</div>`;
}
function openOee(){
  const modal=els.oeeModal;if(!modal)return;
  oeeConfigGet();
  const saved=state.oee;
  const sQty=stats().q;
  $('oeeActualQty').value=Number.isFinite(saved?.actualQty)?saved.actualQty:(sQty?Number(sQty).toFixed(2):'');
  $('oeeScrapQty').value=Number.isFinite(saved?.scrapQty)?saved.scrapQty:'0';
  $('oeeReworkQty').value=Number.isFinite(saved?.reworkQty)?saved.reworkQty:'0';
  $('oeeReworkAsLoss').checked=saved?.reworkAsLoss!==undefined?!!saved.reworkAsLoss:true;
  $('oeePlannedMin').value='';
  $('oeeRateOverride').value='';
  renderOeeCauseCheckboxes();
  renderOeeCalc();
  modal.style.display='flex';
  setTimeout(()=>$('oeeActualQty')?.focus(),50);
}
function closeOee(){if(els.oeeModal)els.oeeModal.style.display='none'}
function saveOee(){
  const r=renderOeeCalc();
  if(!Number.isFinite(r.oee)){vacAviso('Preencha os dados necessários para calcular o OEE antes de salvar.');return}
  state.oee=sanitizeOee({...r,savedAt:Date.now()});
  renderOeeSaved();persist();closeOee();
}
function clearOee(){state.oee=null;renderOeeSaved();persist()}
function sanitizeOee(o){
  if(!o||typeof o!=='object')return null;
  const num=k=>Number.isFinite(Number(o[k]))?Number(o[k]):NaN;
  const arr=k=>Array.isArray(o[k])?o[k].filter(c=>typeof c==='string').slice(0,20):[];
  const out={oee:num('oee'),availability:num('availability'),performance:num('performance'),performanceRaw:num('performanceRaw'),quality:num('quality'),actualQty:num('actual'),expectedQty:num('expected'),scrapQty:num('scrap'),reworkQty:num('rework'),reworkAsLoss:!!o.reworkAsLoss,goodQty:num('good'),plannedMs:num('plannedMs'),plannedDowntimeMs:num('plannedDowntimeMs'),effectivePlannedMs:num('effectivePlannedMs'),runMs:num('runMs'),allDowntimeMs:num('allDowntimeMs'),mtbfMs:num('mtbfMs'),mttrMs:num('mttrMs'),failureCount:num('failureCount'),configuredRate:num('configuredRate'),unitLabel:typeof o.unitLabel==='string'?o.unitLabel.slice(0,20):'un/h',failureCauses:arr('failureCauses'),plannedDowntimeCauses:arr('plannedDowntimeCauses'),diagnosis:typeof o.diagnosis==='string'?o.diagnosis.slice(0,400):'',savedAt:Number(o.savedAt)||Date.now()};
  return Number.isFinite(out.oee)?out:null;
}
function renderOeeSaved(){
  const box=$('oeeSavedSummary');if(!box)return;
  const o=state.oee;
  if(!o){box.innerHTML=`<button class="btn-open-oee" type="button" data-action="openOee">📊 Calcular OEE</button>`;return}
  const cls=oeeColorClass(o.oee);
  const mtbf=Number.isFinite(o.mtbfMs)?`MTBF ${fmtMtMs(o.mtbfMs)}`:'';
  const mttr=Number.isFinite(o.mttrMs)?`MTTR ${fmtMtMs(o.mttrMs)}`:'';
  const eo=oeeEnergyOf(o);
  const enTxt=eo?`⚡ ${fmtWh(eo.whPerGood)}/peça boa · perda ${fmtKwh(eo.lossKwhPerShift)}/turno${eo.tariff>0?` (R$ ${eo.lossCostPerShift.toFixed(2).replace('.',',')})`:''}`:'';
  const aux=[mtbf,mttr].filter(Boolean).join(' · ');
  const mbar=(lbl,val)=>{const p=Number.isFinite(Number(val))?Math.max(0,Math.min(100,Number(val)*100)):0;const clr=p>=75?'var(--green)':p>=60?'var(--yellow)':'var(--red)';return `<div class="oee-mini-bar"><span>${lbl}</span><div class="oee-mini-track"><div style="width:${p.toFixed(1)}%;background:${clr}"></div></div><b>${p.toFixed(1)}%</b></div>`;};
  box.innerHTML=`<div class="oee-saved-card ${cls}"><div class="oee-saved-main"><span>OEE</span><strong>${oeePct(o.oee)}</strong></div><div class="oee-saved-gauges">${mbar('D',o.availability)}${mbar('P',o.performance)}${mbar('Q',o.quality)}${aux?`<div class="oee-saved-mtbf">${escAttr(aux)}</div>`:''}${enTxt?`<div class="oee-saved-mtbf oee-saved-energy">${escAttr(enTxt)}</div>`:''}</div><div class="oee-saved-actions"><button type="button" data-action="openOee">Ver / editar</button><button type="button" class="oee-saved-clear" data-action="clearOee" aria-label="Limpar OEE salvo">×</button></div></div>`;
}
function openGuide(){if(els.guideModal)els.guideModal.style.display='flex'}
function closeGuide(){if(els.guideModal)els.guideModal.style.display='none'}
function renderEventTimeline(){
  const cont=els.eventTimeline;
  if(!cont)return;
  const timeline=buildTimeline();
  if(!timeline.length){cont.innerHTML='';return}
  const max=Math.max(...timeline.map(t=>(t.durationMs||0)/1000),1);
  const prevW=cont.scrollWidth,prevL=cont.scrollLeft;
  const wasAtEnd=prevW<=cont.clientWidth+1||(prevW-prevL-cont.clientWidth)<30;
  cont.innerHTML=timeline.map((seg,i)=>{
    const sec=(seg.durationMs||0)/1000;
    const isProd=seg.type==='productive';
    const isFirstOfCycle=i>0&&timeline[i-1].cycleId!==seg.cycleId;
    const tip=`${isProd?'Normal':seg.cause}: ${fmtS(sec)}`;
    const pct=Math.max(4,sec/max*100);
    const showLbl=pct>22;
    const lbl=showLbl?`<span class="evt-dur-label">${fmtS1(sec)}</span>`:'';
    const icon=!isProd?'<span class="evt-bar-icon" aria-label="Parada">⚠</span>':'';
    return `<div class="evt-bar ${isProd?'evt-bar-prod':'evt-bar-dt'}${isFirstOfCycle?' evt-cycle-sep':''}" style="height:${pct}%" title="${escAttr(tip)}">${icon}${lbl}</div>`;
  }).join('');
  requestAnimationFrame(()=>{if(wasAtEnd)cont.scrollLeft=cont.scrollWidth;else cont.scrollLeft=prevL});
}
function renderMode(){const interval=els.analysisMode.value==='interval';els.defaultLapQtyGroup.style.display=interval?'':'none';els.lapQtyModeGroup.style.display=interval?'':'none';els.lapObs.style.display=state.running?'block':'none';const causeSectionWrap=document.getElementById('causeSectionWrap');if(causeSectionWrap)causeSectionWrap.style.display=state.running?'':'none';if(els.lapCauseGrid)els.lapCauseGrid.style.display=state.running?'':'none';if(els.downtimeIndicator)els.downtimeIndicator.style.display=state.mode==='downtime_active'?'flex':'none';els.lblLastCycleTitle.textContent=interval?'ÚLTIMO INTERVALO':'ÚLTIMO CICLO';els.lblAvgCycleTitle.textContent=interval?'MÉDIA INTERVALO':'CICLO MÉDIO';const ph=els.timeUnit.value==='3600';els.lblTargetText.textContent=ph?'Meta (un/h)':'Meta (un/min)';els.lblCapTitle.textContent=ph?'CAPACIDADE (un/h)':'CAPACIDADE (un/min)'}
function renderStats(){
  const s=stats(),cyc=cycles(),last=cyc.at(-1),N=cyc.length,D='—';
  els.valSamples.textContent=N;
  els.valHourlyCap.textContent=(N&&s.sec.some(v=>v>0))?s.cap.toFixed(1):D; // zero medido (intervalo sem peças) é resultado; só falta de observação vira —
  els.valLastCycle.textContent=last?fmtS((last.productiveMs||last.durationMs||0)/1000):D;
  els.valAvgCycle.textContent=N?fmtS(s.av):D;
  if(els.valMedian)els.valMedian.textContent=N?fmtS(s.med):D;
  els.valMinCycle.textContent=N?fmtS(s.min):D;
  els.valMaxCycle.textContent=N?fmtS(s.max):D;
  // Desvio e estabilidade precisam de pelo menos 2 ciclos: com 0 ou 1 não há dispersão para medir.
  els.valStdDev.textContent=N>1?fmtS(s.dev):D;
  els.valEstabilidade.textContent=N>1?`${s.stab.toFixed(1)}%`:D;
  els.valEfficiency.textContent=s.eff===null?'--':`${s.eff.toFixed(1)}%`;
  // Sem dado não há "melhor" nem "pior": tira a cor verde/vermelha do mínimo e do máximo.
  els.valMinCycle.classList.toggle('text-green',N>0);
  els.valMaxCycle.classList.toggle('text-red',N>0);
}
function renderControls(){
  const has=state.events.length>0;
  const sensorOn=!!document.getElementById('btnSensor')?.classList.contains('sensor-active');
  els.btnStart.disabled=state.running;
  els.btnStop.disabled=!state.running;
  if(sensorOn&&!state.running){
    els.btnLap.disabled=false;
    els.btnLap.textContent='▶ INICIAR';
    els.btnLap.dataset.action='start';
  }else if(sensorOn&&state.running){
    els.btnLap.disabled=true;
    els.btnLap.textContent='⏱ AUTO';
    els.btnLap.dataset.action='normal';
  }else{
    els.btnLap.disabled=!state.running;
    if(els.btnLap)els.btnLap.textContent=state.mode==='downtime_active'?'↩ RETOMAR':'⏱ NORMAL';
    els.btnLap.dataset.action='normal';
  }
  document.querySelectorAll('.btn-cause').forEach(b=>{
    b.disabled=!state.running;
    const isActive=state.mode==='downtime_active'&&state.activeDowntime&&b.dataset.cause===state.activeDowntime.cause;
    b.classList.toggle('active',!!isActive);
  });
  [els.btnExport,els.btnPNG,els.btnPDF,els.btnWhatsApp].forEach(b=>{if(b)b.disabled=!has});if(els.btnExtract)els.btnExtract.disabled=!has;
  if(els.btnClearLaps)els.btnClearLaps.disabled=!has;
  if(els.btnDeleteShort){const minMs=typeof window.getSensorMinMs==='function'?window.getSensorMinMs():0;els.btnDeleteShort.disabled=!has||!minMs;}
  const bdSel=document.getElementById('btnDeleteSelected'),selCount=document.getElementById('selectedCount');
  if(bdSel)bdSel.style.display=selectedIds.size?'':'none';
  if(selCount)selCount.textContent=selectedIds.size;
}
let _cumCache=null; // Map id→leitura contínua, recalculado a cada renderHistory
function cumCell(e){const c=_cumCache?_cumCache.get(e.id):NaN;return Number.isFinite(c)?`<span class="history-cum" title="Leitura contínua (acumulado do cronômetro)">${fmtS(c/1000)}</span>`:''}
function row(e,i,print=false){
  const lid=escAttr(e.id);
  const sel=!print&&selectedIds.has(e.id)?' is-selected':'';
  if(e.type==='downtime'){
    return `<div class="history-row history-downtime${sel}"${!print?` data-action="toggleSelect" data-event-id="${lid}"`:''}><span class="history-id"></span>${e.endedAt?`<span class="history-clock">${fmtHHMMSS(e.endedAt)}</span>`:''}<span class="history-time">${fmtS((e.durationMs||0)/1000)}${cumCell(e)}</span>${!print?`<button class="btn-delete" aria-label="Remover parada" data-action="deleteEvent" data-event-id="${lid}">×</button>`:''}</div>`;
  }
  const qv=escAttr(e.qty??'');
  const idx=cycles().findIndex(c=>c.id===e.id)+1;
  const sec=(e.productiveMs||e.durationMs||0)/1000;
  return `<div class="history-row history-cycle${sel}"${!print?` data-action="toggleSelect" data-event-id="${lid}"`:''}><span class="history-id">#${idx}</span>${e.endedAt?`<span class="history-clock">${fmtHHMMSS(e.endedAt)}</span>`:''}<span class="history-time">${fmtS(sec)}${cumCell(e)}</span>${els.analysisMode.value==='interval'?`<input class="history-qty-input" value="${qv}" placeholder="Qtd" inputmode="decimal" data-event-id="${lid}">`:''}${!print?`<button class="btn-delete" aria-label="Remover ciclo ${idx}" data-action="deleteEvent" data-event-id="${lid}">×</button>`:''}</div>`;
}
function renderHistory(){
  _cumCache=cumMap();
  const scr=els.historyListScreen;
  const sc=scr?scr.scrollTop:0;
  if(scr)scr.innerHTML=state.events.length?state.events.map((e,i)=>row(e,i,false)).join(''):'<div class="history-row"><span class="history-time">Nenhuma amostra registrada</span></div>';
  if(scr)scr.scrollTop=sc;
  els.historyListPrint.innerHTML=state.events.map((e,i)=>row(e,i,true)).join('');
}
function renderCharts(){
  const s=stats(),sec=s.sec,takt=n(els.takt,0),cyc=cycles();
  const cont=els.chartContainer;
  if(!sec.length){const vazio='<div class="chart-empty" role="status">Sem ciclos ainda. Registre o primeiro para ver o gráfico.</div>';if(cont)cont.innerHTML=vazio;els.histogramContainer.innerHTML=vazio;return}
  const arrMaxVal=arrMax(sec);
  const taktCapped=takt>0?Math.min(takt,arrMaxVal*1.5):0;
  const max=Math.max(arrMaxVal,taktCapped)*1.15||1;
  const chartType=state.chartType==='line'?'line':'bars';
  const dt=sec.map((v,i)=>{const c=cyc[i];return c&&Number.isFinite(c.productiveMs)&&c.durationMs>c.productiveMs+500?c.durationMs-c.productiveMs:0});
  const prevW=cont.scrollWidth,prevL=cont.scrollLeft;
  const wasAtEnd=prevW<=cont.clientWidth+1||(prevW-prevL-cont.clientWidth)<30;
  cont.classList.toggle('chart-line',chartType==='line');
  cont.classList.toggle('chart-bars',chartType==='bars');
  if(chartType==='line'){
    const W=22,H=110,pad=6;
    const totalW=Math.max(W*sec.length,cont.clientWidth||100);
    const yOf=v=>H-pad-(v/max)*(H-pad*2);
    const points=sec.map((v,i)=>({x:i*W+W/2,y:yOf(v),v,over:!!(takt&&v>takt),hasDt:dt[i]>0,dt:dt[i]}));
    const pathD=points.map((p,i)=>`${i===0?'M':'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    const taktY=takt?yOf(takt):null;
    const avgY=yOf(s.av);
    cont.innerHTML=`<svg class="chart-svg" viewBox="0 0 ${totalW} ${H}" preserveAspectRatio="none" style="width:${totalW}px;height:100%;display:block">${taktY!==null?`<line x1="0" y1="${taktY.toFixed(1)}" x2="${totalW}" y2="${taktY.toFixed(1)}" class="svg-takt-line"/>`:''}<line x1="0" y1="${avgY.toFixed(1)}" x2="${totalW}" y2="${avgY.toFixed(1)}" class="svg-avg-line" stroke-dasharray="4 3"/><path d="${pathD}" class="svg-line-curve"/>${points.map(p=>`<circle cx="${p.x}" cy="${p.y.toFixed(1)}" r="3.5" class="svg-point ${p.over?'over-takt':'under-takt'}"></circle>`).join('')}${points.map(p=>p.hasDt?`<text x="${p.x}" y="${Math.max(11,p.y-8).toFixed(1)}" text-anchor="middle" class="svg-warn"><title>Ciclo com ${fmtS1(p.dt/1000)} de parada interna</title>⚠</text>`:'').join('')}</svg>${takt?`<span class="chart-axis-label takt-axis-label" style="bottom:${Math.min(98,(takt/max)*100)}%">TAKT ${fmtS1(takt)}</span>`:''}<span class="chart-axis-label avg-axis-label" style="bottom:${Math.min(98,(s.av/max)*100)}%">MÉDIA ${fmtS1(s.av)}</span>`;
  }else{
    cont.innerHTML=sec.map((v,i)=>{const hasDt=dt[i]>0;const tip=hasDt?`Ciclo com ${fmtS1(dt[i]/1000)} de parada interna`:'';return `<div class="chart-bar ${takt&&v>takt?'over-takt':'under-takt'}${hasDt?' has-downtime':''}" style="height:${Math.max(4,v/max*100)}%"${tip?` title="${escAttr(tip)}"`:''}>${hasDt?'<span class="bar-warning" aria-label="Ciclo com parada interna">⚠</span>':''}<span class="sample-label">${i+1}</span></div>`}).join('')+(takt?`<div class="takt-line" style="bottom:${Math.min(100,takt/max*100)}%"><span class="takt-label">TAKT ${fmtS1(takt)}</span></div>`:'')+`<div class="avg-line" style="bottom:${Math.min(100,s.av/max*100)}%"><span class="avg-label">MÉDIA ${fmtS1(s.av)}</span></div>`;
  }
  requestAnimationFrame(()=>{if(wasAtEnd)cont.scrollLeft=cont.scrollWidth;else cont.scrollLeft=prevL});
  document.querySelectorAll('.chart-toggle-btn').forEach(b=>b.classList.toggle('active',b.dataset.chartType===chartType));
  const bins=5,min=s.min,range=Math.max(0.01,s.max-min),counts=Array(bins).fill(0);
  sec.forEach(v=>{let ix=Math.floor((v-min)/range*bins);if(ix>=bins)ix=bins-1;counts[ix]++});
  const mc=Math.max(...counts,1);
  els.histogramContainer.innerHTML=counts.map((c,i)=>`<div class="hist-col"><span class="hist-label">${c}</span><div class="hist-bar" style="height:${Math.max(2,c/mc*100)}%"></div><span class="hist-x-label">${OT?OT.fmt(min+range/bins*i,{delta:-1,bare:true}):(min+range/bins*i).toFixed(1)}</span></div>`).join('');
}
function setChartType(t){const ct=t?.dataset?.chartType;if(ct!=='bars'&&ct!=='line')return;state.chartType=ct;render();persist()}
function renderPrint(){const s=stats(),mode=els.analysisMode.value==='interval'?'Produção por intervalo':'Tempo por ciclo';els.printDate.textContent=new Date().toLocaleDateString('pt-BR');els.printAnalyst.textContent=els.analystName.value||'—';els.printEquipName.textContent=els.equipName.value||'—';els.printAnalysisMode.textContent=mode;els.printUnits.textContent=els.units.value||'—';els.printTimeUnit.textContent=els.timeUnit.value==='3600'?'un/h':'un/min';els.printTakt.textContent=n(els.takt,0)>0?fmtS(n(els.takt,0)):'—';els.printTarget.textContent=els.target.value||'—';const cycCount=cycles().length;els.printExecutiveSummary.textContent=cycCount?`Foram coletados ${cycCount} ciclos, com tempo médio de ${fmtS(s.av)} e capacidade estimada de ${s.cap.toFixed(1)} ${els.timeUnit.value==='3600'?'un/h':'un/min'}. Índice de estabilidade: ${s.stab.toFixed(1)}%.`:'Sem amostras registradas.'}
function syncTargets(source){
  const u=n(els.units,1)||1, base=n(els.timeUnit,3600);
  if(source==='takt'){
    const t=n(els.takt,0);
    if(t>0) els.target.value=(u/t*base).toFixed(1);
  } else if(source==='target'){
    const tar=n(els.target,0);
    if(tar>0) els.takt.value=(u/tar*base).toFixed(2);
  } else if(source==='units'){
    const t=n(els.takt,0),tar=n(els.target,0);
    if(t>0) els.target.value=(u/t*base).toFixed(1);
    else if(tar>0) els.takt.value=(u/tar*base).toFixed(2);
  }
  render();persist();
}
let prevTimeUnit='3600';
function changeTimeUnit(){
  const tar=n(els.target,0), takt=n(els.takt,0), cur=els.timeUnit.value;
  if(prevTimeUnit!==cur && tar>0)
    els.target.value=(prevTimeUnit==='3600'?tar/60:tar*60).toFixed(2);
  prevTimeUnit=cur;
  if(n(els.target,0)===0 && takt>0) syncTargets('takt');
  else syncTargets('target');
}
function changeAnalysisMode(){render();persist()}
function closeQtyModal(ok){if(state.pendingCycle&&ok){const q=n(els.qtyModalInput,0);const pc=state.pendingCycle;state.pendingCycle=null;els.qtyModal.style.display='none';finalizeCycle({...pc,q});return}state.pendingCycle=null;els.qtyModal.style.display='none'}
function openConfirm(title,text,cb){confirmCb=cb;els.confirmModalTitle.textContent=title;els.confirmModalText.textContent=text;els.confirmModal.style.display='flex'}function closeConfirmModal(ok){els.confirmModal.style.display='none';if(ok&&confirmCb)confirmCb();confirmCb=null}
const infoTexts={modo_analise:['Tipo de análise','Tempo por ciclo mede cada ciclo. Produção por intervalo mede uma janela de tempo e permite informar quantidade produzida.'],pecas_ciclo:['Peças por ciclo','Quantidade produzida a cada ciclo registrado.'],qtd_lap:['Qtd. padrão por lap','Quantidade usada automaticamente em cada intervalo quando não houver edição manual.'],takt:['Takt Time','Tempo disponível por unidade para atender a demanda.'],meta:['Meta','Capacidade esperada para comparação com a capacidade medida.'],amostras:['Amostras','Número de ciclos ou intervalos registrados.'],capacidade:['Capacidade','Produção estimada com base nas amostras coletadas.'],ultimo:['Último ciclo','Duração da última amostra registrada.'],medio:['Ciclo médio','Média das amostras registradas.'],mediana:['Mediana','Valor central das amostras quando ordenadas. Menos sensível a outliers que a média — bom para identificar o ciclo típico.'],minimo:['Mínimo','Menor tempo registrado.'],maximo:['Máximo','Maior tempo registrado.'],desvio:['Desvio padrão','Variação entre os tempos coletados.'],estabilidade:['Índice de estabilidade','Quanto menor a variação, maior a estabilidade.'],eficiencia:['Eficiência','Capacidade medida comparada com a meta informada.'],curva_controle:['Curva de controle','Mostra a sequência dos ciclos e a comparação com média e takt.'],histograma:['Histograma','Mostra a distribuição dos tempos coletados.'],etapas:['Etapas dos ciclos','Sequência de cada etapa: barra verde para tempo produtivo (Normal) e barra vermelha para parada (Microparada, Setup, etc.). Permite ver dentro de um ciclo onde o tempo foi gasto.'],paradas_causa:['Paradas por causa','Tempo total e participação percentual de cada tipo de parada. Ordenado da maior para a menor.'],oee_help:['Como preencher o cálculo de OEE','• Tempo planejado: tempo do estudo descontando paradas que não fazem parte da operação (refeição, reunião). Em branco usa o tempo total medido.\n• Causas de indisponibilidade: marque quais tipos de parada reduzem a Disponibilidade. Por padrão Setup fica desmarcado (parada planejada).\n• Causas de falha: marque quais paradas contam para MTBF e MTTR. Por padrão só "Falha de máquina".\n• Total produzido: todas as saídas, inclusive refugo e retrabalho.\n• Refugo: peças não recuperáveis.\n• Retrabalho: peças que precisaram ser refeitas. Use o checkbox para decidir se contam como perda de qualidade.\n• Velocidade nominal: ritmo ideal de produção. Auto = Meta ou Takt do painel principal.\n• Cores: ≥75% verde · 60-75% amarelo · <60% vermelho. Faixas de referência (ajuste conforme sua operação).'],oee_calc:['Cálculo de OEE','Este botão reserva o espaço do próximo passo: calcular Disponibilidade, Performance e Qualidade usando tempo total, paradas, velocidade configurada e quantidade real produzida.']};
function showInfo(key){const item=infoTexts[key]||['Informação','Sem descrição cadastrada.'];els.modalTitle.textContent=item[0];els.modalText.textContent=item[1];els.infoModal.style.display='flex'}function closeInfo(){els.infoModal.style.display='none'}
function exportToExcel(){
  const d=typeof window.getCronoMachineData==='function'?window.getCronoMachineData():null;
  const s=stats();
  const impact=d?.impact||{};
  const form=d?.form||{};
  const ex=d?.extras||{};
  const oee=d?.oee||state.oee||null;
  const isGain=impact.target&&(impact.gap||0)>=0;
  const unitLabel=form.timeUnitLabel||(els.timeUnit.value==='3600'?'un/h':'un/min');
  const f=(v,dig=2)=>Number.isFinite(Number(v))?Number(v).toFixed(dig).replace('.',','):'';
  const fmtPct=v=>Number.isFinite(Number(v))?(Number(v)*100).toFixed(1).replace('.',',')+'%':'';
  const tsFull=ms=>ms?new Date(ms).toLocaleString('pt-BR'):'';
  const clk=ms=>ms?new Date(ms).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit',second:'2-digit'}):'';
  // tempo na unidade de exibição (s/cmin/min); colunas em segundos são mantidas p/ rastreabilidade
  const dec=!!(OT&&OT.isDecimal()),tu=OT?OT.suffix():'s';
  const fT=v=>OT?OT.fmt(v,{comma:true}):f(v,2)+'s';
  const fTn=v=>OT?OT.fmt(v,{comma:true,bare:true}):f(v,2);
  const en=d?.energy||null;
  const rows=[];
  rows.push(['CRONOANÁLISE MÁQUINA — RELATÓRIO COMPLETO']);
  rows.push([]);
  rows.push(['Campo','Valor']);
  rows.push(['Equipamento',form.equipName||els.equipName.value||'—']);
  rows.push(['Analista',form.analystName||els.analystName.value||'—']);
  rows.push(['Linha',ex.lineName||'—']);
  rows.push(['Turno',ex.shiftName||'—']);
  rows.push(['Produto',ex.productName||'—']);
  rows.push(['Data',new Date().toLocaleDateString('pt-BR')]);
  rows.push(['Versão',window.APP_VERSION||'']);
  rows.push(['Início da sessão',clk(state.sessionStartTs)]);
  rows.push(['Fim da sessão',state.running?'em andamento':clk(state.sessionEndTs)]);
  rows.push(['Tempo total medido',fmtClock(totalMs(),false)]);
  rows.push([]);
  rows.push(['EVENTOS REGISTRADOS']);
  const cmCsv=cumMap();
  rows.push(['#','ID','Tipo','Causa','Horário','Início','Fim','Duração total (s)','Tempo produtivo (s)','Leitura contínua (s)',...(dec?[`Duração total (${tu})`,`Tempo produtivo (${tu})`,`Leitura contínua (${tu})`]:[]),'Quantidade','Observação']);
  state.events.forEach((e,i)=>{
    rows.push([
      i+1,
      e.id||'',
      e.type==='cycle'?'Ciclo':'Parada',
      e.cause||'',
      clk(e.endedAt),
      tsFull(e.startedAt),
      tsFull(e.endedAt),
      f((e.durationMs||0)/1000,2),
      e.type==='cycle'&&Number.isFinite(e.productiveMs)?f(e.productiveMs/1000,2):'',
      Number.isFinite(cmCsv.get(e.id))?f(cmCsv.get(e.id)/1000,2):'',
      ...(dec?[fTn((e.durationMs||0)/1000),e.type==='cycle'&&Number.isFinite(e.productiveMs)?fTn(e.productiveMs/1000):'',Number.isFinite(cmCsv.get(e.id))?fTn(cmCsv.get(e.id)/1000):'']:[]),
      e.type==='cycle'?qty(e):'',
      (e.obs||'').replace(/[\r\n]+/g,' ')
    ]);
  });
  rows.push([]);
  rows.push(['CONFIGURAÇÃO']);
  rows.push(['Tipo de análise',form.analysisModeLabel||'—']);
  rows.push(['Peças/ciclo',form.units||'—']);
  rows.push(['Unidade de capacidade',unitLabel]);
  rows.push(['Takt Time',(form.takt||0)>0?fT(form.takt):'—']);
  rows.push(['Unidade de tempo',OT?OT.UNITS[OT.getUnit()].label:'Segundos (s)']);
  rows.push(['Meta',(form.target||0)>0?f(form.target,1)+' '+unitLabel:'—']);
  rows.push([]);
  rows.push(['INDICADORES (badges do app)']);
  rows.push(['Indicador','Valor']);
  rows.push(['N ciclos',cycles().length]);
  rows.push(['Ciclo médio',fT(s.av)]);
  rows.push(['Mediana',fT(s.med)]);
  rows.push(['Mínimo',fT(s.min)]);
  rows.push(['Máximo',fT(s.max)]);
  rows.push(['Desvio padrão',fT(s.dev)]);
  rows.push(['Capacidade',f(s.cap,1)+' '+unitLabel]);
  rows.push(['Eficiência',s.eff===null?'—':f(s.eff,1)+'%']);
  rows.push(['Estabilidade',f(s.stab,1)+'%']);
  if(impact.target){
    rows.push([]);
    rows.push(['IMPACTO (Gap '+(isGain?'positivo · Ganho':'negativo · Perda')+')']);
    rows.push(['Indicador','Valor']);
    rows.push(['Meta',f(impact.target,1)+' '+(impact.unitLabel||unitLabel)]);
    rows.push(['Real',f(impact.cap||impact.actual,1)+' '+(impact.unitLabel||unitLabel)]);
    rows.push(['Gap',f(impact.gap,1)+' ('+f(impact.gapPct,1)+'%)']);
    if(isGain){
      rows.push(['Ganho/h',f(impact.gainPerHour||0,0)+' un/h']);
      rows.push(['Ganho/turno',f(impact.gainPerShift||0,0)+' un']);
    }else{
      rows.push(['Perda/h',f(impact.lossPerHour||0,0)+' un/h']);
      rows.push(['Perda/turno',f(impact.lossPerShift||0,0)+' un']);
    }
  }
  if(oee&&Number.isFinite(Number(oee.oee))){
    rows.push([]);
    rows.push(['OEE']);
    rows.push(['Indicador','Valor']);
    rows.push(['OEE',fmtPct(oee.oee)]);
    rows.push(['Disponibilidade',fmtPct(oee.availability)]);
    rows.push(['Performance',fmtPct(oee.performance)]);
    rows.push(['Qualidade',fmtPct(oee.quality)]);
    rows.push(['MTBF',fmtMtMs(oee.mtbfMs)]);
    rows.push(['MTTR',fmtMtMs(oee.mttrMs)]);
    rows.push(['Falhas',oee.failureCount||0]);
    rows.push(['Qtd. real',Number.isFinite(oee.actualQty)?oee.actualQty:'']);
    rows.push(['Refugo',Number.isFinite(oee.scrapQty)?oee.scrapQty:'']);
    rows.push(['Retrabalho',Number.isFinite(oee.reworkQty)?oee.reworkQty:'']);
    const eo=en?.oee;
    if(eo){
      rows.push([]);
      rows.push(['ENERGIA × OEE']);
      rows.push(['Componente','Energia (kWh)','% da energia','kWh/turno',...(eo.tariff>0?['R$/turno']:[])]);
      eo.losses.forEach(l=>rows.push(['Perda '+l.name,f(l.kwh,4),f(l.pct,1)+'%',f(l.kwhPerShift,2),...(eo.tariff>0?[f(l.costPerShift,2)]:[])]));
      rows.push(['Energia útil',f(eo.usefulKwh,4),f(eo.totalKwh>0?eo.usefulKwh/eo.totalKwh*100:0,1)+'%','',...(eo.tariff>0?['']:[])]);
      if(eo.plannedKwh>0)rows.push(['Paradas planejadas (fora do OEE)',f(eo.plannedKwh,4),'','',...(eo.tariff>0?['']:[])]);
      rows.push(['Eficiência energética',fmtPct(eo.energyEfficiency)]);
      rows.push(['Wh/peça boa',Number.isFinite(eo.whPerGood)?f(eo.whPerGood,2):'—']);
      rows.push(['Wh/peça ideal',Number.isFinite(eo.whIdealPerPiece)?f(eo.whIdealPerPiece,2):'—']);
      rows.push(['Perda total/turno (kWh)',f(eo.lossKwhPerShift,2)]);
      if(eo.tariff>0)rows.push(['Custo da perda/turno (R$)',f(eo.lossCostPerShift,2)]);
    }
  }
  if(en&&en.configured){
    rows.push([]);
    rows.push(['ENERGIA']);
    rows.push(['Indicador','Valor']);
    rows.push(['Potência operando',f(en.powerRunKw*1000,0)+' W ('+f(en.powerRunKw,3)+' kW)']);
    rows.push(['Potência em parada',f(en.powerIdleKw*1000,0)+' W ('+f(en.powerIdleKw,3)+' kW)']);
    rows.push(['Energia medida (kWh)',f(en.totalKwh,4)]);
    rows.push(['Energia em paradas (kWh)',f(en.idleKwh,4)+' ('+f(en.idlePct,1)+'%)']);
    rows.push(['Energia por ciclo médio (Wh)',f(en.whPerCycle,2)]);
    rows.push(['Energia por peça (Wh/peça)',Number.isFinite(en.whPerPiece)?f(en.whPerPiece,2):'—']);
    rows.push(['Projeção por turno (kWh)',f(en.kwhPerShift,2)]);
    if(en.tariff>0){
      rows.push(['Tarifa (R$/kWh)',f(en.tariff,4)]);
      rows.push(['Custo por peça (R$)',Number.isFinite(en.costPerPiece)?f(en.costPerPiece,4):'—']);
      rows.push(['Custo por turno (R$)',f(en.costPerShift,2)]);
      rows.push(['Custo de energia em paradas/turno (R$)',f(en.idleCostPerShift,2)]);
    }
  }
  const cv=d?.conveyor||null;
  if(cv&&cv.points.length){
    rows.push([]);
    rows.push(['VELOCIDADE DE ESTEIRA (calibração)']);
    rows.push(['#','Ajuste ('+cv.unit+')','Tempo (s)','Distância (m)','Velocidade (m/min)']);
    cv.points.forEach((p,i)=>rows.push([i+1,f(p.setpoint,2),f(p.sec,3),f(p.dist,3),f(p.speed,3)]));
    const rg=cv.regression;
    if(rg){
      rows.push(['Curva','v = '+f(rg.a,5)+' × ajuste '+(rg.b>=0?'+ ':'− ')+f(Math.abs(rg.b),4)+' (m/min)']);
      rows.push(['R²',f(rg.r2,4)]);
      rows.push(['Faixa calibrada',f(rg.xmin,1)+' a '+f(rg.xmax,1)+' '+cv.unit]);
    }
    if(Number.isFinite(cv.setpoint))rows.push(['Velocidade no ajuste atual ('+f(cv.setpoint,1)+' '+cv.unit+')',Number.isFinite(cv.currentSpeed)?f(cv.currentSpeed,3)+' m/min':'—']);
    if(Number.isFinite(cv.taktSpeed)){rows.push(['Velocidade exigida pelo takt',f(cv.taktSpeed,3)+' m/min']);rows.push(['Ajuste necessário p/ o takt',Number.isFinite(cv.taktSetpoint)?f(cv.taktSetpoint,1)+' '+cv.unit:'—']);}
  }
  const pareto=d?.pareto||[];
  if(pareto.length){
    rows.push([]);
    rows.push(['PARETO DE PERDAS']);
    rows.push(['Causa','Eventos','Perda (s)',...(dec?[`Perda (${tu})`]:[]),'% do total','% acumulado']);
    pareto.forEach(r=>{
      rows.push([r.cause,r.count,f(r.lossSec,1),...(dec?[fTn(r.lossSec)]:[]),f(r.percent,1)+'%',f(r.cumulativePct,1)+'%']);
    });
  }
  const csv='﻿'+rows.map(r=>r.map(v=>`"${String(v??'').replaceAll('"','""')}"`).join(';')).join('\r\n');
  downloadBlob(csv,'crono-maquina.csv','text/csv;charset=utf-8');
}
function downloadBlob(content,name,type){const blob=new Blob([content],{type});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();document.body.removeChild(a);setTimeout(()=>URL.revokeObjectURL(url),100)}
function showLibError(){vacAviso('Biblioteca de exportação não carregada. Verifique sua conexão com a internet e recarregue a página.')}
async function shareWhatsApp(){if(typeof window.html2canvas!=='function'){showLibError();return}const restoreBtn=(()=>{const b=els.btnWhatsApp;if(!b)return()=>{};const t=b.textContent;b.disabled=true;b.textContent='⏳ Gerando...';return()=>{b.textContent=t;b.disabled=!(state.events.length>0)}})();const s=stats();const cycCount=cycles().length;const unitLabel=els.timeUnit.value==='3600'?'un/h':'un/min';const data=typeof window.getCronoMachineData==='function'?window.getCronoMachineData():null;const impact=data?.impact||{};const std=data?.standardTime||{};const ex=data?.extras||{};const f=(v,d=1)=>Number.isFinite(Number(v))?Number(v).toFixed(d):'—';const oee=data?.oee||state.oee||null;const oeeLine=oee&&Number.isFinite(Number(oee.oee))?`\nOEE: ${f(Number(oee.oee)*100,1)}% (D ${f(Number(oee.availability)*100,1)}% · P ${f(Number(oee.performance)*100,1)}% · Q ${f(Number(oee.quality)*100,1)}%)${Number.isFinite(Number(oee.mtbfMs))?` · MTBF ${fmtMtMs(Number(oee.mtbfMs))}`:''}${Number.isFinite(Number(oee.mttrMs))?` · MTTR ${fmtMtMs(Number(oee.mttrMs))}`:''}`:'';const text=`Resumo Executivo — Cronoanálise Máquina\n\nEquipamento: ${(els.equipName.value||'').trim()||'-'}\nLinha/Turno/Produto: ${ex.lineName||'-'} / ${ex.shiftName||'-'} / ${ex.productName||'-'}\nCiclos: ${cycCount}\nCiclo médio: ${fmtS(s.av)}\nCapacidade: ${s.cap.toFixed(1)} ${unitLabel}\nEstabilidade: ${s.stab.toFixed(1)}%\nGap: ${impact.target?`${f(impact.gap,1)} (${f(impact.gapPct,1)}%) ${unitLabel}`:'—'}\n${impact.target&&(impact.gap||0)>=0?`Ganho/h: ${f(impact.gainPerHour||0,0)} un/h\nGanho/turno: ${f(impact.gainPerShift||0,0)} un`:`Perda/h: ${impact.target?`${f(impact.lossPerHour||0,0)} un/h`:'—'}\nPerda/turno: ${impact.target?`${f(impact.lossPerShift||0,0)} un`:'—'}`}\nTempo padrão: ${std.standardSec?fmtS(std.standardSec):'—'}${oeeLine}${data?.energy?.configured&&Number.isFinite(data.energy.whPerPiece)?`\nEnergia: ${f(data.energy.whPerPiece,2)} Wh/peça · ${f(data.energy.kwhPerShift,1)} kWh/turno${data.energy.oee?` · perda OEE ${f(data.energy.oee.lossKwhPerShift,1)} kWh/turno`:''}`:''}`;renderPrint();try{const canvas=await html2canvas($('exportContainer'),{scale:2,backgroundColor:'#ffffff',onclone:function(doc){doc.documentElement.removeAttribute('data-theme');doc.body.classList.add('export-mode')}});const blob=await new Promise(r=>canvas.toBlob(r,'image/png'));const file=new File([blob],'crono.png',{type:'image/png'});if(navigator.share&&navigator.canShare&&navigator.canShare({files:[file]})){await navigator.share({files:[file],title:'Crono Máquina',text})}else{const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='crono-maquina.png';document.body.appendChild(a);a.click();document.body.removeChild(a);setTimeout(()=>URL.revokeObjectURL(url),100);window.open(`https://wa.me/?text=${encodeURIComponent(text)}`,'_blank','noopener,noreferrer')}}catch(e){if(e.name!=='AbortError')console.error('Erro WhatsApp:',e)}finally{restoreBtn()}}
let persistBloqueado=false; // base ilegível sem cópia de segurança: não grava por cima até o usuário decidir
function persist(){if(persistBloqueado)return;try{localStorage.setItem(STORAGE_KEY,JSON.stringify({state:{running:state.running,startedAt:state.startedAt,totalElapsedMs:state.totalElapsedMs,mode:state.mode,currentCycle:state.currentCycle,activeDowntime:state.activeDowntime,events:state.events,chartType:state.chartType,oee:state.oee,oeeConfig:state.oeeConfig,sessionStartTs:state.sessionStartTs,sessionEndTs:state.sessionEndTs},form:{equipName:els.equipName.value,analystName:els.analystName.value,analysisMode:els.analysisMode.value,units:els.units.value,defaultLapQty:els.defaultLapQty.value,timeUnit:els.timeUnit.value,takt:els.takt.value,target:els.target.value,lapQtyMode:els.lapQtyMode.value}}))}catch(e){console.warn('[Crono] Falha ao salvar dados locais:',e)}}
function load(){
  let raw=null;
  try{
    raw=localStorage.getItem(STORAGE_KEY);
    if(!raw)return;
    const data=JSON.parse(raw);
    if(data&&typeof data==='object'&&data.form&&typeof data.form==='object')Object.entries(data.form).forEach(([k,v])=>{if(els[k]&&(typeof v==='string'||typeof v==='number'))els[k].value=String(v).slice(0,200)});
    if(data&&data.state&&typeof data.state==='object'){
      state.running=false;
      state.startedAt=null;
      state.totalElapsedMs=Math.max(0,Number(data.state.totalElapsedMs)||0);
      state.mode=['idle','running_normal','downtime_active'].includes(data.state.mode)?data.state.mode:'idle';
      state.chartType=data.state.chartType==='line'?'line':'bars';
      state.currentCycle=data.state.currentCycle&&typeof data.state.currentCycle==='object'?{startMs:Number(data.state.currentCycle.startMs)||null,productiveAccumMs:Math.max(0,Number(data.state.currentCycle.productiveAccumMs)||0)}:null;
      state.lastSegmentStartMs=null;
      state.activeDowntime=data.state.activeDowntime&&typeof data.state.activeDowntime==='object'?{id:typeof data.state.activeDowntime.id==='string'?data.state.activeDowntime.id:id(),cause:typeof data.state.activeDowntime.cause==='string'?data.state.activeDowntime.cause.slice(0,50):'Microparada',startMs:null,firstStartMs:Number(data.state.activeDowntime.firstStartMs)||Number(data.state.activeDowntime.startMs)||null,accumMs:Math.max(0,Number(data.state.activeDowntime.accumMs)||0)}:null;
      const arr=Array.isArray(data.state.events)?data.state.events:[];
      state.events=arr.filter(e=>e&&typeof e==='object').map(e=>({id:typeof e.id==='string'&&/^[A-Za-z0-9._-]{1,64}$/.test(e.id)?e.id:id(),type:e.type==='downtime'?'downtime':'cycle',cause:typeof e.cause==='string'?e.cause.slice(0,50):'Normal',durationMs:Math.max(0,Number(e.durationMs)||0),productiveMs:Number.isFinite(Number(e.productiveMs))?Math.max(0,Number(e.productiveMs)):undefined,qty:Number.isFinite(Number(e.qty))?Number(e.qty):null,obs:typeof e.obs==='string'?e.obs.slice(0,200):'',startedAt:Number(e.startedAt)||null,endedAt:Number(e.endedAt)||null,...(Number.isFinite(Number(e.cumMs))&&e.cumMs!==null?{cumMs:Math.max(0,Number(e.cumMs))}:{})}));
      state.sessionStartTs=Number(data.state.sessionStartTs)||null;
      state.sessionEndTs=Number(data.state.sessionEndTs)||null;
      state.oee=sanitizeOee(data.state.oee);
      const cfg=data.state.oeeConfig;
      if(cfg&&typeof cfg==='object'){
        const arrStr=v=>Array.isArray(v)?v.filter(c=>typeof c==='string').slice(0,20):null;
        let fc=arrStr(cfg.failureCauses);const pc=arrStr(cfg.plannedDowntimeCauses);
        // migração: config salva ainda com o padrão antigo (que nunca casava com o botão 'Falha')
        // passa para o novo padrão. Listas personalizadas pelo usuário não são tocadas.
        if(fc&&fc.length===OEE_LEGACY_FAILURE_DEFAULT.length&&fc.every((c,i)=>c===OEE_LEGACY_FAILURE_DEFAULT[i]))fc=[...OEE_DEFAULT_CFG.failureCauses];
        state.oeeConfig={failureCauses:fc||[...OEE_DEFAULT_CFG.failureCauses],plannedDowntimeCauses:pc||[...OEE_DEFAULT_CFG.plannedDowntimeCauses]};
      }
    }
  }catch(e){preservarBaseIlegivel(raw,e)}
}
// Aviso na tela no lugar de alert(): não bloqueia o app, tem botão de 44 px e some sozinho.
function vacAviso(msg){
  let box=document.getElementById('vacAvisoBox');
  if(!box){
    box=document.createElement('div');box.id='vacAvisoBox';
    box.setAttribute('role','alert');box.setAttribute('aria-live','assertive');
    box.style.cssText='position:fixed;top:8px;left:8px;right:8px;z-index:10000;display:flex;flex-direction:column;gap:8px;pointer-events:none';
    document.body.appendChild(box);
  }
  const item=document.createElement('div');
  item.style.cssText='pointer-events:auto;display:flex;align-items:center;gap:12px;background:#fff3cd;color:#3d2800;border:2px solid #d98e04;border-radius:8px;padding:8px 8px 8px 16px;font-size:14px;line-height:1.4;box-shadow:0 4px 16px rgba(0,0,0,.3);white-space:pre-line';
  const t=document.createElement('span');t.style.flex='1';t.textContent=String(msg==null?'':msg);
  const x=document.createElement('button');x.type='button';x.textContent='OK';x.setAttribute('aria-label','Fechar aviso');
  x.style.cssText='min-width:56px;min-height:44px;background:#8a5a00;color:#fff;border:0;border-radius:8px;font-weight:700;cursor:pointer';
  let timer=null;const fechar=()=>{clearTimeout(timer);item.remove()};
  x.addEventListener('click',fechar);
  item.append(t,x);box.appendChild(item);
  timer=setTimeout(fechar,10000);
}
window.vacAviso=vacAviso; // os outros scripts (conveyor, relatórios, estudos) usam o mesmo aviso
// Base ilegível não é base vazia: guarda cópia, avisa e permite baixar. Só então libera a chave.
function preservarBaseIlegivel(raw,err){
  console.error('Base local ilegível:',err);
  if(typeof raw!=='string'||!raw)return;
  let copiada=false;
  try{localStorage.setItem(STORAGE_KEY+'.corrompida',raw);copiada=true}catch(e){}
  if(copiada){try{localStorage.removeItem(STORAGE_KEY)}catch(e){}}
  else persistBloqueado=true;
  const box=document.createElement('div');
  box.setAttribute('role','alert');
  box.style.cssText='position:sticky;top:0;z-index:9999;background:#fff3cd;color:#5c3b00;border-bottom:2px solid #d98e04;padding:12px 16px;font-size:14px;display:flex;gap:12px;align-items:center;flex-wrap:wrap';
  const msg=document.createElement('span');
  msg.textContent=copiada
    ?'Os dados salvos neste aparelho não puderam ser lidos. Guardei uma cópia e o app abriu vazio. Baixe a cópia antes de continuar.'
    :'Os dados salvos neste aparelho não puderam ser lidos e não foi possível guardar cópia. Nada será gravado até você baixar o arquivo ou descartar os dados.';
  const baixar=document.createElement('button');
  baixar.type='button';baixar.textContent='Baixar cópia';
  baixar.style.cssText='min-height:44px;padding:0 16px;font-weight:700;cursor:pointer;background:#8a5a00;color:#fff;border:0;border-radius:8px;opacity:1';
  baixar.addEventListener('click',()=>{
    const url=URL.createObjectURL(new Blob([raw],{type:'application/json'}));
    const a=document.createElement('a');a.href=url;a.download='crono-maquina-base-corrompida.json';
    document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  });
  const fechar=document.createElement('button');
  fechar.type='button';fechar.textContent=copiada?'Fechar':'Descartar dados';
  fechar.style.cssText='min-height:44px;padding:0 16px;cursor:pointer;background:#fff;color:#5c3b00;border:1px solid #8a5a00;border-radius:8px;opacity:1';
  fechar.addEventListener('click',()=>{persistBloqueado=false;box.remove()});
  // Sem cópia guardada, o app não grava até o arquivo ser baixado ou o descarte ser pedido de forma explícita.
  baixar.addEventListener('click',()=>{persistBloqueado=false});
  box.append(msg,baixar,fechar);
  document.body.insertBefore(box,document.body.firstChild);
}
function handleExportWithModal(type){const active=window.hasActiveComparison?.();const doExport=()=>{if(type==='pdf')window.generateRealPDF?.();else if(type==='png')window.generatePNG?.();else shareWhatsApp();};const doComp=()=>{const cd=window.getComparisonStudiesData?.();if(cd)window.generateComparisonPDF?.(cd);else doExport();};if(active&&window.showExportChoiceModal){window.showExportChoiceModal(doExport,doComp);}else{doExport();}}
const ACTIONS={start:startTimer,sensorStart:startTimer,stop:stopTimer,reset:resetTimer,normal:recordNormal,downtime:recordDowntime,setChartType:setChartType,exportCsv:exportToExcel,exportPng:()=>handleExportWithModal('png'),exportPdf:()=>handleExportWithModal('pdf'),shareWhatsapp:()=>handleExportWithModal('wa'),openGuide:openGuide,closeGuide:closeGuide,openOee:openOee,closeOee:closeOee,saveOee:saveOee,clearOee:clearOee,info:t=>showInfo(t.dataset.info),closeInfo:closeInfo,closeQty:t=>closeQtyModal(t.dataset.confirm==='true'),closeConfirm:t=>closeConfirmModal(t.dataset.confirm==='true'),deleteEvent:t=>deleteEvent(t.dataset.eventId),clearLaps:clearLaps,deleteShortCycles:deleteShortCycles,exportExtract:()=>window.exportExtractPDF?.(),toggleSelect:(t,e)=>{if(e&&e.target&&e.target.closest('input,button'))return;toggleSelect(t.dataset.eventId)},deleteSelected:deleteSelected};
const debounce=(fn,ms)=>{let h;return(...a)=>{clearTimeout(h);h=setTimeout(()=>fn(...a),ms)}};
const renderDeb=debounce(render,80);
const persistDeb=debounce(persist,250);
function bind(){
  const inputs=[els.equipName,els.analystName,els.analysisMode,els.units,els.defaultLapQty,els.timeUnit,els.takt,els.target,els.lapQtyMode];
  ['input','change'].forEach(ev=>inputs.forEach(el=>el&&el.addEventListener(ev,e=>{
    const t=e.target,oc=t.dataset?.onChange;
    if(oc==='syncTargets'){syncTargets(t.dataset.source);return}
    if(oc==='changeTimeUnit'&&ev==='change'){changeTimeUnit();return}
    if(oc==='changeAnalysisMode'&&ev==='change'){changeAnalysisMode();return}
    renderDeb();persistDeb();
  })));
  document.addEventListener('click',e=>{
    const t=e.target.closest('[data-action]');
    if(!t)return;
    const fn=ACTIONS[t.dataset.action];
    if(fn)fn(t,e);
  });
  els.historyListScreen?.addEventListener('change',e=>{
    const t=e.target;
    if(t.classList?.contains('history-qty-input'))updateLapQty(t.dataset.eventId,t.value);
  });
  els.infoModal?.addEventListener('click',e=>{if(e.target===els.infoModal)closeInfo()});
  els.guideModal?.addEventListener('click',e=>{if(e.target===els.guideModal)closeGuide()});
  els.oeeModal?.addEventListener('click',e=>{if(e.target===els.oeeModal)closeOee()});
  ['oeeActualQty','oeeScrapQty','oeeReworkQty','oeePlannedMin','oeeRateOverride'].forEach(id=>$(id)?.addEventListener('input',renderOeeCalc));
  $('oeeReworkAsLoss')?.addEventListener('change',renderOeeCalc);
  ['oeeCausesAvailability','oeeCausesFailure'].forEach(id=>$(id)?.addEventListener('change',e=>{
    const t=e.target;if(!t||!t.dataset?.oeeCauseKey)return;
    const key=t.dataset.oeeCauseKey,cause=t.dataset.oeeCause,cfg=oeeConfigGet();
    if(key==='plannedDowntimeCauses'){
      const list=cfg.plannedDowntimeCauses||[];
      cfg.plannedDowntimeCauses=t.checked?list.filter(c=>c!==cause):(list.includes(cause)?list:[...list,cause]);
    }else if(key==='failureCauses'){
      const list=cfg.failureCauses||[];
      cfg.failureCauses=t.checked?(list.includes(cause)?list:[...list,cause]):list.filter(c=>c!==cause);
    }
    renderOeeCalc();persist();
  }));
  document.addEventListener('keydown',e=>{if(e.key==='Escape'){closeInfo();closeGuide();closeOee();}});
  [els.equipName,els.analystName].forEach(el=>el?.addEventListener('keydown',e=>{
    if(e.key==='Enter'&&!state.running&&(els.equipName?.value||'').trim()){
      e.preventDefault();
      startTimer();
    }
  }));
  document.querySelectorAll('img[data-fallback-hide]').forEach(img=>{
    if(img.complete&&img.naturalWidth===0)img.style.display='none';
    else img.addEventListener('error',()=>{img.style.display='none'});
  });
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')persist()});
  window.addEventListener('beforeunload',()=>{stopTick();persist()});
}
function init(){if(els.appVersion)els.appVersion.textContent=APP_VERSION;load();prevTimeUnit=els.timeUnit?.value||'3600';bind();render();dismissSplash()}try{init()}catch(e){console.error('[Crono] Falha na inicialização:',e);dismissSplash();}
window.getCronoMachineData=getCronoMachineData;
window.cronoRender=render;
document.addEventListener('operix:timeunit',()=>{try{render()}catch(e){console.error(e)}});
window.renderAppControls=renderControls;
window.recordLapFromSensor=recordNormal;
})();
