import { Segmented } from '../../components/Segmented';
import { Hero } from './look/Look';
import { MiniWindow, nowDark, usePainting } from './look/Window';
import { SIDEBAR_SIZE_ORDER, SIDEBAR_SIZES, sizeOf } from '../../runtime/sidebarSizes';
import { SHELF_SIZE_ORDER, shelfOn, shelfSizeOf, shelfSizePatch, type ShelfSize } from '../../runtime/shelf';
import { SIZE_NAME_ID } from '../../ui/sidebarSizeNames';
import type { BrowserAction, BrowserSnapshot } from '../../runtime/types';
import { t } from '../../i18n';


/** Settings › Tabs › Sidebar › Sidebar size (item 32): Narrow, Standard or Wide as pictures, in the place the read-only Width row held. The same three sizes are one
 * right-click away on the sidebar's edge (components/sidebar/SizeMenu.tsx), and dragging the edge settles on the nearest one. The same three in every layout (14.7: Top + sidebar's fourth size, the rail, is gone; its narrow state is Mini, as everywhere). */
export function SidebarSizeRow({ state, dispatch }: { state: BrowserSnapshot; dispatch: (action: BrowserAction) => void }) {
  const shelf = shelfOn(state.settings);
  const size = shelf ? shelfSizeOf(state.settings) : sizeOf(state.settings.sidebarWidth), painting = usePainting(state.activeBrowserProfileId, Boolean(state.browserProfiles.find(item => item.id === state.activeBrowserProfileId)?.private));
  return <Hero id="sidebar-size" label={t('sidebar.sizeTitle')}>
    <div className="sx-window"><MiniWindow width={400} height={214} sidebar={{ narrow: 17, standard: 23, wide: 30 }[size]} dark={nowDark(state.settings.appearance)} layout={shelf ? 'top-sidebar' : state.settings.verticalTabs && state.settings.addressInSidebar ? 'sidebar-address' : 'sidebar'} right={state.settings.sidebarSide === 'right'} picture={painting} /></div>
    <div className="sx-mid"><Segmented<ShelfSize> label={t('sidebar.sizeTitle')} value={size} onChange={(next) => dispatch({ type: 'settings.update', patch: shelf ? shelfSizePatch(next) : { sidebarWidth: SIDEBAR_SIZES[next] } })}
      options={(shelf ? SHELF_SIZE_ORDER : SIDEBAR_SIZE_ORDER).map((next) => [next, t(SIZE_NAME_ID[next])] as const)} /></div>
  </Hero>;
}
