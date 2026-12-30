import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type PointerEvent as ReactPointerEvent, type FocusEvent } from 'react';
import type { Settings } from '../../../runtime/types';
import { AppearanceColorWell, AppearanceModePicker, GlassFinishPicker } from '../../../components/AppearanceControls';
import { AuraColourPopover } from '../../../components/AuraColourPopover';
import { auraColourName } from '../../../components/AuraColourPicker';
import { ChevronDown } from '../../../components/AppIcons';
import { Segmented } from '../../../components/Segmented';
import { ChoiceCards, type MiniLayout } from '../ChoiceCards';
import { ActiveBorderPreview } from '../ActiveBorderPreview';
import { FrameBar } from './FrameBar';
import { AngleDial } from './AngleDial';
import { SettingRow, Switch } from '../controls';
import { ACTIVE_BORDER_STYLES, normalizeActiveBorder } from '../../../ui/activeBorder';
import { appearancePalette, appearancePalettes, defaultAppearancePalette, palettePreference } from '../../../runtime/appearancePalettes';
import { OWN_THEME_LIMIT, OWN_THEME_NAME_MAX, newThemeName, ownThemeInUse, renameOwnTheme, saveOwnTheme, updateOwnTheme } from '../../../runtime/ownThemes';
import { editingTheme, useAppDark } from './ownThemeUi';
import { previewDark, usePreviewMode } from './previewMode';
import { colourWords, frameFieldTokens } from '../../../ui/frameField';
import { GRADIENT_EXTRA, addOwnColour, colourSourceOf, colourSourcePatch, frameAngleOf, frameColours, seenAngle, frameGlowOn, frameMaterialOf, isOwnFinish, ownFinishPatch, removeOwnColour, type ColourSource } from '../../../runtime/ownColours';
import { templateNamed, themeSettings } from '../../../templates/catalog';
import { paletteName } from '../../onboarding/MakeItYours';
import { LookPiece, LookPreview, type LookPart } from './LookPreview';
import { t } from '../../../i18n';
import './colour-editor.css';
import './look-preview.css';
import { isLinux } from '../../../ui/platform';

/**
 * The colour editor (Settings > Appearance, the Theme group's first row): the person's OWN look in one place. A live preview of Acira on top (LookPreview), then
 * the few things a person changes, in the order they are thought of: the colour, one tone or a gradient, the material and how see-through, the glow, the border
 * round what is open, and each part on its own. Every control is one Settings already had, writing the same settings as before: no new setting, no new switch.
 * Nothing appears or vanishes as the colour changes: frame, material and glow belong to your own colours, so with one of the twelve they stay in place, dimmed,
 * under one line that says how to get them. The ready-made themes are not here (the Themes row, above it).
 * Light / Dark / Auto on the preview's band are the PREVIEW's alone (previewMode.ts): they show the look in the other mode and never change Acira's own appearance,
 * which is the "Light or dark" row under the editor (BrowserSettings.tsx) and the top bar's Appearance pop-up. The editor has no `appearance` to write.
 */
export function ColourEditor({ settings: s, update, layout, opacity, arrange, hasPicture = true }: { settings: Settings; update: (patch: Partial<Settings>) => void; layout: MiniLayout; opacity: ReactNode; /** Is a picture showing on this profile's New Tab (From my picture takes its colours from it)? */ hasPicture?: boolean; /** The page places the colours, the material and the opacity itself (Settings › Appearance: its box and its first rows); the editor keeps the rest. */ arrange?: (parts: { colours: ReactNode; source: ReactNode; /** the gradient's colours and its direction, open while My colors is chosen */ gradient: ReactNode; material: ReactNode; opacity: ReactNode; editor: ReactNode }) => ReactNode }) {
  /** What the picker is for: a new colour in use (the swatches' +), one of the frame's colours, or a new one going into the frame at a place. */
  type Target = { kind: 'finish' } | { kind: 'stop'; index: number } | { kind: 'insert'; index: number };
  const [picking, setPicking] = useState<{ anchor: HTMLElement; target: Target } | null>(null);
  const [barDraft, setBarDraft] = useState<string[] | null>(null);   // the frame's colours while a stop is dragged: the preview follows
  const [focus, setFocus] = useState<LookPart>(null);
  const [draft, setDraft] = useState<string | null>(null);   // the colour the picker is on, before Add: the preview wears it
  const own = isOwnFinish(s), field = frameColours(s), gradient = field.length > 1, material = frameMaterialOf(s);
  // what the preview and its name plate show: the saved look, or the colour the picker is on before Add
  /** The frame's colours with the picked one in its place. */
  const withPick = (target: Target, hex: string): string[] => {
    const cols = [...field];
    if (target.kind === 'stop') cols[target.index] = hex.toLowerCase();
    else if (target.kind === 'insert') cols.splice(target.index, 0, hex.toLowerCase());
    else cols[0] = hex.toLowerCase();
    return cols.filter((c, i) => cols.indexOf(c) === i).slice(0, 1 + GRADIENT_EXTRA);
  };
  const frameOf = (cols: string[]): Partial<Settings> => ({ ...ownFinishPatch(cols[0]), frameGradient: cols.slice(1) });
  const shown: Settings = barDraft ? { ...s, ...frameOf(barDraft) } : draft && picking ? { ...s, ...(own || picking.target.kind === 'finish' ? frameOf(withPick(picking.target, draft)) : ownFinishPatch(draft)) } : s;
  const shownOwn = isOwnFinish(shown), palette = shownOwn ? undefined : appearancePalettes.find(p => p.name === shown.colorPreset && p.tint.toLowerCase() === shown.browserTint.toLowerCase());
  const name = shownOwn ? auraColourName(shown.browserTint) : palette ? paletteName(palette) : t('yours.custom');
  const summary = [name, ...(shownOwn ? [frameColours(shown).length > 1 ? t('owncolours.gradient') : null, t(`owncolours.${frameMaterialOf(shown)}`), frameGlowOn(shown) ? t('owncolours.glow') : null] : [])].filter(Boolean).join('  ·  ');
  const addOwn = (hex: string, target: Target) => {
    const ownColours = addOwnColour(s.ownColours, hex);
    if (!own) update({ ownColours, ...ownFinishPatch(hex) });   // a ready colour: the picked one becomes the colour in use
    else update({ ownColours, ...frameOf(withPick(target, hex)) });
  };
  const commitFrame = (cols: string[]) => { if (cols.length) update(frameOf(cols)); };
  const removeOwn = (hex: string) => { const { inUse, ...patch } = removeOwnColour(s, hex); update({ ...patch, ...(inUse ? palettePreference(defaultAppearancePalette) : {}) }); };
  // the frame field (gradient, Glossy's shine) for a colour being picked as the colour in use: the real frame follows the picker with it (AuraColourPopover)
  const target = picking?.target;
  const fieldFor = useCallback((hex: string, dark: boolean) => frameFieldTokens({ ...s, ...(own && target ? frameOf(withPick(target, hex)) : ownFinishPatch(hex)) }, dark), [s, target]);   // eslint-disable-line react-hooks/exhaustive-deps
  // the mode the preview shows (its own Light / Dark / Auto, starting at and following the real one); the bar's stops and the picker's piece wear the frame's own
  // tone of it (Auto, shown as both halves, takes the window's own mode)
  const appDark = useAppDark(), [mode, setMode] = usePreviewMode(s.appearance), dark = previewDark(mode, appDark);
  const point = (event: ReactPointerEvent<HTMLElement> | FocusEvent<HTMLElement>) => setFocus(((event.target as HTMLElement).closest('[data-part]') as HTMLElement | null)?.dataset.part as LookPart ?? null);
  const parts = [
    ['surfaceColor', t('core.pages'), 'surface-color', 'pages'],
    ['sidebarColor', t('browsersettings.sidebarAndFrame'), 'sidebar-color', 'sidebar'],
    ['toolbarColor', t('browsersettings.toolbar'), 'toolbar-color', 'toolbar'],
    ['tabColor', t('acirasidebar.tabs'), 'tab-color', 'tabs'],
  ] as const;
  // the one quiet rule of Each part (ui/frameField.ts): a sidebar and frame colour of its own paints the frame in that colour, so a gradient does not show
  const sidebarOverGradient = gradient && Boolean(s.sidebarColor);
  const borderName = (look: string) => look === 'divider-fade' ? t('browsersettings.activeBorderDividerFade') : look === 'lit-edge' ? t('browsersettings.activeBorderLitEdge') : look === 'hairline' ? t('browsersettings.activeBorderHairline') : look === 'inner-light' ? t('browsersettings.activeBorderInnerLight') : t('browsersettings.activeBorderPlain');
  // YOUR OWN THEMES (runtime/ownThemes.ts): the look in use saved under a name ("Save as theme"); the plate names the theme when one of yours is in use (Rename);
  // after changing one, Save changes puts the new look into it (the shop's Edit and the editor's own match say which one is being edited)
  const themes = s.ownThemes ?? [], inUse = draft || barDraft ? undefined : ownThemeInUse(s), full = themes.length >= OWN_THEME_LIMIT;
  const editId = useSyncExternalStore(editingTheme.subscribe, editingTheme.get, editingTheme.get);
  useEffect(() => { if (inUse) editingTheme.set(inUse.id); }, [inUse?.id]);   // eslint-disable-line react-hooks/exhaustive-deps
  const edited = !inUse && editId ? themes.find(theme => theme.id === editId) : undefined;
  const [naming, setNaming] = useState<{ mode: 'save' | 'rename'; value: string } | null>(null);
  const root = useRef<HTMLDivElement>(null), nameField = useRef<HTMLInputElement>(null);
  // Enter or Escape in the name leaves the keyboard on the band's button: Rename once the theme is saved (it comes with the settings, a moment after the name
  // closes, so the band waits for it: found 7 Dec, the keyboard fell to the page), Save as theme if it was left. A save is said once to a screen reader.
  const backToBand = useRef<{ act: string; at: number } | null>(null), [said, setSaid] = useState('');
  useEffect(() => {
    if (naming) { nameField.current?.focus(); nameField.current?.select(); return; }
    const want = backToBand.current; if (!want) return;
    if (performance.now() - want.at > 2000) { backToBand.current = null; return; }
    const button = root.current?.querySelector<HTMLElement>(`.ce-act[data-act=${want.act}]:not(:disabled)`);
    if (button) { backToBand.current = null; button.focus(); }
  }, [naming?.mode, inUse?.id]);   // eslint-disable-line react-hooks/exhaustive-deps
  const hueWord = (hex: string) => t(`owncolours.hue.${colourWords(hex).hue}`);
  const startSaving = () => setNaming({ mode: 'save', value: newThemeName(s, themes, hueWord, preset => { const p = appearancePalette(preset); return p ? paletteName(p) : t('yours.custom'); }, (a, b) => t('ownthemes.and', { a, b })) });
  const finishNaming = () => {
    if (!naming) return;
    const name = naming.value.trim();
    if (name && naming.mode === 'save') { const id = `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`; update({ ownThemes: saveOwnTheme(themes, s, name, id) }); editingTheme.set(id); setSaid(t('ownthemes.saved', { name })); }
    else if (name && naming.mode === 'rename' && inUse) update({ ownThemes: renameOwnTheme(themes, inUse.id, name) });
    setNaming(null);
  };
  // the preview sticks flush under Settings' own search bar, whatever its height (58 px wide, 52 narrow), and a step a search jumps to lands below the preview
  useLayoutEffect(() => {
    const el = root.current; if (!el) return;
    const bar = el.closest('.bs-main')?.querySelector<HTMLElement>('.st-toolbar'), stage = el.querySelector<HTMLElement>('.ce-stage');
    const fit = () => {
      if (bar) el.style.setProperty('--ce-top', `${Math.floor(bar.getBoundingClientRect().height)}px`);
      if (stage) el.style.setProperty('--ce-stage-h', `${Math.round(stage.getBoundingClientRect().height)}px`);
    };
    fit();
    const ro = new ResizeObserver(fit); if (bar) ro.observe(bar); if (stage) ro.observe(stage);
    return () => ro.disconnect();
  }, []);
  // 14.10: the name on the band is never cut. When its words do not fit beside Light / Dark / Auto (German: "Blau, Helligkeit 44 %  ·  Verla…"), the three show by
  // their icons, as they do in a narrow editor (colour-editor.css); they take their words back once both fit. Measured after every render and on every resize.
  const [tight, setTight] = useState(false), wordsWide = useRef(0);
  const fitName = useCallback(() => {
    const el = root.current, band = el?.querySelector<HTMLElement>('.lp-band'), left = band?.querySelector<HTMLElement>('.ce-left'), mode = band?.querySelector<HTMLElement>('.ce-mode');
    const name = left?.querySelector<HTMLElement>('span.ce-name'); if (!el || !band || !left || !mode) return;
    const modeWide = mode.getBoundingClientRect().width, isTight = el.hasAttribute('data-tight');
    // H35: the name is never cut now; the band wraps instead. So: the band wrapped (the name and the mode on two rows) means the words do not fit: icons first, and the band wraps only if even that is not enough
    const wrapped = Math.abs(mode.getBoundingClientRect().top - left.getBoundingClientRect().top) > 4 || [...left.children].some(kid => Math.abs((kid as HTMLElement).getBoundingClientRect().top - left.getBoundingClientRect().top) > 4);
    if (!isTight) { wordsWide.current = modeWide; if (wrapped || (name && name.scrollWidth > name.clientWidth + 1)) setTight(true); return; }
    if (wrapped) return;
    // with icons: the room between the two would have to hold what the words add, and whatever of the name is still cut
    const room = mode.getBoundingClientRect().left - left.getBoundingClientRect().right - parseFloat(getComputedStyle(band).columnGap || '0');
    const cut = name ? Math.max(0, name.scrollWidth - name.clientWidth) : 0;
    if (room - cut >= wordsWide.current - modeWide + 2) setTight(false);
  }, []);
  useLayoutEffect(fitName);
  useLayoutEffect(() => { const el = root.current; if (!el) return; const ro = new ResizeObserver(fitName); ro.observe(el); return () => ro.disconnect(); }, [fitName]);
  const colours = <GlassFinishPicker settings={s} onChange={update} size={24} themes={false} onAddColour={anchor => setPicking({ anchor, target: { kind: 'finish' } })} onRemoveColour={removeOwn} />;
  // WHERE THE COLOUR COMES FROM (the founder, 24 Dec; runtime/ownColours.ts): Off · From my picture (From my theme while a theme is on) · My colors, right under the swatches.
  // Its line always says what is showing now. With no picture on the New Tab and no theme, From my picture is dimmed and the line says why. My colors with no
  // colour of your own yet opens the picker (the swatches' +).
  const source = colourSourceOf(s), theme = s.template ? templateNamed(s.template) : undefined, plainLook = t(`owncolours.plain.${material}`);
  // Off, on one line: "Plain glass. Your colors stay saved." when colors of your own are saved, else just "Plain glass." (what the dimmed From my picture needs is said on its own key)
  const sentence = (x: string) => x.charAt(0).toLocaleUpperCase() + x.slice(1)
  const sourceLine = source === 'off' ? t(s.ownColours?.length ? 'owncolours.sourceOffLine' : 'owncolours.sourceOffNone', { look: sentence(plainLook) })
    : source === 'picture' ? (theme ? t('owncolours.sourceThemeLine', { name: theme.title }) : hasPicture ? t('owncolours.sourcePictureLine') : t('owncolours.sourceNoPicture', { look: plainLook }))
    : t('owncolours.sourceOwnLine');
  const themeColours = (): Partial<Settings> | undefined => {
    if (!theme) return undefined;
    const all = themeSettings(theme, s.themeTweaks?.[theme.name]);
    return Object.fromEntries((['colorPreset', 'browserTint', 'accentColor', 'frameGradient'] as const).filter(key => Object.hasOwn(all, key)).map(key => [key, all[key]])) as Partial<Settings>;
  };
  const pressSource = (next: ColourSource) => {
    const patch = colourSourcePatch(s, next, palettePreference(defaultAppearancePalette), themeColours());
    if (patch) { update(patch); return; }
    const anchor = root.current?.ownerDocument.querySelector<HTMLElement>('[data-setting="colour-source"] [role=radiogroup]');
    if (anchor) setPicking({ anchor, target: { kind: 'finish' } });
  };
  const source_ = <SettingRow id="colour-source" title={t('owncolours.source')} say={sourceLine}>
          <Segmented<ColourSource> label={t('owncolours.source')} value={source} off={hasPicture || theme ? undefined : ['picture']}
            options={[['off', t('owncolours.sourceOff')], ['picture', t(theme ? 'owncolours.sourceTheme' : 'owncolours.sourcePicture')], ['own', t('owncolours.sourceOwn')]] as const} onChange={pressSource} />
        </SettingRow>;
  const material_ = <SettingRow id="own-material" title={t('owncolours.material')} detail={t('owncolours.materialDetail')}>
          {/* 24 Dec (the founder): colour and material are independent, so every look has its material; Glass, Matte and Glossy only decide whether the desktop shows through */}
          <Segmented label={t('owncolours.material')} value={material} options={[['glass', t('owncolours.glass')], ['matte', t('owncolours.matte')], ['glossy', t('owncolours.glossy')]] as const} onChange={frameMaterial => update({ frameMaterial })} />
        </SettingRow>;
  const opacityRow = <SettingRow id="glass-opacity" title={t('appearancecontrols.windowOpacity')} detail={t(isLinux() ? 'settings.opacityLinux' : 'settings.opacityDetail')}>{opacity}</SettingRow>;
  // YOUR GRADIENT (the founder, 27 Dec: "people used to be able to put more than one colour ... and change the direction"): its colours and its direction. On the page they
  // stand right under the Colors choice while My colors is on (Beta 15 had left the bar in the fold at the page's foot, where nobody found it).
  const right = s.sidebarSide === 'right', angle = seenAngle(frameAngleOf(s), right), mine = own && source === 'own';
  const bar_ = (hint: { detail: string; say?: string }) => <SettingRow id="own-frame" title={t('owncolours.gradient')} {...hint} stacked>
          <FrameBar colours={own ? field : [s.browserTint]} dark={dark} disabled={!own} onDraft={setBarDraft} onCommit={commitFrame}
            onPick={(index, anchor) => setPicking({ anchor, target: { kind: 'stop', index } })} onAdd={(index, anchor) => setPicking({ anchor, target: { kind: 'insert', index } })} />
        </SettingRow>;
  const angle_ = <SettingRow id="own-angle" title={t('owncolours.direction')} say={gradient ? undefined : t('owncolours.directionNeedsTwo')}>
          <AngleDial angle={angle} colours={field} disabled={!mine || !gradient} onTurn={next => update({ frameAngle: seenAngle(next, right) })} />
        </SettingRow>;
  const gradient_ = <div className="ce-mine" data-open={mine || undefined} inert={!mine}><div className="ce-mine-rows">{bar_({ detail: t('owncolours.barDetail'), say: t('owncolours.barHint') })}{angle_}</div></div>;
  const editor = <div className="ce" data-own={own || undefined} data-tight={tight || undefined} ref={root}>
    <div className="ce-stage">
      <LookPreview settings={shown} mode={mode} layout={layout} focus={focus}>
        <span className="ce-left">
          {naming
            ? <input ref={nameField} className="ce-name ce-name-input" aria-label={t('ownthemes.nameLabel')} value={naming.value} maxLength={OWN_THEME_NAME_MAX} spellCheck={false}
                onChange={event => setNaming({ ...naming, value: event.target.value })} onBlur={finishNaming}
                onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); backToBand.current = { act: naming.value.trim() || inUse ? 'rename' : 'save', at: performance.now() }; finishNaming(); } else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); backToBand.current = { act: inUse ? 'rename' : 'save', at: performance.now() }; setNaming(null); } }} />
            : <span className="ce-name" data-theme={inUse ? '' : undefined}>{inUse ? inUse.name : summary}</span>}
          {!naming && (inUse
            ? <button type="button" className="ce-act" data-act="rename" onClick={() => setNaming({ mode: 'rename', value: inUse.name })}>{t('ownthemes.rename')}</button>
            : <>
              {edited && <button type="button" className="ce-act" data-act="update" data-primary onClick={() => update({ ownThemes: updateOwnTheme(themes, edited.id, s) })} title={edited.name}>{t('ownthemes.update')}</button>}
              <button type="button" className="ce-act" data-act="save" data-primary={edited ? undefined : ''} disabled={full} title={full ? t('ownthemes.full') : undefined} onClick={startSaving}>{t('ownthemes.save')}</button>
            </>)}
        </span>
        <span className="ce-mode" title={t('owncolours.previewHint')}>
          <span className="ce-mode-word" aria-hidden="true">{t('owncolours.preview')}</span>
          <AppearanceModePicker value={mode} onChange={setMode} label={t('owncolours.previewMode')} optionLabel={label => t('owncolours.previewOption', { label })} />
        </span>
      </LookPreview>
      <span className="st-sr-only" role="status" aria-live="polite">{said}</span>
    </div>
    <div className="ce-steps" onPointerOver={point} onFocus={point} onPointerLeave={() => setFocus(null)} onBlur={() => setFocus(null)}>
      {!arrange && <SettingRow id="glass-finish" title={t('owncolours.colour')} detail={t('browsersettings.finishDetail')} stacked>
        {colours}
      </SettingRow>}
      {!own && <p className="ce-reason">{t('owncolours.ownOnly')}</p>}
      <fieldset className="st-dim ce-own" disabled={!own}>
        {!arrange && bar_({ detail: t('owncolours.barDetail') })}
        {!arrange && angle_}
        {!arrange && material_}
      </fieldset>
      {!arrange && opacityRow}
      <fieldset className="st-dim ce-own" disabled={!own}>
        <SettingRow id="own-glow" title={t('owncolours.glow')} detail={t('owncolours.glowDetail')}>
          <Switch label={t('owncolours.glow')} checked={s.frameGlow === true} onChange={frameGlow => update({ frameGlow })} />
        </SettingRow>
      </fieldset>
      <div className="ce-step" data-part="tabs">
        <SettingRow id="active-border" title={t('browsersettings.activeBorder')} detail={t('browsersettings.activeBorderDetail')} stacked>
          <ChoiceCards label={t('browsersettings.activeBorder')} columns={5} value={normalizeActiveBorder(s.activeBorder)} onChange={activeBorder => update({ activeBorder })}
            options={ACTIVE_BORDER_STYLES.map(look => ({ value: look, label: borderName(look), art: <ActiveBorderPreview look={look} selected={normalizeActiveBorder(s.activeBorder) === look} /> }))} />
        </SettingRow>
      </div>
      <details className="st-fold-details ce-parts" data-no-disclosure-motion>
        <summary className="ce-parts-head">
          <span className="st-fold-copy">
            <span className="st-title">{t('owncolours.eachPart')}</span>
            <p className="ce-parts-line">{t('settings.ownColorsFoldDetail')}</p>
            {sidebarOverGradient && <p className="ce-note ce-parts-line">{t('owncolours.sidebarReplacesGradient')}</p>}
          </span>
          <span className="st-fold-chevron" aria-hidden="true"><ChevronDown size={15} /></span>
        </summary>
        <div className="ce-parts-body">
          {parts.map(([key, label, anchor, part]) => <div key={key} className="ce-step" data-part={part}>
            <SettingRow id={anchor} title={label} detail={s[key] ? t('browsersettings.customColor') : t('browsersettings.followsFinish')}>
              <AppearanceColorWell label={label} value={s[key] || s.browserTint} onChange={value => update({ [key]: value })} piece={hex => <LookPiece settings={{ ...s, [key]: hex }} dark={dark} layout={layout} />} />
              <button type="button" className="st-button" aria-label={t('browsersettings.resetTolowercaseColor', { toLowerCase: label.toLowerCase() })} disabled={!s[key]} onClick={() => update({ [key]: undefined })}>{t('browsersettings.reset')}</button>
            </SettingRow>
          </div>)}
        </div>
      </details>
    </div>
  </div>;
  const picker = picking && <AuraColourPopover anchor={picking.anchor} preview flat={!own || picking.target.kind === 'finish' || picking.target.index === 0} field={fieldFor} onPreview={setDraft}
      initial={picking.target.kind === 'stop' ? field[picking.target.index] : picking.target.kind === 'finish' && own ? s.browserTint : picking.target.kind === 'insert' ? field[Math.max(0, picking.target.index - 1)] : undefined}
      title={picking.target.kind === 'stop' ? t('owncolours.gradient') : undefined} addLabel={picking.target.kind === 'stop' ? t('owncolours.useColour') : undefined}
      piece={hex => <LookPiece settings={{ ...s, ...(own || picking.target.kind === 'finish' ? frameOf(withPick(picking.target, hex)) : ownFinishPatch(hex)) }} dark={dark} layout={layout} />}
      onAdd={hex => addOwn(hex, picking.target)} onClose={() => setPicking(null)} />;
  if (arrange) return <>{arrange({ colours, source: source_, gradient: gradient_, material: material_, opacity: opacityRow, editor })}{picker}</>;
  return <>{editor}{picker}</>;
}
