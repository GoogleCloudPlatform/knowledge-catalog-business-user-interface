import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import ExplorerPanelSkeleton from './ExplorerPanelSkeleton';

// The overview skeleton has its own suite; stub it so these assertions are
// about the panel shell rather than the overview's internals.
vi.mock('../DetailPageOverview/DetailPageOverviewSkeleton', () => ({
  default: () => <div data-testid="overview-skeleton" />,
}));

const skeletons = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('.MuiSkeleton-root'));

describe('ExplorerPanelSkeleton', () => {
  it('renders the overview skeleton as the panel body', () => {
    render(<ExplorerPanelSkeleton />);
    expect(screen.getByTestId('overview-skeleton')).toBeInTheDocument();
  });

  it('draws its own Sections pill, so it replaces the real header', () => {
    const { container } = render(<ExplorerPanelSkeleton />);
    // The pill is the first rounded skeleton, 105x32.
    const pill = container.querySelector('.MuiSkeleton-rounded');

    expect(pill).toBeInTheDocument();
    expect(pill).toHaveStyle({ width: '105px', height: '32px' });
  });

  it('renders the header card avatar as a circular skeleton', () => {
    const { container } = render(<ExplorerPanelSkeleton />);
    expect(container.querySelector('.MuiSkeleton-circular')).toBeInTheDocument();
  });

  it('defaults to three tab placeholders', () => {
    const { container } = render(<ExplorerPanelSkeleton />);
    const tabs = skeletons(container).filter((el) =>
      (el as HTMLElement).style.width === '100px'
    );
    expect(tabs).toHaveLength(3);
  });

  it('renders the requested number of tab placeholders', () => {
    const { container } = render(<ExplorerPanelSkeleton tabCount={5} />);
    const tabs = skeletons(container).filter((el) =>
      (el as HTMLElement).style.width === '100px'
    );
    expect(tabs).toHaveLength(5);
  });

  it('renders no tab placeholders for a tabCount of 0', () => {
    const { container } = render(<ExplorerPanelSkeleton tabCount={0} />);
    const tabs = skeletons(container).filter((el) =>
      (el as HTMLElement).style.width === '100px'
    );
    expect(tabs).toHaveLength(0);
  });

  // The header card is the Box two levels above the circular avatar skeleton.
  const cardOf = (container: HTMLElement) =>
    container.querySelector('.MuiSkeleton-circular')!.parentElement!.parentElement!;

  it('defaults the header card background to white', () => {
    const { container } = render(<ExplorerPanelSkeleton />);
    expect(cardOf(container)).toHaveStyle({ background: '#FFFFFF' });
  });

  it('uses a caller-supplied card background, so it matches the real card', () => {
    const gradient = 'linear-gradient(88.29deg, #F6F7FF 0%, #F6FFFC 105.88%)';
    const { container } = render(<ExplorerPanelSkeleton cardBackground={gradient} />);

    expect(cardOf(container)).toHaveStyle({ background: gradient });
  });

  it('renders as a fragment - no single wrapper element around the whole panel', () => {
    const { container } = render(<ExplorerPanelSkeleton />);
    // Header block + body block as siblings at the top level.
    expect(container.children).toHaveLength(2);
  });

  it('exports the component as default', () => {
    expect(ExplorerPanelSkeleton).toBeDefined();
    expect(typeof ExplorerPanelSkeleton).toBe('function');
  });
});
