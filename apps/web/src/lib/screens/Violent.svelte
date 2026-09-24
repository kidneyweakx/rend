<script lang="ts">
  import { analyzeHeat } from '@repo/core';
  import PostCard from '$lib/ui/PostCard.svelte';

  // A raw post keeps its real heat reading, so it still fades by the same
  // `visualDamping()` a cooled one would.
  const text = '你們這些人真的很扯！！！每次都這樣，永遠講不聽！！';
  import TabBar from '$lib/ui/TabBar.svelte';
</script>

<div class="m-body">
  <header class="m-header"><span class="m-display">xrend</span></header>
  <div class="warn">
    <div class="m-title sm">暴力模式開著</div>
    <div class="m-caption">
      你看得到沒降溫的聯邦貼文。發文的「算了啦」、宵夜模式和水豚一條都沒有鬆動。
    </div>
  </div>
  <div class="m-stack">
    <PostCard
      category="soft_daily"
      {text}
      raw
      heat={analyzeHeat(text).score}
      handle="@someone@example.social"
      time="20 分鐘前"
      remote="example.social"
    />
  </div>
</div>
<TabBar current="feed" />

<style>
  .warn {
    padding: 14px 16px;
    border-radius: 20px;
    background: var(--accent-soft);
    margin-bottom: 14px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
</style>
