import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CardGridTab from './CardGridTab';
import type { CardGridSortBy } from './CardGridTab';
import type { ActiveFilter, PropertyConfig } from './FilterBar';

/**
 * FilterBar is stubbed at the module boundary: the real one is covered by its
 * own suite, and the stub lets these tests drive `onActiveFiltersChange`
 * directly, which is what CardGridTab's filtering actually reads.
 */
let lastFilterBarProps: any = null;
vi.mock('./FilterBar', () => ({
  default: (props: any) => {
    lastFilterBarProps = props;
    return (
      <div data-testid="filter-bar">
        <input
          data-testid="filter-input"
          placeholder={props.placeholder}
          value={props.filterText}
          onChange={(e) => props.onFilterTextChange(e.target.value)}
        />
        <span data-testid="filter-properties">
          {(props.propertyNames || []).map((p: PropertyConfig) => p.name).join(',')}
        </span>
        <div data-testid="filter-bar-end">{props.endContent}</div>
      </div>
    );
  },
}));

interface Row {
  id: string;
  name: string;
  description: string;
  owner: string;
}

const rows: Row[] = [
  { id: '1', name: 'Revenue', description: 'quarterly revenue', owner: 'ana@corp.com' },
  { id: '2', name: 'Logistics', description: 'supply chain', owner: 'bo@corp.com' },
  { id: '3', name: 'Marketing', description: 'campaign revenue', owner: 'ana@corp.com' },
];

const getFilterValues = (item: Row, property: string): string[] => {
  switch (property) {
    case 'Name':
      return [item.name];
    case 'Description':
      return [item.description];
    case 'Owner':
      return [item.owner];
    default:
      return [item.name, item.description, item.owner];
  }
};

describe('CardGridTab', () => {
  const onSearchTermChange = vi.fn();
  const onSortByChange = vi.fn();

  const defaultProps = {
    items: rows,
    getKey: (item: Row) => item.id,
    searchTerm: '',
    onSearchTermChange,
    sortBy: 'name' as CardGridSortBy,
    onSortByChange,
    getFilterValues,
    placeholder: 'Filter by name or description',
    emptyMessage: 'Nothing here yet',
    renderCard: (item: Row) => <div data-testid={`card-${item.id}`}>{item.name}</div>,
  };

  // The real FilterBar reports filters from an event handler; drive the stub's
  // callback inside act() so the state update flushes the same way.
  const setFilters = (filters: ActiveFilter[]) => {
    act(() => {
      lastFilterBarProps.onActiveFiltersChange(filters);
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    lastFilterBarProps = null;
  });

  describe('Rendering', () => {
    it('renders one card per item through renderCard', () => {
      render(<CardGridTab {...defaultProps} />);

      expect(screen.getByTestId('card-1')).toBeInTheDocument();
      expect(screen.getByTestId('card-2')).toBeInTheDocument();
      expect(screen.getByTestId('card-3')).toBeInTheDocument();
    });

    it('forwards the placeholder to the FilterBar', () => {
      render(<CardGridTab {...defaultProps} />);

      expect(screen.getByTestId('filter-input')).toHaveAttribute(
        'placeholder',
        'Filter by name or description'
      );
    });

    it('defaults the filter properties to Name and Description', () => {
      render(<CardGridTab {...defaultProps} />);

      expect(screen.getByTestId('filter-properties')).toHaveTextContent('Name,Description');
    });

    it('uses caller-supplied filter properties when given', () => {
      render(
        <CardGridTab
          {...defaultProps}
          filterProperties={[
            { name: 'Name', mode: 'text' },
            { name: 'Owner', mode: 'text' },
          ]}
        />
      );

      expect(screen.getByTestId('filter-properties')).toHaveTextContent('Name,Owner');
    });

    it('uses getKey for the card keys without crashing on duplicates-free input', () => {
      const getKey = vi.fn((item: Row) => item.id);
      render(<CardGridTab {...defaultProps} getKey={getKey} />);

      expect(getKey).toHaveBeenCalledTimes(rows.length);
    });
  });

  describe('Empty state', () => {
    it('shows the empty message when there are no items', () => {
      render(<CardGridTab {...defaultProps} items={[]} />);

      expect(screen.getByText('Nothing here yet')).toBeInTheDocument();
      expect(screen.queryByTestId('card-1')).not.toBeInTheDocument();
    });

    it('keeps the FilterBar visible in the empty state', () => {
      render(<CardGridTab {...defaultProps} items={[]} />);

      expect(screen.getByTestId('filter-bar')).toBeInTheDocument();
    });

    it('shows the empty message when active filters eliminate every item', () => {
      render(<CardGridTab {...defaultProps} />);
      setFilters([{ property: 'Name', values: ['nothing-matches'] }]);

      expect(screen.getByText('Nothing here yet')).toBeInTheDocument();
    });
  });

  describe('Search text', () => {
    it('reports typed text through onSearchTermChange', async () => {
      render(<CardGridTab {...defaultProps} />);

      fireEvent.change(screen.getByTestId('filter-input'), { target: { value: 'rev' } });

      expect(onSearchTermChange).toHaveBeenCalledWith('rev');
    });

    it('is controlled - it renders the searchTerm it was given', () => {
      render(<CardGridTab {...defaultProps} searchTerm="revenue" />);

      expect(screen.getByTestId('filter-input')).toHaveValue('revenue');
    });

    it('does not filter on searchTerm itself - that is the parent\'s job', () => {
      render(<CardGridTab {...defaultProps} searchTerm="revenue" />);

      // All three items still render: the parent passes pre-filtered items.
      expect(screen.getByTestId('card-2')).toBeInTheDocument();
    });
  });

  describe('Sort pill', () => {
    it('shows the current sort axis', () => {
      render(<CardGridTab {...defaultProps} sortBy="name" />);
      expect(screen.getByText('Name')).toBeInTheDocument();
    });

    it('shows "Last modified" when sorted by lastModified', () => {
      render(<CardGridTab {...defaultProps} sortBy="lastModified" />);
      expect(screen.getByText('Last modified')).toBeInTheDocument();
    });

    it('opens the sort menu on click', async () => {
      const user = userEvent.setup();
      render(<CardGridTab {...defaultProps} />);

      await user.click(screen.getByText('Sort by'));

      // Pill label + both menu items.
      expect(screen.getAllByText('Name').length).toBeGreaterThan(1);
      expect(screen.getByText('Last modified')).toBeInTheDocument();
    });

    it('reports a new sort axis through onSortByChange', async () => {
      const user = userEvent.setup();
      render(<CardGridTab {...defaultProps} sortBy="name" />);

      await user.click(screen.getByText('Sort by'));
      await user.click(screen.getByText('Last modified'));

      expect(onSortByChange).toHaveBeenCalledWith('lastModified');
    });

    it('does not re-report the axis that is already selected', async () => {
      const user = userEvent.setup();
      render(<CardGridTab {...defaultProps} sortBy="name" />);

      await user.click(screen.getByText('Sort by'));
      // The menu item, not the pill label.
      const menuItems = screen.getAllByText('Name');
      await user.click(menuItems[menuItems.length - 1]);

      expect(onSortByChange).not.toHaveBeenCalled();
    });

    it('closes the menu after a selection', async () => {
      const user = userEvent.setup();
      render(<CardGridTab {...defaultProps} sortBy="name" />);

      await user.click(screen.getByText('Sort by'));
      await user.click(screen.getByText('Last modified'));

      // Back to just the pill label.
      expect(screen.getAllByText('Name')).toHaveLength(1);
    });

    it('does not sort the items itself - order is the caller\'s', () => {
      const { container } = render(<CardGridTab {...defaultProps} sortBy="lastModified" />);
      const names = Array.from(container.querySelectorAll('[data-testid^="card-"]')).map(
        (el) => el.textContent
      );
      expect(names).toEqual(['Revenue', 'Logistics', 'Marketing']);
    });
  });

  describe('Active filters', () => {
    it('shows every item when no filters are active', () => {
      render(<CardGridTab {...defaultProps} />);
      expect(screen.getAllByTestId(/^card-/)).toHaveLength(3);
    });

    it('filters on a single property, case-insensitively and by substring', () => {
      render(<CardGridTab {...defaultProps} />);
      setFilters([{ property: 'Name', values: ['REVEN'] }]);

      expect(screen.getByTestId('card-1')).toBeInTheDocument();
      expect(screen.queryByTestId('card-2')).not.toBeInTheDocument();
    });

    it('reads values through getFilterValues for the named property', () => {
      render(<CardGridTab {...defaultProps} />);
      setFilters([{ property: 'Owner', values: ['bo@corp.com'] }]);

      expect(screen.getAllByTestId(/^card-/)).toHaveLength(1);
      expect(screen.getByTestId('card-2')).toBeInTheDocument();
    });

    it('matches any value of a multi-value filter', () => {
      render(<CardGridTab {...defaultProps} />);
      setFilters([{ property: 'Name', values: ['Revenue', 'Logistics'] }]);

      expect(screen.getAllByTestId(/^card-/)).toHaveLength(2);
    });

    it('ANDs filters within a group', () => {
      render(<CardGridTab {...defaultProps} />);
      setFilters([
        { property: 'Owner', values: ['ana@corp.com'] },
        { property: 'Description', values: ['campaign'] },
      ]);

      expect(screen.getAllByTestId(/^card-/)).toHaveLength(1);
      expect(screen.getByTestId('card-3')).toBeInTheDocument();
    });

    it('ORs across groups when a filter starts one with isOr', () => {
      render(<CardGridTab {...defaultProps} />);
      setFilters([
        { id: 'a', property: 'Name', values: ['Revenue'] },
        { id: 'b', property: 'Name', values: ['Logistics'], isOr: true },
      ]);

      expect(screen.getAllByTestId(/^card-/)).toHaveLength(2);
      expect(screen.queryByTestId('card-3')).not.toBeInTheDocument();
    });

    it('falls back to every searchable value for an unknown property', () => {
      render(<CardGridTab {...defaultProps} />);
      setFilters([{ property: 'Unknown', values: ['supply'] }]);

      expect(screen.getAllByTestId(/^card-/)).toHaveLength(1);
      expect(screen.getByTestId('card-2')).toBeInTheDocument();
    });

    it('tolerates items whose filter values are empty', () => {
      const sparse: Row[] = [{ id: '9', name: '', description: '', owner: '' }];
      render(<CardGridTab {...defaultProps} items={sparse} />);
      setFilters([{ property: 'Name', values: ['anything'] }]);

      expect(screen.getByText('Nothing here yet')).toBeInTheDocument();
    });

    it('re-renders the full list once the filters are cleared', () => {
      render(<CardGridTab {...defaultProps} />);
      setFilters([{ property: 'Name', values: ['Revenue'] }]);
      expect(screen.getAllByTestId(/^card-/)).toHaveLength(1);

      setFilters([]);
      expect(screen.getAllByTestId(/^card-/)).toHaveLength(3);
    });
  });

  describe('Default export', () => {
    it('exports the component as default', () => {
      expect(CardGridTab).toBeDefined();
      expect(typeof CardGridTab).toBe('function');
    });
  });
});
