// Korean particles after a name. Names in Moa end in Hangul ("든든 바구니"), in a Latin acronym ("Moa AI", "BTC"),
// in an English word or in a number, so the particle follows how the end is read aloud: "AI" is 에이아이 (no final
// consonant: 가), "HTML" ends in 엘 (이), "10" is 십 (이). Pure: no React.

/** Final consonants (jongseong index) for the letter names that end in one: L 엘, M 엠, N 엔. Every other letter name ends in a vowel. */
const LETTER: Record<string, number> = { l: 8, m: 16, n: 4 };
/** 영 일 이 삼 사 오 육 칠 팔 구: the final consonant of each digit read on its own. */
const DIGIT = [21, 8, 0, 16, 0, 0, 1, 8, 8, 0];
/** 십 백 천 만: a number ending in one, two, three or four zeros is read with these. */
const TENS = [17, 1, 4, 16];

/**
 * The final consonant of how a word is read: its jongseong index (1–27), 0 when it ends in a vowel, or null when it
 * cannot tell (an empty word, or one ending in a symbol). Trailing spaces, brackets, quotes and punctuation are skipped.
 */
export function finalSound(word: string): number | null {
  const s = word.replace(/[\s)\]}"'’”.,!?…·]+$/u, '');
  if (!s) return null;
  const ch = s[s.length - 1], c = ch.charCodeAt(0);
  if (c >= 0xac00 && c <= 0xd7a3) return (c - 0xac00) % 28;
  if (/[0-9]/.test(ch)) {
    const num = /[0-9]+$/.exec(s)![0];
    const zeros = /0*$/.exec(num)![0].length;
    if (zeros === 0 || zeros === num.length) return DIGIT[Number(ch)];
    return TENS[(zeros - 1) % 4];
  }
  if (/[A-Za-z]/.test(ch)) {
    const latin = /[A-Za-z]+$/.exec(s)![0];
    // An acronym is read letter by letter ("AI", "BTC"); a word is read as a word ("Moa", "Pro", "Long").
    if (latin.length > 1 && latin === latin.toUpperCase()) return LETTER[ch.toLowerCase()] ?? 0;
    const w = latin.toLowerCase();
    if (w.length === 1) return LETTER[w] ?? 0;
    if (w.endsWith('ng')) return 21;
    return LETTER[w[w.length - 1]] ?? 0;
  }
  return null;
}

/** True when the word is read ending in a consonant (unknown endings count as a vowel, the commoner case for Latin names). */
export const hasFinal = (word: string) => (finalSound(word) ?? 0) > 0;
/** 이/가 after a name, or 이(가) when the ending cannot be read. */
export const iga = (word: string) => { const f = finalSound(word); return `${word}${f === null ? '이(가)' : f ? '이' : '가'}`; };
/** 은/는 after a name, or 은(는) when the ending cannot be read. */
export const eunNeun = (word: string) => { const f = finalSound(word); return `${word}${f === null ? '은(는)' : f ? '은' : '는'}`; };
/** 으로/로 after a word: 로 after a vowel or ㄹ. */
export const euro = (word: string) => { const f = finalSound(word) ?? 0; return `${word}${f && f !== 8 ? '으로' : '로'}`; };
