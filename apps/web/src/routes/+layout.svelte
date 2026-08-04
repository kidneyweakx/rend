<script lang="ts">
  import '../app.css';

  let { children } = $props();
</script>

<div class="wrap">
  <header class="site">
    <a class="brand" href="/">xrend</a>
    <nav class="site">
      <a href="/support">支援</a>
      <a href="/privacy">隱私政策</a>
      <a href="/terms">使用條款</a>
    </nav>
  </header>

  {@render children()}

  <footer class="site">
    <a href="/support">支援</a>
    <a href="/privacy">隱私政策</a>
    <a href="/terms">使用條款</a>
    <span class="meta">xrend</span>
  </footer>
</div>
