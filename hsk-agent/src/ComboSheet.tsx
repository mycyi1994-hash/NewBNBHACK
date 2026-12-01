// Hiring the recommended mix (recommend.ts `comboFor`): one sheet, one total budget, the split in money, one Confirm.
// It does not hire anything itself. Confirm hands each part and its amounts to the app's one hire function (the
// same one the hire sheet's button calls), so a part hired here is exactly an agent hired there:
//  - every part starts on "asks me first" (no order goes out without a yes); auto is switched on per agent later;
//  - in the demo, and on a vault that needs nothing confirmed, the parts are hired together;
//  - on a vault where hiring needs the owner's wallet (a session to renew, or budgets the vault keeps per agent),
//    there is no way to do that for several agents with one confirmation. The sheet says so, and Confirm opens the
//    ordinary hire sheet for each part in turn, with its share of the budget filled in. Each of those sheets asks the
//    wallet for what it needs, as it always does.
// A lab agent is never a part, so there is no lab tick here; Moa AI's own notice is shown when it is one.
import { useState } from 'react';
import { Face } from './AgentCard.tsx';
import { AiBadge } from './AiPanel.tsx';
import { Stepper } from './HireSheet.tsx';
import { BUDGET_STEPS, mayDouble, startAmounts, walletSteps } from './hireSteps.ts';
import { money } from './hiredText.ts';
import { useT } from './i18n.ts';
import { Icon } from './Icons.tsx';
import { limitsText, vaultWhy, type VaultInfo } from './parts.tsx';
import { splitBudget, type ComboPart } from './recommend.ts';
import type { Amounts } from './runner.ts';
import { Modal } from './ui.tsx';

/** One part with the amounts it is hired with. */
export interface ComboHire { part: ComboPart; amounts: Amounts }

export default function ComboSheet({ parts, vault, onClose, onConfirm, onOneByOne }: {
  parts: ComboPart[]; vault: VaultInfo | null; onClose: () => void;
  /** Hire them all now, each asking first. */
  onConfirm: (hires: ComboHire[]) => void;
  /** The vault needs the wallet for each: open the hire sheet for them in turn. */
  onOneByOne: (hires: ComboHire[]) => void;
}) {
  const { t } = useT();
  const [total, setTotal] = useState(100);
  const maxTrade = vault?.configured && vault.maxTradeUsdt !== undefined ? Number(vault.maxTradeUsdt) : Infinity;
  const split = splitBudget(total, parts);
  // The mix is hired asking first (App.tsx hireCombo): an in/out part fills its share in one yes (hireSteps.ts `inOutPer`).
  const hires: ComboHire[] = parts.map((part, i) => ({ part, amounts: startAmounts(part.agent.rule, split[i], maxTrade, { mode: 'ask', inOut: part.agent.kind === 'position' }) }));
  const real = !!vault?.configured;
  // Would the hire sheet ask the wallet for any of them? Then they go through it, one at a time.
  const wallet = hires.some(({ part, amounts }) => {
    const need = walletSteps(vault, { coin: part.agent.base, per: mayDouble(part.agent.rule) ? amounts.perBuyUsd * 2 : amounts.perBuyUsd, budgetUsd: amounts.budgetUsd });
    return need.session || need.budget;
  });
  const valid = split.every((v) => v >= 1);
  const why = vaultWhy(vault);
  const name = (p: ComboPart) => p.agent.made?.name ?? `${p.agent.base} ${t.agNick[p.agent.rule]}`;
  return (
    <Modal title={t.cbSheetTitle} onClose={onClose} actions={<>
      <button className="btn-text" onClick={onClose}>{t.cancel}</button>
      <button className="btn-primary hire mix-yes" disabled={!valid} onClick={() => (wallet ? onOneByOne(hires) : onConfirm(hires))}>{wallet ? t.cbSeqGo : t.cbConfirm(parts.length)}</button>
    </>}>
      <div className="hire mixs">
        <label className="field" htmlFor="combo-budget">
          <span>{t.cbTotal}</span>
          <Stepper id="combo-budget" label={t.cbTotal} value={total} options={BUDGET_STEPS} onChange={setTotal} />
        </label>
        <div className="field">
          <span>{t.cbSplit}</span>
          <div className="mix-bar" aria-hidden>{parts.map((p) => <i key={p.role} data-role={p.role} style={{ flexGrow: p.share }} />)}</div>
          <ul className="mixs-parts">
            {hires.map(({ part: p, amounts }) => (
              <li key={p.role} className="mixs-part" data-part={p.agent.id} data-budget={amounts.budgetUsd}>
                <Face rule={p.agent.rule} base={p.agent.base} size="md" />
                <span className="mixs-name"><b>{name(p)}{p.agent.ai && <AiBadge sm />}</b><small>{p.agent.ai ? t.aiHireWarn : t.agPlain[p.agent.rule]}</small></span>
                <span className="mixs-amt"><b>${money(amounts.budgetUsd)}</b><small>{p.share}%</small></span>
              </li>
            ))}
          </ul>
          {!valid && <p className="hire-sub warn">{t.cbLow}</p>}
        </div>
        <p className="hire-sub mixs-ask">{t.cbAsk}</p>
        {wallet && <p className="hire-sub warn mixs-seq">{t.cbSeq(parts.length)}</p>}
        {real && <p className="hire-sub">{t.hsVault}: {limitsText(t, vault!)}{vault!.stopLossBps ? ` · ${t.lmStopShort(String(vault!.stopLossBps / 100))}` : ''}</p>}
        <ul className="hire-checks">{t.hsChecks.map((c) => <li key={c}><Icon name="check" size={16} />{c}</li>)}</ul>
        <p className="hire-trust"><a href="?trust" target="_blank" rel="noreferrer">{t.navTrust} ↗</a></p>
        {(why === 'login' || why === 'off') && <p className="hire-note demo">{why === 'login' ? t.hsLogin : t.hsDemo}</p>}
      </div>
    </Modal>
  );
}
