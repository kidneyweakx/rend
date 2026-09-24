<script lang="ts">
  import { softenDemo } from '$lib/content';
  import PostCard from '$lib/ui/PostCard.svelte';
  import TabBar from '$lib/ui/TabBar.svelte';
</script>

<div class="m-body">
  <header class="m-header">
    <span class="m-display">xrend</span>
  </header>
  <div class="m-cups">
    <span class="m-cup on">☁️ 日常</span>
    <span class="m-cup">🐈 貓貓</span>
  </div>
  <div class="m-seg"><span class="on">全部</span><span>話題</span></div>
  <div class="m-stack">
    <PostCard
      category="cat_calories"
      text={softenDemo.output}
      original={softenDemo.input}
      softenedBy={softenDemo.engine}
      heat={0}
      handle="發呆的水豚"
      time="3 分鐘前"
      topics={['貓']}
      active="melt"
    />
    <PostCard
      category="food_treaty"
      text="今天的珍奶半糖去冰，剛剛好。"
      handle="半糖的雲"
      time="12 分鐘前"
    />
  </div>
</div>
<TabBar current="feed" />
