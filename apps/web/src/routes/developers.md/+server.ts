import { developersMarkdown, markdownResponse } from '$lib/markdown';

export const prerender = true;

export const GET = () => markdownResponse(developersMarkdown());
