'use strict';
// SPDX-License-Identifier: AGPL-3.0-only
// Copied from apps/desktop/acira-integration/panel-policy.cjs (Acira) so the v2 agent stack ships inside desktop/** (the legacy path is outside the packed set).
// Geometry is independent of Acira's visual design. Only the website rectangle
// is reserved; all original browser chrome and overlay placement remains owned
// by the upstream browser layout.
// Audit 99 SIDE-6: the side panel's width. `pref` = {preset: 'narrow'|'standard'|'wide' (Settings > Acira > Behaviour, behaviour.sidePanelWidth), px?: the width the person dragged it to}.
// Standard is what it always was (42% of the page, 320 to 480); a dragged width wins over the preset it was dragged under. Never under SIDE_MIN, never over SIDE_MAX, and the page beside it keeps SITE_MIN.
const SIDE_MIN=320,SIDE_MAX=720,SITE_MIN=320;
// an earlier pass (3 Dec, the team): the page's minimum is in the INTERFACE's pixels (the page is drawn at the Interface size), the panel's own minimum is in window pixels (it is its own view).
// `scale` = window pixels per interface pixel (settings.interfaceScale / 100). When the page area cannot give the page its minimum AND the panel its own, the panel lies over the page (panelOverlays) instead of crushing it.
const scaleOf=scale=>Number.isFinite(scale)&&scale>0?scale:1;
const siteMin=scale=>Math.round(SITE_MIN*scaleOf(scale));
function sideWidth(pageWidth,pref,scale=1){
 const standard=Math.min(480,Math.max(SIDE_MIN,Math.round(pageWidth*.42)));
 let width=standard;
 if(pref&&Number.isFinite(pref.px))width=pref.px;
 else if(pref&&pref.preset==='narrow')width=SIDE_MIN;
 else if(pref&&pref.preset==='wide')width=Math.min(640,Math.max(480,Math.round(pageWidth*.55)));
 return Math.max(SIDE_MIN,Math.min(Math.round(width),SIDE_MAX,pageWidth-siteMin(scale)));
}
/** True when the page area is too small to hold the page's minimum, the 6 px gap and the panel's minimum side by side: then the panel lies over the page and the page keeps its whole width. Pure. */
function panelOverlays(pageWidth,scale=1){return Number.isFinite(pageWidth)&&pageWidth-PANE_GAP<siteMin(scale)+SIDE_MIN;}
function panelBounds(page,expanded=false,pref=null,scale=1){
 if(!page||!['x','y','width','height'].every(key=>Number.isFinite(page[key]))||page.width<1||page.height<1)return null;
 const width=expanded?page.width:Math.min(Math.max(1,sideWidth(page.width,pref,scale)),page.width);
 return {x:Math.round(page.x+page.width-width),y:Math.round(page.y),width:Math.round(width),height:Math.round(page.height)};
}
// R101 UI-10 (R3): beside the side panel the page and the panel are two panes of the browser's own docked split: the browser's pane gap (SPLIT_GAP in
// src/features/split/SplitView.tsx, DOCK_GAP in desktop/side-panel-sites.cjs: 6) between them, and the frame of its sidebar card (the page-area's `margin: 0 6px 6px`,
// seamless.css) where a pane meets the window's edge. Both in window pixels.
const PANE_GAP=6,PANE_FRAME=6;
function trimForPanel(bounds,panel){
 if(!panel)return bounds;
 const right=Math.min(bounds.x+bounds.width,panel.x-PANE_GAP);
 return {...bounds,width:Math.max(1,Math.round(right-bounds.x))};
}
/** The side pane's rectangle `fraction` of the way in (1 = in place, 0 = just past the window's right edge, `windowWidth`): the pane keeps its width (its content never
 *  lays out again while it moves) and is uncovered from the docked edge, as the browser's DevTools dock is. Pure. */
function slideRect(rect,fraction,windowWidth){
 if(!rect)return rect;
 const f=Math.max(0,Math.min(1,Number(fraction)||0)),travel=Math.max(0,Math.round(windowWidth)-rect.x);
 return {...rect,x:Math.round(rect.x+travel*(1-f))};
}
/** What the page card gives up beside the panel, as {left, right, bottom} cuts from the page area `page` to the trimmed card `card` (window pixels): the chrome cuts a page
 *  it draws itself (the New Tab page) by exactly this, so a drawn page and a native one are the same card. Pure. */
function paneCuts(page,card){
 if(!page||!card)return {left:0,right:0,bottom:0};
 const left=Math.max(0,Math.round(card.x-page.x)),right=Math.max(0,Math.round((page.x+page.width)-(card.x+card.width))),bottom=Math.max(0,Math.round((page.y+page.height)-(card.y+card.height)));
 return {left,right,bottom};
}
/** K24 (build 36): the side pane beside a page main is gliding (a layout switch, the sidebar's slide): `final` is the pane's place for the page's target `target`; `now` is where the page is now, `start` where its glide began.
 *  The pane keeps the gap above, beside and below that `final` has beside `target`, so at the glide's end it is exactly `final`.
 *  Only a pane that stands BESIDE the page at both ends of the glide follows it. In a window too narrow for both the pane lies over the page (panelOverlays): a glide into or out of that state keeps the one step it always had
 *  (filmed, 900 px window with the Wide sidebar: followed, the pane shrank to a sliver and grew back as the sidebar closed, and jumped 320 px the wrong way as it opened). Anything unreadable: `final`.
 *  Beta 15: `paneStart` is where the pane itself stood when the glide began (panel.cjs remembers it). With the sidebar on the RIGHT the pane's far edge moves too (it ends at the sidebar's edge,
 *  not at the window's): going back to In a sidebar the old rule took the missing room at the start for a pane lying over the page and set it at its final place at once, 228 px to the left and
 *  36 px up, over the page that was still gliding; going to Along the top it widened at once over the sidebar that was still leaving. With `paneStart` the pane's far edge travels from where it
 *  stood to where it ends on the page's own progress (the sidebar's edge and the page's edge are one line, on one clock), and "beside the page at the start" is read off the pane itself.
 *  Without it (not known) the rule is as before: the far edge where it ends, the room at the start worked out from the page. */
const GLUE_GAP_MAX=24,GLUE_ROOM=300;
function glueBeside(final,now,target,start,paneStart){
 const ok=r=>r&&[r.x,r.y,r.width,r.height].every(Number.isFinite);
 if(!ok(final)||!ok(now)||!ok(target)||!ok(start))return final;
 if(now.x===target.x&&now.y===target.y&&now.width===target.width&&now.height===target.height)return final;
 const gap=final.x-(target.x+target.width),right=final.x+final.width;
 if(gap<0||gap>GLUE_GAP_MAX)return final; // at the end the pane lies over the page (or far from it): not beside it
 let left=now.x+now.width+gap,far=right;
 if(ok(paneStart)){
  const gap0=paneStart.x-(start.x+start.width);
  if(gap0<0||gap0>GLUE_GAP_MAX)return final; // at the start the pane lay over the page (or far from it): not beside it
  // how far the page has come: by its far edge (the one the pane stands at), else by its near edge, else it only moves up or down
  const span=(target.x+target.width)-(start.x+start.width),spanNear=target.x-start.x;
  const done=Math.abs(span)>=1?((now.x+now.width)-(start.x+start.width))/span:Math.abs(spanNear)>=1?(now.x-start.x)/spanNear:1,f=Math.max(0,Math.min(1,done));
  left=now.x+now.width+gap0+(gap-gap0)*f;far=right+((paneStart.x+paneStart.width)-right)*(1-f);
 }else if(right-(start.x+start.width+gap)<GLUE_ROOM)return final; // at the start there was no room for a pane beside the page: it lay over it
 if(far-left<40)return final;
 return {x:Math.round(left),y:Math.round(now.y+(final.y-target.y)),width:Math.round(far-left),height:Math.max(1,Math.round(now.height+(final.height-target.height)))};
}
/** Beta 15 (K24 follow-up): does a page that main is gliding still reach under the side pane? `page`: where the page's view is now, `pane`: where the pane's view is.
 *  True while the page's far edge is past the pane's near edge (the pane stands at the window's right; a 1 px tolerance for rounding). Anything unreadable: false. Pure. */
function pageLiesUnder(page,pane){
 const ok=r=>r&&[r.x,r.y,r.width,r.height].every(Number.isFinite);
 if(!ok(page)||!ok(pane))return false;
 return page.x+page.width>pane.x+1&&page.x<pane.x+pane.width&&page.y<pane.y+pane.height&&page.y+page.height>pane.y;
}
module.exports={pageLiesUnder,glueBeside,panelBounds,panelOverlays,trimForPanel,sideWidth,slideRect,paneCuts,SIDE_MIN,SIDE_MAX,SITE_MIN,PANE_GAP,PANE_FRAME};
