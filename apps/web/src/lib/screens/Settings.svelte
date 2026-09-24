<script lang="ts">
  import { NUMBERS } from '$lib/content';
  import Icon from '$lib/ui/Icon.svelte';
  import TabBar from '$lib/ui/TabBar.svelte';

  // The four brand accents, as swatches. Same hex as ThemeContext's THEMES.
  const swatches = ['#C89F7B', '#8FB3D9', '#9BB98A', '#B39BD0'];

  const groups = [
    {
      title: '外觀',
      rows: [
        { label: '主題', value: '奶茶' },
        { label: '亮暗', value: '跟系統' },
        { label: '重點色', value: '', swatches: true },
      ],
    },
    { title: '防捲', rows: [{ label: '水豚指數', value: `${NUMBERS.capybaraDefault} 分鐘` }] },
    {
      title: '帳號',
      rows: [
        { label: '登入方式', value: 'Passkey' },
        { label: '我的貼文', value: '' },
        { label: '暴力模式', value: '關' },
      ],
    },
  ];
</script>

<div class="m-body">
  <header class="m-header"><span class="m-display">設定</span></header>
  {#each groups as group}
    <h4 class="m-label">{group.title}</h4>
    <ul class="list">
      {#each group.rows as row}
        <li>
          <span class="name">{row.label}</span>
          {#if row.swatches}
            <span class="sw">{#each swatches as s}<i style:background={s}></i>{/each}</span>
          {:else}
            <span class="value">{row.value}</span>
          {/if}
          <Icon name="chevron" size={18} />
        </li>
      {/each}
    </ul>
  {/each}
</div>
<TabBar current="settings" />

<style>
  .list {
    list-style: none;
    margin: 8px 0 18px;
    padding: 0;
    border-radius: 24px;
    background: var(--bg2);
    border: 1px solid var(--hair);
    overflow: hidden;
  }
  .list li {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 52px;
    padding: 0 16px;
    color: var(--text3);
  }
  .list li + li {
    border-top: 1px solid var(--hair);
  }
  .name {
    flex: 1;
    color: var(--text1);
    font-size: 16px;
  }
  .value {
    font-size: 15px;
    color: var(--text2);
  }
  .sw {
    display: flex;
    gap: 6px;
  }
  .sw i {
    width: 20px;
    height: 20px;
    border-radius: 9999px;
    border: 2px solid var(--bg2);
    box-shadow: 0 0 0 1px var(--hair);
  }
</style>
