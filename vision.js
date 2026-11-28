// Pixel-only bird-head tracking for a 1:1 Flash stage. No game internals.
(() => {
  'use strict';
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function discoverStage() {
    const vw = innerWidth, vh = innerHeight;
    const selectors = 'iframe,ruffle-player,canvas,embed,object,[id*="game"],[class*="game"],[id*="flash"],[class*="flash"]';
    let best = null;
    for (const el of document.querySelectorAll(selectors)) {
      const r = el.getBoundingClientRect();
      if (r.width < 250 || r.height < 250 || r.width > vw * 1.1 || r.height > vh * 1.1) continue;
      if (r.right < 160 || r.bottom < 120 || r.left > vw - 160 || r.top > vh - 120) continue;
      const css = getComputedStyle(el);
      if (css.display === 'none' || css.visibility === 'hidden' || Number(css.opacity) === 0) continue;
      const marker = (el.id + ' ' + (typeof el.className === 'string' ? el.className : '') + ' ' + (el.getAttribute('src') || '')).toLowerCase();
      if (/advert|adsby|doubleclick|googlesyndication/.test(marker)) continue;
      const ratio = r.width / r.height;
      if (ratio < 1.5 || ratio > 2.05) continue;
      const centerX = (r.left + r.width / 2) / vw, centerY = (r.top + r.height / 2) / vh;
      // The Waflash player is a wide rectangular stage, not a square.
      const score = Math.min(r.width, r.height) / 140
        + (['IFRAME','CANVAS','RUFFLE-PLAYER','EMBED','OBJECT'].includes(el.tagName) ? 4 : 0)
        + (/game|flash|player|ruffle|stork/.test(marker) ? 2 : 0)
        - Math.abs(Math.log(ratio / 1.84)) * 7
        - Math.abs(centerX - 0.5) - Math.abs(centerY - 0.46);
      if (!best || score > best.score) {
        best = {rect: {left:r.left, top:r.top, width:r.width, height:r.height},
          element:el, score};
      }
    }
    return best;
  }

  function detectHead(image, width, height, rect, viewport, previous) {
    if (!rect || !image || !image.data || !viewport.width || !viewport.height) return null;
    const sx = width / viewport.width, sy = height / viewport.height;
    const left = rect.left * sx, top = rect.top * sy;
    const sw = rect.width * sx, sh = rect.height * sy;
    if (sw < 130 || sh < 130) return null;
    const px = image.data;
    const dark = (x,y) => {
      x = Math.round(x); y = Math.round(y);
      if (x < 0 || y < 0 || x >= width || y >= height) return false;
      const i = 4*(y*width+x);
      return px[i] < 98 && px[i+1] < 98 && px[i+2] < 98;
    };
    const bright = (x,y) => {
      x = Math.round(x); y = Math.round(y);
      if (x < 0 || y < 0 || x >= width || y >= height) return false;
      const i = 4*(y*width+x);
      return px[i] > 165 && px[i+1] > 165 && px[i+2] > 165;
    };
    const scan = (local) => {
      const pad = 0.09 * sw;
      const lastX = previous?.x * sx, lastY = previous?.y * sy;
      const x0 = Math.max(0, left+pad, local ? lastX-sw*.19 : -Infinity);
      const x1 = Math.min(width-1, left+sw-pad, local ? lastX+sw*.19 : Infinity);
      const y0 = Math.max(0, top+sh*.18, local ? lastY-sh*.21 : -Infinity);
      const y1 = Math.min(height-1, top+sh*.78, local ? lastY+sh*.21 : Infinity);
      const offsets = [];
      for (let j=0;j<16;j++) {
        const a = j*Math.PI/8;
        offsets.push([Math.cos(a),Math.sin(a)]);
      }
      const radii = [0.023,0.028,0.033,0.038].map(f => Math.min(sw,sh)*f).filter(r => r >= 4.5);
      let best = null;
      const step = local ? 2 : 3;
      for (let y=Math.ceil(y0);y<y1;y+=step) {
        for (let x=Math.ceil(x0);x<x1;x+=step) {
          if (!bright(x,y)) continue;
          for (const radius of radii) {
            if (!bright(x-radius*.35,y) || !bright(x+radius*.35,y)) continue;
            let hits = 0;
            for (const [cx,cy] of offsets) {
              const rx = cx*radius, ry=cy*radius;
              if (dark(x+rx,y+ry) ||
                  dark(x+cx*(radius-1.5),y+cy*(radius-1.5)) ||
                  dark(x+cx*(radius+1.5),y+cy*(radius+1.5))) hits++;
            }
            if (hits < 12) continue;
            const proximity = previous ? Math.hypot((x-lastX)/sw,(y-lastY)/sh) : Math.hypot((x-left)/sw-.44,(y-top)/sh-.47);
            const score = hits / 16 * 5 - proximity * (previous ? 1.5 : 0.4);
            if (!best || score > best.score) best = {x:x/sx,y:y/sy,
              score:3+(hits-12)*.18, ringHits:hits};
          }
        }
      }
      return best;
    };
    return (previous && scan(true)) || scan(false);
  }

  // Screen-only detection of the game's specific end overlay (score / TRY AGAIN / QUIT).
  // Text is rendered inside Flash, so HTML DOM text queries cannot detect it.
  function gameOverVisible(image, width, height, rect, viewport) {
    if (!image?.data || !rect || !viewport?.width || !viewport?.height) return false;
    const sx = width / viewport.width, sy = height / viewport.height;
    const zones = [
      [.66,.125,.79,.19], // TRY AGAIN, upper option
      [.68,.205,.75,.26], // QUIT, lower option
      [.45,.06,.64,.30],  // large distance display
      [.20,.08,.35,.22]   // whitespace guard
    ];
    const stats = zones.map(([x0,y0,x1,y1])=>{
      const left = Math.max(0,Math.floor((rect.left+rect.width*x0)*sx));
      const right = Math.min(width,Math.ceil((rect.left+rect.width*x1)*sx));
      const top = Math.max(0,Math.floor((rect.top+rect.height*y0)*sy));
      const bottom = Math.min(height,Math.ceil((rect.top+rect.height*y1)*sy));
      let samples=0, dark=0, white=0;
      for(let y=top;y<bottom;y+=3)for(let x=left;x<right;x+=3){
        const i=4*(y*width+x),p=image.data;
        const hi=Math.max(p[i],p[i+1],p[i+2]);
        const lo=Math.min(p[i],p[i+1],p[i+2]);
        samples++;
        if(hi<100)dark++;
        if(lo>225)white++;
      }
      return samples ? {dark:dark/samples,white:white/samples} : {dark:0,white:0};
    });
    const [tryAgain,quit,score,blank]=stats;
    return tryAgain.dark>.035 && tryAgain.dark<.27 && tryAgain.white>.65
      && quit.dark>.025 && quit.dark<.28 && quit.white>.62
      && score.dark>.055 && score.white>.60
      && blank.dark<.012 && blank.white>.9;
  }
  globalThis.__storkAutopilotVision = {discoverStage, detectHead, gameOverVisible};
})();