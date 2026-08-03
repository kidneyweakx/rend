// Fediverse post bodies arrive as HTML. xrend renders plain text, so this turns
// one into the other.
//
// Deliberately not a general-purpose sanitiser: nothing here ever produces
// markup, it produces a string that goes into a <Text>. Tags become whitespace
// or newlines and everything else is dropped, so there is no path from remote
// HTML to anything executable.

const BLOCK_BREAK = /<\/(?:p|div|h[1-6]|li|blockquote)>/gi;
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

function decodeEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-fA-F]+|\w+);/g, (match, name: string) => {
    const known = ENTITIES[name.toLowerCase()];
    if (known !== undefined) return known;

    if (name.startsWith('#x') || name.startsWith('#X')) {
      const code = Number.parseInt(name.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    if (name.startsWith('#')) {
      const code = Number.parseInt(name.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return match;
  });
}

export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(LINE_BREAK, '\n')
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
