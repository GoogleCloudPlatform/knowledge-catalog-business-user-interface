import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import DataProductGlyph from './DataProductGlyph';

describe('DataProductGlyph', () => {
  const svgOf = (container: HTMLElement) => container.querySelector('svg')!;

  it('renders an svg', () => {
    const { container } = render(<DataProductGlyph />);
    expect(svgOf(container)).toBeInTheDocument();
  });

  it('defaults to 24x24', () => {
    const { container } = render(<DataProductGlyph />);
    const svg = svgOf(container);

    expect(svg).toHaveAttribute('width', '24');
    expect(svg).toHaveAttribute('height', '24');
  });

  it('honours an explicit size on both axes', () => {
    const { container } = render(<DataProductGlyph size={18} />);
    const svg = svgOf(container);

    expect(svg).toHaveAttribute('width', '18');
    expect(svg).toHaveAttribute('height', '18');
  });

  it('keeps the 24-unit viewBox regardless of size, so the mark scales', () => {
    const { container } = render(<DataProductGlyph size={40} />);
    expect(svgOf(container)).toHaveAttribute('viewBox', '0 0 24 24');
  });

  it('applies a className when given', () => {
    const { container } = render(<DataProductGlyph className="tab-glyph" />);
    expect(svgOf(container)).toHaveClass('tab-glyph');
  });

  it('draws in currentColor so it inherits its context colour', () => {
    const { container } = render(<DataProductGlyph />);
    const path = container.querySelector('path')!;

    expect(path).toHaveAttribute('fill', 'currentColor');
    expect(path).toHaveAttribute('stroke', 'currentColor');
  });

  it('is decorative - hidden from assistive tech and not focusable', () => {
    const { container } = render(<DataProductGlyph />);
    const svg = svgOf(container);

    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg).toHaveAttribute('focusable', 'false');
  });

  it('exports the component as default', () => {
    expect(DataProductGlyph).toBeDefined();
    expect(typeof DataProductGlyph).toBe('function');
  });
});
