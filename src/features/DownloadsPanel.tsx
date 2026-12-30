import { LineIcon } from '../components/LineIcon';
import type { ReactNode } from 'react';
import type { BrowserDownload, BrowserSnapshot } from '../runtime/types';
import { runtime } from '../runtime/client';
import { DownloadMatrix } from '../components/DownloadsGlyph';
import { Download, Folder, FolderOpen, Pause, Play, RotateCw, Trash2, X } from '../components/AppIcons';
import { ActionRow } from '../components/PanelParts';
import { t, useT } from '../i18n';
import { isLiveDownload, panelDownloads, panelWarnsFirst, PANEL_DOWNLOAD_ROWS } from '../ui/downloadActivity';
import { TorDownloadNotice } from './tor/TorDownloadNotice';
import { DownloadLineSlot, canDeleteFile, downloadMeta, downloadShare, sizeOf, useDownloads, useFileDrag, type DownloadCommand } from './Downloads';
import { FileGlyph, MiddleName } from './Library';
import { useFileIcon } from './downloadIcons';
import './downloads-panel.css';

function PanelRow({ item, act, reduced, onOpened }: { item: BrowserDownload; act: (id: string, command: DownloadCommand) => Promise<void>; reduced: boolean; onOpened: () => void }) {
  const running = isLiveDownload(item), openable = item.status === 'Ready' && !!item.canOpen;
  const own = useFileIcon(item);
  const matrix = running ? <DownloadMatrix phase={item.status === 'Paused' ? 'held' : 'run'} progress={downloadShare(item)} reducedMotion={reduced}/> : undefined;
  const body = <>
    <FileGlyph name={item.name} bare own={own}>{matrix}</FileGlyph>
    <span className="acira-menu-title"><MiddleName name={item.name}/><span className="acira-menu-sub">{panelWarnsFirst(item) ? <><span data-warn>{t('dl.review')}</span> · {sizeOf(item)}</> : downloadMeta(item, false)}</span></span>
    <span/>
  </>;
  const button = (label: string, icon: ReactNode, run: () => void, danger = false) => <button type="button" className="dl-panel-act" data-danger={danger || undefined} aria-label={label} title={label} onClick={run}>{icon}</button>;
  const deletable = canDeleteFile(item), drag = useFileDrag(item, act);
  // A finished file that is still there can be dragged from its row into a page's upload box, another program or the desktop (a native file drag started in main).
  return <div className="dl-panel-item" data-status={item.status} data-live={running || undefined} data-deletable={deletable || undefined} {...drag}>
    {openable
      ? <button type="button" className="acira-menu-row acira-menu-row-identity dl-panel-main" aria-label={t('dl.openAria', { name: item.name })} onClick={() => { void act(item.id, 'open'); onOpened(); }}>{body}</button>
      : <div className="acira-menu-row acira-menu-row-identity dl-panel-main">{body}</div>}
    <span className="dl-panel-acts">
      {/* One button for Pause and Resume: the same element stays mounted, so its icon morphs between the two bars and the triangle (section G). */}
      {((item.status === 'Downloading' && item.canPause) || (item.status === 'Paused' && item.canResume)) && (item.status === 'Paused'
        ? button(t('dl.resumeAria', { name: item.name }), <LineIcon name="play" size={14}/>, () => void act(item.id, 'resume'))
        : button(t('dl.pauseAria', { name: item.name }), <LineIcon name="pause" size={14}/>, () => void act(item.id, 'pause')))}
      {!running && item.status !== 'Ready' && (item.canResume ? button(t('dl.resume'), <Play size={14}/>, () => void act(item.id, 'resume')) : item.canRetry && button(t('dl.retry'), <RotateCw size={14}/>, () => void act(item.id, 'retry')))}
      {item.status === 'Ready' && item.canShow && button(t('dl.showAria', { name: item.name }), <FolderOpen size={14}/>, () => void act(item.id, 'show'))}
      {deletable && button(t('dl.deleteAria', { name: item.name }), <Trash2 size={14}/>, () => void act(item.id, 'delete'), true)}
      {item.canCancel ? button(t('dl.cancelAria', { name: item.name }), <X size={14}/>, () => void act(item.id, 'cancel'), true)
        : !running && button(t('dl.removeAria', { name: item.name }), <X size={14}/>, () => void runtime.dispatch({ type: 'downloads.remove', id: item.id }))}
    </span>
    <DownloadLineSlot item={item} reduced={reduced}/>
  </div>;
}

/** The downloads popup (the toolbar button, the sidebar's footer button): the extensions popup's panel system. What is downloading comes
 * first, each with its line, pause and cancel; then the latest finished files; the last row goes to the whole list. */
export function DownloadsPanel({ state, close, onSeeAll }: { state: BrowserSnapshot; close: () => void; onSeeAll: () => void }) {
  useT();
  const { items, error, act, fromTor } = useDownloads(state, '', false), rows = panelDownloads(items, PANEL_DOWNLOAD_ROWS);
  return <section className="download-panel" aria-label={t('browsermenu.downloads')}>
    <TorDownloadNotice active={fromTor}/>
    {error && <p className="download-panel-note" role="alert">{error}</p>}
    {rows.length
      ? rows.map(item => <PanelRow key={item.id} item={item} act={act} reduced={state.settings.reducedMotion} onOpened={close}/>)
      : <div className="acira-menu-row acira-menu-row-fact"><Download size={16} className="acira-menu-icon"/><span className="acira-menu-title">{t('dl.emptyTitle')}</span><span/></div>}
    <hr className="acira-menu-sep"/>
    <ActionRow icon={<Folder size={16} className="acira-menu-icon"/>} label={t('dl.seeAll')} onClick={onSeeAll}/>
  </section>;
}
