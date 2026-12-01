// The My agents tab under the chart with no agent hired: one calm block, never a blank panel and never a zero.
//  - with a vault (or while it is being made): what an agent does, Moa's default for the coin on screen ready to
//    start through the usual hire sheet, the way to the list beside this tab, and three things that are true of it;
//  - demo (this server cannot trade): the same, saying it is a demo and that nothing is sent;
//  - not logged in on a server that can trade: the invitation to log in, and the demo that works without it;
//  - the vault could not be read: said so, with a button to read it again;
//  - while it is being read: MineSkeleton, in the shape of the tab with agents.
import { useT } from './i18n.ts';
import type { VaultInfo, VaultWhy } from './parts.tsx';
import { Icon, type IconName } from './Icons.tsx';
import { agentName, Face } from './AgentCard.tsx';
import type { MineHost } from './MineDock.tsx';

/** The portfolio ring before anything is in it: its dotted track, Moa in the middle, three agents' marks waiting on it. */
function MineArt({ coin }: { coin?: string }) {
  return (
    <div className="md-art" aria-hidden>
      <svg viewBox="0 0 160 160">
        <circle className="md-art-track" cx="80" cy="80" r="58" fill="none" />
        <path className="md-art-arc" d="M80 22a58 58 0 0 1 50.2 29" fill="none" />
        <g className="md-art-orbit"><circle cx="80" cy="80" r="74" fill="none" stroke="none" /><circle className="md-art-dot" cx="80" cy="6" r="3" /></g>
      </svg>
      <span className="orb md breathe" />
      <span className="md-art-face a"><Face rule="basket" base={coin} size="sm" /></span>
      <span className="md-art-face b"><Face rule="aiPilot" base={coin} size="sm" /></span>
      <span className="md-art-face c"><Face rule="trend" base={coin} size="sm" /></span>
    </div>
  );
}

const SAFE_ICONS: IconName[] = ['shield', 'coin', 'pause'];

export function MineEmpty({ why, vault, host, onReloadVault }: {
  why: VaultWhy | 'failed'; vault: VaultInfo | null; host: MineHost | null; onReloadVault: () => void;
}) {
  const { t } = useT();
  if (why === 'failed') {
    return (
      <div className="md-empty is-failed" data-state="failed" role="status">
        <span className="md-empty-ic" aria-hidden><Icon name="shield" size={22} /></span>
        <h3>{t.mdFailTitle}</h3>
        <p>{t.mdFailLine}</p>
        <div className="md-empty-act"><button className="b-secondary" onClick={onReloadVault}>{t.retry}</button></div>
      </div>
    );
  }
  const start = host?.start;
  const demo = why === 'off', login = why === 'login';
  // Logging in is the account button's job (the wallet list, the note when there is no wallet): this presses it.
  const logIn = () => { window.scrollTo(0, 0); document.querySelector<HTMLButtonElement>('.acct-login')?.click(); };
  const startBtn = (primary: boolean, label: string) => (start ? (
    <button className={primary ? 'b-primary md-start' : 'b-secondary md-start'} onClick={() => host!.onHire(start)}>{primary && <Icon name="play" size={16} />}{label}</button>
  ) : start === undefined && host ? (
    <button className={primary ? 'b-primary md-start' : 'b-secondary md-start'} disabled><span className="spin" aria-hidden />{t.slotReadyLoading}</button>
  ) : null);
  const points = demo || login ? [t.mdDemoSafe, t.mdSafe[1], t.mdSafe[2]] : t.mdSafe;
  return (
    <div className={`md-empty is-${why}`} data-state={demo ? 'demo' : login ? 'login' : 'none'}>
      <div className="md-empty-main">
        <MineArt coin={host?.coin} />
        <div className="md-empty-say">
          <h3>{login ? t.mdLoginTitle : t.mdEmptyTitle}{demo && <span className="fork-badge">{t.offDemoTag}</span>}</h3>
          <p>{login ? t.mdLoginLine : demo ? `${t.mdEmptyLine} ${t.mdDemoLine}` : t.mdEmptyLine}</p>
          {/* Logged in and the vault is still being made (or could not be): said under the line, in the account's own words. */}
          {why === 'making' && <p className="md-empty-note">{vault?.makeError ? t.acMakeFailed(vault.makeError) : <><span className="spin" aria-hidden />{t.acMaking}</>}</p>}
          <div className="md-empty-act">
            {login ? <>
              <button className="b-primary md-login" onClick={logIn}>{t.acLogin}</button>
              {startBtn(false, t.mdTryDemo) ?? (host && <button className="b-secondary md-browse" onClick={host.onList}>{t.mdBrowse}</button>)}
            </> : <>
              {startBtn(true, start ? t.pfStartNamed(agentName(t, start)) : '')}
              {host && <button className={start === null ? 'b-primary md-browse' : 'b-secondary md-browse'} onClick={host.onList}>{t.mdBrowse}</button>}
            </>}
          </div>
          {start && !login && <small className="md-empty-hint">{t.mdStartHint(start.base)}</small>}
        </div>
      </div>
      <ul className="md-safe">
        {points.map((p, i) => <li key={p}><Icon name={SAFE_ICONS[i]} size={14} />{p}</li>)}
      </ul>
    </div>
  );
}

/** While the vault is being read and no agent is known yet: the tab's own shape, without a number in it. */
export function MineSkeleton() {
  const { t } = useT();
  return (
    <div className="md-tab md-skel" role="status" aria-busy="true" aria-label={t.mdLoading} data-state="loading">
      <section className="md-zone md-sum">
        <header className="md-head"><span className="skel" style={{ width: 84 }} /></header>
        <div className="md-sum-body">
          <div className="md-ring"><span className="md-skel-ring" /></div>
          <div className="md-facts">
            <span className="skel" style={{ width: '70%' }} /><span className="skel" style={{ width: '90%', height: 16 }} /><span className="skel" style={{ width: '55%' }} /><span className="skel" style={{ width: '80%' }} />
          </div>
        </div>
      </section>
      <div className="md-side">
        <section className="md-zone md-agents">
          <header className="md-head"><span className="skel" style={{ width: 72 }} /></header>
          <div className="md-list">
            {[0, 1, 2].map((i) => (
              <div key={i} className="md-skel-row">
                <span className="skel-block md-skel-face" />
                <span className="md-skel-lines"><span className="skel" style={{ width: `${46 - i * 6}%` }} /><span className="skel" style={{ width: `${30 + i * 5}%` }} /></span>
                <span className="skel md-skel-num" />
              </div>
            ))}
          </div>
        </section>
        <section className="md-zone md-feed">
          <header className="md-head"><span className="skel" style={{ width: 64 }} /></header>
          <div className="md-evs">
            {[0, 1, 2].map((i) => (
              <div key={i} className="md-skel-row">
                <span className="skel-block md-skel-face sm" />
                <span className="md-skel-lines"><span className="skel" style={{ width: `${40 + i * 8}%` }} /><span className="skel" style={{ width: `${66 - i * 10}%` }} /></span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
