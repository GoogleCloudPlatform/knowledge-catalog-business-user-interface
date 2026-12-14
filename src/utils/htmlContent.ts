/**
 * @file htmlContent.ts
 * @description Shared rules for the rich text that arrives in aspect values and
 * entry documentation. Backend content is untrusted, so anything rendered as
 * markup goes through `sanitizeHtml` first.
 */
import DOMPurify from 'dompurify';
import { marked } from 'marked';

/** Tags we render. Anything else is dropped (its text is kept by DOMPurify). */
const ALLOWED_TAGS = [
  'p', 'div', 'span', 'br', 'hr',
  'strong', 'b', 'em', 'i', 'u', 's', 'ins', 'del', 'mark', 'sub', 'sup',
  'ul', 'ol', 'li',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'pre', 'code', 'blockquote',
  'a', 'img',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th',
];

const ALLOWED_ATTR = ['href', 'title', 'alt', 'src', 'colspan', 'rowspan', 'style'];

/**
 * Inline CSS worth keeping. Editors express underline (and often bold/italic)
 * as `style="text-decoration: underline"` rather than a tag, so dropping style
 * outright loses formatting the author applied. Everything outside this set is
 * removed, so source CSS cannot alter the panel's layout or typography scale.
 */
const ALLOWED_STYLE_PROPS = new Set([
  'text-decoration',
  'text-decoration-line',
  'text-decoration-style',
  'text-decoration-color',
  'text-decoration-thickness',
  'font-weight',
  'font-style',
  'text-align',
  'color',
  'background-color',
]);

/**
 * Whether a string carries markup we should render.
 *
 * Deliberately matches only known tag names: the looser `/<\/?[a-z][\s\S]*>/i`
 * used elsewhere in this codebase also matches ordinary text such as
 * `John Doe <john@example.com>`, which would then be parsed as markup and lose
 * the address. The tag name must be followed by `>`, `/>` or whitespace and an
 * attribute name - a word boundary is not enough, since `.`, `@` and `-` are
 * non-word characters and single-letter tags (`a`, `b`, `i`, ...) would then
 * match `<a@x.com>`, `<b-team@x.com>` or `x<a && b>y`.
 */
const HTML_TAG = new RegExp(`<\\/?(?:${ALLOWED_TAGS.join('|')})(?:\\s+[a-z_:][^>]*|\\s*\\/?)>`, 'i');

export const containsHtml = (value: string): boolean => HTML_TAG.test(value);

// Links are rendered in panels and tabs the user can't navigate back from
// easily, so send them to a new tab and sever the opener.
let hookRegistered = false;
const registerHook = () => {
  if (hookRegistered) return;
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A' && node.getAttribute('href')) {
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer');
    }
    if (node.tagName === 'IMG') {
      // Only http(s) images (no data:/blob: payloads), fetched without
      // revealing this app's URL to the image host.
      const src = node.getAttribute('src') || '';
      if (!/^https?:\/\//i.test(src)) node.removeAttribute('src');
      node.setAttribute('referrerpolicy', 'no-referrer');
    }
    if (node.hasAttribute?.('style')) {
      // Rebuilt from the allowlist rather than filtered in place: a declaration
      // the CSS parser didn't understand has no entry to remove, and would
      // otherwise survive in the original attribute text.
      const style = (node as HTMLElement).style;
      const kept: string[] = [];
      ALLOWED_STYLE_PROPS.forEach((prop) => {
        const value = style?.getPropertyValue(prop);
        if (value) kept.push(`${prop}: ${value}`);
      });
      if (kept.length) node.setAttribute('style', kept.join('; '));
      else node.removeAttribute('style');
    }
  });
  hookRegistered = true;
};

/** Untrusted HTML -> markup that is safe to inject. */
export const sanitizeHtml = (value: string): string => {
  registerHook();
  return DOMPurify.sanitize(value ?? '', {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input'],
  });
};

/**
 * Entry/aspect documentation, which may be Markdown or HTML depending on the
 * backend's `contentType` (case-insensitive; missing or any other value is
 * treated as HTML, the long-standing default). Markdown's own output - p, ul,
 * headings, code, tables, links, emphasis - already fits within `ALLOWED_TAGS`
 * above, so it goes through the same `sanitizeHtml` step either way.
 */
export const renderDocumentation = (content: string, contentType?: string | null): string => {
  const isMarkdown = String(contentType || '').toUpperCase() === 'MARKDOWN';
  const html = isMarkdown ? (marked.parse(content ?? '', { async: false }) as string) : (content ?? '');
  return sanitizeHtml(html);
};
