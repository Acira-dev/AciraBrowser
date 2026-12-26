import { Component, createRef, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { rectOf, type Rect } from '../../agent-ui/motion';
import { arrive, leave, remember, stand, step } from './turn';
import './Look';

/* One question on a page of Settings: the box that was pressed turns into it (turn.ts). It is a dialog for the keyboard and a screen reader; who opens it holds its fields, its focus and its Escape, as before. */
export interface QuestionProps {
  /** The id of the title and of the line under it, for the dialog's name and description. */ id: string; title: ReactNode; /** What the dialog is described by (default: `${id}-detail`). */ describedBy?: string;
  /** A picture over the big line. */ art?: ReactNode; /** The step it shows: a change of it is a movement. */ step?: string; busy?: boolean; wide?: boolean; className?: string; marks?: Record<`data-${string}`, string | undefined>;
  panel: Ref<HTMLDivElement>; onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void; children: ReactNode;
}
export class Question extends Component<QuestionProps> {
  private stage = createRef<HTMLDivElement>();
  private resized = () => { if (this.stage.current) stand(this.stage.current); };
  componentDidMount() { if (this.stage.current) arrive(this.stage.current); window.addEventListener('resize', this.resized); }
  getSnapshotBeforeUpdate(before: QuestionProps) {
    if (before.step === this.props.step || !this.stage.current) return null;
    const active = document.activeElement; return { was: remember(this.stage.current), button: active instanceof HTMLElement && this.stage.current.contains(active) ? rectOf(active) : null };
  }
  componentDidUpdate(_before: QuestionProps, _state: unknown, taken: { was: ReturnType<typeof remember>; button: Rect | null } | null) { if (taken && this.stage.current) step(this.stage.current, taken.was, taken.button); }
  componentWillUnmount() { window.removeEventListener('resize', this.resized); if (this.stage.current) leave(this.stage.current); }
  render() {
    const { id, title, describedBy = `${id}-detail`, art, busy, wide, className = '', marks, panel, onKeyDown, children, step: now } = this.props;
    return <div className={`au sx sx-ask ${className}`.trim()} data-question={now ?? ''} {...marks}>
      <div className="sx-ask__stage" ref={this.stage} data-wide={wide || undefined}>
        <div className="sx-ask__dialog" role="dialog" aria-modal="true" aria-busy={busy || undefined} aria-labelledby={`${id}-title`} aria-describedby={describedBy} tabIndex={-1} ref={panel} onKeyDown={onKeyDown}>
          {art && <div className="sx-q__art" aria-hidden="true">{art}</div>}
          <header className="sx-q__head"><h2 className="sx-q__title" id={`${id}-title`}>{title}</h2></header>
          <div className="sx-q"><div className="sx-q__glass" aria-hidden="true" /><div className="sx-q__in">{children}</div></div>
        </div>
      </div>
    </div>;
  }
}
/** One line with its sign: what goes, what stays. */
export { Icon } from '../../agent-ui/icons';
