// A live AI reply that ends by offering to do something ("BTC 스프레드 에이전트를 골라 드릴까요?", "Want me to pick one?")
// leaves the user to type the answer. When such a reply comes with nothing else to press, the chat puts the two short
// answers under it as buttons (they go back to Moa as the user's words). An open question ("어떤 코인이 궁금하세요?",
// "Which coin?") gets none: two buttons cannot answer it. Pure: no React.

/** The last sentence of a reply, without trailing spaces or emoji. */
const lastSentence = (reply: string) => {
  const s = reply.trim().replace(/[\s\p{Extended_Pictographic}️]+$/u, '');
  const parts = s.split(/(?<=[.!?。])\s+|\n+/);
  return (parts[parts.length - 1] ?? '').trim();
};
const OPEN_KO = /(어떤|어느|무엇|뭘|뭐|얼마|언제|어떻게|몇|누구|어디)/;
const OPEN_EN = /\b(which|what|how|when|where|who)\b/i;
/** Korean offers and suggestions end in -(ㄹ)까요?: 드릴까요, 볼까요, 할까요. English ones start "Want me to", "Shall I"… */
const OFFER_KO = /까요\?$/;
const OFFER_EN = /^(want me to|do you want me to|shall i|should i|would you like me to|would you like|do you want)\b.*\?$/i;

/** True when the reply ends with a yes-or-no offer the user can answer with one press. */
export function endsWithOffer(reply: string): boolean {
  const q = lastSentence(reply);
  if (!q.endsWith('?')) return false;
  if (OFFER_KO.test(q)) return !OPEN_KO.test(q);
  return OFFER_EN.test(q) && !OPEN_EN.test(q.replace(/^(want me to|do you want me to|shall i|should i|would you like me to|would you like|do you want)\b/i, ''));
}
