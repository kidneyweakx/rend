import { absolute } from '$lib/site';

export const prerender = true;

/**
 * Content Signals (contentsignals.org) say what the pages may be used for:
 * search and answering questions, yes; training, no. The marketing copy is
 * meant to be quoted — that is what the Markdown twins are for — but xrend is
 * a place people write in, and "we let you train on it" is not a sentence this
 * robots.txt should be able to be read as saying about anything.
 *
 * `/v1/` and `/ap/` are the API and ActivityPub. They are rate limited and
 * hold other people's words; crawling them is not indexing a website.
 * `/.well-known/` stays open so the api-catalog can be found.
 *
 * If Cloudflare's managed robots.txt is ever turned on for the zone, it
 * prepends its own rules to this file — check the served result, not this one.
 */
export const GET = () =>
  new Response(
    [
      'User-agent: *',
      'Content-Signal: search=yes, ai-input=yes, ai-train=no',
      'Allow: /',
      'Disallow: /v1/',
      'Disallow: /ap/',
      '',
      `Sitemap: ${absolute('/sitemap.xml')}`,
      '',
    ].join('\n'),
    { headers: { 'content-type': 'text/plain; charset=utf-8' } }
  );
