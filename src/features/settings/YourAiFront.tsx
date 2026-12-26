// SPDX-License-Identifier: AGPL-3.0-only
/* Settings > Your AI, the top of the page (founder, 21 Dec 2026): the AI in use in the middle of the agent's own box, the others beside it, its strength and how long it may think. It is the picker of the New Tab box and the side panel
 * (features/agent-ui/AiPicker.tsx), so there is one place that knows the choices: a pick here is the default of new chats, as there. The page's own title stands for the picker's; no glyph stands before a row here (the AIs' logos are the only pictures). */
import { useLayoutEffect, useRef } from 'react';
import { markIdFor } from '../connect-ai/marks';
import { menuOf, pickAiIn, pickModelIn } from '../agent-choice/choice';
import { joinPick, splitPick } from '../agent-choice/menu';
import { sameModel } from '../agent-choice/names';
import { loadModelLists, useAgentChoice } from '../agent-choice/useAgentChoice';
import { AiPicker } from '../agent-ui/AiPicker';
import { DUR, EZ, moves, pace } from '../agent-ui/motion';
import { t } from '../../i18n';
import { expiredSignIn } from '../agent-choice/expiredSignIn';
import '../agent-ui/parts.css';
import './your-ai-front.css';

export function YourAiFront({ open }: { open: (label: string) => void }) {
  const choice = useAgentChoice('settings', true), shown = choice.shown, box = useRef<HTMLDivElement>(null), inner = useRef<HTMLDivElement>(null), high = useRef(0);
  useLayoutEffect(() => { if (choice.ready) void loadModelLists(); }, [choice.ready]);
  // a step in (the models, thinking) changes the box's height: it goes there on the one curve, what stands under it goes with it
  useLayoutEffect(() => {
    const at = inner.current, el = box.current; if (!at || !el || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(() => { const now = at.offsetHeight, was = high.current; high.current = now; if (was && was !== now && moves()) el.animate([{ height: `${was}px` }, { height: `${now}px` }], { duration: DUR * pace(), easing: EZ }); });
    watch.observe(at); return () => watch.disconnect();
  }, [choice.ready]);
  const model = menuOf(choice.snapshot, choice.lists, shown, { agentOwn: name => t('nt.cb.agentOwn', { name }) }, markIdFor), cur = model.current;
  if (!choice.ready || !model.others.length) return null;
  // one AI connected: no places beside it to keep, the box closes up around it (the team, 22 Dec, build 32 join)
  return <section className="au yaf" aria-label={t('mm.pick')} data-form-item data-one={model.others.length === 1 || undefined}><div ref={box} className="au-box yaf-box"><div ref={inner} className="au-box__in yaf-in">
    <AiPicker current={cur} others={model.others} sameModel={sameModel}
      onModel={id => cur && choice.setModel(pickModelIn(cur, shown, choice.snapshot, id))}
      onEffort={level => choice.setEffort(joinPick(level === cur?.models.find(m => sameModel(m.id, cur.modelId))?.defaultEffort ? undefined : level, splitPick(shown.effort).fast))}
      onFast={on => choice.setEffort(joinPick(splitPick(shown.effort).level, on))}
      onAi={key => choice.setModel(pickAiIn(choice.snapshot, key))}
      signIn={expiredSignIn(model.others, open)}
      onAdd={() => open('Model')} onManage={() => open('Model')} onPlan={() => open('Model')} onBack={() => undefined} />
  </div></div></section>;
}
