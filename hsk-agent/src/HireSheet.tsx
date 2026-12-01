// The one place where money settings change. Hiring from the market, from Moa's card, from a plan in the
// conversation, or changing the amount later: all of them open this sheet and nothing changes until the
// user presses the button. Amounts are the user's to choose: any number can be typed. If the user has set a
// per-trade limit on their own vault, the sheet says so when an amount goes above it.
// An agent someone else made shows who made it and their fee. On a vault that can pay creator fees (version 3)
// the owner approves that fee here, one confirmation in the wallet; an older vault pays nothing and says so.
// A lab agent asks for an explicit "hire it anyway" first (the logic team adds it as .hire-lab, .hire-lab-warn and
// .hire-lab-ok; styled in styles.css).
// The exchange mode (`venue: 'cex'` on the target, or an edit of an agent hired there): the same sheet, with the
// vault's lines replaced by the exchange's. It trades on HashKey Global with the owner's own key, so there is no
// vault session, limit or stop-loss to set and no wallet confirmation; the budget stays inside the wallet's own
// exchange limits (read here from /api/cex/status); and the mode is fixed to what the server can run: on its own.
// Where this server runs no auto agents, or the wallet's exchange trading is off, the sheet says so and hires nothing.
import { useEffect, useMemo, useState } from 'react';
import { BAND, isWeightRule, needsLabConfirm, periodResult, rescoreAt, ruleReads, sourceReads, unproven, type Agent } from './agents.ts';
import { pct } from './AgentCard.tsx';
import { describe, scheduleOf, type Plan } from './intent.ts';
import { useT } from './i18n.ts';
import { limitsText, vaultWhy, type VaultInfo } from './parts.tsx';
import { Modal } from './ui.tsx';
import { agentName, Face, ruleLines } from './AgentCard.tsx';
import { feeOn, feeText } from './share.ts';
import { approvedFee, setChainBudget, setCreatorFee } from './shareClient.ts';
import { newId } from './runner.ts';
import { sharedLabel, whoText } from './Shared.tsx';
import { Icon } from './Icons.tsx';
import { AiBadge } from './AiPanel.tsx';
import { markRule } from './Shared.tsx';
import { book, budgetUsed, spendsOnce, type Amounts, type HireChoice, type HiredAgent, type Mode } from './runner.ts';
import { hiredName, money } from './hiredText.ts';
import { setLimits, setSession, setStopLoss, type SendResult } from './account.ts';
import { WaitDots } from './motion.tsx';
import { BUDGET_STEPS, fillPlan, inOutPer, mayDouble, PER_STEPS, startAmounts, suggestedDay, walletSteps } from './hireSteps.ts';
import { readCexStatus, type CexStatus } from './cexStart.tsx';
import { amountProblem, MAX_AMOUNT, wonText, type AmountProblem } from './amountInput.ts';
import { loadRunnerStatus } from './RunnerPanel.tsx';

const AMOUNT = /^\d+(\.\d{1,6})?$/;

export type HireTarget =
  /** `budgetUsd`: the budget to open the sheet on (a part of the recommended mix, hired one at a time). */
  /** `venue: 'cex'`: hire it on the HashKey exchange (the sheet's exchange mode) instead of in the vault. */
  | { kind: 'agent'; agent: Agent; budgetUsd?: number; venue?: 'cex' }
  | { kind: 'custom'; goal: string; plan: Plan }
  /** `to`: amounts to open the sheet on (a change Moa's chat proposed that the owner's wallet has to confirm here). */
  | { kind: 'edit'; hired: HiredAgent; to?: Amounts };

// Steps for the − and + buttons (hireSteps.ts). They are only a convenience: the field takes any amount.
const PER = PER_STEPS, BUDGET = BUDGET_STEPS;

/**
 * A dollar amount: type any number, or step through the usual ones. With `onProblem`, what is typed is checked
 * (src/amountInput.ts): an empty field, 0 or more than the most stays on screen as typed and is reported, instead of
 * the last good amount standing in for it unseen; the sheet then waits and says why.
 */
export function Stepper({ id, value, options, onChange, label, onProblem }: { id: string; value: number; options: number[]; onChange: (v: number) => void; label: string; onProblem?: (p: AmountProblem) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => { setText((cur) => (Number(cur) === value ? cur : String(value))); }, [value]);
  const problem = onProblem ? amountProblem(text) : null;
  useEffect(() => { onProblem?.(problem); }, [problem]); // eslint-disable-line react-hooks/exhaustive-deps
  const lower = [...options].reverse().find((o) => o < value), higher = options.find((o) => o > value);
  const typed = (raw: string) => {
    const v = raw.replace(/[^\d.]/g, '');
    setText(v);
    // Reported in the same update as the text, so the button is never a frame behind what was typed.
    onProblem?.(amountProblem(v));
    const n = Number(v);
    if (v && Number.isFinite(n) && n > 0 && (!onProblem || amountProblem(v) === null)) onChange(Math.round(n * 100) / 100);
  };
  return (
    <span className={`stepper${problem ? ' bad' : ''}`} role="group" aria-label={label}>
      <button type="button" disabled={lower === undefined} onClick={() => { setText(String(lower)); onChange(lower!); }} aria-label={`${label} −`}>−</button>
      <span className="stepper-in"><i aria-hidden>$</i><input id={id} inputMode="decimal" autoComplete="off" value={text} onChange={(e) => typed(e.target.value)} onBlur={() => { if (!problem) setText(String(value)); }} aria-label={label} aria-invalid={!!problem} /></span>
      <button type="button" disabled={higher === undefined} onClick={() => { setText(String(higher)); onChange(higher!); }} aria-label={`${label} +`}>+</button>
    </span>
  );
}

/** Collect agents that may double a day's buy need room for twice the amount in the session's per-buy cap. */
const doublesFor = (target: HireTarget) => {
  const rule = target.kind === 'agent' ? target.agent.rule : target.kind === 'edit' && target.hired.source.type === 'market' ? target.hired.source.rule : undefined;
  return mayDouble(rule);
};

export default function HireSheet({ target, vault, onClose, onConfirm, onReloadVault }: {
  target: HireTarget; vault: VaultInfo | null; onClose: () => void; onConfirm: (v: HireChoice) => void; onReloadVault: () => void;
}) {
  const { t, lang } = useT();
  // On the exchange: the wallet's own exchange limits, and whether this server runs agents on their own at all.
  const onCex = (target.kind === 'agent' && target.venue === 'cex') || (target.kind === 'edit' && target.hired.venue === 'cex');
  const [cex, setCex] = useState<CexStatus | null | undefined>(undefined);
  const [runs, setRuns] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    if (!onCex) return;
    let alive = true;
    void readCexStatus().then((s) => alive && setCex(s));
    loadRunnerStatus().then((s) => alive && setRuns(s.runner.on), () => alive && setRuns(false));
    return () => { alive = false; };
  }, [onCex]);
  // The user's own per-trade limit on their vault, if they set one. Nothing caps the amount otherwise.
  const maxTrade = !onCex && vault?.configured && vault.maxTradeUsdt !== undefined ? Number(vault.maxTradeUsdt) : Infinity;
  const start = useMemo<Amounts>(() => {
    if (target.kind === 'edit') return { perBuyUsd: target.hired.perBuyUsd, budgetUsd: target.hired.budgetUsd };
    if (target.kind === 'custom') {
      const acc = target.plan.steps.find((s) => s.kind === 'accumulate');
      const per = Math.min(maxTrade, acc?.kind === 'accumulate' ? acc.perBuyUsd ?? 10 : 10);
      const budget = acc?.kind === 'accumulate' ? scheduleOf(acc).totalUsd ?? acc.budgetUsd ?? per * 10 : per * 10;
      return { perBuyUsd: per, budgetUsd: Math.max(per, budget) };
    }
    // An in/out agent opened asking first fills its budget in one yes (hireSteps.ts `inOutPer`); on the exchange it is always on its own.
    const how = { mode: onCex ? 'auto' as const : 'ask' as const, inOut: target.agent.kind === 'position' };
    return startAmounts(target.agent.rule, target.budgetUsd ?? 100, maxTrade, how);
  }, [target, maxTrade]);
  const open = target.kind === 'edit' && target.to ? target.to : start;
  const [per, setPer] = useState(open.perBuyUsd);
  const [budget, setBudget] = useState(open.budgetUsd);
  const rule = target.kind === 'agent' ? target.agent.rule : target.kind === 'edit' && target.hired.source.type === 'market' ? target.hired.source.rule : undefined;
  // A weight agent holds a share of its budget and rebalances: there is no per-buy amount, only the budget.
  // Moa AI is a weight agent too, sized by the share its AI sets; on auto only while the server's AI is on.
  const isAiRule = rule === 'aiPilot';
  const weighted = !!rule && (isWeightRule(rule) || isAiRule);
  // The biggest single buy it can send: a weight agent's is its budget (it is saved as its per-buy amount when hired),
  // within the vault's per-trade limit. `per` itself is not kept in step with the budget for a weight agent.
  const biggest = weighted ? Math.min(budget, maxTrade) : per;

  // Until the owner sets the per-buy amount by hand, an in/out agent's slice follows its mode and budget (effect below).
  const [perTouched, setPerTouched] = useState(false);
  const setPerKeep = (v: number) => { setPerTouched(true); setPer(v); if (budget < v) setBudget(BUDGET.find((b) => b >= v) ?? v); };
  const startMode: Mode = onCex ? 'auto' : target.kind === 'edit' ? target.hired.mode : 'ask';
  const [mode, setMode] = useState<Mode>(startMode);
  const real = !!vault?.configured;

  // The safety settings live on the vault, not on the agent: a daily limit on what agents may spend, and a
  // stop-loss. For an agent that works on its own both are recommended and filled in, and the owner decides.
  // What is already set on the vault is shown as it is.
  const [dayOn, setDayOn] = useState(true);
  const [dayText, setDayText] = useState<string | null>(vault?.maxDailyUsdt ?? null);   // null: follow the suggestion
  // An agent that goes in and out or holds a share (not a collect agent, not a plan) may fill its whole budget in a
  // day when its rule says so, and its budget is the most it holds at cost (runner.ts budgetUsed).
  const inOut = target.kind === 'agent' ? target.agent.kind === 'position' : target.kind === 'edit' && !spendsOnce(target.hired);
  const day = dayText ?? String(suggestedDay(biggest, budget, inOut));
  const [stopOn, setStopOn] = useState(true);
  const [stop, setStop] = useState(String((vault?.stopLossBps || 1000) / 100));
  const dayOk = !dayOn || (AMOUNT.test(day) && Number(day) > 0);
  const stopBps = stopOn ? Math.round(Number(stop) * 100) : 0;
  const stopOk = !stopOn || (/^\d+(\.\d{1,2})?$/.test(stop) && stopBps >= 100 && stopBps <= 9000);
  const auto = mode === 'auto';
  const wantDay = dayOn ? day : undefined;
  const saveLimits = !onCex && auto && real && wantDay !== vault?.maxDailyUsdt;
  const saveStop = !onCex && auto && real && stopBps !== (vault?.stopLossBps ?? 0);
  // The hired agent's id, known before hiring: on a version-3 vault its budget and its creator are set for this id.
  const [hiredId] = useState(() => (target.kind === 'edit' ? target.hired.id : newId()));
  // A shared agent's creator fee: what the owner already approved for this agent on this vault, read from the chain.
  const sh = target.kind === 'agent' ? target.agent.shared : target.kind === 'edit' ? target.hired.shared : undefined;
  const fee = sh?.feeBps ?? 0;
  const feeVault = !onCex && real && (vault?.version ?? 0) >= 3 && fee > 0 && !!vault?.vault;
  const [approved, setApproved] = useState<number | null | 'fail'>(null);
  useEffect(() => {
    if (!feeVault || !sh) return;
    let alive = true;
    // A new hire has never been approved; only an agent already hired can have an approval to read.
    if (target.kind !== 'edit') { setApproved(0); return; }
    approvedFee(vault!.vault!, hiredId, sh.creator).then((v) => alive && setApproved(v), () => alive && setApproved('fail'));
    return () => { alive = false; };
  }, [feeVault, vault?.vault, sh?.creator]); // eslint-disable-line react-hooks/exhaustive-deps
  const saveFee = feeVault && (approved === 'fail' || (typeof approved === 'number' && approved < fee));
  const feeLoading = feeVault && approved === null;
  // Per-agent budgets on the vault (version 3, when the owner turned them on): this agent may spend what is left of its budget.
  // (An in/out or weight agent's budget is freed by its sales, so only what it holds at cost is in use.)
  const spent = target.kind === 'edit' ? budgetUsed(target.hired) : 0;
  // Version 3: Moa's agent key trades only inside the owner's session (until when, which coins, most per buy). When
  // the session is missing, ending within a week, on another key, without this coin or below this buy, hiring renews
  // it for 90 days: one more confirmation in the wallet.
  const coin = target.kind === 'agent' ? target.agent.base : target.kind === 'edit' ? target.hired.asset : ((target.plan.steps.find((x) => 'asset' in x) as { asset?: string } | undefined)?.asset ?? 'HSK');
  const ses = vault?.session;
  const sesPer = doublesFor(target) ? per * 2 : biggest;
  const sesMax = Math.max(sesPer, Number(ses?.maxTradeUsdt ?? 0), vault?.maxTradeUsdt !== undefined ? Number(vault.maxTradeUsdt) : 0);
  const need = walletSteps(vault, { coin, per: sesPer, budgetUsd: budget, budgetWas: target.kind === 'edit' ? start.budgetUsd : undefined });
  const saveSession = !onCex && need.session, saveBudget = !onCex && need.budget;
  const [sesUntil] = useState(() => Math.floor(Date.now() / 1000) + 90 * 86_400);
  const pfee = vault?.platformFeeBps ?? 0;
  const steps = Number(saveSession) + Number(saveLimits) + Number(saveStop) + Number(saveFee) + Number(saveBudget);
  // Moa AI goes on auto only while this server's AI is deciding (the server refuses it otherwise too).
  const autoOff = target.kind === 'agent' && !!target.agent.ai && target.agent.ai.state !== 'on';
  // A lab agent (hourly/4-hour or too fast for the costs) is hired only after the user says so in words.
  const lab = target.kind === 'agent' && needsLabConfirm(target.agent);
  const [labOk, setLabOk] = useState(false);

  const name = target.kind === 'agent' ? agentName(t, target.agent) : target.kind === 'custom'
    ? t.customName((target.plan.steps.find((s) => 'asset' in s) as { asset?: string } | undefined)?.asset ?? 'HSK') : hiredName(t, target.hired);
  // A new in/out hire: asking first, one slice of the whole budget (or the vault's per-trade limit); on its own, $10 at a time.
  useEffect(() => {
    if (perTouched || onCex || target.kind !== 'agent' || target.agent.kind !== 'position' || weighted) return;
    setPer(inOutPer(mode, budget, maxTrade));
  }, [mode, budget, maxTrade]); // eslint-disable-line react-hooks/exhaustive-deps
  // A weight agent has no per-buy amount (it is saved as its budget), so only its budget is checked.
  // On the exchange: the wallet's switch is on, the server runs agents, and the amounts fit the wallet's exchange limits.
  const cexMine = cex?.mine;
  const cexOverDay = !!cexMine && budget > cexMine.maxDayUsd, cexOverOrder = !!cexMine && !weighted && per > cexMine.maxOrderUsd;
  const cexOk = !!cexMine?.on && cex?.trading === 'on' && runs === true && !cexOverDay && !cexOverOrder && !autoOff;
  // A new hire opens inside those limits (an edit keeps what it had, and says so when that is over them).
  useEffect(() => {
    if (!cexMine || target.kind === 'edit') return;
    setBudget((b) => Math.min(b, cexMine.maxDayUsd));
    setPer((p) => Math.min(p, cexMine.maxOrderUsd, cexMine.maxDayUsd));
  }, [cexMine?.maxDayUsd, cexMine?.maxOrderUsd]); // eslint-disable-line react-hooks/exhaustive-deps
  // What is typed in the two fields: an empty field or 0 is not an amount (the button waits and says why).
  const [perBad, setPerBad] = useState<AmountProblem>(null);
  const [budgetBad, setBudgetBad] = useState<AmountProblem>(null);
  const typedBad = budgetBad ?? (weighted ? null : perBad);
  // Above what the vault holds, or above its daily limit: allowed, and said (the vault buys what it can, a day at a time).
  const vaultUsdt = real && !onCex && vault?.usdtBalance !== undefined ? Number(vault.usdtBalance) : undefined;
  const overBalance = vaultUsdt !== undefined && Number.isFinite(vaultUsdt) && !budgetBad && budget > vaultUsdt;
  const dayCap = real && !onCex && vault?.maxDailyUsdt !== undefined ? Number(vault.maxDailyUsdt) : undefined;
  const overDay = dayCap !== undefined && Number.isFinite(dayCap) && !typedBad && (weighted ? budget : per) > dayCap;
  const valid = !typedBad && per > 0 && (weighted || budget >= per) && (onCex ? cexOk : !auto || (real && dayOk && stopOk && !autoOff)) && !feeLoading && (!lab || labOk);
  // The agent's past results rescored at the budget chosen (price impact grows with size on a thin pool).
  const [atSize, setAtSize] = useState<{ usd: number; edge: number; days: number } | null>(null);
  useEffect(() => {
    if (onCex || target.kind !== 'agent' || target.agent.kind !== 'position' || target.agent.ai) return;   // the rescoring is the pool's price impact
    let alive = true;
    const usd = budget;
    const id = setTimeout(() => { void rescoreAt(target.agent, usd).then((x) => {
      if (!alive || !x) return;
      // Over the same year the lists show (the cards' default period), and said so; the whole record only if there is no year.
      const y = periodResult(x, 365);
      setAtSize(y ? { usd, edge: y.total - y.hold, days: 365 } : { usd, edge: x.total - x.hold, days: 1095 });
    }, () => undefined); }, 300);
    return () => { alive = false; clearTimeout(id); };
  }, [budget, target]); // eslint-disable-line react-hooks/exhaustive-deps
  const base = target.kind === 'agent' ? target.agent.base : target.kind === 'edit' && target.hired.source.type === 'market' ? target.hired.source.base : undefined;
  const doubles = mayDouble(rule);
  // What it looks at to decide (agents.ts); where it trades is the same for every agent: HSKSwap, from the vault.
  const reads = target.kind === 'agent' ? ruleReads(target.agent.rule) : target.kind === 'edit' ? sourceReads(target.hired.source) : sourceReads({ type: 'custom' });
  // How many buys the budget covers at this size: the plain version of "per buy" and "budget" (an agent that spends
  // its budget once). An in/out agent instead fills its budget in slices while its signal is on, sells it all when it
  // turns off and fills again the next time (runner.ts decide); a slice is never above the vault's per-trade limit.
  const times = per > 0 ? Math.floor(budget / per + 1e-9) : 0;
  const fills = inOut && !weighted;
  const fill = fillPlan(per, budget, onCex && cexMine ? cexMine.maxOrderUsd : maxTrade);
  // The demo notice only once the vault has answered: while it loads nothing is known yet.
  const why = vaultWhy(vault);
  const plan = target.kind === 'custom' ? target.plan : target.kind === 'edit' && target.hired.source.type === 'custom' ? target.hired.source.plan : undefined;
  const noBuy = plan && !plan.steps.some((s) => s.kind === 'accumulate');
  const editing = target.kind === 'edit';
  const changed = per !== start.perBuyUsd || budget !== start.budgetUsd || mode !== startMode || steps > 0;

  const [busy, setBusy] = useState(0);   // which wallet confirmation is open (1, 2), 0 when none
  const [error, setError] = useState('');
  const words = (r: SendResult) => (r.ok ? '' : r.why === 'rejected' ? t.txRejected : r.why === 'reverted' ? t.txReverted : r.why === 'slow' ? t.txSlow : r.why === 'nowallet' ? t.acNoWallet : t.txFailed(r.detail ?? ''));
  /** Save what changed on the vault (each change is one confirmation in the wallet), then hand the agent over. */
  const go = async () => {
    setError('');
    if (steps && vault?.net && vault.vault) {
      let n = 0;
      if (saveSession && vault.net.agent) {
        setBusy(++n);
        const r = await setSession(vault.net, vault.vault, vault.net.agent, sesUntil, sesMax, vault.net.tokens.map((x) => x.address));
        if (!r.ok) { setBusy(0); setError(words(r)); onReloadVault(); return; }
      }
      if (saveLimits) {
        setBusy(++n);
        // A per-trade limit above the new daily one cannot stand; without one, a trade may use the whole day.
        const perTrade = vault.maxTradeUsdt !== undefined && (wantDay === undefined || Number(vault.maxTradeUsdt) <= Number(wantDay)) ? vault.maxTradeUsdt : null;
        const r = await setLimits(vault.net, vault.vault, perTrade, wantDay ?? null, vault.maxSlippageBps ?? 150);
        if (!r.ok) { setBusy(0); setError(words(r)); onReloadVault(); return; }
      }
      if (saveStop) {
        setBusy(++n);
        const r = await setStopLoss(vault.net, vault.vault, stopBps);
        if (!r.ok) { setBusy(0); setError(words(r)); onReloadVault(); return; }
      }
      if (saveFee && sh) {
        setBusy(++n);
        const r = await setCreatorFee(vault.net, vault.vault, hiredId, sh.creator, fee);
        if (!r.ok) { setBusy(0); setError(words(r)); onReloadVault(); return; }
      }
      if (saveBudget) {
        setBusy(++n);
        const r = await setChainBudget(vault.net, vault.vault, hiredId, budget - spent);
        if (!r.ok) { setBusy(0); setError(words(r)); onReloadVault(); return; }
      }
      setBusy(0);
      onReloadVault();
    }
    onConfirm({ perBuyUsd: weighted ? budget : per, budgetUsd: budget, mode, id: hiredId, ...(onCex ? { venue: 'cex' as const } : {}) });
  };

  return (
    <Modal title={editing ? t.hsEditTitle(name) : t.hsTitle(name)} onClose={onClose} actions={<>
      <button className="btn-text" onClick={onClose} disabled={busy > 0}>{t.cancel}</button>
      <button className={editing ? 'btn-primary' : 'btn-primary hire'} disabled={!valid || busy > 0 || (editing && !changed)} onClick={() => void go()}>
        {busy ? <><WaitDots />{t.hsStep(busy, steps)}</> : editing ? t.hsSave : steps ? t.hsHireSave : t.hsHire}
      </button>
    </>}>
      <div className="hire" data-venue={onCex ? 'cex' : 'dex'}>
        {rule && !isAiRule && (
          <div className="hire-who">
            <Face rule={target.kind === 'agent' && target.agent.shared && target.agent.made ? markRule({ id: target.agent.shared.id, spec: target.agent.made }) : rule} base={base} size="lg" />
            <p>{target.kind === 'agent' && target.agent.made ? ruleLines(t, target.agent)[0] : t.agPlain[rule]}</p>
          </div>
        )}
        {isAiRule && (
          <section className="hire-ai" role="note">
            <AiBadge />
            <p>{t.aiHireWarn}<small>{t.aiHireLimits}</small></p>
          </section>
        )}
        {sh && (
          <section className="hire-maker" aria-label={t.shWho}>
            <div className="hire-maker-top">
              <span className="hire-maker-ic" aria-hidden><Icon name="user" size={18} /></span>
              <span className="hire-maker-who"><small>{t.shWho}</small><b>{whoText(lang, sh)}</b></span>
            </div>
            <span className="sh-label"><Icon name="info" size={14} />{sharedLabel(t, sh)}</span>
            <p className="hire-maker-fee">
              <b>{fee ? t.shFee(feeText(fee)) : t.shFeeNone}</b>
              {fee > 0 && <span>{t.shFeeLine(feeText(fee))} · {t.shFeeExample(money(per), money(feeOn(per, fee)))}</span>}
            </p>
            {fee > 0 && onCex && <p className="hire-maker-st">{t.hsCexNoFee}</p>}
            {fee > 0 && !onCex && (
              <p className={`hire-maker-st${real && !feeVault ? ' warn' : ''}`}>
                {!real ? t.shFeeDemo : !feeVault ? t.shFeeOld : feeLoading ? t.shFeeChecking : saveFee ? t.shFeeAsk(feeText(fee)) : t.shFeeHave(feeText(typeof approved === 'number' ? approved : fee))}
                {feeVault && <small>{t.shFeeLimit}</small>}
              </p>
            )}
          </section>
        )}
        {reads && <p className="hire-reads"><Icon name="info" size={14} /><span>{t.hsReads[reads]} · {onCex ? t.hsOnCex : t.hsTradesOn}</span></p>}
        {onCex && (
          <section className="hire-cex" role="note" data-ready={cexOk}>
            <b><span className="cex-tag">{t.cexTag}</span>{t.hsCexBeta}</b>
            <p>{cexMine ? t.hsCexCaps(money(cexMine.maxOrderUsd), money(cexMine.maxDayUsd)) : cex === undefined ? '…' : t.hsCexUnread}</p>
            <p>{t.hsCexAuto}</p>
            {cex !== undefined && cexMine && !(cexMine.on && cex?.trading === 'on') && <p className="warn" role="alert">{t.hsCexOff}</p>}
            {runs === false && <p className="warn" role="alert">{t.hsCexNoRunner}</p>}
            {cexOverDay && <p className="warn" role="alert">{t.hsCexOverDay(money(cexMine!.maxDayUsd))}</p>}
            {cexOverOrder && <p className="warn" role="alert">{t.hsCexOverOrder(money(cexMine!.maxOrderUsd))}</p>}
          </section>
        )}
        <div className={weighted ? 'hire-one' : 'hire-two'}>
          {!weighted && <label className="field" htmlFor="hire-per">
            <span>{t.hsPer}</span>
            <Stepper id="hire-per" label={t.hsPer} value={per} options={PER} onChange={setPerKeep} onProblem={setPerBad} />
            {perBad && <small className="hire-bad" role="alert">{perBad === 'max' ? t.hsMaxAmount(MAX_AMOUNT.toLocaleString('en-US')) : t.hsMinAmount}</small>}
          </label>}
          <label className="field" htmlFor="hire-budget">
            <span>{t.hsBudget}{lang === 'ko' && !budgetBad && <small className="hire-won" data-tip={t.hsWonTip} title={t.hsWonTip}>{t.hsWon(wonText(budget))}</small>}</span>
            <Stepper id="hire-budget" label={t.hsBudget} value={budget} options={BUDGET} onChange={setBudget} onProblem={setBudgetBad} />
            {budgetBad && <small className="hire-bad" role="alert">{budgetBad === 'max' ? t.hsMaxAmount(MAX_AMOUNT.toLocaleString('en-US')) : t.hsMinAmount}</small>}
            {overBalance && <small className="hire-over">{t.hsOverBalance(money(vaultUsdt!))}</small>}
            {overDay && <small className="hire-over">{t.hsOverDay(money(dayCap!))}</small>}
          </label>
        </div>
        {atSize && atSize.usd === budget && !budgetBad && <p className="hire-sub">{t.hsAtSize(t.pfName[atSize.days] ?? '', `$${money(budget)}`, t.vsHold(pct(atSize.edge)))}</p>}
        {weighted ? <p className="hire-times">{isAiRule ? t.aiHsWeight : rule === 'basket' ? t.hrBasket : rule && isWeightRule(rule) ? t.hrWeight(Math.round(BAND[rule] * 100)) : t.hsWeight}</p> : budget < per ? <p className="hire-sub warn">{t.hsBudgetLow}</p> : fills ? (
          <>
            <p className="hire-times">{t.hrFill(money(fill.slice), money(budget), fill.parts)}</p>
            {fill.parts > 1 && <p className="hire-sub">{auto || onCex ? t.hrFillAuto : t.hrFillAsk}</p>}
            <p className="hire-sub">{t.hrFillOff}</p>
          </>
        ) : <p className="hire-times">{t.hsTimes(times)}</p>}
        {!weighted && !auto && per > maxTrade && <p className="hire-sub warn">{t.hsOverLimit(money(maxTrade))}</p>}
        {fills && auto && !onCex && real && dayOn && dayOk && Number(day) >= per && Number(day) < budget && <p className="hire-sub">{t.hrDaySlow(money(Number(day)))}</p>}
        {doubles && <p className="hire-sub">{t.hsDouble(money(Math.min(per * 2, maxTrade)))}</p>}
        {editing && <p className="hire-sub">{inOut ? t.hrHeld(money(budgetUsed(target.hired))) : t.hsSpent(money(book(target.hired).spent))}</p>}

        {!onCex && <div className="field">
          <span>{t.hsMode}</span>
          <div className="hire-modes" role="radiogroup" aria-label={t.hsMode}>
            {(['ask', 'auto'] as Mode[]).map((m) => (
              <button key={m} type="button" role="radio" aria-checked={mode === m} className={mode === m ? 'on' : ''} onClick={() => setMode(m)} disabled={m === 'auto' && autoOff}>
                <b>{m === 'ask' ? t.hsModeAsk : t.hsModeAuto}</b><small>{m === 'ask' ? t.hsModeAskSub : t.hsModeAutoSub}</small>
              </button>
            ))}
          </div>
          {auto && !real && why !== 'wait' && <p className="hire-sub warn">{t.hsAutoLogin}</p>}
          {isAiRule && autoOff && <p className="hire-sub warn">{t.aiHireOff}</p>}
        </div>}
        {onCex && isAiRule && autoOff && <p className="hire-sub warn">{t.aiHireOff}</p>}

        {auto && real && !onCex && (
          <section className="hire-safe">
            <header><b>{t.hsSafety}</b><small>{t.hsSafetySub}</small></header>
            <div className="hire-safe-row">
              <button type="button" role="switch" aria-checked={dayOn} className={`switch${dayOn ? ' on' : ''}`} onClick={() => setDayOn((v) => !v)} aria-label={t.hsDayLimit}><i /></button>
              <div className="hire-safe-text"><b>{t.hsDayLimit}</b><small>{t.hsDayHint}</small></div>
              {dayOn && <div className="fund-input sm"><input inputMode="decimal" value={day} onChange={(e) => setDayText(e.target.value.trim())} aria-label={t.hsDayLimit} aria-invalid={!dayOk} /><span>USDT</span></div>}
            </div>
            {/* Every buy is capped at what is left of the day (runner.ts decide): only a limit under the $1 smallest order stops it. */}
            {dayOn && dayOk && Number(day) < 1 && <p className="hire-sub warn">{t.hsDayLow}</p>}
            <div className="hire-safe-row">
              <button type="button" role="switch" aria-checked={stopOn} className={`switch${stopOn ? ' on' : ''}`} onClick={() => setStopOn((v) => !v)} aria-label={t.hsStop}><i /></button>
              <div className="hire-safe-text"><b>{t.hsStop}</b><small>{t.hsStopHint}</small></div>
              {stopOn && <div className="fund-input sm"><input inputMode="decimal" value={stop} onChange={(e) => setStop(e.target.value.trim())} aria-label={t.hsStop} aria-invalid={!stopOk} /><span>%</span></div>}
            </div>
            {!dayOn && !stopOn && <p className="hire-sub warn">{t.hsNoSafety}</p>}
            {steps > 0 && <p className="hire-sub">{t.hsWallet(steps)}</p>}
          </section>
        )}
        {!auto && real && <p className="hire-sub">{t.hsVault}: {limitsText(t, vault!)}{vault!.stopLossBps ? ` · ${t.lmStopShort(String(vault!.stopLossBps / 100))}` : ''}</p>}

        {plan && (
          <div className="field">
            <span>{t.hsPlan}</span>
            <ol className="hire-plan">{plan.steps.map((s, i) => <li key={i}>{describe(s, lang)}</li>)}</ol>
            {noBuy && <p className="hire-sub">{t.hsNoBuy}</p>}
          </div>
        )}
        {error && <p className="hire-sub warn">{error}</p>}
        {real && !onCex && (vault?.version ?? 0) >= 3 && (
          <p className="hire-sub">{saveSession ? t.hsSessionNew(new Date(sesUntil * 1000).toLocaleDateString(lang === 'ko' ? 'ko-KR' : 'en-US'), money(sesMax)) : ses ? t.hsSessionOk(new Date(ses.until * 1000).toLocaleDateString(lang === 'ko' ? 'ko-KR' : 'en-US')) : ''}</p>
        )}
        {pfee > 0 && !onCex && <p className="hire-sub">{t.hsPlatformFee(feeText(pfee), money(feeOn(per, pfee)))}</p>}
        {lab && (
          <label className="hire-lab">
            <span className="hire-lab-warn">{target.kind === 'agent' && unproven(target.agent) ? t.sxUnproven : t.tierLabWarn}</span>
            <span className="hire-lab-ok"><input type="checkbox" checked={labOk} onChange={(e) => setLabOk(e.target.checked)} />{t.tierLabConfirm}</span>
          </label>
        )}
        <ul className="hire-checks">{(onCex ? (inOut ? t.hrCexChecksHold : t.hsCexChecks) : inOut ? t.hrChecksHold : t.hsChecks).map((c) => <li key={c}><Icon name="check" size={16} />{c}</li>)}</ul>
        <p className="hire-trust"><a href="?trust" target="_blank" rel="noreferrer">{t.navTrust} ↗</a></p>
        {!onCex && (why === 'login' || why === 'off') && <p className="hire-note demo">{why === 'login' ? t.hsLogin : t.hsDemo}</p>}
      </div>
    </Modal>
  );
}
