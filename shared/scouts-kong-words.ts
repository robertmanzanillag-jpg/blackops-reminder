// The one list of ways of saying that KONG is his. The server (before it sends) and the screen (before it opens a conversation) read
// this same file, so it uses nothing that a browser does not have.
const OWNS: readonly RegExp[] = [/KONG (?:es|é|è) (?:mi|mía|mío|minha|meu|mia|mio|la mia)(?![\p{L}])/iu, /KONG(?:,| is)? my (?:own )?(?:nightlife )?(?:app|project|company)\b/i, /\bmy (?:own )?app,? (?:is )?(?:called )?KONG\b/i, /\bKONG is mine\b/i, /\bI(?:'m| am)? (?:own|built|made|created|run|founded|the (?:owner|founder|creator) of) KONG\b/i,
  /KONG est (?:à moi|mon app)/i, /\b(?:mi|minha|mon|la mia) (?:propia )?app,? (?:es |se llama |é |est |è )?KONG\b/i, /\b(?:soy|sou) (?:el |o )?(?:dueño|creador|fundador|dono|criador) (?:de|do|da) (?:la app |o app )?KONG\b/i, /\b(?:the )?(?:owner|founder) of KONG here\b/i,
  /(?<![\p{L}])(?:yo )?(?:hice|creé|cree|fundé|construí|armé) (?:yo )?(?:la app |mi app )?KONG(?![\p{L}])/iu, /KONG[^.!?\n]{0,60}(?<![\p{L}])(?:la|lo) (?:hice|creé|cree|fundé|construí|armé) yo(?![\p{L}])/iu, /KONG[^.!?\n]{0,60}(?<![\p{L}])yo (?:la|lo) (?:hice|creé|cree|fundé|construí|armé)(?![\p{L}])/iu, /(?<![\p{L}])(?:eu )?(?:criei|fiz) (?:o |a )?(?:app )?KONG(?![\p{L}])/iu];
export const saysKongIsMine = (text: string) => OWNS.some(rule => rule.test(text));

/** Words that the owner does not want in his name, and what he says instead. The list is his data: it lives in the database, never here. */
export type ScoutWordRule = { never: string[]; say: { en: string; es: string } };
/** Without accents or hidden characters, but «año» is still not «ano». */
const fold = (text: string) => text.replace(/[\u00ad\u200b-\u200f\u2060\ufeff]/g, "").normalize("NFD").replace(/[\u0300-\u0302\u0304-\u036f]/g, "").normalize("NFC").toLowerCase().replace(/\s+/g, " ");
const QUOTES = /«([^»]*)»|“([^”]*)”|"([^"]*)"|(?:^|\n)[ \t]*>([^\n]*)/g;
/** «Free» said in another way or language is the same promise. If one of these is on his list, all of them are. */
const FREE = ["free", "for free", "free of charge", "at no cost", "no charge", "no cover", "gratis", "gratuito", "gratuita", "gratuitos", "gratuitas", "gratuitamente", "sin pagar", "sin costo", "sin coste", "sin cargo", "sin costo alguno", "no pagan", "no se paga", "de graça", "sem pagar", "sem custo", "sem custos", "não paga", "não pagam", "gratuit", "gratuite", "gratuits", "gratuites", "gratuitement", "sans payer", "sans frais", "senza pagare", "gratuiti", "omaggio", "ingresso gratuito", "ingressi gratuiti", "ingresso omaggio", "ingressi omaggio", "entrada libre", "entradas libres", "acceso libre"];
/** His list with everything that means the same. What he says instead is never one of them. */
export function wholeScoutWords(rules: readonly ScoutWordRule[]): ScoutWordRule[] {
  const free = new Set(FREE.map(fold)); return rules.map(rule => rule.never.some(word => free.has(fold(word).trim())) ? { ...rule, never: [...rule.never, ...FREE.filter(word => !rule.never.some(own => fold(own).trim() === fold(word)))] } : rule);
}
/** The forbidden words that a text uses: whole words only («freestyle» is another word), and not what it quotes from the other person's own post. */
export function forbiddenScoutWords(text: string, list: readonly ScoutWordRule[], post = ""): Array<{ word: string; say: ScoutWordRule["say"] }> {
  if (!list.length) return []; const rules = wholeScoutWords(list), theirs = fold(post), own = fold(text.replace(QUOTES, (all, ...parts) => { const inner = fold(String(parts.slice(0, 4).find(part => part !== undefined) ?? "")).trim(); return inner && theirs.includes(inner) ? " | " : all; }));
  const found = rules.flatMap(rule => rule.never.filter(word => { const plain = fold(word).trim(); return !!plain && new RegExp(`(?<![\\p{L}\\p{N}])${plain.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(own); }).map(word => ({ word, say: rule.say })));
  // «For free» is told once, as «free».
  return found.filter((item, index) => !found.some((other, at) => at !== index && (fold(other.word) === fold(item.word) ? at < index : ` ${fold(item.word)} `.includes(` ${fold(other.word)} `))));
}
/** «Free» that is surely not about paying: «feel free», «free time», «hassle-free», «are you free?», «if you're free», «I'm free».
 * When somebody «is free before midnight» or «on Saturday», it may be about getting in, so that one is asked. */
const ORDINARY = new RegExp([
  "\\bfeel free\\b", "\\bfree (?:time|hand|spirits?|space|agent|as a bird)\\b(?! (?:entry|entrance|access|admission))",
  "\\bfree to (?!(?:get|come|walk|go|be|enter|attend|join|visit|access|party|dance)\\b)\\w+", "\\b(?!(?:cover|charge|cost|fee|pay|price|ticket|entry)-)[a-z]+-free\\b",
  "\\bare you (?:all |guys )?free\\b(?! (?:to|before|until|till)\\b)", "\\b(?:if|when|whenever) (?:you|we|they)(?:['’]re| are) (?:all )?free\\b(?! (?:to|before|until|till)\\b)", "\\bI(?:['’]m| am) free\\b(?! (?:before|until|till)\\b)",
].join("|"), "gi");
/** The words to ask him about in a text of his own: the rule is for the guest list, so an ordinary phrase is left alone. A text of the machine has no such room. */
export const scoutWordsToConfirm = (text: string, list: readonly ScoutWordRule[], post = "") => forbiddenScoutWords(text.replace(ORDINARY, " | "), list, post);
/** Why a list cannot be kept, in plain words; null = it can. */
export function scoutWordsProblem(rules: readonly ScoutWordRule[]): string | null {
  for (const { never, say } of rules) { if (!never.length) return "Falta la palabra que no quieres usar."; for (const word of never) if (!/[\p{L}\p{N}]/u.test(word)) return `«${word}» no es una palabra.`; for (const phrase of [say.en, say.es]) { const clash = forbiddenScoutWords(phrase, rules)[0]; if (clash) return `«${phrase}» lleva «${clash.word}», que es una de las que no quieres usar.`; } }
  return null;
}
