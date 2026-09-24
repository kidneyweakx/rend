import { llmsFullTxt, markdownResponse } from '$lib/markdown';

export const prerender = true;

export const GET = () => markdownResponse(llmsFullTxt(), 'text/plain');
