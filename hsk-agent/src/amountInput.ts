// A dollar amount typed into the hire sheet (budget, amount per buy). An empty field or 0 is not "the amount before":
// the button waits until the field holds an amount, and says why. Pure, so the tests can call it.

/** Smallest amount a field takes, and the largest (a beginner's agent on pools that hold tens of thousands). */
export const MIN_AMOUNT = 1, MAX_AMOUNT = 1_000_000;
export type AmountProblem = 'min' | 'max' | null;

/** What is wrong with a typed amount, or null when it is one the sheet can use. */
export function amountProblem(text: string, max = MAX_AMOUNT): AmountProblem {
  const n = Number(text);
  if (!text.trim() || !Number.isFinite(n) || n < MIN_AMOUNT) return 'min';
  if (n > max) return 'max';
  return null;
}

/** The fixed rate the sheet uses to say a dollar amount in won, stated where it is shown ("1달러 = 1,400원으로 어림"). */
export const KRW_PER_USD = 1400;

/** Dollars said in won, rounded the way people say it: 14만원, 7천원, 1.4억원. */
export function wonText(usd: number): string {
  const krw = usd * KRW_PER_USD;
  if (krw >= 1e8) return `${(Math.round(krw / 1e7) / 10).toLocaleString('ko-KR')}억원`;
  if (krw >= 1e4) return `${Math.round(krw / 1e4).toLocaleString('ko-KR')}만원`;
  if (krw >= 1e3) return `${Math.round(krw / 1e3)}천원`;
  return `${Math.round(krw)}원`;
}
