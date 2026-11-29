// "DEX 전략 / CEX 전략" under the chart: the two-option switch. What each side shows is in src/Horizons.tsx.
//  - DEX is where every agent trades today: on HSKSwap, from the user's own vault.
//  - CEX is the same catalog as it would run on the HashKey exchange with the user's own exchange account. Starting
//    one asks for the exchange key (src/cexStart.tsx) and then says what is true on this server: nothing trades there
//    (the default), or, where the server's owner switched exchange orders on, the beta start.
// Where an agent trades comes from agents.ts (`tradesOn`, 'dex' for every agent); nothing here decides it.
import { VENUES, type Venue } from './agents.ts';
import { useT } from './i18n.ts';
import { SlidePill } from './motion.tsx';

/** The two-option switch. DEX first: it is the side that works. */
export function VenueSwitch({ value, onChange }: { value: Venue; onChange: (v: Venue) => void }) {
  const { t } = useT();
  return (
    <div className="vn-switch" role="group" aria-label={t.vnLabel}>
      <SlidePill dep={value} />
      {VENUES.map((v) => <button key={v} data-venue={v} className={value === v ? 'on' : ''} aria-pressed={value === v} onClick={() => onChange(v)}>{t.vnName[v]}</button>)}
    </div>
  );
}
