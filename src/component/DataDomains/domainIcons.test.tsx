import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { getDomainIcon } from './domainIcons';
import { GLOSSARY_COLORS } from '../../constants/glossaryIcons';

describe('getDomainIcon', () => {
  it('renders the domain mark for the glossary (root domain) tier', () => {
    const { container } = render(getDomainIcon('glossary'));
    expect(container.querySelector('[data-testid="DomainOutlinedIcon"]')).toBeInTheDocument();
    expect(container.querySelector('[data-testid="AccountTreeOutlinedIcon"]')).not.toBeInTheDocument();
  });

  it('renders the tree mark for both sub-domain tiers', () => {
    const category = render(getDomainIcon('category'));
    expect(category.container.querySelector('[data-testid="AccountTreeOutlinedIcon"]')).toBeInTheDocument();

    const term = render(getDomainIcon('term'));
    expect(term.container.querySelector('[data-testid="AccountTreeOutlinedIcon"]')).toBeInTheDocument();
  });

  it('colors each tier with the glossary palette by default', () => {
    const { container: glossary } = render(getDomainIcon('glossary'));
    expect(glossary.querySelector('svg')).toHaveStyle({ color: GLOSSARY_COLORS.glossary });

    const { container: category } = render(getDomainIcon('category'));
    expect(category.querySelector('svg')).toHaveStyle({ color: GLOSSARY_COLORS.category });

    const { container: term } = render(getDomainIcon('term'));
    expect(term.querySelector('svg')).toHaveStyle({ color: GLOSSARY_COLORS.term });
  });

  it('lets a caller override the color, e.g. the selected-row tint', () => {
    const { container } = render(getDomainIcon('category', 'medium', '#0D652D'));
    expect(container.querySelector('svg')).toHaveStyle({ color: '#0D652D' });
  });

  describe('sizing', () => {
    it('defaults to the small sidebar size', () => {
      const { container } = render(getDomainIcon('glossary'));
      expect(container.querySelector('svg')).toHaveStyle({ fontSize: '1rem' });
    });

    it('renders the medium size used by the details header', () => {
      const { container } = render(getDomainIcon('glossary', 'medium'));
      expect(container.querySelector('svg')).toHaveStyle({ fontSize: '1.5rem' });
    });

    it('renders the large size', () => {
      const { container } = render(getDomainIcon('term', 'large'));
      expect(container.querySelector('svg')).toHaveStyle({ fontSize: '2.5rem' });
    });

    it('never shrinks inside a flex row', () => {
      const { container } = render(getDomainIcon('category'));
      expect(container.querySelector('svg')).toHaveStyle({ flex: '0 0 auto' });
    });
  });

  it('keeps the palette color when no override is passed alongside a size', () => {
    const { container } = render(getDomainIcon('term', 'medium'));
    expect(container.querySelector('svg')).toHaveStyle({ color: GLOSSARY_COLORS.term });
  });
});
