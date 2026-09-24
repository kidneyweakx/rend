// Fediverse post bodies arrive as HTML. xrend renders plain text, so this turns
// one into the other.
//
// Deliberately not a general-purpose sanitiser: nothing here ever produces
// markup, it produces a string that goes into a <Text>. Tags become whitespace
// or newlines and everything else is dropped, so there is no path from remote
// HTML to anything executable.

const PARAGRAPH_BREAK = /<\/p>/gi;
const BLOCK_BREAK = /<\/(?:div|h[1-6]|li|blockquote)>/gi;
// Their *content* is not text either. Stripping only the tags would leave the
// body of a `<script>` sitting in the post as if the author had written it.
const NON_TEXT = /<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const LINE_BREAK = /<br\s*\/?>/gi;
const ANY_TAG = /<[^>]*>/g;

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  '#39': "'",
  '#x27': "'",
};

/**
 * `String.fromCodePoint` throws on anything past U+10FFFF, and one post with
 * `&#99999999;` in it used to take its whole source down with a RangeError.
 * Surrogates are refused too: on their own they are not characters.
 */
function codePoint(code: number, match: string): string {
  if (!Number.isInteger(code) || code < 0 || code > 0x10ffff) return match;
  if (code >= 0xd800 && code <= 0xdfff) return match;
  return String.fromCodePoint(code);
}

function decodeEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-fA-F]+|\w+);/g, (match, name: string) => {
    const known = ENTITIES[name.toLowerCase()];
    if (known !== undefined) return known;

    if (name.startsWith('#x') || name.startsWith('#X')) {
      return codePoint(Number.parseInt(name.slice(2), 16), match);
    }
    if (name.startsWith('#')) {
      return codePoint(Number.parseInt(name.slice(1), 10), match);
    }
    return match;
  });
}

export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(NON_TEXT, '')
      .replace(LINE_BREAK, '\n')
      .replace(PARAGRAPH_BREAK, '\n\n')
      .replace(BLOCK_BREAK, '\n')
      .replace(ANY_TAG, '')
  )
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .trim();
}
