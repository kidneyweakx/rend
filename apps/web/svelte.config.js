import adapter from '@sveltejs/adapter-static';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

/**
 * Fully prerendered, no fallback.
 *
 * The output is what the Worker serves as static assets from the same
 * deployment as the API (`assets.directory` in apps/api/wrangler.jsonc), so
 * there is no adapter-cloudflare here and no second Worker — see the note in
 * that file about why /.well-known stays on the API.
 *
 * `fallback` is deliberately unset: every route is known at build time, and a
 * SPA fallback would answer 200 for URLs that do not exist.
 */
/**
 * Paths the Worker answers before assets are consulted (`run_worker_first` in
 * apps/api/wrangler.jsonc). The site links to some of them — the api-catalog,
 * /health — and the prerenderer cannot reach them because they are not pages.
 * Anything else that 404s at build time is a broken link and fails the build.
 */
const WORKER_PREFIXES = ['/v1/', '/.well-known/', '/ap/', '/health'];

/** @type {import('@sveltejs/kit').Config} */
export default {
  preprocess: vitePreprocess(),
  kit: {
    adapter: adapter({ pages: 'build', assets: 'build', precompress: false, strict: true }),
    prerender: {
      handleHttpError: ({ path, message }) => {
        if (WORKER_PREFIXES.some((prefix) => path.startsWith(prefix))) return;
        throw new Error(message);
      },
    },
  },
};
