import { describe, expect, test } from 'bun:test';
import { htmlToText } from '../src/fediverse/html';

describe('htmlToText', () => {
  test('turns paragraphs into blank-line-separated text', () => {
    expect(htmlToText('<p>第一段</p><p>第二段</p>')).toBe('第一段\n\n第二段');
  });

  test('turns <br> into a single newline', () => {
    expect(htmlToText('<p>一<br />二</p>')).toBe('一\n二');
  });

  test('drops every tag, including ones that could execute', () => {
    const text = htmlToText('<p>hi<script>alert(1)</script></p>');
    expect(text).not.toContain('<');
    expect(text).not.toContain('script');
  });

  test('unwraps mention and hashtag anchors to their text', () => {
    expect(htmlToText('<p><a href="https://x/tags/cat">#cat</a> 好可愛</p>')).toBe('#cat 好可愛');
  });

  test('decodes the entities that actually show up in fediverse content', () => {
    expect(htmlToText('<p>a &amp; b &lt;c&gt; &quot;d&quot; &#39;e&#39;</p>')).toBe(
      'a & b <c> "d" \'e\''
    );
  });

  test('decodes numeric and hex entities', () => {
    expect(htmlToText('<p>&#26085;&#x672c;</p>')).toBe('日本');
  });

  test('leaves an unknown entity alone rather than mangling it', () => {
    expect(htmlToText('<p>&notarealentity;</p>')).toBe('&notarealentity;');
  });

  test('collapses runaway blank lines and trims', () => {
    expect(htmlToText('<p>a</p><p></p><p></p><p>b</p>  ')).toBe('a\n\nb');
  });

  test('empty markup produces an empty string, not whitespace', () => {
    expect(htmlToText('<p></p>')).toBe('');
  });
});
