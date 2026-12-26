/** The sidebar list's slides (AciraSidebar useFlip), the two numbers a change made while rows still slide needs (14.1, tester 21 Nov: "the list jumps").
 *  Until 14.1 such a change stood every row in its place at once; now the slides carry on, and a row that leaves mid-slide leaves from where it was drawn. Pure. */

/** How far from its layout place a row is drawn while its slide (keyframes translateY(from) -> none) runs: `progress` is the slide's eased progress
 *  (getComputedTiming().progress). A slide that is not running, or not started, draws the row at its place. */
export const slideOffset=(slide:{from:number;playState:string;progress:number|null|undefined}|undefined):number=>
 !slide||slide.playState!=='running'||typeof slide.progress!=='number'?0:slide.from*(1-slide.progress);

/** How far the leaving rows' clip closes from the bottom: as far as the first row below them travels up (its `from`), so the clip's bottom edge and that
 *  row's top stay together on every frame (a row that was still sliding down travels more than one row's height). With nothing below moving up, the
 *  old rule: the largest slide (`slide`) up to the pictures' height, else the whole height (`span`). `leaving` are the leaving rows' layout boxes. */
export function clipTravel(leaving:readonly {top:number;height:number}[],moves:readonly {dy:number;was:number;from:number}[],slide:number,span:number):number{
 const lowest=Math.max(...leaving.map(item=>item.top+item.height));
 const follower=moves.filter(move=>move.dy>0&&move.was>=lowest-.5).sort((a,b)=>a.was-b.was)[0];
 return follower?follower.from:slide>0?Math.min(slide,span):span;
}

/** 14.10: whether a leaving row's place is taken at once by a row that arrives in it. Closing the last tab opens a fresh New Tab in the very slot (and five quick
 *  closes end there): nothing below moves, so the clip never closes in time and the closed row's picture faded over the new row's title for the whole fade (two
 *  titles at once; with a burst, an empty-looking plate, then the title at its top edge). `was` is the picture's box (its layout place plus the offset it was drawn at),
 *  `arrivals` the arriving rows' layout tops. */
export const slotTaken=(was:{top:number;height:number},arrivals:readonly {top:number}[]):boolean=>arrivals.some(item=>Math.abs(item.top-was.top)<was.height/2);
/** The share of the spring a picture whose slot is taken still shows for (a quick fade, no rise): the new row's content comes down into the slot meanwhile. */
export const TAKEN_SHARE=.2;

/** 14.10 (motion hunt): two rows that slide through each other (pinning or unpinning a tab swaps it with "New tab"; a tab moved past its neighbours) were drawn in one place for
 * most of the slide, the one's title inside the other's plate. `crossTimes` follows both slides (each from `from` px off its place to its place `top`, after its own `delay`, on one
 * easing) and returns the span of time, in ms from the start, in which they cover each other by more than a quarter of a row; `null` if they never do. `dipKeys` is the opacity of the
 * row that gives way over that span (as shares of the whole run, on a linear timeline): gone while they cover each other, back in full outside it. */
export type Slide={from:number;top:number;delay:number};
export const easeOf=(curve:string):((progress:number)=>number)=>{
 const points=(curve.match(/-?\d*\.?\d+/g)||[]).map(Number);
 if(!curve.startsWith('linear(')||points.length<2)return progress=>Math.min(1,Math.max(0,progress));
 return progress=>{const x=Math.min(1,Math.max(0,progress))*(points.length-1),i=Math.min(points.length-2,Math.floor(x));return points[i]+(points[i+1]-points[i])*(x-i);};
};
export const crossTimes=(a:Slide,b:Slide,duration:number,ease:(progress:number)=>number,height:number):[number,number]|null=>{
 const reach=height*.75,end=duration+Math.max(a.delay,b.delay),at=(slide:Slide,time:number)=>slide.top+slide.from*(1-ease((time-slide.delay)/duration));
 let first=-1,last=-1;const steps=80;
 for(let i=0;i<=steps;i++){const time=end*i/steps;if(Math.abs(at(a,time)-at(b,time))<reach){if(first<0)first=time;last=time;}}
 return first<0||last-first<end*.02?null:[first,last];
};
export const DIP_EDGE=.06;
/** Only rows that dwell on each other dip (a swap, the row the moving plate settles on: about a third of the slide); a row the plate only passes covers it for two or three
 * frames, and dipping every row of a long move blinked them all out at once. */
export const DIP_MIN=.15;
export const dwells=(span:[number,number]|null,duration:number):span is [number,number]=>!!span&&span[1]-span[0]>=duration*DIP_MIN;
/** 14.10: a row that slides past two or more others (a tab pinned from low in the list, a tab moved far) was drawn inside each of them in turn, one icon or title over the
 * other for two or three frames a row. It fades for that stretch instead (from its first pass to its last); the rows it passes stay as they are. */
export const PASS_MIN=2;
export const passSpan=(spans:readonly (readonly [number,number])[]):[number,number]|null=>spans.length<PASS_MIN?null:[Math.min(...spans.map(span=>span[0])),Math.max(...spans.map(span=>span[1]))];
export const dipKeys=([from,to]:[number,number]):Keyframe[]=>{
 const out=Math.max(Math.min(from,1-2*DIP_EDGE),DIP_EDGE),back=Math.max(Math.min(to,1-DIP_EDGE),out);
 return [{opacity:1,offset:0},{opacity:1,offset:out-DIP_EDGE},{opacity:0,offset:out},{opacity:0,offset:back},{opacity:1,offset:Math.min(1,back+DIP_EDGE)},{opacity:1,offset:1}];
};
