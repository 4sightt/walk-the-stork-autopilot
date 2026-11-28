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
      if (ratio < 0.68 || ratio > 2.1) continue;
      const centerX = (r.left + r.width / 2) / vw, centerY = (r.top + r.height / 2) / vh;
      const square = Math.min(r.width, r.height);
      const score = square / 140 + (['IFRAME','CANVAS','RUFFLE-PLAYER','EMBED','OBJECT'].includes(el.tagName) ? 4 : 0)
        + (/game|flash|player|ruffle|stork/.test(marker) ? 2 : 0)
        - Math.abs(Math.log(ratio)) * 5 - Math.abs(centerX - 0.5) - Math.abs(centerY - 0.46);
      if (!best || score > best.score) {
        // The Flash content is square. Account for possible letterboxing.
        const s = square;
        best = {rect: {left:r.left + (r.width-s)/2, top:r.top + (r.height-s)/2, width:s, height:s},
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
      const y1 = Math.min(height-1, top+sh*.81, local ? lastY+sh*.21 : Infinity);
      const offsets = [];
      for (let j=0;j<16;j++) {
        const a = j*Math.PI/8;
        offsets.push([Math.cos(a),Math.sin(a)]);
      }
      const radii = [0.025,0.03,0.035,0.04].map(f => sw*f).filter(r => r >= 4.5);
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
            const proximity = previous ? Math.hypot((x-lastX)/sw,(y-lastY)/sh) : Math.hypot((x-left)/sw-.61,(y-top)/sh-.44);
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
  globalThis.__storkAutopilotVision = {discoverStage, detectHead};
})();