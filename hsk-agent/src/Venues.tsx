// "DEX 전략 / CEX 전략" under the chart: the two-option switch. What each side shows is in src/Horizons.tsx.
//  - DEX is where every agent trades today: on HSKSwap, from the user's own vault.
//  - CEX is the same catalog as it would run on the HashKey exchange with the user's own exchange account. Where the
//    server's exchange orders are off (the default, and production) the option says so on its face, "CEX · 꺼짐", and
//    every action on that side is a preview (src/cexStart.tsx). Where the server's owner switched them on it reads
//    "CEX · 베타" and the start flow asks for the key.
// Where an agent trades comes from agents.ts (`tradesOn`, 'dex' for every agent); nothing here decides it.
import { VENUES, type Venue } from './agents.ts';
import { useT } from './i18n.ts';
import { SlidePill } from './motion.tsx';

/** The two-option switch. DEX first: it is the side that works. `cexOn`: the server's switch for exchange orders. */
export function VenueSwitch({ value, onChange, cexOn = false }: { value: Venue; onChange: (v: Venue) => void; cexOn?: boolean }) {
  const { t } = useT();
  const label = (v: Venue) => (v === 'dex' ? t.vnName.dex : cexOn ? t.d1CexBeta : t.d1CexOff);
  return (
    <div className="vn-switch" role="group" aria-label={t.vnLabel}>
      <SlidePill dep={value} />
      {VENUES.map((v) => <button key={v} data-venue={v} data-off={v === 'cex' && !cexOn ? '' : undefined} className={value === v ? 'on' : ''} aria-pressed={value === v} title={v === 'cex' && cexOn ? t.vnLineCexOn : t.vnLine[v]} onClick={() => onChange(v)}>{label(v)}</button>)}
    </div>
  );
}
