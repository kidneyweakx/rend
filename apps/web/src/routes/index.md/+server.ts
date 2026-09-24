import { landingMarkdown, markdownResponse } from '$lib/markdown';

export const prerender = true;

export const GET = () => markdownResponse(landingMarkdown());
