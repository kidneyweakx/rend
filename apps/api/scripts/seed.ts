// Dev-only seeding. Talks to a running `bun run dev` over HTTP, exactly like
// the app does — it has no special access to the bucket.
//
// This content exists so a local feed is not empty while you build screens. It
// must never be imported by the Worker or the app: rule 8 in CLAUDE.md is that
// nothing on a render path may invent data. An empty bucket is supposed to show
// an empty state.
//
//   bun run seed                      # against http://localhost:8787
//   API_URL=https://… bun run seed
//
// Posts go in as-is; whatever the API's softener does to them is the point.

import type { PostCategory } from '@repo/core';

const API_URL = process.env.API_URL ?? 'http://localhost:8787';

const DRAFTS: { text: string; category: PostCategory; topics?: string[] }[] = [
  { text: '樓下那隻橘貓今天躺在機車坐墊上，看起來比我有前途', category: 'cat_calories', topics: ['路邊的貓'] },
  { text: '柴犬把頭卡在水溝蓋裡，路人幫牠拔出來，牠一臉沒事', category: 'cat_calories', topics: ['沒差'] },
  { text: '巷口那隻三花每天下午三點準時出現，像在打卡', category: 'cat_calories', topics: ['路邊的貓'] },
  { text: '今天這杯珍奶茶味滿剛好的，冰塊也沒有很囂張', category: 'food_treaty', topics: ['大家開心就好'] },
  { text: '便當裡的茄子今天很軟爛，好事', category: 'food_treaty', topics: ['軟爛'] },
  { text: '鹹酥雞加九層塔真的差很多，但不加也沒關係', category: 'food_treaty', topics: ['宵夜'] },
  { text: '滷味的米血要最後放，這是我目前的人生心得', category: 'food_treaty', topics: ['宵夜'] },
  { text: '蛋餅要煎到有一點焦邊才對，但沒有也可以', category: 'food_treaty', topics: ['隨便啦'] },
  { text: '你知道雲林其實沒有雲林車站嗎', category: 'useless_fact', topics: ['無效知識'] },
  { text: '章魚有三顆心臟，其中兩顆在牠游泳的時候會停下來', category: 'useless_fact', topics: ['無效知識'] },
  { text: '蜂蜜放很久也不會壞，知道了也不會變厲害', category: 'useless_fact', topics: ['無效知識'] },
  { text: '香蕉是漿果，草莓不是。沒有要吵，只是這樣', category: 'useless_fact', topics: ['無效知識', '沒差'] },
  { text: '今天什麼都沒做，躺著就過去了，感覺不錯', category: 'soft_daily', topics: ['躺平'] },
  { text: '把要回的訊息拖到明天，明天再說', category: 'soft_daily', topics: ['算了啦'] },
  { text: '陽台的植物又活過來了，我什麼也沒做', category: 'soft_daily', topics: ['躺平'] },
  { text: '洗衣服曬到一半下雨，算了啦', category: 'soft_daily', topics: ['算了啦', '隨便啦'] },
];

async function main(): Promise<void> {
  // Real accounts need a passkey or Apple, neither of which a script has. The
  // dev route only exists when DEV_AUTH_SECRET is set, which it must not be in
  // production.
  const devSecret = process.env.DEV_AUTH_SECRET;
  if (!devSecret) {
    throw new Error(
      'DEV_AUTH_SECRET is not set. Put it in apps/api/.dev.vars and export the same value here.'
    );
  }

  const sessionResponse = await fetch(`${API_URL}/v1/auth/dev`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ secret: devSecret }),
  });
  if (!sessionResponse.ok) {
    throw new Error(
      `could not create a session: ${sessionResponse.status} — is \`bun run dev\` up, ` +
        'and does DEV_AUTH_SECRET match .dev.vars?'
    );
  }
  const { token, handle } = (await sessionResponse.json()) as { token: string; handle: string };
  console.log(`seeding as ${handle}`);

  let created = 0;
  for (const draft of DRAFTS) {
    const response = await fetch(`${API_URL}/v1/posts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(draft),
    });

    if (response.ok) {
      created += 1;
      continue;
    }

    const body = (await response.json().catch(() => null)) as
      | { error?: { code?: string; message?: string } }
      | null;
    // 409 night_snack is expected between 23:00 and 04:00 Taipei — the API is
    // refusing non-food posts, which is the feature working.
    console.warn(`skipped (${response.status} ${body?.error?.code ?? '?'}): ${draft.text}`);
  }

  console.log(`${created}/${DRAFTS.length} posts seeded`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
