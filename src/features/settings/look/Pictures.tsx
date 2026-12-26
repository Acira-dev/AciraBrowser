import { Icon } from '../../agent-ui/icons';
import { paintingAt } from './Window';

/* The pictures the founder asked to keep (21 Dec 2026): this computer, the lock and the world on Connection; the folder on Downloads; the two tiles on Accessibility. They stay as drawn, and no other page gets one. The words beside them say everything: they are not read out. */
const Laptop = ({ size }: { size: number }) => <svg className="au-i" viewBox="0 0 24 24" width={size} height={size}><rect className="f" x="4.5" y="4.8" width="15" height="10.6" rx="2.6" /><path d="M2.7 19h18.6" /></svg>;
/** What stands between this computer and the world follows the choice: the VPN's lock, or the other computer a proxy is. */
export const ConnectionPicture = ({ proxy = false }: { proxy?: boolean }) => <div className="sx-way3" data-way={proxy ? 'proxy' : 'vpn'} aria-hidden="true">
  <Laptop size={58} /><i className="sx-way3__dots" />
  <span className="sx-way3__mid">{proxy ? <Laptop size={42} /> : <Icon name="lock" size={40} />}</span><i className="sx-way3__dots" /><Icon name="globe" size={58} />
</div>;
export const FolderPicture = () => <div className="sx-folder" aria-hidden="true">
  <i className="sx-folder__sheet" style={{ backgroundImage: `url("${paintingAt(0)}")` }} /><i className="sx-folder__sheet" />
  <svg className="sx-folder__shape" width="188" height="112" viewBox="0 0 188 112"><path d="M0 20a16 16 0 0 1 16-16h38a16 16 0 0 1 12 5l6 7h100a16 16 0 0 1 16 16v64a16 16 0 0 1-16 16H16A16 16 0 0 1 0 96z" fill="var(--sx-folder)" /><path d="M0 34h188v62a16 16 0 0 1-16 16H16A16 16 0 0 1 0 96z" fill="rgb(255 255 255)" fillOpacity=".16" /></svg>
</div>;
export const MotionPicture = () => <span className="sx-steps4" aria-hidden="true">{[.18, .34, .6, 1].map((o, i) => <i key={o} className="sx-steps4__dot" style={{ width: 26 + i * 7, height: 26 + i * 7, opacity: o }} />)}</span>;
export const SolidPicture = () => <span className="sx-solid" aria-hidden="true" style={{ backgroundImage: `url("${paintingAt(0)}")` }}><i className="sx-solid__bar" /></span>;
