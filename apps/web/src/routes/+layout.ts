/**
 * Every page is prerendered and ships no JavaScript.
 *
 * `csr = false` is the point, not an optimisation: these four pages are a
 * privacy policy, an EULA, a support page and a description. App Review opens
 * them, and so do crawlers and people on bad connections — all of which should
 * get the text out of the HTML rather than out of a hydration pass.
 */
export const prerender = true;
export const csr = false;
