<script lang="ts">
  /**
   * The cup workshop: switcher, the cup drawing with its topping balls, the
   * 甜度 / 冰量 chips and the apply button. Levels are the app's own labels.
   */
  import { CUP, NUMBERS } from '$lib/content';
  import TabBar from '$lib/ui/TabBar.svelte';

  const [sweet, ice] = CUP.parts;
  const toppings = [
    { label: '貓', strength: '濃' },
    { label: '甜點', strength: '正常' },
    { label: '短文字', strength: '淡' },
  ];
</script>

<div class="m-body">
  <header class="m-header">
    <span class="m-display">我的杯子</span>
  </header>
  <p class="m-sub">每一杯都是你自己的本地配方。</p>
  <div class="m-cups">
    <span class="m-cup on">☁️ 日常</span>
    <span class="m-cup">🐈 貓貓</span>
    <span class="m-cup add">＋</span>
  </div>

  <div class="stage">
    <div class="cup">
      <span class="straw"></span>
      <span class="lid"></span>
      <div class="glass">
        {#each toppings as t, i}
          <span class="ball" style:left="{14 + i * 30}px" style:bottom="{10 + (i % 2) * 12}px"></span>
        {/each}
      </div>
    </div>
    <div class="summary">
      <span class="m-title">日常</span>
      <span class="m-caption">半糖、少冰、加料：{toppings.map((t) => t.label).join('、')}</span>
      <div class="balls">
        {#each toppings as t}<span class="m-chip">{t.label} · {t.strength}</span>{/each}
        {#if toppings.length < NUMBERS.maxToppings}<span class="m-chip add">＋ 加一個料</span>{/if}
      </div>
    </div>
  </div>

  <div class="row">
    <span class="m-label">{sweet!.name}</span>
    <div class="chips">
      {#each sweet!.levels as level}<span class="m-chip" class:on={level === '半糖'}>{level}</span>{/each}
    </div>
  </div>
  <div class="row">
    <span class="m-label">{ice!.name}</span>
    <div class="chips">
      {#each ice!.levels as level}<span class="m-chip" class:on={level === '少冰'}>{level}</span>{/each}
    </div>
  </div>

  <div class="apply"><span class="m-btn lg">套用這杯</span></div>
</div>
<TabBar current="cups" />

<style>
  .stage {
    display: flex;
    gap: 16px;
    align-items: center;
    margin: 18px 0 10px;
    padding: 16px;
    border-radius: 28px;
    background: var(--bg2);
    border: 1px solid var(--hair);
  }
  .cup {
    position: relative;
    width: 116px;
    height: 170px;
    flex: none;
  }
  .straw {
    position: absolute;
    left: 66px;
    top: 0;
    width: 10px;
    height: 70px;
    border-radius: 5px;
    background: var(--accent);
    transform: rotate(12deg);
  }
  .lid {
    position: absolute;
    left: 2px;
    right: 2px;
    top: 26px;
    height: 16px;
    border-radius: 10px 10px 4px 4px;
    border: 2px solid var(--accent);
    background: var(--bg2);
  }
  .glass {
    position: absolute;
    left: 8px;
    right: 8px;
    top: 40px;
    bottom: 0;
    border: 2px solid var(--accent);
    border-top: 0;
    border-radius: 6px 6px 26px 26px;
    background: linear-gradient(to top, var(--accent-soft) 70%, transparent 70%);
    overflow: hidden;
  }
  .ball {
    position: absolute;
    width: 26px;
    height: 26px;
    border-radius: 9999px;
    background: var(--text2);
    opacity: 0.85;
  }
  .summary {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }
  .balls {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 4px;
  }
  .add {
    color: var(--text3);
  }
  .row {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-top: 14px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .apply {
    margin-top: 20px;
  }
</style>
