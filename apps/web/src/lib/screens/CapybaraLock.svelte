<script lang="ts">
  import Capybara from '$lib/ui/Capybara.svelte';
</script>

<div class="lock">
  <Capybara width={280} />
  <h4 class="m-display md">你已經看夠多和平訊息了</h4>
  <p class="m-sub center">現在去喝杯水或伸展一下</p>
  <div class="slot"><span class="m-btn lg disabled">再等 42 秒</span></div>
</div>

<style>
  .lock {
    position: absolute;
    inset: 54px 0 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 14px;
    padding: 0 28px 120px;
    text-align: center;
  }
  h4 {
    margin: 24px 0 0;
  }
  .center {
    text-align: center;
  }
  .slot {
    position: absolute;
    left: 20px;
    right: 20px;
    bottom: 48px;
  }
</style>
