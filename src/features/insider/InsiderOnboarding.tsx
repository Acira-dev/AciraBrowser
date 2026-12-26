import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { t, useT, type MessageId } from '../../i18n';
import { insiderCall, useFeedbackView } from '../../runtime/feedback';
import type { BrowserAction, BrowserSnapshot } from '../../runtime/types';
import { effectiveReducedMotion } from '../../runtime/motion';
import { useSoftwareDrawing } from '../../ui/softwareDrawing';
import { motionScale } from '../../ui/sharedMotion';
import { openSettings } from '../../ui/settingsView';
import { PrismField } from '../onboarding/PrismField';
import { SCENE_GRAIN } from '../onboarding/sceneLook';
import { VaporText } from '../onboarding/vapor';
import { Seal } from '../feedback/Seal';
import { Download, MessageSquare, Settings2, Sparkles } from '../../components/AppIcons';
import '../onboarding/onboarding.css';
import './insider-onboard.css';

/** The four screens, in order (founder, 8 Dec: "welcome, you are now an Insider", the perks in the same style, and a last button that shows where in Settings the Insider updates are). */
export const ONBOARD_STEPS = ['welcome', 'updates', 'discord', 'more'] as const;
export type OnboardStep = (typeof ONBOARD_STEPS)[number];
const COPY: Record<OnboardStep, { title: MessageId; line: MessageId }> = {
  welcome: { title: 'insider.onboard.welcome.title', line: 'insider.onboard.welcome.line' },
  updates: { title: 'insider.onboard.updates.title', line: 'insider.onboard.updates.line' },
  discord: { title: 'insider.onboard.discord.title', line: 'insider.onboard.discord.line' },
  more: { title: 'insider.onboard.more.title', line: 'insider.onboard.more.line' },
};
/** Where Settings opens from the last screen: About > Updates > Insider builds (settings/entries/updates.ts). */
export const INSIDER_SETTING = { section: 'About', setting: 'app-updates-insider' } as const;
/** The light leans a little differently on each screen, as the setup's steps do (onboarding/Onboarding.tsx lightPoses). */
const POSES: Record<OnboardStep, readonly [number, number, number]> = { welcome: [.34, 0, 0], updates: [.40, .03, -.04], discord: [.37, -.05, .03], more: [.42, .06, -.02] };
const precise = [0.2, 0, 0, 1] as const, strong = [0.23, 1, 0.32, 1] as const;
const media = (query: string) => typeof matchMedia === 'function' && matchMedia(query).matches;

/** One 32 px glyph per perk, on the setup's 24 grid and stroke (Onboarding.tsx glyphs). The first screen carries the person's Insider seal instead. */
const glyphs: Record<Exclude<OnboardStep, 'welcome'>, React.ReactNode> = {
  updates: <><path d="M12 20.5v-11" /><path d="m7.5 13 4.5-4.5 4.5 4.5" /><path d="M4 8V3.5h16V8" /></>,
  discord: <><path d="M4.5 5.5h15v10h-8l-4.5 4v-4H4.5z" /><path d="M8.5 10.5h7" /></>,
  more: <><path d="M12 3.5 13.8 10.2 20.5 12 13.8 13.8 12 20.5 10.2 13.8 3.5 12 10.2 10.2z" /></>,
};
/** One row of a card's body, the setup's own (onboarding/steps.tsx DefaultStep): a 16 px icon, a bold line and a quiet one, and what stands at its end. */
function Row({ icon, title, line, end }: { icon: React.ReactNode; title: string; line: string; end?: React.ReactNode }) {
  return <div className="fr-row" data-two=""><span className="fr-ico">{icon}</span><span className="fr-row-text"><b>{title}</b><small>{line}</small></span>{end}</div>;
}
/** The address of the invitation as a person reads it (discord.gg/abc), never more than the host and the path. */
const inviteText = (url: string) => { try { const u = new URL(url); return `${u.host.replace(/^www\./, '')}${u.pathname}`.replace(/\/$/, ''); } catch { return ''; } };

function Arrow() {
  return <svg className="fr-arrow" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" aria-hidden="true"><path d="M3 8h9" /><path d="m8.5 4.5 3.5 3.5-3.5 3.5" /></svg>;
}

/** The app's resolved tone (the stage is light in a light window, dark in a dark one), followed live. */
function useAppTone(node: React.RefObject<HTMLElement | null>): 'light' | 'dark' {
  const [tone, setTone] = useState<'light' | 'dark'>(() => (document.querySelector('.app')?.getAttribute('data-theme') === 'light' ? 'light' : 'dark'));
  useLayoutEffect(() => {
    const app = node.current?.closest<HTMLElement>('.app') ?? document.querySelector<HTMLElement>('.app');
    if (!app) return;
    const read = () => setTone(app.dataset.theme === 'light' ? 'light' : 'dark');
    read();
    const observer = new MutationObserver(read);
    observer.observe(app, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, [node]);
  return tone;
}

/**
 * 14.9 (founder, 8 Dec): the short onboarding when a profile becomes an Insider (by points, by a code or a link), in the Beta 14 setup's own design: the same stage (the prism light, its grain), the same
 * centred glass card (glyph, display title, one line, the footer with Back, "2 of 4" and the primary action), the same motion. Four screens: "You are now an Insider", Insider updates, the Discord (the invitation
 * opens in a new tab only when its button is pressed), and "More is coming" with "Show me in Settings", which opens Settings at About > Updates > Insider builds. It counts as seen only when the person ends it
 * (the last screen's buttons, Skip, or Esc): `insider.onboard-done`, then `onEnd`. The host (InsiderOnboardingHost.tsx) decides when it may show.
 */
export function InsiderOnboarding({ state, dispatch, onEnd }: { state: BrowserSnapshot; dispatch: (action: BrowserAction) => void; onEnd: () => void }) {
  useT();
  const stageRef = useRef<HTMLElement>(null), titleRef = useRef<HTMLElement | null>(null);
  const tone = useAppTone(stageRef);
  const view = useFeedbackView('onboard');
  const softwareDrawing = useSoftwareDrawing();
  const reduced = effectiveReducedMotion(state.settings, media('(prefers-reduced-motion: reduce)'), softwareDrawing);
  const cardScale = motionScale('E'), quiet = reduced || cardScale === 0;
  const [index, setIndex] = useState(0), [leaving, setLeaving] = useState(false);
  const step = ONBOARD_STEPS[index], last = index === ONBOARD_STEPS.length - 1;
  const ended = useRef(false);
  const end = (then?: () => void) => {
    if (ended.current) return;
    ended.current = true; setLeaving(true);
    // the card leaves the way it came (its exit spring), then the stage goes; seen only now, by the person's own end
    void insiderCall({ type: 'insider.onboard-done' }).catch(() => undefined);
    window.setTimeout(() => { onEnd(); then?.(); }, quiet ? 100 : 340);
  };
  const invite = (view as { inviteUrl?: string }).inviteUrl || '', channelOn = view.insider.channel.on;
  useEffect(() => { titleRef.current?.focus({ preventScroll: true }); }, [index]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === 'Escape') { event.preventDefault(); end(); }
      else if (event.key === 'ArrowRight' && !last && !(event.target as HTMLElement)?.closest?.('input,textarea')) setIndex((value) => Math.min(ONBOARD_STEPS.length - 1, value + 1));
      else if (event.key === 'ArrowLeft' && index > 0 && !(event.target as HTMLElement)?.closest?.('input,textarea')) setIndex((value) => Math.max(0, value - 1));
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });// eslint-disable-line react-hooks/exhaustive-deps
  const pose = POSES[step];
  return <section ref={stageRef} className="fr-stage" aria-labelledby="fr-title" data-stage="dialog" data-tone={tone} data-leaving={leaving || undefined} data-reduced-motion={reduced || undefined} data-insider-onboard={step}>
    <PrismField tone={tone} strength={1} swing={pose[0]} shiftX={pose[1]} shiftY={pose[2]} reducedMotion={reduced} className="fr-stage-light" />
    {SCENE_GRAIN > 0 && <div className="fr-grain" aria-hidden="true" style={SCENE_GRAIN === 1 ? undefined : { opacity: 0.045 * SCENE_GRAIN }} />}
    <div className="fr-drag" aria-hidden="true" />
    {/* the way out at any screen, where setup has its Skip; on the last screen it is "Done" */}
    <button className="fr-skip" data-prism-quiet type="button" data-onboard-done={last || undefined} disabled={leaving} onClick={() => end()}>{t(last ? 'insider.onboard.done' : 'setup.skip')}</button>
    <AnimatePresence initial={!quiet}>
      {!leaving && <motion.div key="card" className="fr-center"
        initial={quiet ? { opacity: 0 } : { opacity: 0, filter: 'blur(8px)', scale: 0.97 }}
        animate={{ opacity: 1, filter: 'blur(0px)', scale: 1, transitionEnd: { filter: 'none' } }}
        exit={quiet ? { opacity: 0, transition: { duration: 0.08 } } : { opacity: 0, filter: 'blur(6px)', scale: 0.98, transition: { type: 'spring', duration: 0.3 * (cardScale || 1), bounce: 0 } }}
        transition={quiet ? { duration: 0.12 } : { type: 'spring', duration: 0.55 * (cardScale || 1), bounce: 0 }}>
        <div className="fr-card" role="group" aria-roledescription={t('setup.roleStep')} aria-labelledby="fr-title" data-prism-glass="">
          <div className="fr-card-main">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div key={step} className="fr-stepwrap"
                initial={reduced ? { opacity: 0 } : { opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0, transition: { duration: reduced ? 0.12 : 0.28, ease: strong } }}
                exit={reduced ? { opacity: 0, transition: { duration: 0.08 } } : { opacity: 0, y: -6, transition: { duration: 0.14, ease: precise } }}>
                {step === 'welcome'
                  ? <span className="fr-glyph fr-insider-seal" aria-hidden="true"><Seal kind={view.rank === 'founding' ? 'founding' : 'insider'} size={40} /></span>
                  : <svg className="fr-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" aria-hidden="true">{glyphs[step]}</svg>}
                <VaporText as="h1" id="fr-title" className="fr-card-title" text={t(COPY[step].title)} reduced={reduced} focusRef={titleRef} />
                <p className="fr-sub">{t(COPY[step].line)}</p>
                <div className="fr-content">
                  <div className="fr-group">
                    {step === 'welcome' && <>
                      <Row icon={<Download size={16} />} title={t('insider.onboard.updates.title')} line={t('insider.settings.detail')} />
                      {invite && <Row icon={<MessageSquare size={16} />} title={t('insider.onboard.discord.title')} line={t('insider.onboard.discord.line')} />}
                      <Row icon={<Sparkles size={16} />} title={t('insider.onboard.more.title')} line={t('insider.onboard.more.line').split(/(?<=[.!?。])\s*/)[0] ?? ''} />
                    </>}
                    {step === 'updates' && <Row icon={<Download size={16} />} title={t('insider.settings.title')} line={t('insider.settings.detail')} end={<span className="fr-val">{t(channelOn ? 'setup.on' : 'setup.off')}</span>} />}
                    {step === 'discord' && <Row icon={<MessageSquare size={16} />} title={t('insider.onboard.discord.title')} line={inviteText(invite)}
                      end={invite ? <button className="fr-btn fr-btn-secondary" type="button" data-onboard-discord disabled={leaving} onClick={() => dispatch({ type: 'tab.new', url: invite, background: true })}>{t('insider.onboard.discord.open')}</button> : undefined} />}
                    {step === 'more' && <Row icon={<Settings2 size={16} />} title={t('insider.settings.title')} line={t('insider.settings.detail')} end={<span className="fr-val">{t(channelOn ? 'setup.on' : 'setup.off')}</span>} />}
                  </div>
                </div>
              </motion.div>
            </AnimatePresence>
          </div>
          <footer className="fr-foot">
            <div className="fr-foot-start">
              <button className="fr-btn fr-btn-text" type="button" disabled={leaving} style={{ visibility: index <= 0 ? 'hidden' : undefined }} onClick={() => setIndex((value) => Math.max(0, value - 1))}>{t('setup.back')}</button>
            </div>
            <span className="fr-counter" role="status"><span className="fr-visually-hidden">{t('setup.counterLabel')} </span>{t('setup.counter', { n: index + 1, total: ONBOARD_STEPS.length })}</span>
            <div className="fr-foot-end">
              {last
                ? <button className="fr-btn fr-btn-primary" type="button" data-onboard-settings data-onboarding-primary disabled={leaving} onClick={() => end(() => openSettings(state, dispatch, INSIDER_SETTING))}>{t('insider.onboard.settings')}<Arrow /></button>
                : <button className="fr-btn fr-btn-primary" type="button" data-onboarding-next data-onboarding-primary disabled={leaving} onClick={() => setIndex((value) => value + 1)}>{t('setup.continue')}<Arrow /></button>}
            </div>
          </footer>
        </div>
      </motion.div>}
    </AnimatePresence>
  </section>;
}
