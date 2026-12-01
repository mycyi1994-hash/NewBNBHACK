// "My agents" on every screen but Trade: one compact line, not a chip per agent (six agents ran off the screen).
// It says how many there are and how many are working, and goes to My agents, where each one has its controls.
// When an agent waits for an answer, one amber button beside it opens that question.
import { useT } from './i18n.ts';
import { statusOf, type HiredAgent } from './runner.ts';
import type { CSSProperties } from 'react';
import { isRunning, Mark } from './AgentLive.tsx';
import { agentColors, OTHER_COLOR } from './portfolio.ts';
import { Icon } from './Icons.tsx';

/** At most this many marks overlap at the start of the line. */
const MARKS = 4;

export default function MyAgentsBar({ hired, now, onOpen, onAll }: {
  hired: HiredAgent[]; now: number;
  /** Opens one agent's card in Moa's conversation (its question, when it has one). */
  onOpen: (id: string) => void;
  /** The My agents page. */
  onAll: () => void;
}) {
  const { t } = useT();
  // Nothing hired: no bar. The market header and Moa carry "Get a pick from Moa".
  if (!hired.length) return null;
  const sts = hired.map((h) => statusOf(h, now));
  const running = sts.filter(isRunning).length;
  const asking = hired.filter((_, i) => sts[i] === 'confirm');
  const colors = agentColors(hired);
  return (
    <div className="agent-bar" role="region" aria-label={t.barLabel}>
      <button className="ab-sum" onClick={onAll}>
        <span className="ab-marks" aria-hidden>
          {hired.slice(0, MARKS).map((h, i) => (
            <span key={h.id} className={isRunning(sts[i]) ? '' : 'off'} style={{ '--agent': colors.get(h.id) ?? OTHER_COLOR } as CSSProperties}><Mark h={h} size="sm" /></span>
          ))}
        </span>
        <b>{t.barLabel} {hired.length}</b>
        {running > 0 && <span className="ab-run"><i aria-hidden />{t.abRunning(running)}</span>}
        <Icon name="chevron" size={14} />
      </button>
      {asking.length > 0 && <button className="ab-ask" onClick={() => onOpen(asking[0].id)}>{t.abAsk(asking.length)}</button>}
    </div>
  );
}
