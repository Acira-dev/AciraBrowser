import { useEffect,useLayoutEffect,useRef,useState,type CSSProperties,type FocusEvent,type KeyboardEvent,type PointerEvent,type RefObject,type TransitionEvent } from 'react';
import type { BrowserStyle,SearchEngine } from '../runtime/types';
import { addressIdentity, isChatPageUrl, type AddressIdentity } from '../ui/addressIdentity';
import { urlDisplay } from '../ui/urlDisplay';
import { glideGuardMs,glideLayout,hiddenPrefixLength,startsGlide,type Glide } from '../ui/addressGlide';
import '../styles/address-glide.css';
import { addressDisplayMap,hitDisplay,mapDisplayChar,mapDisplaySelection,stepAddressGesture,wordAt,type AddressGesture,type AddressGestureEffect } from '../ui/addressSelection';
import { addressBlur,afterViewBlurGrace } from '../ui/addressEdit';

import { t } from '../i18n';

/** Name of the CSS custom highlight that paints a drag over the at-rest text (styled in toolbar-controls.css). */
const DRAG_HIGHLIGHT = 'acira-address-drag';
/** How long a blur toward the suggestion overlay waits for main to hand focus back (measured well under this in the app). */
export const SUGGESTION_FOCUS_GRACE_MS = 200;
type Highlights = { set(name: string, value: unknown): void; delete(name: string): void };
const highlights = () => (globalThis as { CSS?: { highlights?: Highlights } }).CSS?.highlights;

/** Left edge of every shown URL character plus the right edge of the last (characters past the ellipsis are not
 * measured: they sit at the clip edge), and the text nodes, for painting. */
function measureDisplay(el: HTMLElement) {
  const nodes: Text[] = [], edges: number[] = [], range = document.createRange(), clipRight = el.getBoundingClientRect().right;
  for (const part of el.querySelectorAll('[data-url-part]')) for (const node of part.childNodes) if (node instanceof Text) nodes.push(node);
  let right = el.getBoundingClientRect().left;
  for (const node of nodes) for (let i = 0; i < node.length; i += 1) {
    if (right > clipRight) { edges.push(clipRight); continue; }
    range.setStart(node, i); range.setEnd(node, i + 1);
    const rect = range.getBoundingClientRect(); edges.push(rect.left); right = rect.right;
  }
  edges.push(Math.min(right, clipRight));
  return { nodes, edges, clipRight };
}

function paintDisplay(nodes: readonly Text[], a: number, b: number) {
  const registry = highlights(), Ctor = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
  if (!registry || !Ctor) return;
  const lo = Math.min(a, b), hi = Math.max(a, b);
  if (lo === hi) { registry.delete(DRAG_HIGHLIGHT); return; }
  const at = (offset: number): [Text, number] | null => {
    let seen = 0;
    for (const node of nodes) { if (offset <= seen + node.length) return [node, offset - seen]; seen += node.length; }
    return null;
  };
  const start = at(lo), end = at(hi);
  if (!start || !end) return;
  const range = document.createRange(); range.setStart(...start); range.setEnd(...end);
  registry.set(DRAG_HIGHLIGHT, new Ctor(range));
}

/** The address field (design bible §5.1): left-aligned, no motion on focus. At rest a URL reads as Inter 13 with its
 * registrable domain at full strength and the rest quieter; focusing shows the full address, selected. With the tab's
 * `title`, a page below a site's front reads `github.com / Pull requests` and the chat page `Acira / <chat title>`
 * (96 §4.1, ui/addressIdentity.ts); the full address is still what focusing shows.
 *
 * Pointer selection follows Chrome's omnibox (see `addressSelection.ts`): a click selects the whole address; a press
 * and drag on the at-rest text keeps that text (and paints the drag on it) until release, then shows the full address
 * with exactly the dragged characters selected; a double click selects the word under the first press, a triple click
 * everything. Once the field shows the full address, the pointer is left to the browser. */
export function AddressField({glide, title, inputRef, value, onChange, onFocus, onBlur, onViewBlur, edited=true, onModifiedEnter, suggestionOpen=false,popupTrigger=false,activeSuggestionId,suggestionListId='address-suggestions',onSuggestionKeyDown,onBoxKey,describedBy,keyShortcuts,onComposition,multiline=false,placeholder=t('addressfield.placeholder'),label=t('addressfield.label')}: {
  /** DI-3 the Acira box: its own keys, asked before the suggestion list's (true = handled). */onBoxKey?:(event:KeyboardEvent<HTMLInputElement>)=>boolean;describedBy?:string;keyShortcuts?:string;onComposition?:(start:boolean)=>void;/** R101 UI-14: the New Tab box in Ask Acira: the field is a textarea that grows by lines (Shift+Enter starts a new line); every handler, the blur parking and the suggestion list's keys are this field's own. */multiline?:boolean;
  /** The address text at rest sits in the middle of the field and glides to the left edge while the field is in use (and back): its time and easing (ui/addressGlide.ts). `ms` 0 places it without a glide (Reduce motion, speed Off). Left out: the text stays at the left, as ever. */glide?: Glide;
  /** The tab's own title: at rest the field names the page in it (`host / title`, `Acira / chat title`). Left out: the URL as ever. */title?: string;
  centerWithin?: string; label?: string; placeholder?: string; inputRef: RefObject<HTMLInputElement | HTMLTextAreaElement | null>; value: string; onChange: (value: string, inputType?: string) => void;
  onFocus: () => void; onBlur: (event:FocusEvent<HTMLInputElement>) => void; style: BrowserStyle; reducedMotion: boolean; speed: number;
  /** The interface's view has been without the keyboard for the suggestion list's grace while the field kept its edit (ui/addressEdit.ts): the list closes, nothing else. */onViewBlur?: () => void;
  /** The person has typed in the field (Chromium's user_input_in_progress): only then does a blur of the view keep the field as it is. Left out: always (a field that only ever shows what was typed). */edited?: boolean;
  onModifiedEnter: (value: string, newTab: boolean) => void;
  searchEngine?:SearchEngine;suggestionOpen?:boolean;popupTrigger?:boolean;activeSuggestionId?:string;suggestionListId?:string;onSuggestionKeyDown?:(event:KeyboardEvent<HTMLInputElement>)=>boolean;
}) {
  const pointer = useRef(false), focusClick = useRef<{id:number;x:number;y:number;moved:boolean}|null>(null);
  const [focused, setFocused] = useState(false), [keyboard, setKeyboard] = useState(false), [holding, setHolding] = useState(false);
  const displayRef = useRef<HTMLSpanElement>(null), gesture = useRef<AddressGesture>({kind:'idle'}), held = useRef(false), swallowMouse = useRef(false);
  const measured = useRef<ReturnType<typeof measureDisplay>|null>(null);
  // The glide (ui/addressGlide.ts). `aligned` is where the text is headed: at the left (the field is in use) or in the middle. A press that
  // holds the at-rest text for a drag leaves it in the middle until release. A change of it starts a glide, and for its length the at-rest
  // layer stays mounted and cross-fades with the input's own text (address-glide.css reads one number, --af-p, for both and for the move).
  const aligned = focused && !holding, fieldRef = useRef<HTMLDivElement>(null), rulerRef = useRef<HTMLSpanElement>(null);
  const [wasAligned, setWasAligned] = useState(aligned), [glideOn, setGlideOn] = useState(false);
  if (wasAligned !== aligned) { setWasAligned(aligned); setGlideOn(startsGlide(wasAligned, aligned, glide)); }
  useEffect(() => {
    if (!glideOn || !glide) return;
    const guard = window.setTimeout(() => setGlideOn(false), glideGuardMs(glide)); // the end of the transition ends it; this is for a window that never paints
    return () => window.clearTimeout(guard);
  }, [glideOn, wasAligned, glide?.ms]);
  // Only the chat page is named in the agent's words (`Acira / <chat title>`); every other page shows the browser's own display, exactly as upstream.
  const display: AddressIdentity | null = !focused || holding || glideOn ? (isChatPageUrl(value) ? addressIdentity(value, title) : urlDisplay(value)) : null;
  // Named (a title or the chat page): the shown characters are not the address's, so a press selects the whole address instead of a dragged range.
  const named = display ? display.title !== undefined || display.brand !== undefined : false;
  // Where the middle is: measured here (the text's width in the field's own font), applied as CSS numbers on the field.
  const shownKey = display ? display.prefix + display.domain + display.rest + display.insecure + (display.title ?? '') : '';
  useLayoutEffect(() => {
    const field = fieldRef.current, ruler = rulerRef.current, input = inputRef.current;
    if (!glide || !field || !ruler || !input) return;
    let sized = '';
    const measure = () => {
      sized = field.clientWidth + 'x' + field.clientHeight;
      const shown = displayRef.current; let textWidth: number;
      if (shown) { const range = document.createRange(); range.selectNodeContents(shown); textWidth = range.getBoundingClientRect().width; }
      else if (!aligned) { ruler.textContent = value || placeholder; textWidth = ruler.getBoundingClientRect().width; }
      else return; // in use and nothing at rest to place: the text is at the left
      const map = shown ? addressDisplayMap(input.value) : null, hidden = map ? hiddenPrefixLength(map.index) : 0;
      let hiddenWidth = 0; if (hidden > 0) { ruler.textContent = input.value.slice(0, hidden); hiddenWidth = ruler.getBoundingClientRect().width; }
      const layout = glideLayout({ fieldWidth: field.clientWidth, textWidth, hiddenPrefixWidth: hiddenWidth });
      field.style.setProperty('--af-center', layout.center + 'px'); field.style.setProperty('--af-pre', layout.pre + 'px');
      field.toggleAttribute('data-glidable', layout.glides); // no text to move: it swaps at once
    };
    measure();
    // A ResizeObserver reports once when it starts watching, with the size measure() has just read: measuring again then repeated the same reads and writes (and a second style flush) on every tab switch.
    const watch = new ResizeObserver(() => { if (field.clientWidth + 'x' + field.clientHeight !== sized) measure(); }); watch.observe(field);
    document.fonts?.addEventListener('loadingdone', measure); // the first measure may come before Inter has loaded
    return () => { watch.disconnect(); document.fonts?.removeEventListener('loadingdone', measure); };
  }, [!!glide, value, placeholder, aligned, shownKey]);

  // A blur that may not be the end of the edit: the field is still the document's focused element (ui/addressEdit.ts). `view`: only the
  // interface's view lost the keyboard; the edit, its text and its selection wait for the focus to come back, however long that takes.
  const parked = useRef<{start:number|null;end:number|null;direction:'forward'|'backward'|'none'|null;timer:number;event:FocusEvent<HTMLInputElement>;view:boolean}|null>(null);
  useEffect(() => () => window.clearTimeout(parked.current?.timer), []);
  // The interface took the field away while its view was away (a click on the page, a tab change, Esc: they call blur(), which fires no
  // blur in a document without focus): the edit ends now, as that blur would have ended it.
  const leftWhileAway = useRef<() => void>(() => {});
  leftWhileAway.current = () => { const p = parked.current; if (!p?.view || document.activeElement === inputRef.current) return; window.clearTimeout(p.timer); parked.current = null; finishBlur(p.event); };
  useEffect(() => { leftWhileAway.current(); });
  useEffect(() => { const back = () => leftWhileAway.current(); window.addEventListener('focus', back); return () => window.removeEventListener('focus', back); }, []);
  // The full address is shown from its start (the omnibox's way), so the field's text lines up with the shown text the whole glide: a narrow field would scroll to the end of a long address.
  const fromStart = (input: HTMLInputElement | HTMLTextAreaElement | null | undefined) => { if (glide && input) input.scrollLeft = 0; };
  const release = () => { held.current = false; measured.current = null; setHolding(false); highlights()?.delete(DRAG_HIGHLIGHT); };
  const finishBlur = (event: FocusEvent<HTMLInputElement>) => { fromStart(inputRef.current); // (the event's currentTarget is gone by the time a parked blur finishes)
    setFocused(false); pointer.current = false; focusClick.current=null; gesture.current={kind:'idle'}; if(held.current)release(); onBlur(event); };
  const apply = (effect: AddressGestureEffect, input: HTMLInputElement) => {
    if (effect.type === 'hold') {
      held.current = true; setHolding(true); pointer.current = true; setKeyboard(false);
      input.focus({preventScroll:true}); input.setSelectionRange(0, 0);
      paintDisplay(measured.current?.nodes ?? [], effect.anchor, effect.focus);
    } else if (effect.type === 'paint') paintDisplay(measured.current?.nodes ?? [], effect.anchor, effect.focus);
    else if (effect.type === 'select-all' || effect.type === 'select-range' || effect.type === 'select-word') {
      release();
      const map = addressDisplayMap(input.value);
      if (effect.type === 'select-all' || !map) { input.select(); return; }
      if (effect.type === 'select-range') { const s = mapDisplaySelection(map, effect.anchor, effect.focus); input.setSelectionRange(s.start, s.end, s.direction); return; }
      const word = wordAt(input.value, mapDisplayChar(map, effect.char)); input.setSelectionRange(word.start, word.end);
    }
  };
  const hit = (event: PointerEvent<HTMLInputElement>) => measured.current ? hitDisplay(measured.current.edges, event.clientX, measured.current.clipRight) : {caret:0,char:0};

  const Control = (multiline ? 'textarea' : 'input') as 'input';
  return <div ref={fieldRef} className="address-field" data-focused={focused} data-keyboard-focus={focused && keyboard} data-display={display && (!glideOn || holding) ? true : undefined} data-holding={holding || undefined}
    {...(glide ? { 'data-glide': '', 'data-aligned': aligned || undefined, 'data-crossfade': glideOn && !holding && display ? '' : undefined, style: { '--af-ms': glide.ms + 'ms', '--af-ease': glide.ease } as CSSProperties, onTransitionEnd: (event: TransitionEvent) => { if (event.target === event.currentTarget && event.propertyName === '--af-p') setGlideOn(false); } } : {})}>
    {glide && <span ref={rulerRef} className="address-ruler" aria-hidden="true"/>}
    {display && <span ref={displayRef} className="address-display" data-identity={display.brand ?? (display.title !== undefined ? 'page' : undefined)} aria-hidden="true">
      {display.insecure && <span className="address-insecure">{t("addressfield.notSecure")}</span>}
      <span data-url-part className="address-quiet">{display.prefix}</span><span data-url-part className="address-domain">{display.domain}</span><span data-url-part className="address-quiet">{display.rest}</span>
      {display.title !== undefined && <><span className="address-quiet address-sep"> / </span><bdi className="address-quiet address-title">{display.title}</bdi></>}
    </span>}
    {multiline&&<div className="address-mirror" dir="auto" aria-hidden="true">{value}{String.fromCharCode(0x200b)}</div>}
    <Control data-popup-trigger={popupTrigger||undefined} ref={inputRef as RefObject<HTMLInputElement>} {...(multiline?{rows:1,className:'nt-cb-text',dir:'auto' as const}:{className:'address-input'})} aria-label={label} value={value} placeholder={placeholder} aria-describedby={describedBy} aria-keyshortcuts={keyShortcuts}
      onCompositionStart={onComposition?()=>onComposition(true):undefined} onCompositionEnd={onComposition?()=>onComposition(false):undefined}
      role={onSuggestionKeyDown?'combobox':undefined} aria-autocomplete={onSuggestionKeyDown?'list':undefined} aria-expanded={onSuggestionKeyDown?suggestionOpen:undefined} aria-controls={suggestionOpen?suggestionListId:undefined} aria-activedescendant={suggestionOpen?activeSuggestionId:undefined}
      autoComplete="off" spellCheck={false}
      onPointerDown={event => {
        const input = event.currentTarget, el = displayRef.current;
        // The at-rest text is drawn over a transparent input holding the full address: only while it is really drawn
        // (not in forced colours, not on the new-tab page) do the shown characters differ from the input's.
        // A named display (`host / title`, `Acira / title`) shows characters the address does not have: a press there is a plain click (the whole address, selected).
        const atRest = event.button === 0 && !!el && !named && !held.current && document.activeElement !== input && el.getClientRects().length > 0 && getComputedStyle(el).display !== 'none' && !!addressDisplayMap(input.value);
        swallowMouse.current = false;
        if (atRest && el) {
          measured.current = measureDisplay(el);
          const {caret,char} = hit(event);
          const step = stepAddressGesture(gesture.current, {type:'down',pointerId:event.pointerId,x:event.clientX,y:event.clientY,caret,char,button:event.button,detail:1,shift:event.shiftKey,time:event.timeStamp,atRest});
          gesture.current = step.state; swallowMouse.current = true; focusClick.current = null;
          event.preventDefault(); input.setPointerCapture(event.pointerId); apply(step.effect, input); return;
        }
        // Presses on a field that already shows the full address stay native; a double/triple click that follows a
        // click-to-expand is taken in onMouseDown (its `detail` is the click count; a pointerdown's is not).
        pointer.current = true; setKeyboard(false); if(event.button===0)setFocused(true);
        focusClick.current = event.button===0&&!event.shiftKey&&document.activeElement!==input
          ? {id:event.pointerId,x:event.clientX,y:event.clientY,moved:false}:null;
      }}
      onMouseDown={event => {
        if (swallowMouse.current) { swallowMouse.current = false; event.preventDefault(); return; }
        if (gesture.current.kind !== 'clicked') return;
        const step = stepAddressGesture(gesture.current, {type:'down',pointerId:-1,x:event.clientX,y:event.clientY,caret:0,char:0,button:event.button,detail:event.detail,shift:event.shiftKey,time:event.timeStamp,atRest:false});
        gesture.current = step.state;
        if (step.effect.type !== 'native') { event.preventDefault(); apply(step.effect, event.currentTarget); }
      }}
      onPointerMove={event => {
        if (gesture.current.kind === 'press') { const {caret} = hit(event); const step = stepAddressGesture(gesture.current, {type:'move',pointerId:event.pointerId,x:event.clientX,y:event.clientY,caret}); gesture.current = step.state; apply(step.effect, event.currentTarget); return; }
        const click=focusClick.current;if(click?.id===event.pointerId&&Math.hypot(event.clientX-click.x,event.clientY-click.y)>4)click.moved=true;
      }}
      onPointerUp={event => {
        if (gesture.current.kind !== 'press') return;
        const {caret} = hit(event); const step = stepAddressGesture(gesture.current, {type:'up',pointerId:event.pointerId,x:event.clientX,y:event.clientY,caret,time:event.timeStamp});
        gesture.current = step.state; apply(step.effect, event.currentTarget);
      }}
      onPointerCancel={event => {focusClick.current=null; const step = stepAddressGesture(gesture.current, {type:'cancel',pointerId:event.pointerId}); gesture.current = step.state; apply(step.effect, event.currentTarget);}}
      onLostPointerCapture={event => {if (gesture.current.kind !== 'press') return; const step = stepAddressGesture(gesture.current, {type:'cancel',pointerId:event.pointerId}); gesture.current = step.state; apply(step.effect, event.currentTarget);}}
      onClick={event => {const click=focusClick.current;focusClick.current=null;if(click&&!click.moved&&event.detail===1){event.currentTarget.select();fromStart(event.currentTarget);}}}
      onChange={event => onChange(event.target.value, (event.nativeEvent as InputEvent).inputType)}
      onKeyDown={event => {
        if (gesture.current.kind === 'clicked') gesture.current = {kind:'idle'};
        if(event.nativeEvent.isComposing)return;
        if(multiline&&event.key==='Enter'&&event.shiftKey)return; // a new line in the text, nothing else
        // DI-3: the Acira box's keys first (Tab cycles its mode, Ctrl+Enter = Agent, Esc = back to its guess, Enter in Ask/Agent starts it).
        if(onBoxKey?.(event)){event.preventDefault();event.stopPropagation();return;}
        if(!event.altKey&&!event.ctrlKey&&!event.metaKey&&onSuggestionKeyDown?.(event)){event.preventDefault();event.stopPropagation();return;}
        if (event.key !== 'Enter' || !(event.altKey || event.ctrlKey || event.metaKey)) return;
        event.preventDefault(); event.stopPropagation();
        const input = value.trim();
        const target = (event.ctrlKey || event.metaKey) && /^[a-z\d-]+$/i.test(input) ? `https://www.${input}.com` : input;
        onModifiedEnter(target, event.altKey); inputRef.current?.blur();
      }}
      onFocus={event => {
        // Back after a blur of the view (a press on the suggestion list, a page or window that had the keyboard): the field never lost the
        // person's draft, so nothing restarts and the selection comes back (OmniboxViewViews::OnFocus).
        const back = parked.current;
        if (back) { window.clearTimeout(back.timer); parked.current = null; if (back.start !== null && back.end !== null) event.target.setSelectionRange(back.start, back.end, back.direction ?? undefined); return; }
        setFocused(true); setKeyboard(!pointer.current); onFocus(); if(!focusClick.current&&!held.current){event.target.select();fromStart(event.target);}}}
      onBlur={event => {
        const input = event.currentTarget;
        // Only the interface's view lost the keyboard (Chromium's omnibox keeps the edit through a blur and restores the selection when focus
        // comes back: ui/addressEdit.ts). The open suggestion list is its own native view: a press on it (a row, a ×) takes focus for a moment
        // and main hands it straight back; a page main gave the keyboard to, or another window, may keep it longer. The text, caret and
        // selection stay; after the list's grace the list closes, and the edit waits for the focus (or ends if the field is taken away).
        if (addressBlur({relatedTarget: event.relatedTarget, documentHasFocus: document.hasFocus(), fieldStillFocused: document.activeElement === input, edited}) === 'view') {
          window.clearTimeout(parked.current?.timer);
          parked.current = {start:input.selectionStart,end:input.selectionEnd,direction:input.selectionDirection,event,view:true,timer:window.setTimeout(() => {
            const p = parked.current; if (!p) return; p.timer = 0;
            if (afterViewBlurGrace(document.activeElement === inputRef.current) === 'left') { parked.current = null; finishBlur(p.event); return; }
            onViewBlur?.();
          }, SUGGESTION_FOCUS_GRACE_MS)};
          return;
        }
        // (Before 13.8, the only case kept: the list open and the document without focus, for the grace and no longer.)
        if (suggestionOpen && !event.relatedTarget && !document.hasFocus()) {
          window.clearTimeout(parked.current?.timer);
          parked.current = {start:input.selectionStart,end:input.selectionEnd,direction:input.selectionDirection,event,view:false,timer:window.setTimeout(() => { parked.current = null; finishBlur(event); }, SUGGESTION_FOCUS_GRACE_MS)};
          return;
        }
        finishBlur(event);}}
    />
  </div>;
}
