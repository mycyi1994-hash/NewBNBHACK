// "최근 스왑" under the HSKSwap chart: the pool's last swaps as compact rows, in plain words ("10시간 전", "$59,130"),
// each linked to its transaction. A pool with few swaps says it is quiet, once, under the rows; one with none says
// so; while the pool is being read, one line says that (never an empty table).
import type { PoolDetail } from './dex.ts';
import { EXPLORER } from './dex.ts';
import { useT } from './i18n.ts';
import { agoOf, QUIET_SWAPS, usdAmount, usdPrice } from './swapText.ts';

/** The most rows shown: the pool's day rarely has more, and the tab stays one screen. */
const SHOWN = 20;

export default function RecentSwaps({ detail }: { detail: PoolDetail | null }) {
  const { t } = useT();
  if (!detail) return <div className="swp"><p className="swp-note" role="status">{t.d1SwReading}</p></div>;
  const n = detail.swaps.length;
  if (!n) return <div className="swp"><p className="swp-note" data-quiet="0">{t.noSwaps}</p></div>;
  const now = Date.now();
  return (
    <div className="swp" data-swaps={n}>
      <div className="swp-head" aria-hidden><span>{t.side}</span><span>{t.price}</span><span>{t.amount}</span><span>{t.when}</span></div>
      <ol className="swp-list">
        {detail.swaps.slice(0, SHOWN).map((x) => {
          const a = agoOf(x.time, now);
          return (
            <li key={x.tx + x.block}>
              <a className="swp-row" href={`${EXPLORER}/tx/${x.tx}`} target="_blank" rel="noreferrer">
                <span className={`swp-side ${x.side}`}>{x.side === 'buy' ? t.buy : t.sell}</span>
                <span className="swp-price">{usdPrice(x.price)}</span>
                <span className="swp-amt">{usdAmount(x.usdt)}</span>
                <time className="swp-ago" dateTime={new Date(x.time).toISOString()}>{t.d1Ago(a.n, a.u)}</time>
              </a>
            </li>
          );
        })}
      </ol>
      {n < QUIET_SWAPS && <p className="swp-note" data-quiet={n}>{t.d1SwQuiet(n)}</p>}
    </div>
  );
}
