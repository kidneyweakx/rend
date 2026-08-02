// The rule tables behind the 字詞降溫器 (word cooler).
//
// Everything here is a hand-curated lookup table, not a model. `soften()` and
// `analyzeHeat()` are fully deterministic: same input → same output, on the
// device and on the server. When the Gemini Flash path lands it replaces the
// rewrite step only — these tables stay as the offline fallback and as the
// detector that decides whether calling a model is worth it at all.
//
// Ordering matters: `SOFT_REPLACEMENTS` is applied longest-key-first so that
// 「超難吃」 is rewritten as a whole instead of leaving 「超」 behind.

/** Partisan flame vocabulary. Presence signals a political fight, not a stance. */
export const POLITICS_TERMS = [
  '藍白',
  '綠共',
  '塔綠班',
  '817',
  '426',
  '賣台',
  '舔共',
  '亡國感',
  '芒果乾',
  '認知作戰',
  '網軍',
  '覺青',
  '政治正確',
  '統派',
  '獨派',
  '滯台',
] as const;

/** Gender-war vocabulary — the 男女戰 detector. */
export const GENDER_TERMS = [
  '母豬',
  '田園女權',
  '仇女',
  '仇男',
  '普信',
  '直男癌',
  '公主病',
  '媽寶',
  '男人都',
  '女人都',
  '男生都',
  '女生都',
  '男的都',
  '女的都',
] as const;

/** 情緒勒索 — phrased as patterns because the shape is what matters, not a word. */
export const GUILT_PATTERNS: readonly RegExp[] = [
  /你要是[^。！？\n]{0,12}就/,
  /如果你真的[^。！？\n]{0,12}就/,
  /都是為你好/,
  /我為你[^。！？\n]{0,10}你卻/,
  /你怎麼可以/,
  /你根本不在乎/,
  /你都不[^。！？\n]{0,8}我/,
  /虧我[^。！？\n]{0,10}/,
  /沒有我你/,
  /是不是不愛我/,
];

/**
 * Hostile phrasing → the softened wording used in its place.
 *
 * Keys are matched as plain substrings (Chinese has no word boundaries), so
 * every key here must be specific enough that it cannot appear inside an
 * innocent word. That is why 「超」 alone is absent but 「超級」 is present:
 * bare 「超」 would mangle 超商 and 超過.
 */
export const HOSTILE_REPLACEMENTS: Readonly<Record<string, string>> = {
  超難吃: '可能不太合我胃口',
  有夠難吃: '可能不太合我胃口',
  難吃: '可能不太合我胃口',
  盤子: '價格對我來說有點可愛',
  白痴: '有自己的想法',
  智障: '有自己的節奏',
  智缺: '有自己的節奏',
  腦殘: '想法跟我不太一樣',
  垃圾: '不太適合我',
  廢物: '還在找方向',
  神經病: '心情可能不太好',
  有病: '心情可能不太好',
  白目: '有點天然',
  噁心: '不太習慣',
  超爛: '沒那麼順',
  很爛: '沒那麼順',
  爛透: '沒那麼順',
  最爛: '沒那麼順',
  閉嘴: '我們晚點再聊',
  吵屁: '慢慢說',
  靠北: '哎唷',
  靠杯: '哎唷',
  三小: '什麼呢',
  不爽: '有點在意',
  討厭: '沒那麼喜歡',
};

/**
 * Absolutes → hedges. Separate from {@link HOSTILE_REPLACEMENTS} because
 * 「一定」 is not an insult; it scores lower and gets its own label in the UI.
 */
export const ABSOLUTE_REPLACEMENTS: Readonly<Record<string, string>> = {
  每個人都: '有些人',
  所有人都: '有些人',
  超級: '有點',
  絕對: '可能',
  一定: '好像',
  根本: '好像',
  明明: '好像',
  完全: '有點',
  到底: '就',
};

export const SOFT_REPLACEMENTS: Readonly<Record<string, string>> = {
  ...HOSTILE_REPLACEMENTS,
  ...ABSOLUTE_REPLACEMENTS,
};

/** Longest key first — see the note at the top of the file. */
export const SOFT_REPLACEMENT_KEYS: readonly string[] = Object.keys(SOFT_REPLACEMENTS).sort(
  (a, b) => b.length - a.length
);

/** Replaces a run of 2+ exclamation marks. */
export const CALM_MARK = '～';

/** Replaces a run of 4+ exclamation marks — the loudest case gets the softest reply. */
export const CALM_KAOMOJI = '(*´ω｀*)';

/** Appended once when a post was cooled down, so the tone lands somewhere gentle. */
export const SOFT_TAIL = '～大家開心就好';
