import { llmsTxt, markdownResponse } from '$lib/markdown';

export const prerender = true;

export const GET = () => markdownResponse(llmsTxt(), 'text/plain');
