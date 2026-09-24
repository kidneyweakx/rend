/**
 * The landing page's words, once.
 *
 * `+page.svelte` renders these as HTML, `index.md` and `llms-full.txt` render
 * them as Markdown, and the FAQ becomes FAQPage JSON-LD. An answer engine that
 * quotes the Markdown and a person reading the page get the same sentence —
 * the web version of why `packages/core` exists.
 *
 * Numbers come from `@repo/core`, not from this file. "連續滑 15 分鐘" on the
 * website is the same constant the capybara reads in the app, so changing the
 * default changes the marketing copy on the next build instead of making it a
 * lie.
 */
import {
  analyzeHeat,
  CAPYBARA_INDEX_MINUTES,
  CATEGORY_EMOJI,
  DEFAULT_CAPYBARA_INDEX,
  GRIND_LOCK_HOLD_MS,
  MAX_CUPS,
  MAX_TOPPINGS_PER_CUP,
  NIGHT_SNACK_END_HOUR,
  NIGHT_SNACK_START_HOUR,
  POST_CATEGORIES,
  POST_MAX_LENGTH,
  REACTION_EMOJI,
  REACTION_KINDS,
  soften,
  type HeatSignalKind,
  type PostCategory,
  type ReactionKind,
} from '@repo/core';

// The app's zh-Hant catalog is the source of truth for these labels; they are
// repeated here only because the website has no i18n runtime. Keep in step
// with apps/mobile/libs/i18n/locales/zh-Hant.json.
export const CATEGORY_LABEL: Record<PostCategory, string> = {
  cat_calories: '今日貓狗卡路里',
  food_treaty: '食物和平條約',
  useless_fact: '無效知識',
  soft_daily: '軟爛日常',
};

export const REACTION_LABEL: Record<ReactionKind, string> = {
  sip: '喝一口',
  melt: '融化了',
  drift: '飄過',
};

export const SIGNAL_LABEL: Record<HeatSignalKind, string> = {
  politics: '政治戰',
  gender: '男女戰',
  guilt: '情緒勒索',
  hostility: '攻擊性用詞',
  absolutes: '話說太滿',
  exclamation: '驚嘆號太多',
  repetition: '重複太多次',
};

export const categories = POST_CATEGORIES.map((id) => ({
  id,
  emoji: CATEGORY_EMOJI[id],
  label: CATEGORY_LABEL[id],
}));

export const reactions = REACTION_KINDS.map((id) => ({
  id,
  emoji: REACTION_EMOJI[id],
  label: REACTION_LABEL[id],
}));

const pad = (hour: number) => `${String(hour).padStart(2, '0')}:00`;

export const NUMBERS = {
  nightStart: pad(NIGHT_SNACK_START_HOUR),
  nightEnd: pad(NIGHT_SNACK_END_HOUR),
  capybaraDefault: DEFAULT_CAPYBARA_INDEX,
  capybaraChoices: [...CAPYBARA_INDEX_MINUTES],
  capybaraHoldMinutes: GRIND_LOCK_HOLD_MS / 60_000,
  maxCups: MAX_CUPS,
  maxToppings: MAX_TOPPINGS_PER_CUP,
  postMaxLength: POST_MAX_LENGTH,
};

// ---------------------------------------------------------------------------
// Demo drafts, run through the real softener at build time.
//
// The mockups on the page show what `soften()` and `analyzeHeat()` from
// @repo/core actually return for these sentences — the same function the
// compose screen previews with and the API stores with. Nothing about the
// "after" text, the heat level or the highlighted words is typed by hand, so if
// the lexicon changes, the landing page changes with it.
// ---------------------------------------------------------------------------

const WARM_DRAFT = '我家的貓今天又把杯子推下桌了，絕對是故意的！！！';
const HOT_DRAFT = '女生就是這樣，男的都是垃圾！！！';

function demo(input: string) {
  const heat = analyzeHeat(input);
  const result = soften(input);
  return {
    input,
    output: result.text,
    level: heat.level,
    score: heat.score,
    engine: result.engine,
    signals: heat.signals.map((signal) => ({
      kind: signal.kind,
      label: SIGNAL_LABEL[signal.kind],
      match: signal.match,
    })),
    changes: result.changes.filter((change) => change.from !== ''),
  };
}

export const softenDemo = demo(WARM_DRAFT);
export const hotDemo = demo(HOT_DRAFT);

// ---------------------------------------------------------------------------
// Copy
// ---------------------------------------------------------------------------

/** The answer-first paragraph. Written to be quotable on its own. */
export const DEFINITION =
  `xrend（中文名「軟」）是一個為聯邦宇宙（Fediverse）而生的瀏覽器，也是一個台灣做的反炎上社群 App。` +
  `它從 Mastodon、Misskey、matters.town 等 ActivityPub 站台讀公開貼文，先過一道「降溫器」再端給你：` +
  `太吵的不收、收進來的一定連回原文。它刻意拿掉讚、轉發和排行榜；吵架味太重的草稿沒有發布按鈕，只剩「算了啦」；` +
  `台北時間 ${NUMBERS.nightStart} 到 ${NUMBERS.nightEnd} 全站只收食物；` +
  `連續滑 ${NUMBERS.capybaraDefault} 分鐘會有一隻水豚擋住畫面叫你去喝水。` +
  `推薦排序不看互動數，個人化的「杯子」配方在你的手機上跑。`;

export interface Rule {
  id: string;
  kicker: string;
  title: string;
  lead: string;
  points: string[];
}

export const RULES: Rule[] = [
  {
    id: 'soften',
    kicker: '01 · 降溫器',
    title: '送出前，先降溫',
    lead: '偵測政治戰、男女戰、情緒勒索、攻擊性用詞與密集驚嘆號，在存下來之前改寫得平靜一點。',
    points: [
      'App 和伺服器跑的是同一個函式：你在打字時看到的預覽，就是實際會被存下來的字。',
      '原文一直都在，長按卡片就看得到 —— 不會把你的話改掉然後假裝那就是你寫的。',
      '卡片會標示是「規則降溫」還是「AI 降溫」。正規表達式改的字，不會掛 AI 的標籤。',
    ],
  },
  {
    id: 'whatever',
    kicker: '02 · 算了啦',
    title: '太熱的草稿，沒有發布按鈕',
    lead: '不是確認對話框，不是警告 —— 是那顆按鈕不存在。留下來的只有一顆大大的「算了啦」。',
    points: [
      '畫面會標出是哪幾個字造成的，改掉通常就過了。偵測到的每個訊號都是你真的打過的字。',
      '伺服器也會擋（HTTP 422 too_hot），所以改過的 client 繞不過去。',
      '按下「算了啦」會放煙火，恭喜你省下大約二十分鐘的人生。',
    ],
  },
  {
    id: 'night',
    kicker: '03 · 宵夜模式',
    title: `${NUMBERS.nightStart} 之後，只聊食物`,
    lead: `台北時間 ${NUMBERS.nightStart}–${NUMBERS.nightEnd}，全站只收「食物和平條約」。嚴肅的話題明天再說。`,
    points: [
      '時間由伺服器決定，改手機時鐘沒有用。',
      '訂閱的來源、話題頁也一樣吃宵夜模式 —— 沒有旁門。',
      '深夜的爭執沒有一次是值得的。',
    ],
  },
  {
    id: 'capybara',
    kicker: '04 · 防捲機制',
    title: '滑太久，水豚會來',
    lead: `連續滑 ${NUMBERS.capybaraDefault} 分鐘，一隻水豚蓋住整個畫面 ${NUMBERS.capybaraHoldMinutes} 分鐘：「你已經看夠多和平訊息了，現在去喝杯水或伸展一下。」`,
    points: [
      `「水豚指數」可以設 ${NUMBERS.capybaraChoices.join('／')} 分鐘，但沒有「關掉」—— ${Math.max(...NUMBERS.capybaraChoices)} 分鐘已經是最鬆的。`,
      'App 進背景時計時會暫停，回來時水豚不會已經在等你。',
      '它不是廣告，它是認真的。',
    ],
  },
];

export const NO_LIST = [
  { label: '讚', why: '只有三種反應，而且不參與排序。' },
  { label: '轉發', why: '沒有讓一句話被放大一百倍的按鈕。' },
  { label: '排行榜', why: '話題目錄按「軟度」排，越吵的排越後面。' },
  { label: '互動數排序', why: '反應數、留言數、停留時間，一個都不參與。' },
  { label: 'Email／密碼', why: 'Passkey 或 Apple 登入，名字是隨機給的。' },
  { label: '廣告與追蹤 SDK', why: 'App 裡一個都沒有裝。' },
];

export const COMPARE: Array<{ aspect: string; typical: string; xrend: string }> = [
  { aspect: '內容從哪來', typical: '一家公司的伺服器', xrend: '聯邦宇宙上很多台伺服器，你挑的站台和帳號' },
  { aspect: '回應方式', typical: '讚、轉發、引用', xrend: '🧋 喝一口、🫠 融化了、☁️ 飄過' },
  { aspect: '排序依據', typical: '互動數、停留時間', xrend: '軟度與新鮮度，加上分類與作者輪替' },
  { aspect: '吵架的草稿', typical: '照發', xrend: '沒有發布按鈕，只有「算了啦」' },
  { aspect: '深夜', typical: '什麼都有', xrend: `${NUMBERS.nightStart}–${NUMBERS.nightEnd} 只有食物` },
  { aspect: '一直滑', typical: '無限捲動', xrend: `${NUMBERS.capybaraDefault} 分鐘後水豚擋住畫面` },
  { aspect: '個人化', typical: '平台在伺服器上替你決定', xrend: '「杯子」配方在你的手機上排序，不上傳' },
  { aspect: '帳號', typical: 'Email、手機號碼', xrend: 'Passkey 或 Sign in with Apple' },
];

export const CUP = {
  title: '杯子：你自己的手搖飲配方',
  lead:
    `不想被平台決定看什麼，又不想調一堆百分比滑桿？xrend 用手搖飲點單當唯一的心智模型。` +
    `最多 ${NUMBERS.maxCups} 杯，每杯最多 ${NUMBERS.maxToppings} 顆加料。`,
  parts: [
    {
      name: '甜度',
      what: '推薦有多主動',
      levels: ['無糖', '微糖', '半糖', '少糖', '全糖'],
      note: '糖越多，越常端出你沒追蹤過的作者和主題；再甜也不會越過伺服器的安全底線。',
    },
    {
      name: '冰量',
      what: '想讀的篇幅',
      levels: ['多冰', '正常', '少冰', '去冰'],
      note: '只看得出字數長短，不假裝判斷「認不認真」。',
    },
    {
      name: '加料',
      what: '明確的興趣',
      levels: ['關鍵字／主題', '一個人', '文字樣子'],
      note: `滿 ${NUMBERS.maxToppings} 顆就得換掉一顆，沒有藏起來的無限權重。`,
    },
  ],
  local: [
    '排序、語意向量（ONNX）和配方都在你的手機上跑，伺服器只供應候選。',
    '杯子和加料不會送到 xrend 的伺服器，也不跨裝置同步。',
    '不觀察停留時間。你在一則貼文上停多久，這支手機不記、伺服器也不知道。',
  ],
};

export const FEDIVERSE = {
  title: '為聯邦宇宙而生的瀏覽器',
  lead:
    '聯邦宇宙很大、很分散，而且誰都能開一台伺服器。xrend 的工作是當那一層軟軟的玻璃：' +
    '你挑想看的站台和帳號，它去讀、去過濾、去降溫，再把原文的路留給你。',
  /** How a source becomes posts in the feed — the order the app actually does it. */
  steps: [
    {
      title: '挑一個來源',
      body: '一個站台上的標籤（例如 klog.tw 的 #貓），或一個帳號（例如 @hi176@matters.town）。不知道從哪開始，可以翻站台目錄。',
    },
    {
      title: '先看讀不讀得到',
      body: '沒探測過就不給訂。xrend 會真的去問那台伺服器一次，照實告訴你讀不讀得到、跑什麼軟體、這次有幾則能收。',
    },
    {
      title: '自己決定分類',
      body: '訂閱時由你決定它屬於哪一類，系統不會自己猜。同一個來源由第一個訂的人宣告，後來的人沿用。',
    },
    {
      title: '過降溫器，才進來',
      body: '每則貼文跟本地貼文過同一個降溫器。太吵的直接不收 —— 不是降溫之後轉貼，是不接。',
    },
  ],
  /** Tag vs actor: a room vs a person. */
  kinds: [
    {
      name: '標籤',
      example: 'klog.tw · #貓',
      what: '一個房間。一次請求換很多作者的貼文，便宜；但要那個站開放未登入讀取公開時間軸。',
    },
    {
      name: '帳號',
      example: '@hi176@matters.town',
      what: '一個人。讀的是 ActivityPub outbox，整個聯邦宇宙都有，是某些站台唯一的入口。',
    },
  ],
  /** What was actually tested, per software — none of this is guessable from the domain. */
  servers: [
    { software: 'Mastodon', tag: '可以', actor: '可以', note: '有些站關掉未登入讀取，標籤會讀不到（例如 g0v.social），改用帳號' },
    { software: 'Misskey', tag: '不行', actor: '可以', note: '沒有 Mastodon 的標籤 API' },
    { software: 'matters.town', tag: '不行', actor: '可以', note: 'ActivityPub gateway，只能讀不能寫' },
  ],
  rules: [
    '別人的貼文規則比自己的更嚴：只收 calm 和 warm，warm 走跟本地貼文一樣的降溫器。',
    '原文一定留著，卡片一定連回原站正本 —— 改寫別人的話再把原句藏起來，等於替人捏造發言。',
    '只收公開、非敏感、非轉推的貼文。有內容警告（CW）的直接跳過 —— xrend 沒有地方放警告，拿掉警告再貼是無視作者。',
    '圖片是參照，不是副本：直接從來源站台載入，作者刪圖就真的不見。',
    '作者在原站刪文，xrend 收到 Delete 就真的刪掉。',
    '讀不到就是讀不到。標籤讀不到不會偷偷換成讀帳號 —— 那會給你沒訂的東西。',
  ],
  write: [
    '連結你的 Mastodon 帳號，發文時可以順便發過去。只要求發文權限，不讀你的時間軸；授權走系統瀏覽器，不是 App 內的 WebView。',
    '送出去的是降溫後的版本，而且每則各自決定、預設關。',
    'xrend 本身也是一個 ActivityPub 伺服器（WebFinger、actor、inbox／outbox、HTTP Signature 都寫好了），正式站的對外聯邦目前還沒有開啟。',
  ],
  limits: '降溫器目前只懂中文。英文、日文的貼文幾乎不會被降溫 —— 所以預設的來源刻意挑食物、貓和日常，不挑 #台灣：那個標籤在這些站上幾乎全是政治的架，降溫器不是拿來洗一個本來就不該訂的來源的。',
};

export interface Faq {
  q: string;
  a: string;
}

export const FAQ: Faq[] = [
  { q: 'xrend 是什麼？', a: DEFINITION },
  {
    q: '為什麼沒有讚和轉發？',
    a: '因為會用互動數排序的動態，最後都會學會獎勵最擅長激怒人的東西。xrend 只有三種反應（喝一口、融化了、飄過），而且它們不參與排序。排序只看內容有多平靜、有多新，再加上分類與作者的輪替。',
  },
  {
    q: '降溫器會偷改我的話嗎？',
    a: '會改，但不偷。改寫在發布前就顯示在畫面上，原文永遠保留，長按卡片就看得到。卡片也會誠實標示是規則引擎還是 AI（Gemini Flash）改的。改寫用的是和伺服器同一份函式，所以預覽看到什麼，存下來就是什麼。',
  },
  {
    q: '為什麼我的貼文只剩「算了啦」？',
    a: '系統判定這則草稿很容易引起爭執時，發布按鈕不會出現。畫面會標出是哪幾個字觸發的，改掉通常就能發。伺服器同樣會拒絕（422 too_hot），這個規則沒有付費旁路。',
  },
  {
    q: '宵夜模式是幾點到幾點？',
    a: `台灣時間 ${NUMBERS.nightStart} 到隔天 ${NUMBERS.nightEnd}。這段時間全站只收「食物和平條約」分類。時間以伺服器為準，改手機時鐘沒有用。`,
  },
  {
    q: '水豚可以關掉嗎？',
    a: `不行。「水豚指數」可以設成 ${NUMBERS.capybaraChoices.join('、')} 分鐘（預設 ${NUMBERS.capybaraDefault}），水豚出現後會停留 ${NUMBERS.capybaraHoldMinutes} 分鐘。App 在背景時計時會暫停。`,
  },
  {
    q: '「杯子」是什麼？',
    a: `杯子是你在手機上調的 Feed 配方：甜度決定推薦多主動、冰量決定篇幅、加料是最多 ${NUMBERS.maxToppings} 個明確的興趣。最多 ${NUMBERS.maxCups} 杯，排序全部在裝置上完成，配方不會上傳到伺服器。`,
  },
  {
    q: '可以發什麼？',
    a: `只有四種分類：${categories.map((c) => `${c.emoji} ${c.label}`).join('、')}。每則最多 ${NUMBERS.postMaxLength} 字，可以加 #話題，但話題名稱也要過降溫器，而且是零容忍。`,
  },
  {
    q: '需要 email 或手機號碼嗎？',
    a: '不需要。用 Passkey（透過 iCloud 鑰匙圈同步）或 Sign in with Apple 登入，暱稱由系統從隨機 id 推導。也可以先用訪客模式看看，不用帳號。',
  },
  {
    q: 'xrend 是 Mastodon 客戶端嗎？',
    a: '比較像一個為聯邦宇宙而生的瀏覽器。它可以讀 Mastodon 的標籤時間軸，也可以讀任何 ActivityPub 帳號的公開 outbox（Misskey、matters.town 也行），先過降溫器再放進你的 feed。你也能連結自己的 Mastodon 帳號，發文時順便發過去。它不是完整的 Mastodon 客戶端：不會讀你的時間軸，也不代你追蹤或封鎖。',
  },
  {
    q: '可以在 xrend 看哪些聯邦站台？',
    a: '任何公開的 ActivityPub 帳號都能用「帳號」的方式訂；開放未登入讀取公開時間軸的 Mastodon 站台，還能訂它的「標籤」。訂之前 xrend 會先真的去問那台伺服器一次，讀不到就照實說，不給你一個永遠空著的訂閱。',
  },
  {
    q: '聯邦的貼文被降溫，原作者知道嗎？',
    a: '降溫只發生在 xrend 這一側的顯示，原站上的貼文一個字都沒動。每張卡片都會連回原站正本，也保留原文可以查看。太吵的貼文 xrend 直接不收，而不是改寫之後轉貼。',
  },
  {
    q: '降溫器看得懂英文嗎？',
    a: '目前只懂中文。它用的是手工整理的中文詞表，英文或日文的貼文幾乎不會被降溫 —— 偵測不到的東西，它不會假裝偵測到。',
  },
  {
    q: '「暴力模式」是什麼？',
    a: '唯一一個把規則關掉一半的開關：開了之後你讀得到沒降溫過的聯邦貼文，整個 App 會變成紅色提醒你。它只改變你看得到什麼 —— 發文的「算了啦」、宵夜模式和水豚一條都不會因此鬆動。',
  },
  {
    q: '有 Android 版嗎？',
    a: '目前只有 iOS。',
  },
  {
    q: '怎麼刪帳號？',
    a: '在 App 的「設定 → 登入方式 → 刪除帳號」。貼文、反應、話題、登入方式全部一起刪除，因為我們沒有你的 email，刪掉之後無法還原。',
  },
];
