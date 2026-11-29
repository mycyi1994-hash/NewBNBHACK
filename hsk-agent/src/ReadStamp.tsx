// One small line under numbers that were read from the chain: "Block 30,775,459 · read 2 min ago". The same line on
// the vault page, the spread tab and the on-chain tab. The age moves on by itself (a timer that only re-draws the
// text: it reads nothing); the block and the time change when the data is read again. Without a block number the
// line gives the time only.
import { useEffect, useState } from 'react';
import { useT } from './i18n.ts';
import { ageOf, blockText } from './readStamp.ts';

export default function ReadStamp({ block, at, tested }: { block?: number | null; at: number; tested?: boolean }) {
  const { t } = useT();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(id);
  }, [at]);
  const b = blockText(block), age = ageOf(at, now);
  const n = age.unit === 'now' ? 0 : age.n;
  return (
    <p className="rs" data-block={b ? block : undefined} title={b ? t.rsTip : t.rsTipNoBlock}>
      <i aria-hidden />
      {b && <><span className="rs-block">{t.rsBlock(b)}</span><span aria-hidden> · </span></>}
      <time dateTime={new Date(at).toISOString()}>{tested ? t.rsTested(age.unit, n) : t.rsRead(age.unit, n)}</time>
    </p>
  );
}
