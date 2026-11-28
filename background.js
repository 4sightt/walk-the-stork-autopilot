'use strict';
// Capture and key input are limited to an explicitly started Waflash game tab.
const sessions=new Map();
const target=tabId=>({tabId});
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function allowed(url){
  try{
    const u=new URL(url);
    return u.protocol==='https:'&&u.hostname==='waflash.org'&&(u.pathname==='/2825'||u.pathname==='/2825/');
  }catch(_){return false;}
}
async function keyEvent(tabId,key,down){
  const vk=key==='ArrowLeft'?37:39;
  await chrome.debugger.sendCommand(target(tabId),'Input.dispatchKeyEvent',{
    type:down?'keyDown':'keyUp',key,code:key,
    windowsVirtualKeyCode:vk,nativeVirtualKeyCode:vk,modifiers:0
  });
}
async function release(s){
  const key=s.held;
  s.held=null;
  if(key)try{await keyEvent(s.tabId,key,false);}catch(_){}
}
async function pulse(s,action,ms){
  if(!s.active||action===0)return null;
  const key=action===-1?'ArrowLeft':'ArrowRight';
  s.held=key;
  const keyDownAt=Date.now();
  try{
    await keyEvent(s.tabId,key,true);
    await sleep(Math.max(15,Math.min(95,Number(ms)||40)));
  }finally{await release(s);}
  const keyUpAt=Date.now();
  await sleep(8);
  return {id:++s.pulseId,action,keyDownAt,keyUpAt,actualMs:keyUpAt-keyDownAt};
}
// Only the game frame receives mouse input, and only for a verified restart.
async function mouseClick(tabId,x,y){
  if(!Number.isFinite(x)||!Number.isFinite(y)||x<0||y<0||x>10000||y>10000)
    throw new Error('Invalid game click coordinates');
  await chrome.debugger.sendCommand(target(tabId),'Input.dispatchMouseEvent',{
    type:'mousePressed',x,y,button:'left',clickCount:1
  });
  try{await sleep(45);}finally{
    await chrome.debugger.sendCommand(target(tabId),'Input.dispatchMouseEvent',{
      type:'mouseReleased',x,y,button:'left',clickCount:1
    });
  }
}
async function spaceKey(tabId){
  await chrome.debugger.sendCommand(target(tabId),'Input.dispatchKeyEvent',{
    type:'keyDown',key:' ',code:'Space',text:' ',unmodifiedText:' ',
    windowsVirtualKeyCode:32,nativeVirtualKeyCode:32,modifiers:0
  });
  try{await sleep(85);}finally{
    await chrome.debugger.sendCommand(target(tabId),'Input.dispatchKeyEvent',{
      type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32,
      nativeVirtualKeyCode:32,modifiers:0
    });
  }
}
async function handleCommand(s,reply){
  if(reply.command==='tryAgain'){
    const rect=reply.stage;
    const x=reply.clickX,y=reply.clickY;
    // The click must be in the upper, right-hand TRY AGAIN row—not QUIT.
    if(!rect||!Number.isFinite(rect.width)||!Number.isFinite(rect.height)||
       rect.width<300||rect.height<200||
       Math.abs(x-(rect.left+rect.width*.706))>rect.width*.028||
       Math.abs(y-(rect.top+rect.height*.157))>rect.height*.03)
      throw new Error('Rejected unsafe retry target');
    await mouseClick(s.tabId,x,y);
  }else if(reply.command==='space'){
    if(reply.focus){
      const rect=reply.stage;
      const x=reply.clickX,y=reply.clickY;
      if(!rect||Math.abs(x-(rect.left+rect.width*.5))>rect.width*.04||
         Math.abs(y-(rect.top+rect.height*.5))>rect.height*.04)
        throw new Error('Rejected game focus target');
      await mouseClick(s.tabId,x,y);
      await sleep(100);
    }
    await spaceKey(s.tabId);
  }
}
async function close(tabId,reason){
  const s=sessions.get(tabId);
  if(!s||s.closing)return;
  s.closing=true;s.active=false;
  await release(s);
  try{await chrome.debugger.detach(target(tabId));}catch(_){}
  sessions.delete(tabId);
  try{await chrome.tabs.sendMessage(tabId,{type:'STORK_STOPPED',reason});}catch(_){}
}
async function loop(s){
  while(s.active){
    const started=Date.now();
    try{
      const capture=await chrome.debugger.sendCommand(target(s.tabId),'Page.captureScreenshot',{
        format:'jpeg',quality:68,fromSurface:true
      });
      if(!s.active)break;
      const reply=await chrome.tabs.sendMessage(s.tabId,{
        type:'STORK_FRAME',frame:capture.data,timestamp:Date.now(),lastInput:s.lastPulse
      });
      if(!s.active)break;
      if(reply?.stop){await close(s.tabId,reply.reason||'추적 종료');return;}
      if(reply?.command==='tryAgain'||reply?.command==='space') {
        await handleCommand(s,reply);
        s.lastPulse=null;
        await sleep(120);
      } else if([-1,0,1].includes(reply?.action)){
        s.lastPulse=await pulse(s,reply.action,reply.holdMs);
      } else await sleep(60);
      const remaining=100-(Date.now()-started);
      if(remaining>0)await sleep(remaining);
    }catch(e){await close(s.tabId,'캡처 또는 입력 실패: '+(e?.message||e));return;}
  }
}
async function start(tabId){
  if(sessions.get(tabId)?.active)return {ok:true,message:'이미 실행 중'};
  const tab=await chrome.tabs.get(tabId);
  if(!allowed(tab.url||''))return {ok:false,message:'와플래시 황새 게임 페이지에서만 실행 가능'};
  const s={tabId,active:true,closing:false,held:null,lastPulse:null,pulseId:0};
  try{
    await chrome.debugger.attach(target(tabId),'1.3');
    await chrome.debugger.sendCommand(target(tabId),'Page.enable');
    sessions.set(tabId,s);
    void loop(s);
    return {ok:true};
  }catch(e){
    s.active=false;
    try{await chrome.debugger.detach(target(tabId));}catch(_){}
    return {ok:false,message:e?.message||String(e)};
  }
}
chrome.runtime.onMessage.addListener((message,sender,sendResponse)=>{
  if(!allowed(sender.url||sender.tab?.url||''))return;
  const tabId=sender.tab?.id;
  if(tabId==null)return;
  if(message?.type==='STORK_START'){
    start(tabId).then(sendResponse).catch(e=>sendResponse({ok:false,message:String(e)}));
    return true;
  }
  if(message?.type==='STORK_STOP'){
    close(tabId,'사용자 정지').then(()=>sendResponse({ok:true})).catch(e=>sendResponse({ok:false,message:String(e)}));
    return true;
  }
});
chrome.debugger.onDetach.addListener((source,reason)=>{
  const tabId=source.tabId;
  if(tabId==null)return;
  const s=sessions.get(tabId);
  if(!s)return;
  s.active=false;sessions.delete(tabId);
  void chrome.tabs.sendMessage(tabId,{type:'STORK_STOPPED',reason:'디버거 연결 종료: '+reason}).catch(()=>{});
});
chrome.tabs.onRemoved.addListener(tabId=>{void close(tabId,'탭 닫힘');});