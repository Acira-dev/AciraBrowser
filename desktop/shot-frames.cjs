'use strict';
// 15.1: what a full-page picture taken from the top of the page would miss.
//  - Frames of other sites. Such a frame runs in its own process, and the engine draws it only while the page is really scrolled to it: every one further down was an empty box. Here the page,
//    under its cover, is scrolled to each of them, the frame gets a moment to draw, and the window is taken there; page-capture.cjs puts those frames into the picture once the page is back at
//    the top. A page without such frames costs one look at its frames and nothing else.
//  - Parts the page itself leaves undrawn while they are far from its window (content-visibility: auto).
//  - A bar that is still moving after the last scroll: taken in several pieces meanwhile, a line comes twice in one place and is lost in another.
const FRAME_MS=1200,ALL_MS=12000;   // how long one stop waits for its frames, and all stops together: a frame that never loads must not hold the picture
const KEEP="Symbol.for('acira.screenshot.frames')",BAR='data-acira-shot-bar',FAR='data-acira-shot-far';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
/** Runs in the page: what a scroll set moving has come to rest. */
const SETTLED=`await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));await Promise.race([Promise.allSettled(document.getAnimations().filter(a=>a instanceof CSSTransition).map(a=>a.finished)),new Promise(r=>setTimeout(r,900))]);`;
const RECTS=`window[${KEEP}].map(el=>{const r=el.getBoundingClientRect();return {x:r.left,y:r.top,w:r.width,h:r.height};})`;   // in the window
/** The page's frames (a shadow tree's too) that are not whole on screen, kept for the stops; `n`: which of the page's child frames each is, -1 when that cannot be told. The page is at its top: a
 *  place in the window is a place in the page. */
const LIST=`(()=>{const kept=[],walk=root=>{for(const el of root.querySelectorAll('*')){if(el.shadowRoot)walk(el.shadowRoot);if(el.localName!=='iframe')continue;const r=el.getBoundingClientRect();if(r.width>=24&&r.height>=24&&!(r.top>=0&&r.left>=0&&r.bottom<=innerHeight&&r.right<=innerWidth)&&el.checkVisibility({opacityProperty:true,visibilityProperty:true}))kept.push(el);}};walk(document);window[${KEEP}]=kept;
  const child=el=>{for(let i=0;i<length;i++)if(window[i]===el.contentWindow)return i;return -1;},far=el=>{let doc=null;try{doc=el.contentDocument;}catch{}return !doc||[...doc.querySelectorAll('iframe')].some(far);};
  const at=${RECTS};return {count:length,width:innerWidth,height:innerHeight,frames:kept.map((el,i)=>({...at[i],n:child(el),far:far(el)}))};})()`;
/** Marks what stays in place while the page scrolls (fixed, sticky); with `holding`, not one that holds a kept frame. Returns the height of each wide one at the top of the page, 0 for the others. */
const MARK=holding=>`(()=>{const kept=${!!holding}&&window[${KEEP}]||[],bars=[];for(const el of document.querySelectorAll('*')){const p=getComputedStyle(el).position;if((p!=='fixed'&&p!=='sticky')||kept.some(frame=>el.contains(frame)))continue;
  const r=el.getBoundingClientRect();el.setAttribute('${BAR}',bars.length);bars.push(p==='sticky'&&r.top<innerHeight&&r.width>innerWidth/2?r.height:0);}return {bars,over:innerWidth===document.documentElement.clientWidth};})()`;
/** Runs in a frame: answers once it has loaded and drawn twice. A frame that is not in view does not draw, so it answers when it comes into view. */
const DRAWN=`new Promise(done=>{const draw=()=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)));if(document.readyState==='complete')draw();else addEventListener('load',draw,{once:true});})`;

/** Null when nothing on the page needs it. */
async function findFrames({wc,inPage,now=()=>Date.now(),wait=sleep,debug=()=>{}}){
 const main=wc.mainFrame;if(!main)return null;
 const apart=frame=>frame.framesInSubtree.some(inner=>inner.processId!==main.processId);
 if(!apart(main))return null;
 const list=await inPage(LIST),children=main.frames,known=children.length===list.count;   // a frame in a shadow tree is not among window[0], window[1]…: then none can be told by its number
 const forget=()=>inPage(`delete window[${KEEP}]`).catch(()=>{});
 const frames=list.frames.map((item,index)=>({...item,index,frame:known&&item.n>=0?children[item.n]:null})).filter(item=>item.frame?apart(item.frame):item.far);
 if(!frames.length){await forget();return null;}
 const asked=new Map(),ask=frame=>{let answer=asked.get(frame);if(!answer){answer=frame.executeJavaScript(DRAWN).catch(()=>{}).finally(()=>asked.delete(frame));asked.set(frame,answer);}return answer;};
 /** The frames in the window now have drawn, or had their time. When they cannot be told from the others all are asked and as many answers waited for: only a frame in view answers. */
 async function drawn(){
  const at=await inPage(RECTS),seen=frames.filter(({index})=>{const r=at[index];return r.y<list.height&&r.y+r.h>0&&r.x<list.width&&r.x+r.w>0;});if(!seen.length)return;
  await Promise.race([wait(FRAME_MS),seen.every(item=>item.frame)?Promise.all(seen.map(item=>ask(item.frame))):new Promise(done=>{let left=seen.length;for(const frame of main.frames.filter(apart))void ask(frame).then(()=>{if(!--left)done();});})]);
  await wait(90);   // and a frame inside it, and the page that shows them both
 }
 /** Each frame's parts, a little lower than the window: what the window already shows from the top of the page is left out. `until`: the picture ends there. */
 function parts(until){
  const out=[],whole=Math.max(40,list.height-4);
  for(const item of frames){
   const from=item.x>=0&&item.x+item.w<=list.width?Math.max(0,list.height-item.y):0,to=Math.min(item.h,until-item.y);
   for(let y=from;y<to;y+=whole)out.push({item,y,h:Math.min(whole,to-y)});
  }
  return out.sort((a,b)=>a.item.y+a.y-b.item.y-b.y);
 }
 return {
  forget,drawn,
  /** One picture of the window for each stop, with the pieces of it (`cuts`, in pixels: x, y, width, height in that picture, left and top in the page's). `shoot()` takes the window. The page is
   *  back at its top afterwards. */
  async take({until,ratio,shoot}){
   const rest=parts(until),end=now()+ALL_MS,shots=[],px=v=>Math.round(v*ratio);
   if(!rest.length)return shots;
   const bars=await holdBars({wc,inPage,holding:true});
   try{
    await bars.hide();
    while(rest.length&&now()<end){
     const first=rest[0],top=first.item.y+first.y,left=first.item.x+first.item.w>list.width?first.item.x:0;
     const here=rest.filter(part=>part===first||(part.item.y+part.y+part.h<=top+list.height&&part.item.x>=left&&part.item.x+part.item.w<=left+list.width));
     for(const part of here)rest.splice(rest.indexOf(part),1);
     // A page may move when it is scrolled (its bar shrinks): then once more, to where the frame is now.
     await inPage(`(async()=>{scrollTo(${left},${top});${SETTLED}const off=window[${KEEP}][${first.item.index}].getBoundingClientRect().top+${first.y};if(Math.abs(off)>1){scrollBy(0,off);${SETTLED}}})()`);
     await drawn();
     const at=await inPage(RECTS),png=await shoot(),cuts=[];
     for(const {item,y,h} of here){
      const box=at[item.index],x=Math.max(0,px(box.x)),from=Math.max(0,px(box.y+y)),width=px(Math.min(box.x+box.w,list.width))-x,height=px(Math.min(box.y+y+Math.min(h,box.h-y),list.height))-from;
      if(width>0&&height>0)cuts.push({index:item.index,x,y:from,width,height,left:x-px(box.x),top:from-px(box.y)});
     }
     if(cuts.length)shots.push({png,cuts});
    }
    if(rest.length)debug('frames',new Error(rest.length+' parts of frames were not waited for'));
   }finally{
    await bars.show();
    await inPage(`(async()=>{scrollTo(0,0);${SETTLED}})()`).catch(()=>{});
   }
   const at=await inPage(RECTS);
   for(const {cuts} of shots)for(const cut of cuts){cut.left+=px(at[cut.index].x);cut.top+=px(at[cut.index].y);}
   return shots;
  },
 };
}

/** Bars that stay in place while the page scrolls. From now on one at the top keeps its height, so the page under it does not move when it is made smaller, and the thin scroll thumb that lies
 *  over a page is clear; hide() takes the bars off the picture; show() puts everything back. */
async function holdBars({wc,inPage,holding=false}){
 const css=[],add=async text=>{css.push(await wc.insertCSS(text,{cssOrigin:'user'}));};
 const show=async()=>{for(const key of css.splice(0))await wc.removeInsertedCSS(key).catch(()=>{});await inPage(`for(const el of document.querySelectorAll('[${BAR}]'))el.removeAttribute('${BAR}')`).catch(()=>{});};
 try{
  const {bars,over}=await inPage(MARK(holding));
  await add(`[${BAR}]{transition:none!important}${bars.map((high,i)=>high?`[${BAR}="${i}"]{box-sizing:border-box!important;height:${high}px!important;min-height:0!important;max-height:none!important}`:'').join('')}${over?'html{scrollbar-color:transparent transparent!important}body{scrollbar-color:auto!important}':''}`);
  await inPage(`(async()=>{${SETTLED}})()`);
 }catch(error){await show();throw error;}
 return {hide:()=>add(`[${BAR}]{visibility:hidden!important}`),show};
}

/** Parts a page leaves undrawn while they are far from its window are drawn until the returned function runs. Null when the page has none. */
async function drawFar({wc,inPage}){
 const undo=()=>inPage(`for(const el of document.querySelectorAll('[${FAR}]'))el.removeAttribute('${FAR}')`).catch(()=>{});
 if(!await inPage(`(()=>{let n=0;for(const el of document.querySelectorAll('*'))if(getComputedStyle(el).contentVisibility==='auto'){el.setAttribute('${FAR}','');n++;}return n;})()`))return null;
 let css;try{css=await wc.insertCSS(`[${FAR}]{content-visibility:visible!important;contain:layout style paint!important}`,{cssOrigin:'user'});await inPage(`(async()=>{${SETTLED}})()`);}catch(error){await undo();throw error;}
 return async()=>{await wc.removeInsertedCSS(css).catch(()=>{});await undo();};
}

/** Puts a piece (`cut`) of a window's picture into a slice of the page's that begins `above` pixels down. Both are {width, height, data}, four bytes a pixel in the same order. */
function lay(slice,picture,cut,above){
 const from=Math.max(0,-cut.left),width=Math.min(cut.width,picture.width-cut.x,slice.width-cut.left)-from;if(width<=0)return;
 for(let row=0;row<cut.height&&cut.y+row<picture.height;row++){
  const y=cut.top-above+row;if(y<0||y>=slice.height)continue;
  const start=((cut.y+row)*picture.width+cut.x+from)*4;picture.data.copy(slice.data,(y*slice.width+cut.left+from)*4,start,start+width*4);
 }
}
module.exports={findFrames,holdBars,drawFar,lay,SETTLED};
