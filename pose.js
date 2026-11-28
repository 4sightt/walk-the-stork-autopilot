// Optional WAFlash body-relative observation. No network or game internals.
// This module does not modify the retained fixed balance-controller equations.
(() => {
  'use strict';
  const W = 480, H = 300;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const dark = (data, pixel) => data[pixel] < 75 && data[pixel+1] < 75 && data[pixel+2] < 75;
  const white = (data, pixel) =>
    data[pixel] >= 185 && data[pixel+1] >= 185 && data[pixel+2] >= 185;

  // Find a large, enclosed white torso region, below and near a positively
  // identified head. A garden background or sky region reaches an ROI edge
  // and is rejected; fences are too grey / thin and are also rejected.
  function detectBody(image, head, previous = null) {
    if (!image?.data || image.data.length !== W*H*4 ||
        !Number.isFinite(head?.x) || !Number.isFinite(head?.y)) return null;
    const hx = head.x * W, hy = head.y * H, data = image.data;
    const left = clamp(Math.floor(hx - 160), 2, W-3);
    const right = clamp(Math.ceil(hx + 70), left+1, W-2);
    const top = clamp(Math.floor(hy + 10), 2, H-3);
    const bottom = clamp(Math.ceil(hy + 127), top+1, H-2);
    if (bottom-top < 27 || right-left < 30) return null;

    const visited = new Uint8Array(W*H);
    const queue = new Int32Array((right-left)*(bottom-top));
    // The border of the search ROI remains marked as visited; this also
    // ensures flood-fill neighbour reads cannot escape the bounded area.
    visited.fill(1);
    for (let y=top; y<bottom; y++) {
      for (let x=left; x<right; x++) {
        const id=y*W+x;
        if (!dark(data,id*4)) visited[id]=0;
      }
    }
    let best=null;
    for (let y=top+1; y<bottom-1; y++) {
      for (let x=left+1; x<right-1; x++) {
        const seed=y*W+x;
        if (visited[seed]) continue;
        visited[seed]=1;
        queue[0]=seed;
        let count=1, minX=x,maxX=x,minY=y,maxY=y,whiteCount=0;
        let sumX=0,sumY=0;
        for(let i=0;i<count;i++){
          const p=queue[i], cy=Math.floor(p/W), cx=p-cy*W;
          minX=Math.min(minX,cx);maxX=Math.max(maxX,cx);
          minY=Math.min(minY,cy);maxY=Math.max(maxY,cy);
          sumX+=cx;sumY+=cy;
          if(white(data,p*4))whiteCount++;
          for(const n of [p-1,p+1,p-W,p+W]){
            if(visited[n])continue;
            visited[n]=1;
            queue[count++]=n;
          }
        }
        const bw=maxX-minX+1,bh=maxY-minY+1;
        const density=count/(bw*bh), light=whiteCount/count;
        if(minX<=left+1||maxX>=right-2||minY<=top+1||maxY>=bottom-2 ||
           bw<27||bw>125||bh<17||bh>78||bw/bh<1.05||bw/bh>4.5||
           count<380||count>5600||density<.48||light<.73)continue;
        const bx=sumX/count, by=sumY/count;
        const xDist=(hx-bx)/W, yDist=(by-hy)/H;
        if(yDist<.055||yDist>.41||xDist<-.24||xDist>.40)continue;
        const shift=previous?Math.hypot((bx/W-previous.x), (by/H-previous.y)):0;
        if(previous&&shift>.105)continue;
        // Body near (head.x - 0.09, head.y + 0.18) is a ranking prior,
        // not a hard-coded balance centre. Temporal continuity dominates.
        const prior=Math.hypot((xDist-.09)*2,(yDist-.18)*1.5);
        const score=light+density*.2-prior*.6-shift*3;
        if(!best||score>best.score)best={
          x:bx/W,y:by/H,score,light,density,
          box:{x:minX,y:minY,width:bw,height:bh}
        };
      }
    }
    return best;
  }

  function createPoseTracker() {
    let previous=null, angleSamples=[], reference=null, lastAt=null;
    let misses=0, accepted=0;
    // A reference is established once per game. A temporary loss of the
    // torso must never redefine the control target mid-run: diagnostic runs
    // showed the reference jumping after reacquisition.
    function invalidateTracking(){
      previous=null;
      lastAt=null;
      if(reference===null)angleSamples=[];
    }
    function reset(){
      previous=null;angleSamples=[];reference=null;lastAt=null;
      misses=0;accepted=0;
    }
    function missing(){
      misses++;
      if(misses===3)invalidateTracking();
    }
    function recheckHead(image, head, capturedAt, diagnostics) {
      // Need the immediately preceding calibrated torso and a credible upright
      // geometry. Keep this exception narrower than ordinary pose tracking.
      const dt = capturedAt - lastAt;
      const reject = reason => {
        if (diagnostics) diagnostics.headBodyCheck = reason;
        return null;
      };
      if (reference === null || misses || !previous || dt < 65 || dt > 120 ||
          previous.score < .8 || previous.light < .8 || previous.density < .55 || head.y > .61) return reject('ineligible');
      const body = detectBody(image, head, previous);
      if (!body) return reject('body-not-confirmed');
      if (body.score < .8 || body.light < .8 || body.density < .55) return reject('body-confidence');
      if (Math.hypot(body.x - previous.x, body.y - previous.y) > .028 ||
          ['width', 'height'].some(key => {
            const ratio = body.box[key] / previous.box[key];
            return ratio < .72 || ratio > 1.35;
          })) return reject('body-continuity');
      const vertical = body.y - head.y;
      const angle = Math.atan2((head.x - body.x) * W, vertical * H);
      return vertical >= .12 && vertical <= .30 && Math.abs(angle) <= .95 &&
        Math.abs(angle - reference) <= .65 ? body : reject('relative-geometry');
    }
    function observe(image,head,capturedAt,verifiedBody) {
      if(!Number.isFinite(capturedAt)||!Number.isFinite(head?.x)){
        missing();return null;
      }
      const body=verifiedBody ?? detectBody(image,head,previous);
      if(!body){
        missing();return null;
      }
      const dy=(body.y-head.y)*H,dx=(head.x-body.x)*W;
      if(dy<17||dy>130){
        missing();return null;
      }
      const angle=Math.atan2(dx,dy);
      if(Math.abs(angle)>1.5){
        missing();return null;
      }
      if(lastAt!==null && (capturedAt<=lastAt || capturedAt-lastAt>450)){
        // A time discontinuity invalidates velocity/temporal tracking, not
        // the calibrated neutral pose. The controller receives a gap flag.
        invalidateTracking();
      }
      lastAt=capturedAt;
      previous=body;
      misses=0;
      accepted++;
      if(reference===null){
        angleSamples.push(angle);
        if(angleSamples.length>6)angleSamples.shift();
        if(angleSamples.length===6){
          const arr=[...angleSamples].sort((a,b)=>a-b);
          if(arr[5]-arr[0]<.75)reference=(arr[2]+arr[3])/2;
        }
      }
      const calibrated=reference!==null;
      // Map angular deviation into the same normalized scalar interface
      // expected by the unchanged controller. The previous absolute head-X
      // policy remains a separate, immediately available fallback.
      const pseudoX=calibrated?clamp(.54+(angle-reference)*.17,.08,.92):null;
      return {
        body,angle,reference,calibrated,signal:calibrated?{x:pseudoX,y:head.y}:null,
        accepted,score:body.score
      };
    }
    return {observe,missing,reset,recheckHead};
  }

  globalThis.__storkAutopilotPose={detectBody,createPoseTracker};
})();
