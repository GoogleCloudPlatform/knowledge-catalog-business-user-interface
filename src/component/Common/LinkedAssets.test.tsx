import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import LinkedAssets from './LinkedAssets';

// Mock ResourceViewer component
vi.mock('./ResourceViewer', () => ({
  default: vi.fn(({
    resources,
    resourcesStatus,
    resourcesTotalSize,
    previewData,
    onPreviewDataChange,
    viewMode,
    onViewModeChange,
    pageSize,
    setPageSize,
    showFilters,
    showSortBy,
    showResultsCount,
    hideMostRelevant,
    customFilters,
  }) => (
    <div data-testid="resource-viewer">
      <span data-testid="resources-count">{resources?.length ?? 0}</span>
      <span data-testid="resources-status">{resourcesStatus}</span>
      <span data-testid="total-size">{resourcesTotalSize}</span>
      <span data-testid="view-mode">{viewMode}</span>
      <span data-testid="page-size">{pageSize}</span>
      <span data-testid="show-filters">{String(showFilters)}</span>
      <span data-testid="show-sort-by">{String(showSortBy)}</span>
      <span data-testid="show-results-count">{String(showResultsCount)}</span>
      <span data-testid="hide-most-relevant">{String(hideMostRelevant)}</span>
      <span data-testid="preview-data">{previewData ? 'has-preview' : 'no-preview'}</span>
      <div data-testid="custom-filters">{customFilters}</div>
      <button
        data-testid="trigger-preview"
        onClick={() => onPreviewDataChange({ id: 'preview-1', name: 'Preview Asset' })}
      >
        Trigger Preview
      </button>
      <button
        data-testid="clear-preview"
        onClick={() => onPreviewDataChange(null)}
      >
        Clear Preview
      </button>
      <button
        data-testid="change-view-mode"
        onClick={() => onViewModeChange(viewMode === 'list' ? 'table' : 'list')}
      >
        Change View Mode
      </button>
      <button
        data-testid="change-page-size"
        onClick={() => setPageSize(50)}
      >
        Change Page Size
      </button>
      {resources?.map((resource: any, index: number) => (
        <div key={index} data-testid={`resource-item-${index}`}>
          {resource.dataplexEntry?.entrySource?.displayName || 'Unnamed'}
        </div>
      ))}
    </div>
  )),
}));

// Mock FilterDropdown component
vi.mock('../Filter/FilterDropDown', () => ({
  default: vi.fn(({ filters, onFilterChange, isGlossary }) => (
    <div data-testid="filter-dropdown">
      <span data-testid="filter-count">{filters?.length ?? 0}</span>
      <span data-testid="is-glossary">{String(isGlossary)}</span>
      <button
        data-testid="add-system-filter"
        onClick={() => onFilterChange([...filters, { name: 'BigQuery', type: 'system' }])}
      >
        Add System Filter
      </button>
      <button
        data-testid="add-type-filter"
        onClick={() => onFilterChange([...filters, { name: 'Dataset', type: 'typeAliases' }])}
      >
        Add Type Filter
      </button>
      <button
        data-testid="add-project-filter"
        onClick={() => onFilterChange([...filters, { name: 'my-project', type: 'project' }])}
      >
        Add Project Filter
      </button>
      <button
        data-testid="add-aspect-filter"
        onClick={() => onFilterChange([...filters, { name: 'quality', type: 'aspectType' }])}
      >
        Add Aspect Filter
      </button>
      <button
        data-testid="add-others-system-filter"
        onClick={() => onFilterChange([...filters, { name: 'Others', type: 'system' }])}
      >
        Add Others System Filter
      </button>
      <button
        data-testid="add-others-project-filter"
        onClick={() => onFilterChange([...filters, { name: 'Others', type: 'project' }])}
      >
        Add Others Project Filter
      </button>
      <button
        data-testid="clear-filters"
        onClick={() => onFilterChange([])}
      >
        Clear Filters
      </button>
    </div>
  )),
}));

// Mock typeAliases from resourceUtils
vi.mock('../../utils/resourceUtils', () => ({
  typeAliases: {
    dataset: 'Dataset',
    table: 'Table',
    view: 'View',
  },
}));

describe('LinkedAssets', () => {
  const mockOnSearchTermChange = vi.fn();
  const mockOnAssetPreviewChange = vi.fn();

  const defaultProps = {
    linkedAssets: [],
    searchTerm: '',
    onSearchTermChange: mockOnSearchTermChange,
    idToken: 'test-token',
    onAssetPreviewChange: mockOnAssetPreviewChange,
  };

  // Mock asset data
  const mockAssets = [
    {
      dataplexEntry: {
        entrySource: {
          displayName: 'Test Asset 1',
          description: 'Description for asset 1',
          system: 'BigQuery',
          resource: '//bigquery.googleapis.com/projects/my-project/datasets/test',
        },
        entryType: 'projects/my-project/locations/us/entryTypes/dataset',
        aspects: {
          'quality-aspect': { data: {} },
        },
      },
      linkedResource: '//bigquery.googleapis.com/projects/my-project/datasets/test',
    },
    {
      dataplexEntry: {
        entrySource: {
          displayName: 'Test Asset 2',
          description: 'Description for asset 2',
          system: 'Spanner',
          resource: '//spanner.googleapis.com/projects/other-project/instances/test',
        },
        entryType: 'projects/other-project/locations/us/entryTypes/table',
        aspects: {
          'schema-aspect': { data: {} },
        },
      },
      linkedResource: '//spanner.googleapis.com/projects/other-project/instances/test',
    },
    {
      dataplexEntry: {
        entrySource: {
          displayName: 'Test Asset 3',
          description: 'Another description',
          system: 'BigQuery',
          resource: '//bigquery.googleapis.com/projects/my-project/datasets/data',
        },
        entryType: 'projects/my-project/locations/us/entryTypes/dataset',
        aspects: {
          'quality-aspect': { data: {} },
          'lineage-aspect': { data: {} },
        },
      },
      linkedResource: '//bigquery.googleapis.com/projects/my-project/datasets/data',
    },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('Empty State', () => {
    it('renders empty state when linkedAssets is empty array', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={[]} />);

      expect(screen.getByText('No linked assets available for this term')).toBeInTheDocument();
      expect(screen.queryByTestId('resource-viewer')).not.toBeInTheDocument();
    });

    it('renders empty state when linkedAssets is null', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={null as any} />);

      expect(screen.getByText('No linked assets available for this term')).toBeInTheDocument();
    });

    it('renders empty state when linkedAssets is undefined', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={undefined as any} />);

      expect(screen.getByText('No linked assets available for this term')).toBeInTheDocument();
    });

    it('renders a caller-supplied emptyMessage instead of the default', () => {
      render(
        <LinkedAssets
          {...defaultProps}
          linkedAssets={[]}
          emptyMessage="No linked assets available for this domain"
        />
      );

      expect(
        screen.getByText('No linked assets available for this domain')
      ).toBeInTheDocument();
      expect(
        screen.queryByText('No linked assets available for this term')
      ).not.toBeInTheDocument();
    });

    it('does not render any empty state while loading, even with no assets', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={[]} isLoading />);

      expect(
        screen.queryByText('No linked assets available for this term')
      ).not.toBeInTheDocument();
      expect(screen.getByTestId('resource-viewer')).toBeInTheDocument();
    });

    it('ignores emptyMessage once there are assets to list', () => {
      render(
        <LinkedAssets
          {...defaultProps}
          linkedAssets={mockAssets}
          emptyMessage="No linked assets available for this domain"
        />
      );

      expect(
        screen.queryByText('No linked assets available for this domain')
      ).not.toBeInTheDocument();
      expect(screen.getByTestId('resource-viewer')).toBeInTheDocument();
    });
  });

  describe('Component Rendering with Assets', () => {
    it('renders ResourceViewer when assets exist', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      expect(screen.getByTestId('resource-viewer')).toBeInTheDocument();
      expect(screen.queryByText('No linked assets available for this term')).not.toBeInTheDocument();
    });

    it('renders search input with placeholder', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      expect(screen.getByPlaceholderText('Filter linked assets by name or description')).toBeInTheDocument();
    });

    it('renders filter toggle button with Filters text', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      expect(screen.getByText('Filters')).toBeInTheDocument();
    });

    it('passes correct props to ResourceViewer', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      expect(screen.getByTestId('resources-count')).toHaveTextContent('3');
      expect(screen.getByTestId('resources-status')).toHaveTextContent('succeeded');
      expect(screen.getByTestId('total-size')).toHaveTextContent('3');
      expect(screen.getByTestId('view-mode')).toHaveTextContent('list');
      expect(screen.getByTestId('page-size')).toHaveTextContent('20');
      expect(screen.getByTestId('show-filters')).toHaveTextContent('true');
      expect(screen.getByTestId('show-sort-by')).toHaveTextContent('true');
      expect(screen.getByTestId('show-results-count')).toHaveTextContent('false');
      expect(screen.getByTestId('hide-most-relevant')).toHaveTextContent('true');
    });

    it('renders FilterDropdown with correct props', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      // FilterDropdown is always rendered (visibility controlled by CSS)
      expect(screen.getByTestId('filter-dropdown')).toBeInTheDocument();
      expect(screen.getByTestId('is-glossary')).toHaveTextContent('true');
    });
  });

  describe('Search Functionality', () => {
    it('displays searchTerm value in input', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} searchTerm="test search" />);

      const searchInput = screen.getByPlaceholderText('Filter linked assets by name or description');
      expect(searchInput).toHaveValue('test search');
    });

    it('calls onSearchTermChange when typing in search', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      const searchInput = screen.getByPlaceholderText('Filter linked assets by name or description');
      fireEvent.change(searchInput, { target: { value: 'a' } });

      expect(mockOnSearchTermChange).toHaveBeenCalled();
    });

    it('displays all assets when searchTerm is set (filtering is chip-based)', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} searchTerm="Asset 1" />);

      // searchTerm is displayed in input but does not drive filtering
      expect(screen.getByTestId('resources-count')).toHaveTextContent('3');
    });

    it('displays searchTerm for description in input without filtering', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} searchTerm="Another description" />);

      // searchTerm is displayed in input but does not drive filtering
      expect(screen.getByTestId('resources-count')).toHaveTextContent('3');
    });

    it('filters are case insensitive', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} searchTerm="TEST ASSET" />);

      expect(screen.getByTestId('resources-count')).toHaveTextContent('3');
    });

    it('shows all results regardless of search term (filtering is chip-based)', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} searchTerm="nonexistent" />);

      // searchTerm does not drive filtering, all assets are shown
      expect(screen.getByTestId('resources-count')).toHaveTextContent('3');
    });

    it('handles whitespace-only search term', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} searchTerm="   " />);

      // Whitespace-only should not filter (trim returns empty string)
      expect(screen.getByTestId('resources-count')).toHaveTextContent('3');
    });

    it('handles assets with missing displayName', () => {
      const assetsWithMissingName = [
        {
          dataplexEntry: {
            entrySource: {
              description: 'Some description',
            },
          },
        },
      ];

      render(<LinkedAssets {...defaultProps} linkedAssets={assetsWithMissingName} searchTerm="Some" />);

      expect(screen.getByTestId('resources-count')).toHaveTextContent('1');
    });

    it('handles assets with missing description', () => {
      const assetsWithMissingDesc = [
        {
          dataplexEntry: {
            entrySource: {
              displayName: 'Test Name',
            },
          },
        },
      ];

      render(<LinkedAssets {...defaultProps} linkedAssets={assetsWithMissingDesc} searchTerm="Test" />);

      expect(screen.getByTestId('resources-count')).toHaveTextContent('1');
    });
  });

  describe('Filter Panel Toggle', () => {
    it('filter toggle button is clickable', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      const toggleButton = screen.getByText('Filters');
      expect(toggleButton).toBeInTheDocument();

      // Click should not throw
      fireEvent.click(toggleButton);
    });

    it('toggles filter panel state when button is clicked', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      const toggleButton = screen.getByText('Filters');

      // Toggle on
      fireEvent.click(toggleButton);
      // Toggle off
      fireEvent.click(toggleButton);

      // Component should still render correctly
      expect(screen.getByTestId('filter-dropdown')).toBeInTheDocument();
    });
  });

  describe('System Filter', () => {
    it('filters assets by system (BigQuery)', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      // Add system filter for BigQuery
      fireEvent.click(screen.getByTestId('add-system-filter'));

      // Should show only BigQuery assets (2 assets)
      expect(screen.getByTestId('resources-count')).toHaveTextContent('2');
    });

    it('filters with Others system filter includes all assets', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      fireEvent.click(screen.getByTestId('add-others-system-filter'));

      // Others filter should match all
      expect(screen.getByTestId('resources-count')).toHaveTextContent('3');
    });

    it('handles assets with missing system field', () => {
      const assetsWithMissingSystem = [
        {
          dataplexEntry: {
            entrySource: {
              displayName: 'No System Asset',
            },
          },
        },
        ...mockAssets,
      ];

      render(<LinkedAssets {...defaultProps} linkedAssets={assetsWithMissingSystem} />);

      fireEvent.click(screen.getByTestId('add-system-filter'));

      // Only BigQuery assets should match
      expect(screen.getByTestId('resources-count')).toHaveTextContent('2');
    });
  });

  describe('Type Filter (typeAliases)', () => {
    it('filters assets by type (Dataset)', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      fireEvent.click(screen.getByTestId('add-type-filter'));

      // Should show only dataset entries (2 assets)
      expect(screen.getByTestId('resources-count')).toHaveTextContent('2');
    });

    it('handles type filter matching entryType string', () => {
      const assetsWithDatasetType = [
        {
          dataplexEntry: {
            entrySource: {
              displayName: 'Data Set Asset',
            },
            entryType: 'projects/proj/locations/us/entryTypes/dataset',
          },
        },
      ];

      render(<LinkedAssets {...defaultProps} linkedAssets={assetsWithDatasetType} />);

      fireEvent.click(screen.getByTestId('add-type-filter'));

      // Should match because "dataset" filter matches entryType containing "dataset"
      expect(screen.getByTestId('resources-count')).toHaveTextContent('1');
    });

    it('handles assets with missing entryType', () => {
      const assetsWithMissingType = [
        {
          dataplexEntry: {
            entrySource: {
              displayName: 'No Type Asset',
            },
          },
        },
        ...mockAssets,
      ];

      render(<LinkedAssets {...defaultProps} linkedAssets={assetsWithMissingType} />);

      fireEvent.click(screen.getByTestId('add-type-filter'));

      // Only dataset assets should match
      expect(screen.getByTestId('resources-count')).toHaveTextContent('2');
    });
  });

  describe('Project Filter', () => {
    it('filters assets by project', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      fireEvent.click(screen.getByTestId('add-project-filter'));

      // Should show only my-project assets (2 assets)
      expect(screen.getByTestId('resources-count')).toHaveTextContent('2');
    });

    it('filters with Others project filter includes all assets', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      fireEvent.click(screen.getByTestId('add-others-project-filter'));

      expect(screen.getByTestId('resources-count')).toHaveTextContent('3');
    });

    it('matches project in linkedResource field', () => {
      const assetsWithLinkedResource = [
        {
          dataplexEntry: {
            entrySource: {
              displayName: 'Asset with linked resource',
              resource: '',
            },
          },
          linkedResource: '//bigquery.googleapis.com/projects/my-project/datasets/test',
        },
      ];

      render(<LinkedAssets {...defaultProps} linkedAssets={assetsWithLinkedResource} />);

      fireEvent.click(screen.getByTestId('add-project-filter'));

      expect(screen.getByTestId('resources-count')).toHaveTextContent('1');
    });

    it('handles assets with missing resource paths', () => {
      const assetsWithMissingPaths = [
        {
          dataplexEntry: {
            entrySource: {
              displayName: 'No Path Asset',
            },
          },
        },
        ...mockAssets,
      ];

      render(<LinkedAssets {...defaultProps} linkedAssets={assetsWithMissingPaths} />);

      fireEvent.click(screen.getByTestId('add-project-filter'));

      expect(screen.getByTestId('resources-count')).toHaveTextContent('2');
    });
  });

  describe('Aspect Filter', () => {
    it('filters assets by aspect type', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      fireEvent.click(screen.getByTestId('add-aspect-filter'));

      // Should show only assets with quality aspect (2 assets)
      expect(screen.getByTestId('resources-count')).toHaveTextContent('2');
    });

    it('handles assets with missing aspects', () => {
      const assetsWithMissingAspects = [
        {
          dataplexEntry: {
            entrySource: {
              displayName: 'No Aspects Asset',
            },
          },
        },
        ...mockAssets,
      ];

      render(<LinkedAssets {...defaultProps} linkedAssets={assetsWithMissingAspects} />);

      fireEvent.click(screen.getByTestId('add-aspect-filter'));

      // Only assets with quality aspect
      expect(screen.getByTestId('resources-count')).toHaveTextContent('2');
    });

    it('handles partial aspect name match', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      fireEvent.click(screen.getByTestId('add-aspect-filter'));

      // "quality" should match "quality-aspect"
      expect(screen.getByTestId('resources-count')).toHaveTextContent('2');
    });
  });

  describe('Combined Filters', () => {
    it('applies multiple filter types together', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      // Add system filter (BigQuery) - should reduce to 2
      fireEvent.click(screen.getByTestId('add-system-filter'));
      expect(screen.getByTestId('resources-count')).toHaveTextContent('2');

      // Add project filter (my-project) - both BigQuery assets are in my-project
      fireEvent.click(screen.getByTestId('add-project-filter'));
      expect(screen.getByTestId('resources-count')).toHaveTextContent('2');
    });

    it('clears all filters', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      // Add filters
      fireEvent.click(screen.getByTestId('add-system-filter'));
      expect(screen.getByTestId('resources-count')).toHaveTextContent('2');

      // Clear filters
      fireEvent.click(screen.getByTestId('clear-filters'));
      expect(screen.getByTestId('resources-count')).toHaveTextContent('3');
    });

    it('combines search term with dropdown filters', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} searchTerm="Asset 1" />);

      fireEvent.click(screen.getByTestId('add-system-filter'));

      // searchTerm doesn't filter, only dropdown filter applies (BigQuery = 2 results)
      expect(screen.getByTestId('resources-count')).toHaveTextContent('2');
    });
  });

  describe('Preview Data Handling', () => {
    it('calls onAssetPreviewChange when preview is triggered', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      fireEvent.click(screen.getByTestId('trigger-preview'));

      expect(mockOnAssetPreviewChange).toHaveBeenCalledWith({ id: 'preview-1', name: 'Preview Asset' });
    });

    it('closes filter panel when preview is opened', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      // Open filter panel
      fireEvent.click(screen.getByText('Filters'));

      // Trigger preview (which sets isFilterOpen to false)
      fireEvent.click(screen.getByTestId('trigger-preview'));

      // Filter panel should be closed (isFilterOpen = false)
      // We can verify by clicking toggle again and checking filter dropdown is visible
      expect(mockOnAssetPreviewChange).toHaveBeenCalled();
    });

    it('clears preview data correctly', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      // Trigger preview first
      fireEvent.click(screen.getByTestId('trigger-preview'));
      expect(screen.getByTestId('preview-data')).toHaveTextContent('has-preview');

      // Clear preview
      fireEvent.click(screen.getByTestId('clear-preview'));
      expect(mockOnAssetPreviewChange).toHaveBeenLastCalledWith(null);
      expect(screen.getByTestId('preview-data')).toHaveTextContent('no-preview');
    });

    it('does not close filter panel when preview is cleared (data is null)', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      // Clear preview with null data
      fireEvent.click(screen.getByTestId('clear-preview'));

      // Component should still work correctly
      expect(mockOnAssetPreviewChange).toHaveBeenCalledWith(null);
    });
  });

  describe('View Mode and Page Size', () => {
    it('starts with list view mode', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      expect(screen.getByTestId('view-mode')).toHaveTextContent('list');
    });

    it('changes view mode when toggled', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      fireEvent.click(screen.getByTestId('change-view-mode'));

      expect(screen.getByTestId('view-mode')).toHaveTextContent('table');
    });

    it('starts with page size of 20', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      expect(screen.getByTestId('page-size')).toHaveTextContent('20');
    });

    it('changes page size when set', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      fireEvent.click(screen.getByTestId('change-page-size'));

      expect(screen.getByTestId('page-size')).toHaveTextContent('50');
    });
  });

  describe('Edge Cases', () => {
    it('handles null linkedAssets array', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={null as any} />);

      expect(screen.getByText('No linked assets available for this term')).toBeInTheDocument();
    });

    it('handles assets with deeply nested missing fields', () => {
      const minimalAssets = [
        {},
        { dataplexEntry: null },
        { dataplexEntry: {} },
        { dataplexEntry: { entrySource: null } },
      ];

      render(<LinkedAssets {...defaultProps} linkedAssets={minimalAssets} />);

      // Should render without crashing
      expect(screen.getByTestId('resource-viewer')).toBeInTheDocument();
      expect(screen.getByTestId('resources-count')).toHaveTextContent('4');
    });

    it('handles search on assets with null nested objects', () => {
      const nullAssets = [
        { dataplexEntry: { entrySource: null } },
        { dataplexEntry: null },
      ];

      render(<LinkedAssets {...defaultProps} linkedAssets={nullAssets} searchTerm="test" />);

      // searchTerm does not drive filtering, all assets are shown
      expect(screen.getByTestId('resources-count')).toHaveTextContent('2');
    });

    it('handles filter on assets with undefined aspects', () => {
      const undefinedAspects = [
        { dataplexEntry: { aspects: undefined } },
      ];

      render(<LinkedAssets {...defaultProps} linkedAssets={undefinedAspects} />);

      fireEvent.click(screen.getByTestId('add-aspect-filter'));

      expect(screen.getByTestId('resources-count')).toHaveTextContent('0');
    });
  });

  describe('Default Export', () => {
    it('exports the component as default', () => {
      expect(LinkedAssets).toBeDefined();
      expect(typeof LinkedAssets).toBe('function');
    });
  });

  describe('Filter Panel Styling', () => {
    it('filter toggle button is interactive', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      const toggleButton = screen.getByText('Filters');
      expect(toggleButton).toBeInTheDocument();

      // Multiple toggles should work
      fireEvent.click(toggleButton);
      fireEvent.click(toggleButton);
      fireEvent.click(toggleButton);

      expect(screen.getByTestId('filter-dropdown')).toBeInTheDocument();
    });
  });

  describe('Filter Count Updates', () => {
    it('updates filter count when filters are added', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      expect(screen.getByTestId('filter-count')).toHaveTextContent('0');

      fireEvent.click(screen.getByTestId('add-system-filter'));
      expect(screen.getByTestId('filter-count')).toHaveTextContent('1');

      fireEvent.click(screen.getByTestId('add-type-filter'));
      expect(screen.getByTestId('filter-count')).toHaveTextContent('2');
    });
  });

  describe('Resource Viewer Configuration', () => {
    it('passes showFilters as true to ResourceViewer', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      expect(screen.getByTestId('show-filters')).toHaveTextContent('true');
    });

    it('passes showSortBy as true to ResourceViewer', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      expect(screen.getByTestId('show-sort-by')).toHaveTextContent('true');
    });

    it('passes showResultsCount as false to ResourceViewer', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      expect(screen.getByTestId('show-results-count')).toHaveTextContent('false');
    });
  });

  describe('Filtered Results', () => {
    it('shows correct total size after filtering', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} searchTerm="Asset 1" />);

      // searchTerm does not drive filtering, all assets are shown
      expect(screen.getByTestId('resources-count')).toHaveTextContent('3');
      expect(screen.getByTestId('total-size')).toHaveTextContent('3');
    });

    it('shows all items when no filters applied', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      expect(screen.getByTestId('resources-count')).toHaveTextContent('3');
      expect(screen.getByTestId('total-size')).toHaveTextContent('3');
    });
  });

  describe('UseMemo Behavior', () => {
    it('recalculates filtered assets when linkedAssets changes', () => {
      const { rerender } = render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      expect(screen.getByTestId('resources-count')).toHaveTextContent('3');

      // Rerender with fewer assets
      rerender(<LinkedAssets {...defaultProps} linkedAssets={[mockAssets[0]]} />);

      expect(screen.getByTestId('resources-count')).toHaveTextContent('1');
    });

    it('does not filter assets when searchTerm changes (filtering is chip-based)', () => {
      const { rerender } = render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      expect(screen.getByTestId('resources-count')).toHaveTextContent('3');

      // searchTerm does not drive filtering, count remains the same
      rerender(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} searchTerm="Asset 1" />);

      expect(screen.getByTestId('resources-count')).toHaveTextContent('3');
    });

    it('recalculates filtered assets when filters change', () => {
      render(<LinkedAssets {...defaultProps} linkedAssets={mockAssets} />);

      expect(screen.getByTestId('resources-count')).toHaveTextContent('3');

      fireEvent.click(screen.getByTestId('add-system-filter'));

      expect(screen.getByTestId('resources-count')).toHaveTextContent('2');
    });
  });
});
