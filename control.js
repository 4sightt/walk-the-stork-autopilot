(() => {
  'use strict';
  if(globalThis.__storkAutopilotFixedCore)return;
  const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
  const sign=(n)=>n>0?1:n<0?-1:0;
  const normal=(v,d)=>Number.isFinite(v)?v:d;
  function createVelocityEstimator(){
    let last=null;
    function step(o){
      const {t,x,stageLeft,stageWidth,velocity,quality,observationGap}=o;
      const pos=(x-stageLeft)/stageWidth;
      const rawSpeed=Number.isFinite(velocity/stageWidth)?clamp(velocity/stageWidth,-1.2,1.2):0;
      const dt=last?t-last.t:null;
      let differenceSpeed=null,reason='initial';
      const reliable=Number.isFinite(quality)&&quality>=3;
      if(!reliable)reason='quality';
      else if(observationGap)reason='missing';
      else if(last){
        if(last.stageLeft!==stageLeft||last.stageWidth!==stageWidth)reason='geometry';
        else if(dt<65||dt>400)reason='dt';
        else {
          differenceSpeed=(pos-last.pos)/(dt/1000);
          reason=Math.abs(pos-last.pos)>.08||Math.abs(differenceSpeed)>1.2?'jump':'';
        }
      }
      const usedSpeed=reason?rawSpeed:differenceSpeed;
      last=reliable&&reason!=='jump'?{t,pos,stageLeft,stageWidth}:null;
      return {rawSpeed,usedSpeed,differenceSpeed,
        velocityMethod:reason?'upstream-ema-fallback':'adjacent-position',
        velocityFallback:reason,velocityDtMs:dt};
    }
    return {step};
  }
  function create() {
    const estimator=createVelocityEstimator();
    const state={last:null,lastInputId:null,lastNonzero:0,lastNonzeroAt:-Infinity,
      signedResponse:0,responseN:0,responseAligned:0,observedInputs:0,
      avgIntervalMs:165,velocity:0,neutralCount:0,flipsAvoided:0,coasts:0,
      lastDecision:null};
    function step({t,x,y=NaN,stageLeft=0,stageWidth,velocity=0,settings={},lastInput=null,quality=NaN,observationGap=false,crossingDirection=0}) {
      if(!Number.isFinite(t)||!Number.isFinite(x)||!Number.isFinite(stageLeft)||!Number.isFinite(stageWidth)||!(stageWidth>0)||!Number.isFinite((x-stageLeft)/stageWidth)) throw new Error('invalid observation');
      const gain=clamp(normal(settings.gain,11),1,30);
      const damping=clamp(normal(settings.damping,1.1),0,5);
      const center=clamp(normal(settings.center,.62),.45,.75);
      const inverse=!!settings.invert;
      const pos=(x-stageLeft)/stageWidth;
      const err=pos-center;
      const estimate=estimator.step({t,x,stageLeft,stageWidth,velocity,quality,observationGap});
      const speed=estimate.usedSpeed;
      const learningSpeed=estimate.rawSpeed;
      let deltaV=null,aligned=null,inputAction=0,inputMs=0;
      let inputLatencyMs=null;
      if(state.last){
        const dt=t-state.last.t;
        if(dt>50&&dt<700)state.avgIntervalMs=clamp(state.avgIntervalMs*.8+dt*.2,75,350);
      }
      if(lastInput && lastInput.id!==state.lastInputId){
        state.lastInputId=lastInput.id;
        if(state.last && lastInput.action && lastInput.keyDownAt>=state.last.t-30 &&
          lastInput.keyUpAt<=t+30 && t-state.last.t>=55 && t-state.last.t<=600){
          inputAction=lastInput.action;
          inputMs=Math.max(0,lastInput.actualMs||0);
          inputLatencyMs=lastInput.keyDownAt-state.last.t;
          deltaV=clamp(learningSpeed-state.last.speed,-1,1);
          aligned=inputAction*deltaV;
          state.signedResponse=state.responseN===0?aligned:state.signedResponse*.87+aligned*.13;
          state.responseN++;
          state.observedInputs++;
          if(aligned>0.012)state.responseAligned++;
        }
      }
      const measuredA=state.responseN>=8 && state.signedResponse>.025
        ? clamp(state.signedResponse/(state.avgIntervalMs/1000),.28,1.5) : .6;
      // WAFlash screenshots show the strongest action/pose association roughly
      // 2-3 frames later (about 100 ms per frame). A bounded additional horizon
      // is an experimental compensation, not a measured physical delay.
      // Absent/zero latencyCompensationMs exactly preserves the prior equation.
      const latencyExtraS=clamp(normal(settings.latencyCompensationMs,0),0,120)/1000;
      const latencyS=clamp(
        (state.avgIntervalMs/1000)*(.45+.25*damping)+latencyExtraS,.07,.30);
      const stopping=sign(speed)*Math.min(speed*speed/(2*measuredA),.16);
      const projected=err+speed*latencyS+stopping;
      const gainFactor=clamp(gain/11,.55,1.7);
      const deadzone=clamp(.036/Math.sqrt(gainFactor),.024,.06);
      const urgent=Math.abs(err)>.24 || Math.abs(projected)>.22;
      let logical=Math.abs(projected)>deadzone ? -sign(projected) : 0;
      const requestedAction=inverse ? -logical : logical;
      let coast=false,cooldown=false;
      if(!urgent && sign(err)!==0 && sign(speed)===-sign(err) &&
         Math.abs(speed)>.085 && Math.abs(err)<.13 &&
         Math.abs(projected)<.08){logical=0;coast=true;state.coasts++;}
      const physical= inverse ? -logical : logical;
      let action=physical;
      let reversalBrake=false;
      let crossingBrake=false;
      if(action && state.lastNonzero && action!==state.lastNonzero &&
        t-state.lastNonzeroAt<320 && !urgent){
        // In the distance strategy, let a short pulse brake measured motion
        // when the projected stopping point is beyond a safe torso lean.
        const brakeLimit=settings.reversalBrakeLimit;
        reversalBrake=Number.isFinite(brakeLimit) &&
          estimate.velocityMethod==='adjacent-position' && estimate.velocityDtMs<=180 &&
          Math.abs(speed)>=.18 && logical===-sign(speed) &&
          projected*sign(speed)>=brakeLimit;
        // Geometry can corroborate a crossing even when a large jump makes its speed unreliable.
        crossingBrake=estimate.velocityFallback==='jump' && crossingDirection!==0 && logical===-crossingDirection;
        if(!reversalBrake&&!crossingBrake){action=0;cooldown=true;state.flipsAvoided++;}
      }
      if(action===0)state.neutralCount++;
      else {state.lastNonzero=action;state.lastNonzeroAt=t;}
      const normalHoldMs=action===0?0:Math.round(clamp(
        (20+Math.min(Math.abs(projected),.18)*245)*gainFactor,
        20,82));
      const unshapedHoldMs=reversalBrake
        ? Math.min(normalHoldMs,Math.round(clamp(Math.abs(speed)/.008,20,32)))
        : normalHoldMs;
      let holdMs=crossingBrake ? Math.min(normalHoldMs,24) : unshapedHoldMs;
      if(settings.centerDamping && action && logical===-sign(speed) &&
        estimate.velocityMethod==='adjacent-position' && estimate.velocityDtMs<=180 &&
        Math.abs(err)<=.045 && Math.abs(speed)>=.18){
        // Aim for a slow approach to upright. Near the target, a saturated
        // forecast should not force a full pulse to reverse the motion.
        const approachSpeed=-2*err;
        const speedToRemove=(speed-approachSpeed)*sign(speed);
        const speedPerMs=logical<0 ? .008 : .010;
        holdMs=Math.min(holdMs,Math.round(clamp(speedToRemove/speedPerMs,20,35)));
      }
      const result={controllerVersion:'v0.9.1',...estimate,action,holdMs,err,speed,forecast:projected,
        projected,deadzone,stopping,urgent,requestedAction,latencyMs:Math.round(latencyS*1000),
        estimatedAcceleration:+measuredA.toFixed(3),coast,cooldown,reversalBrake,
        crossingBrake:crossingBrake || undefined,
        unshapedHoldMs:!crossingBrake && holdMs<unshapedHoldMs ? unshapedHoldMs : undefined,
        observedDeltaV:deltaV,responseAlignment:aligned,responseSamples:state.responseN,
        meanSignedResponse:state.responseN?+state.signedResponse.toFixed(4):null,
        observedInputAction:inputAction,observedInputMs:inputMs,
        inputLatencyMs,frameIntervalMs:Math.round(state.avgIntervalMs),
        flipsAvoided:state.flipsAvoided,neutralCount:state.neutralCount,
        quality};
      state.last={t,pos,y,speed:learningSpeed,quality};
      state.lastDecision=result;
      return result;
    }
    function summary(){return {controllerVersion:'v0.9.1',responseSamples:state.responseN,
      signedResponse:+state.signedResponse.toFixed(4),
      responseAligned:state.responseAligned,flipsAvoided:state.flipsAvoided,
      coastDecisions:state.coasts,neutralDecisions:state.neutralCount,
      frameIntervalMs:Math.round(state.avgIntervalMs)};}
    return {step,summary};
  }
  globalThis.__storkAutopilotFixedCore={create};
})();


// Adapter from the WAFlash tracker (normalized x/y, timestamp) to the
// fixed controller's observation contract. No control equation is changed.
(() => {
  'use strict';
  const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
  // The fixed controller equations stay untouched. Its normalized horizontal
  // target is game-specific: WAFlash's upright/ready pose centers the round
  // head near 0.54, while a target from a different stork graphic biases it.
  // This 0.54 value is a starting calibration, not a measured long-run optimum.
  // Head and body position processing remain unchanged. Only the WAFlash
  // prediction horizon is extended by a conservative 100 ms.
  const settings=Object.freeze({gain:8,damping:1.1,center:0.54,invert:false,
    latencyCompensationMs:100});
  // The torso adapter maps a 0.45 rad lean to 0.0765 normalized units.
  const distanceSettings=Object.freeze({...settings,reversalBrakeLimit:.45*.17});
  const dampingSettings=Object.freeze({...distanceSettings,centerDamping:true});
  function create({ earlyBrake=false, centerDamping=false }={}) {
    const core=globalThis.__storkAutopilotFixedCore.create();
    const preset=centerDamping ? dampingSettings : earlyBrake ? distanceSettings : settings;
    let last=null;
    let velocity=0;
    let observationGap=false;
    function step(head,capturedAt,lastInput=null,crossingDirection=0) {
      if(!head || !Number.isFinite(head.x) || !Number.isFinite(capturedAt) ||
         head.x<0 || head.x>1) throw new Error('Invalid head observation');
      const dt=last ? clamp((capturedAt-last.time)/1000,.03,.4) : .1;
      if(last){
        const dx=clamp((head.x-last.x)/dt,-1.1,1.1);
        velocity=velocity*.68+dx*.32;
      }
      last={x:head.x,time:capturedAt};
      // The tracker already validates the head's outline and eye. Encode
      // that accepted observation as quality=3 for the policy's reliability
      // threshold; it is not a measured confidence value.
      const result=core.step({
        t:capturedAt,x:head.x,y:head.y,stageLeft:0,stageWidth:1,
        velocity,quality:3,observationGap,crossingDirection,lastInput:observationGap ? null : lastInput,settings:preset
      });
      observationGap=false;
      return result;
    }
    function missing(){
      // A reacquired point starts a new velocity baseline. A pulse that
      // straddles the gap has no observed pre/post velocity pair.
      last=null;
      velocity=0;
      observationGap=true;
    }
    return {step,missing,summary:core.summary};
  }
  globalThis.__storkAutopilotCore={create,settings};
})();
