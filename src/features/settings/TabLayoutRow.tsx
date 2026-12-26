import type { MiniLayout } from './ChoiceCards';
import { Hero, HeroName, Ring } from './look/Look';
import { MiniWindow } from './look/Window';
import { t } from '../../i18n';

/** The Tabs choice (R4-56): along the top, along the top with a sidebar beside the page (Beta 14, Top + sidebar), in a sidebar, or in a sidebar with the address bar in it (Sidebar mode: Arc, Zen). It leads Settings › Layout and stands nowhere else: your own
 * window in each of the four, the one in use in the middle. It shows the one choice (ui/sidebarMode.ts: `verticalTabs` and `addressInSidebar` read as one of three layouts, written together with the per-profile rail switch and the morph), the same registry id
 * and the same words as the menu and Make it yours: "Tabs", "Along the top", "Top + sidebar", "In a sidebar", "Sidebar + address". */
export function TabLayoutRow({ layout, onChange, dark, right, picture }: { layout: MiniLayout; onChange: (layout: MiniLayout) => void; dark: boolean; /** the sidebar stands on the right */ right?: boolean; picture?: string }) {
  const options = [
    { value: 'toolbar', label: t('yours.tabsTop') },
    { value: 'top-sidebar', label: t('yours.tabsTopSide') },
    { value: 'sidebar', label: t('yours.tabsSide') },
    { value: 'sidebar-address', label: t('yours.tabsSideAddress') },
  ] as const;
  return <Hero id="sidebar-only-tabs" label={t('yours.tabs')}>
    <Ring size="window" label={t('yours.tabs')} value={layout} onPick={onChange} items={options.map(({ value, label }) => ({ id: value, label, art: <MiniWindow dark={dark} layout={value} right={right} picture={picture} /> }))} />
    <HeroName name={options.find(({ value }) => value === layout)?.label} line={t('settings.tabsWhere')} />
  </Hero>;
}
