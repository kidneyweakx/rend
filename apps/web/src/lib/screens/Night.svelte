<script lang="ts">
  import { NUMBERS } from '$lib/content';
  import PostCard from '$lib/ui/PostCard.svelte';
  import TabBar from '$lib/ui/TabBar.svelte';
</script>

<div class="m-body">
  <header class="m-header"><span class="m-display">xrend</span></header>
  <div class="banner">
    <span class="emoji">🍢</span>
    <div>
      <div class="m-title sm">宵夜時間</div>
      <div class="m-caption">現在只有食物，嚴肅的話題明天再說</div>
    </div>
  </div>
  <div class="m-stack">
    <PostCard
      category="food_treaty"
      text="煮了一碗泡麵，加一顆蛋跟一點蔥。今天就這樣結束也很好。"
      handle="打瞌睡的貓"
      time="剛剛"
      topics={['宵夜']}
      active="sip"
    />
    <PostCard category="food_treaty" text="巷口的鹹酥雞還開著。" handle="軟爛的水豚" time="8 分鐘前" />
  </div>
  <p class="m-caption hours">台北時間 {NUMBERS.nightStart}–{NUMBERS.nightEnd}</p>
</div>
<TabBar current="feed" />

<style>
  .banner {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 14px 16px;
    border-radius: 20px;
    background: var(--accent-soft);
    margin-bottom: 14px;
  }
  .emoji {
    font-size: 28px;
  }
  .hours {
    text-align: center;
    margin-top: 12px;
  }
</style>
