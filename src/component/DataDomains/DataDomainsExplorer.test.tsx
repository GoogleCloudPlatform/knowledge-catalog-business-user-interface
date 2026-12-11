import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { configureStore, type Middleware, type UnknownAction } from '@reduxjs/toolkit';
import { Provider } from 'react-redux';
import { MemoryRouter, useLocation } from 'react-router-dom';
import dataDomainsReducer, { type DataDomainItem, type DataDomainsState } from '../../features/dataDomains/dataDomainsSlice';
import { domainExplorerUrl } from './domainUtils';
import DataDomainsExplorer from './DataDomainsExplorer';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------
const { navigateSpy, showError } = vi.hoisted(() => ({ navigateSpy: vi.fn(), showError: vi.fn() }));

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  const { useCallback } = await vi.importActual<typeof import('react')>('react');
  return {
    ...actual,
    useNavigate: () => {
      const navigate = actual.useNavigate();
      return useCallback(
        (to: string, opts?: { replace?: boolean }) => {
          navigateSpy(to, opts);
          navigate(to, opts);
        },
        [navigate],
      );
    },
  };
});

vi.mock('../../auth/AuthProvider', () => ({
  useAuth: () => ({ user: { token: 'test-token', email: 'me@example.com' } }),
}));

vi.mock('../../contexts/NotificationContext', () => {
  const api = { showError, showSuccess: vi.fn(), showInfo: vi.fn(), showWarning: vi.fn(), showNotification: vi.fn() };
  return { useNotification: () => api };
});

vi.mock('../../features/dataDomains/dataDomainsSlice', async () => {
  const actual = await vi.importActual<typeof import('../../features/dataDomains/dataDomainsSlice')>(
    '../../features/dataDomains/dataDomainsSlice',
  );
  return {
    ...actual,
    ensureDataDomainsLoaded: vi.fn((args: unknown) => ({ type: 'test/ensureDataDomainsLoaded', payload: args })),
    fetchDataDomainsList: vi.fn((args: unknown) => ({ type: 'test/fetchDataDomainsList', payload: args })),
  };
});

// The sidebar search is now a FilterBar (covered by its own suite). Stub it so
// these tests can apply chips directly, which is what the tree actually reads.
let filterBarProps: any = null;
vi.mock('../Common/FilterBar', () => ({
  default: (props: any) => {
    filterBarProps = props;
    return (
      <input
        data-testid="domain-filter-input"
        placeholder={props.placeholder}
        value={props.filterText}
        onChange={(e) => props.onFilterTextChange(e.target.value)}
      />
    );
  },
  FilterBarChips: ({ activeFilters, onRemoveFilter }: any) => (
    <div data-testid="domain-filter-chips">
      {activeFilters.map((f: any, i: number) => (
        <button
          key={f.id ?? i}
          data-testid={`domain-filter-chip-${f.property}`}
          onClick={() => onRemoveFilter(f)}
        >
          {`${f.property}:${f.values.join(',')}`}
        </button>
      ))}
    </div>
  ),
}));

vi.mock('../Shimmer/ShimmerLoader', () => ({
  default: () => <div data-testid="shimmer-loader" />,
}));

vi.mock('../DetailPageOverview/DetailPageOverviewSkeleton', () => ({
  default: () => <div data-testid="overview-skeleton" />,
}));

vi.mock('./DataDomainDetailsPanel', () => ({
  default: ({
    dataDomainName,
    headerActions,
    onTabChange,
  }: {
    dataDomainName: string;
    headerActions?: React.ReactNode;
    onTabChange?: (index: number) => void;
  }) => (
    <div data-testid="details-panel">
      <div>{headerActions}</div>
      <span data-testid="panel-name">{dataDomainName}</span>
      <button onClick={() => onTabChange?.(2)}>tab-2</button>
    </div>
  ),
}));

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
function nameOf(id: string) {
  return `projects/p1/locations/us/dataDomains/${id}`;
}
const item = (id: string, displayName: string, parent?: string): DataDomainItem => ({
  name: nameOf(id),
  displayName,
  // Parents referenced by project NUMBER, like the API does.
  parentDataDomain: parent ? `projects/123/locations/us/dataDomains/${parent}` : null,
});

// Alpha -> Finance -> Payments -> Cards -> Debit (5 levels), Alpha -> HR -> Recruiting; Beta -> Sales; Zeta.
const ITEMS: DataDomainItem[] = [
  item('zeta', 'Zeta'),
  item('beta', 'Beta'),
  item('sales', 'Sales', 'beta'),
  item('alpha', 'Alpha'),
  item('hr', 'HR', 'alpha'),
  item('recruiting', 'Recruiting', 'hr'),
  item('finance', 'Finance', 'alpha'),
  item('payments', 'Payments', 'finance'),
  item('cards', 'Cards', 'payments'),
  item('debit', 'Debit', 'cards'),
];

const baseState = (): DataDomainsState => dataDomainsReducer(undefined, { type: '@@init' });

const LocationProbe = () => {
  const loc = useLocation();
  return <div data-testid="location">{`${loc.pathname}${loc.search}`}</div>;
};

const setup = (overrides: Partial<DataDomainsState> = {}, initialUrl = '/data-domains') => {
  const actions: UnknownAction[] = [];
  const recorder: Middleware = () => (next) => (action) => {
    actions.push(action as UnknownAction);
    return next(action);
  };
  const store = configureStore({
    reducer: { dataDomains: dataDomainsReducer },
    preloadedState: {
      dataDomains: { ...baseState(), status: 'succeeded' as const, dataDomainsItems: ITEMS, ...overrides } as DataDomainsState,
    },
    middleware: (gdm) => gdm({ serializableCheck: false, immutableCheck: false }).concat(recorder),
  });
  const utils = render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[initialUrl]}>
        <DataDomainsExplorer />
        <LocationProbe />
      </MemoryRouter>
    </Provider>,
  );
  const ofType = (type: string) => actions.filter((a) => a.type === type);
  return { ...utils, store, actions, ofType };
};

const row = (id: string) => screen.getByTestId(`domain-tree-item-${id}`);
const queryRow = (id: string) => screen.queryByTestId(`domain-tree-item-${id}`);
const location = () => screen.getByTestId('location').textContent;
const panelName = () => screen.getByTestId('panel-name').textContent;

beforeEach(() => {
  navigateSpy.mockClear();
  showError.mockClear();
  filterBarProps = null;
});

/** Commit filter chips the way FilterBar does, inside act() so state flushes. */
const applyFilters = (filters: Array<{ property: string; values: string[]; id?: string; isOr?: boolean }>) =>
  act(() => {
    filterBarProps.onActiveFiltersChange(filters);
  });

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
describe('DataDomainsExplorer - loading states', () => {
  it('dispatches ensureDataDomainsLoaded on mount with the user token/email', () => {
    const { ofType } = setup();
    expect(ofType('test/ensureDataDomainsLoaded')).toEqual([
      { type: 'test/ensureDataDomainsLoaded', payload: { id_token: 'test-token', email: 'me@example.com' } },
    ]);
  });

  it('shows the sidebar shimmer and panel skeleton while loading', () => {
    setup({ status: 'loading', dataDomainsItems: [] });
    expect(screen.getByTestId('shimmer-loader')).toBeInTheDocument();
    expect(screen.getByTestId('data-domain-panel-skeleton')).toBeInTheDocument();
    expect(screen.queryByTestId('details-panel')).toBeNull();
  });

  it('shows the shimmer while idle with no items', () => {
    setup({ status: 'idle', dataDomainsItems: [] });
    expect(screen.getByTestId('shimmer-loader')).toBeInTheDocument();
  });

  it('shows an empty message when there are no domains', () => {
    setup({ dataDomainsItems: [] });
    expect(screen.getByText('No data domains found')).toBeInTheDocument();
    expect(screen.queryByTestId('details-panel')).toBeNull();
  });

  it('shows a permission message on PERMISSION_DENIED', () => {
    setup({ status: 'failed', dataDomainsItems: [], error: { type: 'PERMISSION_DENIED' } });
    expect(screen.getByText("You don't have access to data domains.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('shows the error with a Retry that refetches the list', () => {
    const { ofType } = setup({ status: 'failed', dataDomainsItems: [], error: 'Boom' });
    expect(screen.getByText('Boom')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(ofType('test/fetchDataDomainsList')).toEqual([
      { type: 'test/fetchDataDomainsList', payload: { id_token: 'test-token', email: 'me@example.com' } },
    ]);
  });

  it('shows a note when the list is truncated', () => {
    const { unmount } = setup({ truncated: true });
    expect(screen.getByText('Showing a partial list')).toBeInTheDocument();
    unmount();
    setup({ truncated: false });
    expect(screen.queryByText('Showing a partial list')).toBeNull();
  });
});

describe('DataDomainsExplorer - tree', () => {
  it('renders the roots sorted alphabetically inside a tree', () => {
    setup();
    const tree = screen.getByRole('tree', { name: 'Data domains' });
    const roots = within(tree)
      .getAllByRole('treeitem')
      .filter((el) => el.getAttribute('aria-level') === '1')
      .map((el) => el.textContent);
    expect(roots).toEqual(['Alpha', 'Beta', 'Zeta']);
  });

  it('expands nested subdomains down to the 5th level', async () => {
    setup();
    // First root is auto-expanded.
    await waitFor(() => expect(row('finance')).toBeInTheDocument());
    expect(queryRow('payments')).toBeNull();
    fireEvent.click(row('finance'));
    await waitFor(() => expect(row('payments')).toBeInTheDocument());
    fireEvent.click(row('payments'));
    await waitFor(() => expect(row('cards')).toBeInTheDocument());
    expect(row('cards')).toHaveAttribute('aria-level', '4');
    fireEvent.click(row('cards'));
    await waitFor(() => expect(row('debit')).toBeInTheDocument());
    expect(row('debit')).toHaveAttribute('aria-level', '5');
    expect(row('debit')).toHaveStyle({ marginLeft: '100px' });
  });

  it('accordion: opening one root collapses another', async () => {
    const { store } = setup();
    await waitFor(() => expect(row('finance')).toBeInTheDocument());
    fireEvent.click(within(row('beta')).getByTestId('domain-tree-chevron'));
    await waitFor(() => expect(row('sales')).toBeInTheDocument());
    await waitFor(() => expect(queryRow('finance')).toBeNull());
    expect(store.getState().dataDomains.expandedIds).toEqual([nameOf('beta')]);
    // Chevron toggles do not change the selection.
    expect(store.getState().dataDomains.selectedId).toBe(nameOf('alpha'));
  });

  it('accordion: opening a subdomain collapses its expanded siblings and their subtrees', async () => {
    const { store } = setup({}, domainExplorerUrl(nameOf('payments')));
    await waitFor(() => expect(row('cards')).toBeInTheDocument());
    fireEvent.click(within(row('hr')).getByTestId('domain-tree-chevron'));
    await waitFor(() => expect(row('recruiting')).toBeInTheDocument());
    await waitFor(() => expect(queryRow('payments')).toBeNull());
    expect(store.getState().dataDomains.expandedIds).toEqual([nameOf('alpha'), nameOf('hr')]);
  });

  it('collapsing a node removes its descendants from the expanded set', async () => {
    const { store } = setup({}, domainExplorerUrl(nameOf('cards')));
    await waitFor(() => expect(row('debit')).toBeInTheDocument());
    fireEvent.click(within(row('alpha')).getByTestId('domain-tree-chevron'));
    await waitFor(() => expect(queryRow('finance')).toBeNull());
    expect(store.getState().dataDomains.expandedIds).toEqual([]);
  });
});

describe('DataDomainsExplorer - selection + URL', () => {
  it('auto-selects the first root and replaces the URL', async () => {
    const { store } = setup();
    await waitFor(() => expect(panelName()).toBe(nameOf('alpha')));
    expect(store.getState().dataDomains.selectedId).toBe(nameOf('alpha'));
    expect(row('alpha')).toHaveAttribute('aria-selected', 'true');
    expect(navigateSpy).toHaveBeenCalledWith(domainExplorerUrl(nameOf('alpha')), { replace: true });
    expect(location()).toBe(domainExplorerUrl(nameOf('alpha')));
  });

  it('deep link selects a nested domain, expands its ancestors and applies ?tab=', async () => {
    const { store } = setup({}, `${domainExplorerUrl(nameOf('cards'))}&tab=aspects`);
    await waitFor(() => expect(panelName()).toBe(nameOf('cards')));
    const s = store.getState().dataDomains;
    expect(s.selectedId).toBe(nameOf('cards'));
    expect(s.detailTabValue).toBe(1);
    expect(s.expandedIds).toEqual([nameOf('alpha'), nameOf('finance'), nameOf('payments'), nameOf('cards')]);
    expect(row('finance')).toBeInTheDocument();
    expect(row('payments')).toBeInTheDocument();
    expect(row('cards')).toHaveAttribute('aria-selected', 'true');
    expect(showError).not.toHaveBeenCalled();
    // The deep link is honoured as-is (no rewrite to the first root).
    expect(navigateSpy).not.toHaveBeenCalled();
  });

  it('deep link matches by domain key (project number form)', async () => {
    setup({}, domainExplorerUrl('projects/123/locations/us/dataDomains/sales'));
    await waitFor(() => expect(panelName()).toBe(nameOf('sales')));
  });

  it('invalid ?domain= shows an error toast and falls back to the first root', async () => {
    const { store } = setup({}, '/data-domains?domain=%%%not-base64');
    await waitFor(() => expect(showError).toHaveBeenCalledWith('Data domain not found.'));
    expect(showError).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(panelName()).toBe(nameOf('alpha')));
    expect(store.getState().dataDomains.selectedId).toBe(nameOf('alpha'));
    expect(location()).toBe(domainExplorerUrl(nameOf('alpha')));
  });

  it('unknown ?domain= shows an error toast and falls back to the first root', async () => {
    setup({}, domainExplorerUrl(nameOf('does-not-exist')));
    await waitFor(() => expect(showError).toHaveBeenCalledWith('Data domain not found.'));
    await waitFor(() => expect(panelName()).toBe(nameOf('alpha')));
  });

  it('waits for the list to finish loading before rejecting an unknown deep link', () => {
    setup({ status: 'loading' }, domainExplorerUrl(nameOf('does-not-exist')));
    expect(showError).not.toHaveBeenCalled();
    expect(screen.queryByTestId('details-panel')).toBeNull();
  });

  it('keeps an existing redux selection (returning to the page) and writes it to the URL', async () => {
    setup({ selectedId: nameOf('sales'), expandedIds: [nameOf('beta')], detailTabValue: 3 });
    await waitFor(() => expect(location()).toBe(domainExplorerUrl(nameOf('sales'), 3)));
    expect(panelName()).toBe(nameOf('sales'));
    expect(row('sales')).toHaveAttribute('aria-selected', 'true');
  });

  it('clicking a subdomain row selects it, resets the tab and replaces the URL', async () => {
    const { store, ofType } = setup({ detailTabValue: 2 });
    await waitFor(() => expect(row('hr')).toBeInTheDocument());
    navigateSpy.mockClear();
    fireEvent.click(row('hr'));
    await waitFor(() => expect(panelName()).toBe(nameOf('hr')));
    expect(ofType('dataDomains/setDataDomainSelectedId').slice(-1)[0]?.payload).toBe(nameOf('hr'));
    expect(store.getState().dataDomains.detailTabValue).toBe(0);
    expect(navigateSpy).toHaveBeenCalledWith(domainExplorerUrl(nameOf('hr')), { replace: true });
    expect(location()).toBe(domainExplorerUrl(nameOf('hr')));
  });

  // Selection, not the chevron, drives the tree: picking a domain opens the
  // path down to it and closes the branches hanging off that path.
  it('opens the path down to the selected node', async () => {
    const { store } = setup();
    await waitFor(() => expect(row('finance')).toBeInTheDocument());

    fireEvent.click(row('finance'));

    await waitFor(() => expect(panelName()).toBe(nameOf('finance')));
    // Alpha (ancestor) and Finance itself (it has children) are open.
    expect(store.getState().dataDomains.expandedIds).toEqual(
      expect.arrayContaining([nameOf('alpha'), nameOf('finance')])
    );
    await waitFor(() => expect(row('payments')).toBeInTheDocument());
  });

  it('closes sibling branches when a sibling is selected', async () => {
    const { store } = setup();
    await waitFor(() => expect(row('finance')).toBeInTheDocument());

    fireEvent.click(row('finance'));
    await waitFor(() => expect(row('payments')).toBeInTheDocument());

    // HR is Finance's sibling: selecting it must close Finance's branch.
    fireEvent.click(row('hr'));

    await waitFor(() => expect(panelName()).toBe(nameOf('hr')));
    const expanded = store.getState().dataDomains.expandedIds;
    expect(expanded).toContain(nameOf('hr'));
    expect(expanded).not.toContain(nameOf('finance'));
    await waitFor(() => expect(queryRow('payments')).toBeNull());
  });

  it('does not expand a leaf selection, but keeps its ancestors open', async () => {
    const { store } = setup();
    await waitFor(() => expect(row('hr')).toBeInTheDocument());

    fireEvent.click(row('hr'));
    await waitFor(() => expect(row('recruiting')).toBeInTheDocument());
    fireEvent.click(row('recruiting'));

    await waitFor(() => expect(panelName()).toBe(nameOf('recruiting')));
    const expanded = store.getState().dataDomains.expandedIds;
    expect(expanded).toEqual(expect.arrayContaining([nameOf('alpha'), nameOf('hr')]));
    // Recruiting is a leaf - nothing to open.
    expect(expanded).not.toContain(nameOf('recruiting'));
  });

  it('the chevron toggles without changing the selection', async () => {
    setup();
    await waitFor(() => expect(panelName()).toBe(nameOf('alpha')));

    fireEvent.click(within(row('hr')).getByTestId('domain-tree-chevron'));

    await waitFor(() => expect(row('recruiting')).toBeInTheDocument());
    // Still on Alpha: the chevron only expands.
    expect(panelName()).toBe(nameOf('alpha'));
  });

  it('onTabChange writes &tab= to the URL', async () => {
    setup();
    await waitFor(() => expect(panelName()).toBe(nameOf('alpha')));
    fireEvent.click(screen.getByText('tab-2'));
    await waitFor(() => expect(location()).toBe(domainExplorerUrl(nameOf('alpha'), 2)));
    expect(location()).toContain('&tab=linked-assets');
    expect(panelName()).toBe(nameOf('alpha'));
  });
});

describe('DataDomainsExplorer - filters', () => {
  it('offers the five filter properties and the Data Domains placeholder', async () => {
    setup();
    await waitFor(() => expect(panelName()).toBe(nameOf('alpha')));

    expect(screen.getByPlaceholderText('Filter Data Domains')).toBeInTheDocument();
    expect(filterBarProps.propertyNames.map((p: any) => p.name)).toEqual([
      'Name',
      'Description',
      'Location',
      'Contact',
      'Parent',
    ]);
    expect(filterBarProps.defaultProperty).toBe('Name');
    // Chips are rendered by the explorer itself, below the pill.
    expect(filterBarProps.hideChips).toBe(true);
  });

  it('keeps uncommitted text out of the tree - only chips filter', async () => {
    setup();
    await waitFor(() => expect(panelName()).toBe(nameOf('alpha')));

    fireEvent.change(screen.getByPlaceholderText('Filter Data Domains'), {
      target: { value: 'pay' },
    });

    // Typing alone changes nothing: Beta and Zeta are still listed.
    expect(row('beta')).toBeInTheDocument();
    expect(row('zeta')).toBeInTheDocument();
  });

  it('filters to matches plus their (expanded) ancestors, and clearing restores', async () => {
    const { store } = setup();
    await waitFor(() => expect(panelName()).toBe(nameOf('alpha')));

    applyFilters([{ property: 'Name', values: ['pay'] }]);

    await waitFor(() => expect(queryRow('beta')).toBeNull());
    expect(queryRow('zeta')).toBeNull();
    expect(queryRow('hr')).toBeNull();
    expect(row('alpha')).toBeInTheDocument();
    expect(row('finance')).toHaveAttribute('aria-expanded', 'true');
    expect(row('payments')).toBeInTheDocument();
    // Filter-driven expansion is not persisted.
    expect(store.getState().dataDomains.expandedIds).toEqual([nameOf('alpha')]);

    applyFilters([]);
    await waitFor(() => expect(row('beta')).toBeInTheDocument());
    expect(row('zeta')).toBeInTheDocument();
    // Collapse unmounts on exit, so the subtree goes away after the transition.
    await waitFor(() => expect(queryRow('payments')).toBeNull());
  });

  it('removing the chip restores the full tree', async () => {
    setup();
    await waitFor(() => expect(panelName()).toBe(nameOf('alpha')));

    applyFilters([{ id: 'c1', property: 'Name', values: ['pay'] }]);
    await waitFor(() => expect(queryRow('zeta')).toBeNull());

    fireEvent.click(screen.getByTestId('domain-filter-chip-Name'));

    await waitFor(() => expect(row('zeta')).toBeInTheDocument());
  });

  it('filters on a non-name property', async () => {
    setup();
    await waitFor(() => expect(panelName()).toBe(nameOf('alpha')));

    // Parent is referenced by project NUMBER in the fixtures; the filter still matches.
    applyFilters([{ property: 'Parent', values: ['Beta'] }]);

    await waitFor(() => expect(row('sales')).toBeInTheDocument());
    expect(queryRow('zeta')).toBeNull();
  });

  it('shows a no-match message', async () => {
    setup();
    await waitFor(() => expect(panelName()).toBe(nameOf('alpha')));

    applyFilters([{ property: 'Name', values: ['nomatch'] }]);

    await waitFor(() =>
      expect(screen.getByText('No data domains match the current filters')).toBeInTheDocument()
    );
  });

  it('disables the accordion while filtering', async () => {
    const { store } = setup();
    await waitFor(() => expect(panelName()).toBe(nameOf('alpha')));

    applyFilters([{ property: 'Name', values: ['a'] }]); // Alpha, Beta, Zeta, Sales...
    await waitFor(() => expect(row('beta')).toBeInTheDocument());

    fireEvent.click(within(row('beta')).getByTestId('domain-tree-chevron'));

    await waitFor(() => expect(row('sales')).toBeInTheDocument());
    // Finance stays open: expanding Beta does not close the other branch.
    expect(row('finance')).toBeInTheDocument();
    expect(store.getState().dataDomains.expandedIds).toEqual([nameOf('alpha'), nameOf('beta')]);
  });

  it('lets the user collapse a filter-expanded ancestor', async () => {
    setup();
    await waitFor(() => expect(panelName()).toBe(nameOf('alpha')));

    applyFilters([{ property: 'Name', values: ['debit'] }]);
    await waitFor(() => expect(row('debit')).toBeInTheDocument());

    fireEvent.click(within(row('payments')).getByTestId('domain-tree-chevron'));

    await waitFor(() => expect(queryRow('cards')).toBeNull());
  });

  it('resets user collapses when the filters change', async () => {
    setup();
    await waitFor(() => expect(panelName()).toBe(nameOf('alpha')));

    applyFilters([{ property: 'Name', values: ['debit'] }]);
    await waitFor(() => expect(row('debit')).toBeInTheDocument());
    fireEvent.click(within(row('payments')).getByTestId('domain-tree-chevron'));
    await waitFor(() => expect(queryRow('cards')).toBeNull());

    // A new filter re-expands from scratch.
    applyFilters([{ property: 'Name', values: ['cards'] }]);
    await waitFor(() => expect(row('cards')).toBeInTheDocument());
  });
});

describe('DataDomainsExplorer - layout', () => {
  it('Sections toggle hides and shows the sidebar', async () => {
    setup();
    await waitFor(() => expect(screen.getByTestId('details-panel')).toBeInTheDocument());
    const sidebar = screen.getByTestId('data-domains-sidebar');
    expect(sidebar).toHaveStyle({ left: '96px' });
    expect(sidebar).toHaveAttribute('aria-hidden', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'Hide sections' }));
    expect(sidebar).toHaveStyle({ left: '-252px' });
    expect(sidebar).toHaveAttribute('aria-hidden', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Show sections' }));
    expect(sidebar).toHaveStyle({ left: '96px' });
  });

  it('dispatches setSideNavOpen(true) on unmount', () => {
    const { unmount, ofType } = setup();
    expect(ofType('search/setSideNavOpen')).toHaveLength(0);
    act(() => unmount());
    expect(ofType('search/setSideNavOpen')).toEqual([{ type: 'search/setSideNavOpen', payload: true }]);
  });
});
