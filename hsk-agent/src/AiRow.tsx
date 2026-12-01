// Under Moa's pick in the chat: one quiet line that the coin's Moa AI also exists (it is never the pick itself).
// Under the chart Moa AI has one slot at every size: a row pinned above the columns (src/Horizons.tsx).
import { useEffect, useState } from 'react';
import { aiFeed, COINS } from './aiPilot.ts';
import type { Asset } from './intent.ts';
import { useT } from './i18n.ts';

/** Whether a coin's Moa AI is deciding on this server, asked once per coin per page. */
const deciding = new Map<string, Promise<boolean>>();
const isDeciding = (coin: string) => {
  if (!(COINS as string[]).includes(coin)) return Promise.resolve(false);
  if (!deciding.has(coin)) deciding.set(coin, aiFeed(coin as Asset).then((f) => f.state === 'on', () => false));
  return deciding.get(coin)!;
};
/** Under Moa's pick in the chat: one quiet line that the coin's Moa AI also exists. Nothing while it is off. */
export function AiAlso({ coin, onOpen }: { coin: string; onOpen: () => void }) {
  const { t } = useT();
  const [on, setOn] = useState(false);
  useEffect(() => { let alive = true; void isDeciding(coin).then((v) => { if (alive) setOn(v); }); return () => { alive = false; }; }, [coin]);
  return on ? <button type="button" className="acard-ai" onClick={onOpen}>{t.tkAiAlso} →</button> : null;
}
