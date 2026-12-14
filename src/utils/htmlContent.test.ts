import { describe, it, expect } from 'vitest';
import { containsHtml, renderDocumentation, sanitizeHtml } from './htmlContent';

describe('containsHtml', () => {
  it('detects markup we render', () => {
    expect(containsHtml('<p>hello</p>')).toBe(true);
    expect(containsHtml('<ul><li>one</li></ul>')).toBe(true);
    expect(containsHtml('<strong>bold</strong>')).toBe(true);
    expect(containsHtml('<a href="https://example.com">docs</a>')).toBe(true);
    expect(containsHtml('<br>')).toBe(true);
    expect(containsHtml('text with <em>emphasis</em> inside')).toBe(true);
  });

  it('leaves plain text alone', () => {
    expect(containsHtml('plain text value')).toBe(false);
    expect(containsHtml('')).toBe(false);
    expect(containsHtml('https://example.com/report')).toBe(false);
    expect(containsHtml('a < b and c > d')).toBe(false);
  });

  it('does not treat an angle-bracketed email as markup', () => {
    // The looser /<\/?[a-z][\s\S]*>/i test used elsewhere matches this, which
    // would parse it as a tag and swallow the address.
    expect(containsHtml('John Doe <john@example.com>')).toBe(false);
  });

  it('does not treat emails or expressions that start with a single-letter tag name as markup', () => {
    expect(containsHtml('Suman <s.thakur@example.com>')).toBe(false);
    expect(containsHtml('Alice <a@example.com>')).toBe(false);
    expect(containsHtml('Bob <b-team@example.com>')).toBe(false);
    expect(containsHtml('Ivy <i_v@example.com>')).toBe(false);
    expect(containsHtml('x<a && b>y')).toBe(false);
  });

  it('still detects tags with attributes, self-closing tags and closing tags', () => {
    expect(containsHtml('<a href="https://x.test">x</a>')).toBe(true);
    expect(containsHtml('line<br/>break')).toBe(true);
    expect(containsHtml('line<br />break')).toBe(true);
    expect(containsHtml('<p class="c">x')).toBe(true);
    expect(containsHtml('text</b>')).toBe(true);
  });
});

describe('sanitizeHtml', () => {
  it('keeps formatting markup', () => {
    expect(sanitizeHtml('<p><strong>Governance:</strong> daily</p>'))
      .toBe('<p><strong>Governance:</strong> daily</p>');
    expect(sanitizeHtml('<ul><li>one</li><li>two</li></ul>'))
      .toBe('<ul><li>one</li><li>two</li></ul>');
    expect(sanitizeHtml('<u>underlined</u>')).toBe('<u>underlined</u>');
    expect(sanitizeHtml('<ins>inserted</ins>')).toBe('<ins>inserted</ins>');
  });

  it('sends links to a new tab without leaking the opener', () => {
    const out = sanitizeHtml('<a href="https://example.com">docs</a>');
    expect(out).toContain('href="https://example.com"');
    expect(out).toContain('target="_blank"');
    expect(out).toContain('rel="noopener noreferrer"');
  });

  it('keeps inline text formatting, including style-carried underline', () => {
    // Editors commonly emit underline as a style rather than a <u> tag.
    expect(sanitizeHtml('<span style="text-decoration: underline">u</span>'))
      .toContain('text-decoration');
    expect(sanitizeHtml('<span style="text-decoration-line: underline">u</span>'))
      .toContain('text-decoration-line');
    const combined = sanitizeHtml('<span style="font-weight:700;font-style:italic">x</span>');
    expect(combined).toContain('font-weight');
    expect(combined).toContain('font-style');
  });

  it('drops CSS that could disturb the surrounding layout', () => {
    const out = sanitizeHtml('<span style="position:fixed;top:0;font-size:80px;display:block">x</span>');
    expect(out).toBe('<span>x</span>');
  });

  describe('untrusted input', () => {
    it('strips script tags but keeps their text out of the markup', () => {
      expect(sanitizeHtml('<script>alert(1)</script>safe')).toBe('safe');
    });

    it('strips event handler attributes', () => {
      const out = sanitizeHtml('<img src="x" onerror="alert(1)">');
      expect(out).not.toContain('onerror');
      expect(out).toContain('<img');
    });

    it('strips javascript: hrefs', () => {
      const out = sanitizeHtml('<a href="javascript:alert(1)">x</a>');
      expect(out).not.toContain('javascript:');
      expect(out).toContain('x');
    });

    it('strips iframes and form controls', () => {
      expect(sanitizeHtml('<iframe src="https://evil.test"></iframe>')).toBe('');
      expect(sanitizeHtml('<form><input name="a"></form>')).toBe('');
    });

    it('drops a style declaration the CSS parser does not understand', () => {
      // Filtering in place would miss this: an unparsed declaration has no
      // entry to remove, so the original attribute text would survive.
      expect(sanitizeHtml('<div style="background:url(javascript:alert(1))">x</div>'))
        .toBe('<div>x</div>');
    });

    it('handles empty and nullish input', () => {
      expect(sanitizeHtml('')).toBe('');
      expect(sanitizeHtml(undefined as unknown as string)).toBe('');
    });

    it('drops an unknown tag but keeps its text', () => {
      expect(sanitizeHtml('<marquee>scrolling</marquee>')).toContain('scrolling');
      expect(sanitizeHtml('<marquee>scrolling</marquee>')).not.toContain('<marquee');
    });

    it('strips a style tag that would restyle the whole panel', () => {
      expect(sanitizeHtml('<style>body{display:none}</style>text')).toBe('text');
    });

    it('stays safe when sanitizing repeatedly (the hook registers once)', () => {
      const dirty = '<a href="https://example.test">x</a>';
      const once = sanitizeHtml(dirty);
      const twice = sanitizeHtml(sanitizeHtml(dirty));

      expect(twice).toBe(once);
      // The link rules are applied exactly once, not duplicated.
      expect(once.match(/target="_blank"/g)).toHaveLength(1);
    });
  });

  describe('allowed markup', () => {
    it('keeps lists', () => {
      const out = sanitizeHtml('<ul><li>one</li><li>two</li></ul>');
      expect(out).toContain('<ul>');
      expect(out).toContain('<li>one</li>');
    });

    it('keeps headings and blockquotes', () => {
      expect(sanitizeHtml('<h2>Title</h2>')).toBe('<h2>Title</h2>');
      expect(sanitizeHtml('<blockquote>quoted</blockquote>')).toBe('<blockquote>quoted</blockquote>');
    });

    it('keeps tables with their span attributes', () => {
      const out = sanitizeHtml('<table><tbody><tr><td colspan="2">cell</td></tr></tbody></table>');
      expect(out).toContain('<table>');
      expect(out).toContain('colspan="2"');
    });

    it('keeps code blocks', () => {
      expect(sanitizeHtml('<pre><code>npm run build</code></pre>'))
        .toBe('<pre><code>npm run build</code></pre>');
    });

    it('keeps an image with its alt text', () => {
      const out = sanitizeHtml('<img src="https://example.test/a.png" alt="a chart">');
      expect(out).toContain('alt="a chart"');
      expect(out).toContain('src="https://example.test/a.png"');
    });

    it('loads images without a referrer', () => {
      expect(sanitizeHtml('<img src="https://example.test/a.png">')).toContain('referrerpolicy="no-referrer"');
    });

    it('drops non-http(s) image sources such as data: URIs', () => {
      const out = sanitizeHtml('<img src="data:image/png;base64,AAAA" alt="x">');
      expect(out).not.toContain('data:');
      expect(out).toContain('alt="x"');
    });

    it('keeps the text-align and color style properties', () => {
      const out = sanitizeHtml('<p style="text-align: center; color: rgb(255, 0, 0)">x</p>');
      expect(out).toContain('text-align: center');
      expect(out).toContain('color: rgb(255, 0, 0)');
    });

    it('leaves a link without an href untouched by the new-tab rule', () => {
      expect(sanitizeHtml('<a>no href</a>')).toBe('<a>no href</a>');
    });
  });
});

describe('renderDocumentation', () => {
  it('renders Markdown when contentType is MARKDOWN (case-insensitive)', () => {
    const out = renderDocumentation('# Title\n\nSome **bold** text', 'markdown');
    expect(out).toContain('<h1>Title</h1>');
    expect(out).toContain('<strong>bold</strong>');
  });

  it('treats a missing or other contentType as HTML', () => {
    expect(renderDocumentation('<p>Hi</p>')).toBe('<p>Hi</p>');
    expect(renderDocumentation('**not markdown**', 'HTML')).toBe('**not markdown**');
  });

  it('strips javascript: links produced from Markdown', () => {
    const out = renderDocumentation('[x](javascript:alert(1))', 'MARKDOWN');
    expect(out).not.toContain('javascript:');
  });

  it('sanitizes raw HTML embedded in Markdown', () => {
    const out = renderDocumentation('Hello <img src=x onerror="alert(1)"> <script>alert(2)</script>', 'MARKDOWN');
    expect(out).not.toContain('onerror');
    expect(out).not.toContain('<script');
  });

  it('handles empty and nullish content', () => {
    expect(renderDocumentation('', 'MARKDOWN')).toBe('');
    expect(renderDocumentation(undefined as unknown as string)).toBe('');
  });
});
