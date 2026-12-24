/**
 * Name screening against a watch list, before anyone joins or is paid. Production deployments load the
 * consolidated lists (UN, OFAC SDN, EU, UK) daily; the demo ships a short made-up list so the flow can be seen.
 */
export interface WatchEntry {
  name: string;
  list: string;
  reference: string;
}

/** Made-up names only. Not a real sanctions list. */
export const DEMO_WATCH_LIST: WatchEntry[] = [
  { name: 'Corvane Holdings Limited', list: 'Demo list', reference: 'DEMO-0001' },
  { name: 'Ilya Marenkov', list: 'Demo list', reference: 'DEMO-0002' },
  { name: 'Nordhaven Shipping and Trading', list: 'Demo list', reference: 'DEMO-0003' },
  { name: 'Ostrava Bulk Logistics FZE', list: 'Demo list', reference: 'DEMO-0004' },
];

/** Legal forms from around the world and little words. People leave them out, or write them in many ways. */
const NOISE = new Set(
  (
    'ltd limited llc llp lp inc incorporated corp corporation plc co company fze fzco pte pty pvt private sdn bhd ' +
    'gmbh mbh ag kg ug ohg sa sas sasu sarl eurl srl spa sl slu cv bv nv vof ltda lda eireli oy oyj ab as asa aps ' +
    'ehf hf ou uab sia kft zrt sro spol doo ood eood sp zoo oo kk and the de do da of'
  ).split(' '),
);

export function nameTokens(name: string): Set<string> {
  const words = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    // S.A. de C.V. is the same as SA de CV.
    .replace(/\b(\p{L})\.\s?(?=\p{L}\b)/gu, '$1')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 1);
  const telling = words.filter((word) => !NOISE.has(word));
  return new Set(telling.length ? telling : words);
}

/** Words many companies have in their name. They say little about who it is, so they count for less. */
const GENERIC = new Set(
  'bulk global group holding holdings industries international logistics services shipping supply trading'.split(
    ' ',
  ),
);
const weight = (token: string): number => (GENERIC.has(token) ? 0.4 : 1);
const sum = (tokens: string[]): number => tokens.reduce((total, token) => total + weight(token), 0);

/** How alike two words are, 0 to 1: the share of letters that stay the same (Levenshtein distance). */
function likeness(a: string, b: string): number {
  if (a === b) return 1;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const swap = row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1);
      next.push(Math.min(next[j - 1]! + 1, row[j]! + 1, swap));
    }
    row = next;
  }
  return 1 - row[b.length]! / Math.max(a.length, b.length);
}

/** Words of this likeness count as the same one, spelled or transliterated differently: Ilya and Ilja. */
const SAME_WORD = 0.7;
/** Names of this likeness count as the same one with the spaces moved: Nord Haven and Nordhaven. */
const SAME_NAME = 0.85;

/**
 * How much two names have in common, 0 to 1: the words they share out of all their words. Case, accents, legal forms
 * and the order of words do not matter, a word may be spelled a little differently, and "Trading" counts for less than
 * a word of its own.
 */
export function nameSimilarity(a: string, b: string): number {
  const x = [...nameTokens(a)];
  const y = [...nameTokens(b)];
  if (!x.length || !y.length) return 0;
  const pairs = x
    .flatMap((one) => y.map((other) => ({ one, other, score: likeness(one, other) })))
    .filter((pair) => pair.score >= SAME_WORD)
    .sort((p, q) => q.score - p.score);
  const used = new Set<string>();
  let shared = 0;
  for (const { one, other, score } of pairs) {
    // Each word counts once, with the word it fits best.
    if (used.has(`a ${one}`) || used.has(`b ${other}`)) continue;
    used.add(`a ${one}`).add(`b ${other}`);
    shared += score * Math.min(weight(one), weight(other));
  }
  const joined = likeness(x.join(''), y.join(''));
  return Math.max(shared / (sum(x) + sum(y) - shared), joined >= SAME_NAME ? joined : 0);
}

/** From here on two names are taken for the same company or person. */
export const SAME_PARTY = 0.66;

export interface ScreeningMatch extends WatchEntry {
  score: number;
}

/** Entries whose name is close enough to need a person's review. */
export function screenName(
  name: string,
  list: WatchEntry[] = DEMO_WATCH_LIST,
  threshold = 0.6,
): ScreeningMatch[] {
  return list
    .map((entry) => ({ ...entry, score: nameSimilarity(name, entry.name) }))
    .filter((match) => match.score >= threshold)
    .sort((a, b) => b.score - a.score);
}
