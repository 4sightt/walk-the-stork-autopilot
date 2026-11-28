// Browser-side image observer and guarded restart state machine.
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
  const state={
    running:false,continuous:false,phase:'idle',status:'자동 시작 대기',
    completed:0,frames:0,misses:0,stable:0,stage:null,head:null,lastHead:null,
    lastTime:0,velocity:0,action:0,transitionAt:0,nextAt:0,
    spaceAttempts:0,controller:policy.create()
  };
  let processing=false;
  const root=document.createElement('div');
  root.id='stork-autopilot-panel';
  root.style.cssText='position:fixed;left:16px;bottom:16px;z-index:2147483646;pointer-events:auto';
  root.attachShadow({mode:'open'}).innerHTML="<style>\n*{box-sizing:border-box}\nsection{width:308px;max-width:calc(100vw - 32px);background:#16202e;color:#f1f5fa;\nborder:1px solid #57657b;border-radius:12px;box-shadow:0 8px 24px #0007;padding:13px;\nfont:12px/1.55 system-ui,sans-serif}\nh3{font-size:14px;margin:0 0 8px}\np{margin:7px 0;overflow-wrap:anywhere}\n.row{display:flex;gap:7px;margin:9px 0}\nbutton{flex:1;cursor:pointer;border:1px solid #6b819a;background:#2d4966;color:white;\nfont:inherit;padding:8px 5px;border-radius:6px}\nbutton:disabled{opacity:.42;cursor:default}\n#continuous{background:#245e50}#stop{background:#6b3543}small{color:#adbed0}\n</style>\n<section><h3>Walk the Stork Autopilot</h3>\n<p id=\"status\" role=\"status\"></p>\n<p id=\"detail\"></p>\n<div class=\"row\"><button id=\"single\">한 판 자동 시작</button><button id=\"continuous\">연속 자동 주행</button></div>\n<div class=\"row\"><button id=\"stop\">정지</button></div>\n<small>게임 시작 화면에서는 스페이스바를, 게임 오버 화면에서는 확인된\nTRY AGAIN 버튼을 자동 조작한다. 연속 주행은 종료 후 다음 판을 시작한다.\n추적 실패나 화면 판정 오류가 발생하면 자동 중단한다.</small>\n</section>";
  (document.documentElement||document.body).appendChild(root);
  const $=id=>root.shadowRoot.getElementById(id);
  function render(){
    $('status').textContent=state.status;
    $('detail').textContent='완료한 판: '+state.completed+' · 화면: '+(state.stage?'인식':'미확인')
      +' · 머리: '+(state.head?'감지':'미감지')
      +' · 입력: '+(state.action===-1?'←':state.action===1?'→':'—');
    $('single').disabled=state.running;
    $('continuous').disabled=state.running;
    $('stop').disabled=!state.running;
  }
  function phase(name,status){
    state.phase=name;
    state.status=status;
    state.transitionAt=Date.now();
    render();
  }
  function finish(reason){
    state.running=false;state.phase='idle';state.action=0;state.head=null;
    state.status=reason||'자동 주행 중단';render();
  }
  async function begin(continuous){
    if(state.running)return;
    if(document.visibilityState==='hidden'){state.status='화면에 표시된 게임 탭에서만 시작 가능';render();return;}
    const stage=vision.discoverStage();
    if(!stage){state.status='게임 영역 미인식: 플레이어 로딩 상태를 확인';render();return;}
    Object.assign(state,{running:true,continuous,phase:'preparing',completed:0,
      frames:0,misses:0,stable:0,stage,head:null,lastHead:null,lastTime:0,
      velocity:0,action:0,nextAt:0,spaceAttempts:0,controller:policy.create()});
    phase('preparing',continuous?'연속 자동 주행 준비 중':'자동 한 판 준비 중');
    try{stage.element.focus({preventScroll:true});}catch(_){}
    try{
      const reply=await chrome.runtime.sendMessage({type:'STORK_START'});
      if(!reply?.ok)finish('시작 실패: '+(reply?.message||'응답 없음'));
    }catch(e){finish('시작 실패: '+(e?.message||e));}
  }
  async function stop(){
    if(!state.running)return;
    state.status='안전 정지 중';render();
    try{await chrome.runtime.sendMessage({type:'STORK_STOP'});}
    catch(e){finish('정지 요청 실패: '+(e?.message||e));}
  }
  $('single').addEventListener('click',()=>{void begin(false);});
  $('continuous').addEventListener('click',()=>{void begin(true);});
  $('stop').addEventListener('click',()=>{void stop();});
  const neutral=()=>({action:0});
  const stopWith=reason=>({stop:true,reason});
  const stageRect=()=>state.stage?.rect;
  function tryAgain(){
    const rect=stageRect();
    return {command:'tryAgain',stage:rect,
      clickX:rect.left+rect.width*.706,
      clickY:rect.top+rect.height*.157};
  }
  function space(focus){
    const rect=stageRect();
    return {command:'space',focus,stage:rect,
      clickX:rect.left+rect.width*.5,
      clickY:rect.top+rect.height*.5};
  }
  function resetTracking(){
    state.misses=0;state.stable=0;state.head=null;state.lastHead=null;
    state.lastTime=0;state.velocity=0;state.action=0;
    state.controller=policy.create();
  }
  function onGameOver(now){
    state.action=0;state.head=null;
    if(state.phase==='playing'||state.phase==='confirmEnd'){
      state.completed++;
      resetTracking();
      if(!state.continuous)
        return stopWith('한 판 종료 · 완료 '+state.completed+'회');
      state.nextAt=now+700;
      phase('restartPause','게임 오버 · 재시작 대기 · 완료 '+state.completed+'회');
    }
    if(state.phase==='awaitClear'){
      if(now-state.transitionAt>3500)
        return stopWith('TRY AGAIN 클릭 후 화면 전환 실패 · 안전 중지');
      return neutral();
    }
    if(state.phase==='arming'&&now-state.transitionAt<550)return neutral();
    if(state.phase==='preparing'||state.phase==='arming'||state.phase==='startPending'){
      state.nextAt=now+400;
      phase('restartPause','게임 오버 감지 · TRY AGAIN 준비');
    }
    if(state.phase==='restartPause'&&now>=state.nextAt){
      resetTracking();
      phase('awaitClear','TRY AGAIN 자동 클릭 · 화면 전환 확인 중');
      return tryAgain();
    }
    return neutral();
  }
  async function processFrame(message){
    if(!state.running)return stopWith('사용자 정지');
    if(document.visibilityState==='hidden')return stopWith('게임 탭 비활성화');
    state.frames++;
    if(!state.stage||state.frames%40===1)state.stage=vision.discoverStage();
    if(!state.stage)return stopWith('게임 화면 위치를 찾지 못함');
    const raw=atob(message.frame);
    const bytes=new Uint8Array(raw.length);
    for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
    const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/jpeg'}));
    try{
      const W=Math.min(1100,bitmap.width),H=Math.round(bitmap.height*W/bitmap.width);
      canvas.width=W;canvas.height=H;
      ctx.drawImage(bitmap,0,0,W,H);
    }finally{bitmap.close();}
    const image=ctx.getImageData(0,0,canvas.width,canvas.height);
    const rect=stageRect();
    const viewport={width:innerWidth,height:innerHeight};
    const now=Date.now();
    if(vision.gameOverVisible(image,canvas.width,canvas.height,rect,viewport))
      return onGameOver(now);
    if(state.phase==='awaitClear'){
      state.nextAt=now+250;
      phase('startPending','재시작 화면 확인 · 스페이스바 준비');
      return neutral();
    }
    if(state.phase==='startPending'){
      if(now<state.nextAt)return neutral();
      resetTracking();
      state.spaceAttempts=1;
      phase('arming','스페이스바 자동 입력 · 황새 찾는 중');
      return space(false);
    }
    if(state.phase==='preparing'){
      resetTracking();
      state.spaceAttempts=1;
      phase('arming','게임 시작 스페이스바 자동 입력');
      return space(true);
    }
    if(state.phase==='restartPause')
      return stopWith('재시작 대기 중 게임 오버 화면이 사라짐 · 안전 정지');
    const face=vision.detectHead(image,canvas.width,canvas.height,rect,viewport,state.lastHead);
    // A fallen head can still be a valid circle: never control the bottom 22%.
    const usable=face && (face.y-rect.top)/rect.height<=.76 &&
      (face.y-rect.top)/rect.height>=.14;
    if(!usable){
      state.action=0;state.head=null;state.misses++;state.stable=0;
      if(state.phase==='arming'){
        if(now-state.transitionAt>1800&&state.spaceAttempts===1){
          state.spaceAttempts++;
          phase('arming','첫 시작 확인 실패 · 스페이스바 재입력');
          return space(false);
        }
        if(now-state.transitionAt>5000)
          return stopWith('시작 후 황새를 찾지 못함 · 안전 정지');
      }
      if(state.phase==='playing'&&state.misses>=6)
        phase('confirmEnd','황새 추적 소실 · 게임 종료 화면 확인');
      if(state.phase==='confirmEnd'&&now-state.transitionAt>3200)
        return stopWith('추적 소실 후 종료 화면 미확인 · 안전 정지');
      render();return neutral();
    }
    const gap=state.misses>0;
    state.misses=0;state.stable++;
    const t=message.timestamp;
    const dt=state.lastTime?Math.max(.03,Math.min(.4,(t-state.lastTime)/1000)):.1;
    if(state.lastHead){
      const dx=Math.max(-rect.width*1.1,Math.min(rect.width*1.1,(face.x-state.lastHead.x)/dt));
      state.velocity=state.velocity*.68+dx*.32;
    }
    state.head=face;state.lastHead=face;state.lastTime=t;
    if(state.phase==='arming'){
      if(state.stable<3){state.status='황새 자세 확인 중';render();return neutral();}
      phase('playing','좌우 자동 제어 중');
    }
    if(state.phase==='confirmEnd'){
      if(state.stable<3)return neutral();
      phase('playing','황새 추적 복구 · 자동 제어 중');
    }
    if(state.phase!=='playing')return neutral();
    const d=state.controller.step({t,x:face.x,y:face.y,stageLeft:rect.left,
      stageWidth:rect.width,velocity:state.velocity,quality:face.score,
      observationGap:gap,settings,lastInput:message.lastInput});
    state.action=d.action;state.status='좌우 자동 제어 중 · 머리 신뢰도 '+face.score.toFixed(2);
    render();
    return {action:d.action,holdMs:d.holdMs};
  }
  chrome.runtime.onMessage.addListener((message,sender,sendResponse)=>{
    if(message?.type==='STORK_STOPPED'){finish(message.reason||'정지');return;}
    if(message?.type!=='STORK_FRAME')return;
    if(processing){sendResponse(neutral());return;}
    processing=true;
    processFrame(message).then(sendResponse).catch(e=>{
      sendResponse(stopWith('영상 처리 오류: '+(e?.message||e)));
    }).finally(()=>{processing=false;});
    return true;
  });
  document.addEventListener('visibilitychange',()=>{
    if(state.running&&document.visibilityState==='hidden')void stop();
  });
  render();
})();