import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import '@testing-library/jest-dom';
import FieldItem from './FieldItem';

vi.mock('../../assets/svg/ListIcon.svg', () => ({ default: 'edit-note-icon' }));
vi.mock('../../assets/svg/database_schema_icon.svg', () => ({ default: 'database-schema-icon' }));

const renderExpanded = (fieldValue: unknown) =>
  render(
    <FieldItem
      fieldName="field1"
      fieldValue={fieldValue}
      depth={0}
      expandedFieldPaths={new Set(['field1'])}
      onToggleField={() => {}}
      fieldPath="field1"
    />
  );

describe('FieldItem string value rendering', () => {
  it('renders plain text as-is', () => {
    const { container } = renderExpanded({ kind: 'stringValue', stringValue: 'plain text value' });
    expect(screen.getByText('plain text value')).toBeInTheDocument();
    expect(container.querySelector('p, ul, strong, em')).not.toBeInTheDocument();
  });

  it('renders HTML markup instead of showing escaped tags', () => {
    const { container } = renderExpanded({
      kind: 'stringValue',
      stringValue: '<p><strong>Governance:</strong> refreshed daily.</p>',
    });
    // The literal tag text must not appear as visible content.
    expect(screen.queryByText(/<p>/)).not.toBeInTheDocument();
    expect(container.querySelector('p > strong')).toBeInTheDocument();
    expect(screen.getByText('Governance:')).toBeInTheDocument();
    expect(container.textContent).toContain('refreshed daily.');
  });

  it('renders a list value with HTML content item-by-item', () => {
    renderExpanded({
      kind: 'stringValue',
      stringValue: '<ul><li>one</li><li>two</li></ul>',
    });
    expect(screen.getByText('one')).toBeInTheDocument();
    expect(screen.getByText('two')).toBeInTheDocument();
  });

  it('autolinks a bare URL (non-HTML path is unaffected by the fix)', () => {
    renderExpanded({ kind: 'stringValue', stringValue: 'https://example.com/report' });
    const link = screen.getByRole('link', { name: /https:\/\/example\.com\/report/ });
    expect(link).toHaveAttribute('href', 'https://example.com/report');
    expect(link).toHaveAttribute('target', '_blank');
  });

  it('renders an HTML link as a real, sanitized anchor', () => {
    renderExpanded({
      kind: 'stringValue',
      stringValue: '<a href="https://example.com">docs</a>',
    });
    const link = screen.getByRole('link', { name: 'docs' });
    expect(link).toHaveAttribute('href', 'https://example.com');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('does not treat an angle-bracketed contact value as markup', () => {
    renderExpanded({ kind: 'stringValue', stringValue: 'John Doe <john@example.com>' });
    expect(screen.getByText('John Doe <john@example.com>')).toBeInTheDocument();
  });

  it('neutralizes an inline event handler in an HTML value', () => {
    const { container } = renderExpanded({
      kind: 'stringValue',
      stringValue: '<img src="x" onerror="alert(1)">',
    });
    const img = container.querySelector('img');
    expect(img).not.toBeNull();
    expect(img).not.toHaveAttribute('onerror');
  });

  it('renders HTML carried inside a struct sub-field (leaf key/value path)', () => {
    renderExpanded({
      kind: 'structValue',
      structValue: {
        fields: {
          description: { kind: 'stringValue', stringValue: '<p>struct value</p>' },
        },
      },
    });
    expect(screen.getByText('struct value')).toBeInTheDocument();
    expect(screen.queryByText(/<p>/)).not.toBeInTheDocument();
  });
});
