<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import TabBar from '$lib/ui/TabBar.svelte';

  // The topic directory is ordered calmest-first; there is no count column
  // because there is no count to rank by.
  const topics = ['貓', '宵夜', '植物', '甜點', '散步', '咖啡'];
</script>

<div class="m-body">
  <header class="m-header"><span class="m-display">找找看</span></header>
  <div class="field">
    <Icon name="search" size={20} />
    <span>找貼文或話題</span>
  </div>
  <p class="m-caption hint">打幾個字，找搜尋範圍內的貼文和話題</p>

  <div class="m-seg"><span class="on">全部</span><span>話題</span></div>

  <h4 class="m-label">最軟的話題</h4>
  <ul class="list">
    {#each topics as topic, i}
      <li>
        <span class="rank">{i + 1}</span>
        <span class="name">#{topic}</span>
        <Icon name="chevron" size={18} />
      </li>
    {/each}
  </ul>
  <p class="m-caption hint">越平靜的話題排越前面。這不是熱門榜。</p>
</div>
<TabBar current="search" />

<style>
  .field {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 48px;
    padding: 0 16px;
    border-radius: 16px;
    background: var(--bg3);
    color: var(--text3);
    font-size: 16px;
  }
  .hint {
    margin: 10px 4px 14px;
  }
  .list {
    list-style: none;
    margin: 8px 0 0;
    padding: 0;
    border-radius: 24px;
    background: var(--bg2);
    border: 1px solid var(--hair);
    overflow: hidden;
  }
  .list li {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 52px;
    padding: 0 16px;
    color: var(--text3);
  }
  .list li + li {
    border-top: 1px solid var(--hair);
  }
  .rank {
    width: 18px;
    font-size: 13px;
    color: var(--text3);
  }
  .name {
    flex: 1;
    color: var(--text1);
    font: 600 16px/1 var(--font-rounded);
  }
</style>
