// Waflash viewport adapter. Does not inspect game internals or submit scores.
(()=>{
  'use strict';
  if(location.origin!=='https://waflash.org'||!/^\/2825\/?$/.test(location.pathname))return;
  if(globalThis.__storkAutopilotLoaded)return;
  globalThis.__storkAutopilotLoaded=true;
  const vision=globalThis.__storkAutopilotVision;
  const policy=globalThis.__storkAutopilotCore;
  const settings=Object.freeze({gain:8,damping:1.1,center:0.595,invert:false});
  const canvas=document.createElement('canvas');
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  const state={running:false,mode:'idle',status:'스페이스바로 게임을 시작한 뒤 자동 제어를 켠다',
    frames:0,misses:0,stable:0,stage:null,head:null,lastHead:null,
    lastTime:0,velocity:0,action:0,decision:null,controller:policy.create()};
  let processing=false;
  const root=document.createElement('div');
  root.id='stork-autopilot-panel';
  root.style.cssText='position:fixed;left:16px;bottom:16px;z-index:2147483646;pointer-events:auto';
  root.attachShadow({mode:'open'}).innerHTML="<style>\n*{box-sizing:border-box}\nsection{width:290px;max-width:calc(100vw - 32px);background:#16202e;color:#f1f5fa;\nborder:1px solid #57657b;border-radius:12px;box-shadow:0 8px 24px #0007;padding:13px;\nfont:12px/1.55 system-ui,sans-serif}\nh3{font-size:14px;margin:0 0 8px}\np{margin:7px 0;overflow-wrap:anywhere}\n.row{display:flex;gap:8px;margin:9px 0}\nbutton{flex:1;cursor:pointer;border:1px solid #6b819a;background:#2d4966;color:white;\nfont:inherit;padding:8px;border-radius:6px}\nbutton:disabled{opacity:.42;cursor:default}\n#stop{background:#6b3543}small{color:#adbed0}\n</style>\n<section><h3>Walk the Stork Autopilot</h3>\n<p id=\"status\" role=\"status\"></p>\n<p id=\"detail\"></p>\n<div class=\"row\"><button id=\"start\">자동 제어 시작</button><button id=\"stop\">정지</button></div>\n<small>게임을 클릭하여 스페이스바로 걷기를 시작한 후 자동 제어를 켠다.\n현재는 한 판씩 수동 시작하며, 추적 실패 시 자동 중단한다.</small>\n</section>";
  (document.documentElement||document.body).appendChild(root);
  const $=id=>root.shadowRoot.getElementById(id);
  function render(){
    $('status').textContent=state.status;
    $('detail').textContent='화면: '+(state.stage?'인식':'미확인')
      +' · 머리: '+(state.head?'감지':'미감지')
      +' · 프레임: '+state.frames
      +' · 입력: '+(state.action===-1?'←':state.action===1?'→':'—');
    $('start').disabled=state.running;
    $('stop').disabled=!state.running;
  }
  function finish(reason){
    state.running=false;state.mode='idle';state.action=0;
    state.status=reason||'정지';render();
  }
  async function start(){
    if(state.running)return;
    if(document.visibilityState==='hidden'){state.status='보이는 게임 탭에서만 실행 가능';render();return;}
    state.stage=vision.discoverStage();
    if(!state.stage){state.status='게임 화면을 찾지 못함. 게임 로딩·창 크기를 확인';render();return;}
    state.running=true;state.mode='waiting';state.status='황새 머리 탐색 중';
    state.frames=0;state.misses=0;state.stable=0;state.lastHead=null;state.head=null;
    state.lastTime=0;state.velocity=0;state.action=0;state.controller=policy.create();
    render();
    try{state.stage.element.focus({preventScroll:true});}catch(_){}
    try{
      const reply=await chrome.runtime.sendMessage({type:'STORK_START'});
      if(!reply?.ok)finish('시작 실패: '+(reply?.message||'응답 없음'));
    }catch(e){finish('시작 실패: '+(e?.message||e));}
  }
  async function stop(){
    if(!state.running)return;
    state.status='정지 중';render();
    try{await chrome.runtime.sendMessage({type:'STORK_STOP'});}
    catch(e){finish('정지 요청 실패: '+(e?.message||e));}
  }
  $('start').addEventListener('click',()=>{void start();});
  $('stop').addEventListener('click',()=>{void stop();});
  async function processFrame(message){
    if(!state.running)return {stop:true,reason:'사용자 중지'};
    if(document.visibilityState==='hidden')return {stop:true,reason:'게임 탭 비활성화'};
    state.frames++;
    if(!state.stage||state.frames%40===1)state.stage=vision.discoverStage();
    if(!state.stage)return {stop:true,reason:'게임 영역을 찾지 못함'};
    const raw=atob(message.frame);
    const bytes=new Uint8Array(raw.length);
    for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
    const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/jpeg'}));
    try{
      const W=Math.min(1100,bitmap.width),H=Math.round(bitmap.height*W/bitmap.width);
      canvas.width=W;canvas.height=H;
      ctx.drawImage(bitmap,0,0,W,H);
    }finally{bitmap.close();}
    const face=vision.detectHead(ctx.getImageData(0,0,canvas.width,canvas.height),
      canvas.width,canvas.height,state.stage.rect,{width:innerWidth,height:innerHeight},state.lastHead);
    if(!face){
      state.misses++;state.stable=0;state.head=null;state.action=0;
      state.status='머리 추적 대기 ('+state.misses+'/12)';
      render();
      if(state.misses>=12)return {stop:true,reason:'머리 인식 실패 또는 주행 종료 (자동 입력 중단)'};
      return {action:0};
    }
    const gap=state.misses>0;
    state.misses=0;state.stable++;
    const t=message.timestamp;
    const dt=state.lastTime?Math.max(.03,Math.min(.4,(t-state.lastTime)/1000)):.1;
    if(state.lastHead){
      const dx=Math.max(-state.stage.rect.width*1.1,Math.min(state.stage.rect.width*1.1,
        (face.x-state.lastHead.x)/dt));
      state.velocity=state.velocity*.68+dx*.32;
    }
    state.head=face;state.lastHead=face;state.lastTime=t;
    if(state.mode==='waiting'&&state.stable<2){
      state.status='황새 머리 확인 중';render();return {action:0};
    }
    if(state.mode==='waiting')state.mode='playing';
    const d=state.controller.step({t,x:face.x,y:face.y,stageLeft:state.stage.rect.left,
      stageWidth:state.stage.rect.width,velocity:state.velocity,
      quality:face.score,observationGap:gap,settings,lastInput:message.lastInput});
    state.decision=d;state.action=d.action;
    state.status='자동 제어 중 · 머리 신뢰도 '+face.score.toFixed(2);
    render();
    return {action:d.action,holdMs:d.holdMs};
  }
  chrome.runtime.onMessage.addListener((message,sender,sendResponse)=>{
    if(message?.type==='STORK_STOPPED'){finish(message.reason||'정지');return;}
    if(message?.type!=='STORK_FRAME')return;
    if(processing){sendResponse({action:0});return;}
    processing=true;
    processFrame(message).then(sendResponse).catch(e=>{
      sendResponse({stop:true,reason:'영상 처리 오류: '+(e?.message||e)});
    }).finally(()=>{processing=false;});
    return true;
  });
  document.addEventListener('visibilitychange',()=>{
    if(state.running&&document.visibilityState==='hidden')void stop();
  });
  render();
})();