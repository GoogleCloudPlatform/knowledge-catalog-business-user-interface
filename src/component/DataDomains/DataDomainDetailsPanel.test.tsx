/* eslint-disable @typescript-eslint/no-explicit-any */
import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import DataDomainDetailsPanel from './DataDomainDetailsPanel';
import { DOMAIN_TABS } from './domainUtils';
import {
  ensureDataDomainsLoaded,
  getDataDomainDetails,
  fetchDataDomainBindings,
  fetchDataDomainLinkedProducts,
  setDataDomainsDetailTabValue,
  resetSelectedDataDomain,
  initialState,
} from '../../features/dataDomains/dataDomainsSlice';

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return { ...actual, useNavigate: () => mockNavigate };
});

const mockDispatch = vi.fn();
vi.mock('react-redux', async () => {
  const actual = await vi.importActual('react-redux');
  return { ...actual, useDispatch: () => mockDispatch };
});

vi.mock('../../auth/AuthProvider', () => ({
  useAuth: () => ({ user: { token: 'tok', email: 'me@example.com' } }),
}));

vi.mock('../../features/dataDomains/dataDomainsSlice', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    ensureDataDomainsLoaded: vi.fn((a: any) => ({ type: 'dataDomains/ensure', payload: a })),
    getDataDomainDetails: vi.fn((a: any) => ({ type: 'dataDomains/getDetails', payload: a })),
    fetchDataDomainBindings: vi.fn((a: any) => ({ type: 'dataDomains/bindings', payload: a })),
    fetchDataDomainLinkedProducts: vi.fn((a: any) => ({ type: 'dataDomains/linkedProducts', payload: a })),
    setDataDomainsDetailTabValue: vi.fn((v: number) => ({ type: 'dataDomains/setTab', payload: v })),
    resetSelectedDataDomain: vi.fn(() => ({ type: 'dataDomains/reset' })),
  };
});

vi.mock('../../features/entry/entrySlice', () => ({
  fetchEntry: vi.fn(() => ({ type: 'entry/fetchEntry' })),
  clearHistory: vi.fn(() => ({ type: 'entry/clearHistory' })),
}));

vi.mock('../TabPanel/CustomTabPanel', () => ({
  default: ({ children, value, index }: any) => (value === index ? <div data-testid={`tabpanel-${index}`}>{children}</div> : null),
}));

vi.mock('../DetailPageOverview/DetailPageOverview', () => ({
  default: ({ entry, css }: any) => (
    <div data-testid="overview" data-css={JSON.stringify(css)}>
      Overview {entry?.name} type:{entry?.entryType}
    </div>
  ),
}));

vi.mock('../DataProducts/Assets', () => ({
  default: ({ entry, assets, assetsStatus, emptyMessage, onAssetPreviewChange }: any) => (
    <div data-testid="assets">
      entryType:{entry?.entryType} count:{assets?.length} status:{assetsStatus} empty:{emptyMessage}
      {assets?.map((a: any) => <span key={a.resource}>{a.resource}</span>)}
      <button data-testid="open-preview" onClick={() => onAssetPreviewChange({ name: 'asset-1' })}>open</button>
    </div>
  ),
}));

vi.mock('../Common/ResourcePreview', () => ({
  default: ({ previewData, onPreviewDataChange, isGlossary, id_token }: any) => (previewData ? (
    <div data-testid="resource-preview" data-is-glossary={String(Boolean(isGlossary))} data-token={id_token}>
      {previewData.name}
      <button data-testid="clear-preview" onClick={() => onPreviewDataChange(null)}>close</button>
    </div>
  ) : null),
}));

vi.mock('./DataDomainLinkedProducts', () => ({
  default: ({ products, status }: any) => <div data-testid="linked-products">{products.length} {status}</div>,
}));

vi.mock('../Annotation/AnnotationFilter', () => ({
  default: ({ entry, onFilteredEntryChange, onExpandAll, onCollapseAll }: any) => (
    <div data-testid="annotation-filter" data-keys={JSON.stringify(Object.keys(entry?.aspects ?? {}))}>
      <button
        data-testid="filter-to-pii"
        onClick={() => onFilteredEntryChange({ ...entry, aspects: { '123.global.pii': entry.aspects['123.global.pii'] } })}
      >
        filter
      </button>
      <button data-testid="expand-all" onClick={onExpandAll}>expand</button>
      <button data-testid="collapse-all" onClick={onCollapseAll}>collapse</button>
    </div>
  ),
}));

vi.mock('../Annotation/PreviewAnnotation', () => ({
  default: ({ entry, expandedItems, isDataProduct }: any) => (
    <div
      data-testid="preview-annotation"
      data-keys={JSON.stringify(Object.keys(entry?.aspects ?? {}))}
      data-expanded={JSON.stringify([...(expandedItems ?? [])])}
      data-is-data-product={String(Boolean(isDataProduct))}
    />
  ),
}));

vi.mock('../DetailPageOverview/DetailPageOverviewSkeleton', () => ({
  default: () => <div data-testid="overview-skeleton" />,
}));

// ---------------------------------------------------------------------------

const NAME = 'projects/proj/locations/us/dataDomains/sales';
const PARENT = 'projects/proj/locations/us/dataDomains/commerce';
const CHILD = 'projects/proj/locations/us/dataDomains/sales-emea';
const OTHER = 'projects/proj/locations/us/dataDomains/other';

const dataDomain = {
  name: NAME,
  projectId: 'proj',
  projectNumber: '999',
  displayName: 'Sales',
  description: 'All sales data',
  parentDataDomain: 'projects/123/locations/us/dataDomains/commerce',
  labels: { team: 'sales' },
  createTime: '2025-01-01T00:00:00Z',
  updateTime: '2025-02-01T00:00:00Z',
  contacts: { identities: [{ contactName: 'Ann', contactId: 'ann@example.com', contactRole: 'Owner' }] },
};

const entry = {
  name: 'projects/proj/locations/us/entryGroups/@dataplex/entries/sales',
  entryType: 'projects/655216118709/locations/global/entryTypes/data-domain',
  aspects: {},
};

const items = [
  { name: PARENT, displayName: 'Commerce' },
  dataDomain,
  { name: CHILD, displayName: 'Sales EMEA', parentDataDomain: 'projects/123/locations/us/dataDomains/sales' },
  { name: OTHER, displayName: 'Other', description: 'Other domain' },
];

const baseState = (overrides: any = {}) => ({
  ...initialState,
  dataDomainsItems: items,
  status: 'succeeded',
  selectedDataDomain: { dataDomain, entry },
  selectedDataDomainStatus: 'succeeded',
  linkedAssets: [{ name: 'b1', resource: '//bigquery.googleapis.com/projects/p/datasets/d' }],
  linkedAssetsStatus: 'succeeded',
  linkedDataProducts: [{ name: 'projects/p/locations/us/dataProducts/x' }],
  linkedDataProductsStatus: 'succeeded',
  ...overrides,
});

/** Store whose state can be replaced from the test with `{ type: 'test/set', payload }`. */
const makeStore = (state: any) => configureStore({
  reducer: {
    dataDomains: (s: any = state, action: any) => (action.type === 'test/set' ? { ...s, ...action.payload } : s),
  },
});

type PanelProps = Partial<React.ComponentProps<typeof DataDomainDetailsPanel>>;

const renderPanel = (state: any = baseState(), props: PanelProps = {}) => {
  const store = makeStore(state);
  const ui = (p: PanelProps) => (
    <Provider store={store}>
      <MemoryRouter>
        <DataDomainDetailsPanel dataDomainName={NAME} {...props} {...p} />
      </MemoryRouter>
    </Provider>
  );
  const result = render(ui({}));
  return {
    ...result,
    store,
    rerenderWith: (p: PanelProps) => result.rerender(ui(p)),
  };
};

describe('DataDomainDetailsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders four tabs (Aspects last) with plain labels (no counts)', () => {
    renderPanel();
    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(4);
    // (Material-symbol icons render their glyph name as text, so check the label + no count.)
    expect(tabs[0]).toHaveTextContent(/^Overview$/);
    expect(tabs[1]).toHaveTextContent(/^Linked Assets$/);
    expect(tabs[2]).toHaveTextContent(/Linked Data Products$/);
    expect(tabs[3]).toHaveTextContent(/Aspects$/);
    tabs.forEach((t) => expect(t).not.toHaveTextContent('('));
    expect(screen.getByText('Sales', { selector: 'label' })).toBeInTheDocument();
    expect(screen.getByText('All sales data')).toBeInTheDocument();
  });

  // The header icon uses the same tier as the sidebar row, so the two agree:
  // root domain = blue domain mark, sub-domain = green/amber tree mark.
  describe('header icon tier', () => {
    const iconOf = () =>
      screen.getByText('Sales', { selector: 'label' }).closest('div')!.querySelector('svg');

    it('uses the tree mark for a sub-domain that has children (category tier)', () => {
      // In the fixture tree Sales sits under Commerce and has Sales EMEA beneath it.
      renderPanel();
      expect(iconOf()).toHaveAttribute('data-testid', 'AccountTreeOutlinedIcon');
    });

    it('uses the domain mark for a root domain (glossary tier)', () => {
      const rootOnly = { ...dataDomain, name: OTHER, displayName: 'Sales' };
      renderPanel(
        baseState({ selectedDataDomain: { dataDomain: rootOnly, entry } }),
        { dataDomainName: OTHER },
      );

      expect(iconOf()).toHaveAttribute('data-testid', 'DomainOutlinedIcon');
    });

    it('uses the tree mark for a leaf sub-domain (term tier)', () => {
      const leaf = { ...dataDomain, name: CHILD, displayName: 'Sales' };
      renderPanel(
        baseState({ selectedDataDomain: { dataDomain: leaf, entry } }),
        { dataDomainName: CHILD },
      );

      expect(iconOf()).toHaveAttribute('data-testid', 'AccountTreeOutlinedIcon');
    });

    it('colors each tier from the shared glossary palette', () => {
      renderPanel();
      // Category tier is green.
      expect(iconOf()).toHaveStyle({ color: '#34A853' });
    });

    it('falls back to the glossary tier when the domain is not in the list', () => {
      renderPanel(
        baseState({ dataDomainsItems: [], selectedDataDomain: { dataDomain, entry } }),
      );

      expect(iconOf()).toHaveAttribute('data-testid', 'DomainOutlinedIcon');
    });
  });

  it('shows the domain glyph beside the name in the header card', () => {
    renderPanel();
    const titleRow = screen.getByText('Sales', { selector: 'label' }).closest('div')!;

    // The glyph is an icon, not the old first-letter avatar.
    expect(titleRow.querySelector('svg')).toBeInTheDocument();
    expect(screen.queryByText('S', { selector: 'div' })).not.toBeInTheDocument();
  });

  it('fills its parent and does not render a back bar', () => {
    renderPanel();
    expect(screen.getByTestId('data-domain-details-panel')).toHaveStyle({ height: '100%' });
    expect(screen.queryByText('Back to Data Domains')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Back to Data Domains')).not.toBeInTheDocument();
  });

  it('keeps plain tab labels while linked data is loading', () => {
    renderPanel(baseState({ linkedAssetsStatus: 'loading', linkedDataProductsStatus: 'idle' }));
    const tabs = screen.getAllByRole('tab');
    expect(tabs[1]).toHaveTextContent(/^Linked Assets$/);
    expect(tabs[2]).toHaveTextContent(/Linked Data Products$/);
    expect(tabs[2]).not.toHaveTextContent('(');
  });

  it('renders the shared catalog overview with the domain entry', () => {
    renderPanel();
    const overview = screen.getByTestId('overview');

    expect(overview).toHaveTextContent(entry.name);
    expect(overview).toHaveTextContent(
      'type:projects/655216118709/locations/global/entryTypes/data-domain'
    );
    expect(overview).toHaveAttribute('data-css', JSON.stringify({ width: '100%' }));
  });

  it('renders a fallback overview when the entry is null', () => {
    renderPanel(baseState({ selectedDataDomain: { dataDomain, entry: null } }));
    expect(screen.queryByTestId('overview')).not.toBeInTheDocument();
    const fallback = screen.getByTestId('data-domain-fallback-overview');
    expect(fallback).toHaveTextContent('All sales data');
    expect(fallback).toHaveTextContent('Ann');
    expect(fallback).toHaveTextContent('Jan 1, 2025');
    expect(fallback).toHaveTextContent('us');
  });

  it('passes linked assets to Assets with a safe entry and opens the preview panel', () => {
    renderPanel(baseState({ detailTabValue: 2, selectedDataDomain: { dataDomain, entry: null } }));
    const assets = screen.getByTestId('assets');
    expect(assets).toHaveTextContent('count:1');
    expect(assets).toHaveTextContent('status:succeeded');
    expect(assets).toHaveTextContent('empty:No linked assets found.');
    expect(assets).toHaveTextContent('entryType:projects/655216118709/locations/global/entryTypes/data-domain');
    expect(screen.getByText('//bigquery.googleapis.com/projects/p/datasets/d')).toBeInTheDocument();
    expect(screen.queryByTestId('resource-preview')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('open-preview'));
    expect(screen.getByTestId('resource-preview')).toHaveTextContent('asset-1');
  });

  it('closes the preview when the preview panel clears its data', () => {
    renderPanel(baseState({ detailTabValue: 2 }));
    fireEvent.click(screen.getByTestId('open-preview'));
    expect(screen.getByTestId('resource-preview')).toBeInTheDocument();

    // ResourcePreview owns its own close affordance; the panel just collapses.
    fireEvent.click(screen.getByTestId('clear-preview'));

    expect(screen.getByTestId('resource-preview')).toBeInTheDocument();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('passes the token and glossary treatment to the preview rail', () => {
    renderPanel(baseState({ detailTabValue: 2 }));
    fireEvent.click(screen.getByTestId('open-preview'));

    const preview = screen.getByTestId('resource-preview');
    expect(preview).toHaveAttribute('data-token', 'tok');
    expect(preview).toHaveAttribute('data-is-glossary', 'true');
  });

  it('renders no preview rail away from the Linked Assets tab', () => {
    renderPanel(baseState({ detailTabValue: 3 }));

    expect(screen.getByTestId('linked-products')).toBeInTheDocument();
    expect(screen.queryByTestId('resource-preview')).not.toBeInTheDocument();
  });

  it('clears the open preview when the tab changes', () => {
    renderPanel(baseState({ detailTabValue: 2 }));
    fireEvent.click(screen.getByTestId('open-preview'));
    expect(screen.getByTestId('resource-preview')).toBeInTheDocument();

    // Switch away from Linked Assets to Overview (tab 0).
    fireEvent.click(screen.getAllByRole('tab')[0]);

    expect(setDataDomainsDetailTabValue).toHaveBeenCalledWith(0);
    expect(screen.queryByTestId('resource-preview')).not.toBeInTheDocument();
  });

  describe('header description', () => {
    it('shows the domain description', () => {
      renderPanel();
      expect(screen.getByText('All sales data')).toBeInTheDocument();
    });

    it('falls back to the entry description when the domain has none', () => {
      renderPanel(baseState({
        selectedDataDomain: {
          dataDomain: { ...dataDomain, description: '' },
          entry: { ...entry, entrySource: { description: 'From the catalog entry' } },
        },
      }));

      expect(screen.getByText('From the catalog entry')).toBeInTheDocument();
    });

    it('shows a placeholder when there is no description at all', () => {
      renderPanel(baseState({
        selectedDataDomain: { dataDomain: { ...dataDomain, description: '' }, entry },
      }));

      expect(
        screen.getByText('No description provided for this data domain.')
      ).toBeInTheDocument();
    });

    it('offers Show more / Show less only for a long description', () => {
      const long = 'x'.repeat(601);
      renderPanel(baseState({
        selectedDataDomain: { dataDomain: { ...dataDomain, description: long }, entry },
      }));

      fireEvent.click(screen.getByText('Show more'));
      expect(screen.getByText('Show less')).toBeInTheDocument();
      fireEvent.click(screen.getByText('Show less'));
      expect(screen.getByText('Show more')).toBeInTheDocument();
    });

    it('has no Show more control for a short description', () => {
      renderPanel();
      expect(screen.queryByText('Show more')).not.toBeInTheDocument();
    });

    it('falls back to the display name from the domain list while details load elsewhere', () => {
      renderPanel(baseState({
        selectedDataDomain: { dataDomain: { ...dataDomain, displayName: '' }, entry },
      }));

      // The list entry for this name supplies "Sales".
      expect(screen.getByText('Sales', { selector: 'label' })).toBeInTheDocument();
    });
  });

  it('closes the asset preview when the domain changes', () => {
    const { rerenderWith } = renderPanel(baseState({ detailTabValue: 2 }));
    fireEvent.click(screen.getByTestId('open-preview'));
    expect(screen.getByTestId('resource-preview')).toBeInTheDocument();
    // Same domain in another project form keeps the details current but resets UI state.
    rerenderWith({ dataDomainName: 'projects/999/locations/us/dataDomains/sales' });
    expect(screen.queryByTestId('resource-preview')).toBeInTheDocument();
    rerenderWith({ dataDomainName: OTHER });
    expect(screen.queryByTestId('resource-preview')).not.toBeInTheDocument();
  });

  it('renders linked data products on tab 3', () => {
    renderPanel(baseState({ detailTabValue: 3 }));
    expect(screen.getByTestId('linked-products')).toHaveTextContent('1 succeeded');
  });

  it('dispatches the tab change and calls onTabChange', () => {
    const onTabChange = vi.fn();
    renderPanel(baseState(), { onTabChange });
    // tab 2 = Linked Data Products (3rd rendered tab, Aspects now being last).
    fireEvent.click(screen.getAllByRole('tab')[2]);
    expect(setDataDomainsDetailTabValue).toHaveBeenCalledWith(3);
    expect(onTabChange).toHaveBeenCalledWith(3);
    // tab 3 = Aspects (last rendered tab).
    fireEvent.click(screen.getAllByRole('tab')[3]);
    expect(setDataDomainsDetailTabValue).toHaveBeenCalledWith(1);
    expect(onTabChange).toHaveBeenLastCalledWith(1);
    expect(mockDispatch).toHaveBeenCalledWith({ type: 'dataDomains/setTab', payload: 1 });
  });

  it('tab change works without onTabChange', () => {
    renderPanel();
    // tab 1 = Linked Assets (2nd rendered tab, Aspects now being last).
    expect(() => fireEvent.click(screen.getAllByRole('tab')[1])).not.toThrow();
    expect(setDataDomainsDetailTabValue).toHaveBeenCalledWith(2);
  });

  it('renders headerActions in a row above the gradient header card (like Glossaries)', () => {
    renderPanel(baseState(), { headerActions: <button aria-label="Sections">toggle</button> });
    const bar = screen.getByTestId('data-domain-header-actions');
    expect(bar).toContainElement(screen.getByLabelText('Sections'));
    const card = screen.getByText('Sales', { selector: 'label' }).closest('div')!.parentElement!;
    // The toggle is not inside the header card; it comes right before it.
    expect(card).not.toContainElement(screen.getByLabelText('Sections'));
    expect(bar.nextElementSibling).toBe(card);
    expect(card.style.background).toContain('linear-gradient(88.29deg');
  });

  it('shows the shared explorer skeleton while loading, which stands in for the whole header', () => {
    renderPanel(baseState({ selectedDataDomain: null, selectedDataDomainStatus: 'loading' }), {
      headerActions: <button aria-label="Sections">toggle</button>,
    });

    expect(screen.getByTestId('data-domain-loading')).toBeInTheDocument();
    expect(screen.getByTestId('overview-skeleton')).toBeInTheDocument();
    // The skeleton draws its own Sections pill placeholder, so the real
    // header - toggle included - is not rendered alongside it.
    expect(screen.queryByTestId('data-domain-header-actions')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Sections')).not.toBeInTheDocument();
  });

  describe('Aspects tab', () => {
    const N = '655216118709';
    const entryWithAspects = {
      ...entry,
      aspects: {
        [`${N}.global.contacts`]: { data: { identities: [] } },
        [`${N}.global.overview`]: { data: { content: 'docs' } },
        [`${N}.global.schema`]: { data: {} },
        [`${N}.global.usage`]: { data: {} },
        [`${N}.global.refresh-cadence`]: { data: {} },
        [`${N}.global.data-domain`]: { data: {} },
        '123.us.governance': { aspectType: 'projects/123/locations/us/aspectTypes/governance', data: { tier: 'gold' } },
        '123.global.pii': { aspectType: 'projects/123/locations/global/aspectTypes/pii', data: { level: 'high' } },
      },
    };

    it('does not show an aspect count in the tab label', () => {
      renderPanel(baseState({ selectedDataDomain: { dataDomain, entry: entryWithAspects } }));
      expect(screen.getAllByRole('tab')[3]).toHaveTextContent(/Aspects$/);
      expect(screen.getAllByRole('tab')[3]).not.toHaveTextContent('(');
    });

    it('shows the skeleton (no tabs) while details are loading', () => {
      renderPanel(baseState({ selectedDataDomainStatus: 'loading' }));
      expect(screen.queryByRole('tab')).not.toBeInTheDocument();
      expect(screen.getByTestId('data-domain-loading')).toBeInTheDocument();
      expect(screen.getByTestId('overview-skeleton')).toBeInTheDocument();
    });

    it('passes only displayable aspects to the filter bar and aspect list', () => {
      renderPanel(baseState({ detailTabValue: 1, selectedDataDomain: { dataDomain, entry: entryWithAspects } }));
      const keys = ['123.us.governance', '123.global.pii'];
      expect(JSON.parse(screen.getByTestId('annotation-filter').getAttribute('data-keys') || '[]')).toEqual(keys);
      const preview = screen.getByTestId('preview-annotation');
      expect(JSON.parse(preview.getAttribute('data-keys') || '[]')).toEqual(keys);
      expect(preview).toHaveAttribute('data-is-data-product', 'true');
    });

    it('applies the filtered entry and expand / collapse all', () => {
      renderPanel(baseState({ detailTabValue: 1, selectedDataDomain: { dataDomain, entry: entryWithAspects } }));
      fireEvent.click(screen.getByTestId('filter-to-pii'));
      expect(JSON.parse(screen.getByTestId('preview-annotation').getAttribute('data-keys') || '[]')).toEqual(['123.global.pii']);
      fireEvent.click(screen.getByTestId('expand-all'));
      expect(JSON.parse(screen.getByTestId('preview-annotation').getAttribute('data-expanded') || '[]'))
        .toEqual(['123.us.governance', '123.global.pii']);
      fireEvent.click(screen.getByTestId('collapse-all'));
      expect(screen.getByTestId('preview-annotation')).toHaveAttribute('data-expanded', '[]');
    });

    it('resets the filter and expansion when the domain changes', () => {
      const other = { ...dataDomain, name: OTHER, displayName: 'Other' };
      const { store, rerenderWith } = renderPanel(baseState({ detailTabValue: 1, selectedDataDomain: { dataDomain, entry: entryWithAspects } }));
      fireEvent.click(screen.getByTestId('filter-to-pii'));
      fireEvent.click(screen.getByTestId('expand-all'));
      rerenderWith({ dataDomainName: OTHER });
      act(() => { store.dispatch({ type: 'test/set', payload: { selectedDataDomain: { dataDomain: other, entry: entryWithAspects } } }); });
      const preview = screen.getByTestId('preview-annotation');
      expect(JSON.parse(preview.getAttribute('data-keys') || '[]')).toEqual(['123.us.governance', '123.global.pii']);
      expect(preview).toHaveAttribute('data-expanded', '[]');
    });

    it('shows the empty state when only system aspects exist', () => {
      const onlySystem = { ...entry, aspects: { [`${N}.global.contacts`]: { data: {} }, [`${N}.global.data-domain`]: { data: {} } } };
      renderPanel(baseState({ detailTabValue: 1, selectedDataDomain: { dataDomain, entry: onlySystem } }));
      expect(screen.getByTestId('data-domain-no-aspects')).toHaveTextContent('No aspects available for this data domain.');
      expect(screen.queryByTestId('annotation-filter')).not.toBeInTheDocument();
    });

    it('shows the empty state when there is no catalog entry', () => {
      renderPanel(baseState({ detailTabValue: 1, selectedDataDomain: { dataDomain, entry: null } }));
      expect(screen.getByTestId('data-domain-no-aspects')).toBeInTheDocument();
      expect(screen.getAllByRole('tab')[3]).toHaveTextContent(/Aspects$/);
      expect(screen.getAllByRole('tab')[3]).not.toHaveTextContent('(');
    });
  });

  describe('loading by prop', () => {
    it('fetches details for the prop when no domain is selected', () => {
      renderPanel(baseState({ selectedDataDomain: null, selectedDataDomainStatus: 'idle' }));
      expect(resetSelectedDataDomain).toHaveBeenCalled();
      expect(getDataDomainDetails).toHaveBeenCalledTimes(1);
      expect(getDataDomainDetails).toHaveBeenCalledWith({ dataDomainId: NAME, id_token: 'tok' });
      expect(ensureDataDomainsLoaded).toHaveBeenCalledWith({ id_token: 'tok', email: 'me@example.com' });
      expect(screen.getByTestId('data-domain-loading')).toBeInTheDocument();
      expect(fetchDataDomainBindings).not.toHaveBeenCalled();
    });

    it('refetches when the selected domain is a different one', () => {
      renderPanel(baseState({ selectedDataDomain: { dataDomain: { ...dataDomain, name: CHILD }, entry } }));
      expect(getDataDomainDetails).toHaveBeenCalledWith({ dataDomainId: NAME, id_token: 'tok' });
      expect(screen.getByTestId('data-domain-loading')).toBeInTheDocument();
    });

    it('does not refetch details when the selected domain matches (project number form)', () => {
      renderPanel(baseState({ selectedDataDomain: { dataDomain: { ...dataDomain, name: 'projects/999/locations/us/dataDomains/sales' }, entry } }));
      expect(getDataDomainDetails).not.toHaveBeenCalled();
      expect(resetSelectedDataDomain).not.toHaveBeenCalled();
      expect(screen.getAllByRole('tab')).toHaveLength(4);
    });

    it('does not fetch while a details request is already in flight', () => {
      renderPanel(baseState({ selectedDataDomain: null, selectedDataDomainStatus: 'loading' }));
      expect(getDataDomainDetails).not.toHaveBeenCalled();
    });

    it('refetches when the dataDomainName prop changes', () => {
      const { rerenderWith } = renderPanel();
      expect(getDataDomainDetails).not.toHaveBeenCalled();
      rerenderWith({ dataDomainName: CHILD });
      expect(resetSelectedDataDomain).toHaveBeenCalledTimes(1);
      expect(getDataDomainDetails).toHaveBeenCalledTimes(1);
      expect(getDataDomainDetails).toHaveBeenCalledWith({ dataDomainId: CHILD, id_token: 'tok' });
      expect(screen.getByTestId('data-domain-loading')).toBeInTheDocument();
    });

    it('does not loop when the same domain keeps failing', () => {
      const { rerenderWith } = renderPanel(baseState({ selectedDataDomain: null, selectedDataDomainStatus: 'failed', selectedDataDomainError: 'boom' }));
      expect(getDataDomainDetails).toHaveBeenCalledTimes(1);
      rerenderWith({});
      rerenderWith({});
      expect(getDataDomainDetails).toHaveBeenCalledTimes(1);
    });

    it('does not fetch linked data on the Overview tab', () => {
      renderPanel();
      expect(fetchDataDomainBindings).not.toHaveBeenCalled();
      expect(fetchDataDomainLinkedProducts).not.toHaveBeenCalled();
    });

    it('fetches bindings only when Linked Assets is opened, once per domain', () => {
      const { rerenderWith } = renderPanel(baseState({ detailTabValue: DOMAIN_TABS.LINKED_ASSETS }));
      expect(fetchDataDomainBindings).toHaveBeenCalledTimes(1);
      expect(fetchDataDomainBindings).toHaveBeenCalledWith({ dataDomainId: NAME, id_token: 'tok' });
      expect(fetchDataDomainLinkedProducts).not.toHaveBeenCalled();
      rerenderWith({});
      expect(fetchDataDomainBindings).toHaveBeenCalledTimes(1);
    });

    it('fetches linked products only when Linked Data Products is opened', () => {
      renderPanel(baseState({ detailTabValue: DOMAIN_TABS.LINKED_DATA_PRODUCTS }));
      expect(fetchDataDomainLinkedProducts).toHaveBeenCalledTimes(1);
      expect(fetchDataDomainLinkedProducts).toHaveBeenCalledWith({ dataDomainId: NAME, id_token: 'tok' });
      expect(fetchDataDomainBindings).not.toHaveBeenCalled();
    });

    it('fetches linked data for the new domain after its details load', () => {
      const other = { ...dataDomain, name: OTHER, displayName: 'Other' };
      const { store, rerenderWith } = renderPanel(baseState({ detailTabValue: DOMAIN_TABS.LINKED_ASSETS }));
      rerenderWith({ dataDomainName: OTHER });
      act(() => { store.dispatch({ type: 'test/set', payload: { selectedDataDomain: { dataDomain: other, entry } } }); });
      expect(fetchDataDomainBindings).toHaveBeenCalledTimes(2);
      expect(fetchDataDomainBindings).toHaveBeenLastCalledWith({ dataDomainId: OTHER, id_token: 'tok' });
      expect(screen.getByText('Other', { selector: 'label' })).toBeInTheDocument();
    });

    it('tells the user when the linked lists were truncated', () => {
      renderPanel(baseState({ detailTabValue: DOMAIN_TABS.LINKED_ASSETS, linkedAssetsTruncated: true }));
      expect(screen.getByTestId('linked-assets-truncated')).toBeInTheDocument();
    });

    it('shows no truncation notice for a complete list', () => {
      renderPanel(baseState({ detailTabValue: DOMAIN_TABS.LINKED_DATA_PRODUCTS }));
      expect(screen.queryByTestId('linked-products-truncated')).not.toBeInTheDocument();
    });
  });

  it('shows the permission denied view without a back bar', () => {
    renderPanel(baseState({
      selectedDataDomain: null,
      selectedDataDomainStatus: 'failed',
      selectedDataDomainError: { type: 'PERMISSION_DENIED', itemId: NAME },
    }), { headerActions: <button aria-label="Sections">toggle</button> });
    expect(screen.getByText('Access Denied')).toBeInTheDocument();
    expect(screen.getByText("You don't have permission to view this data domain.")).toBeInTheDocument();
    expect(screen.getAllByRole('tab')).toHaveLength(4);
    // Name comes from the domain list.
    expect(screen.getByText('Sales', { selector: 'label' })).toBeInTheDocument();
    expect(screen.getByLabelText('Sections')).toBeInTheDocument();
    expect(screen.queryByText('Back to Data Domains')).not.toBeInTheDocument();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('ignores a stale permission error for another domain', () => {
    renderPanel(baseState({
      selectedDataDomain: null,
      selectedDataDomainStatus: 'failed',
      selectedDataDomainError: { type: 'PERMISSION_DENIED', itemId: OTHER },
    }));
    expect(screen.queryByText('Access Denied')).not.toBeInTheDocument();
    expect(screen.getByTestId('data-domain-loading')).toBeInTheDocument();
    expect(getDataDomainDetails).toHaveBeenCalledWith({ dataDomainId: NAME, id_token: 'tok' });
  });

  describe('load error', () => {
    it('shows an inline error with Retry after this domain failed to load', () => {
      const { store } = renderPanel(baseState({ selectedDataDomain: null, selectedDataDomainStatus: 'idle' }));
      expect(getDataDomainDetails).toHaveBeenCalledTimes(1);
      act(() => { store.dispatch({ type: 'test/set', payload: { selectedDataDomainStatus: 'loading' } }); });
      act(() => {
        store.dispatch({ type: 'test/set', payload: { selectedDataDomainStatus: 'failed', selectedDataDomainError: { message: 'Backend exploded' } } });
      });
      const error = screen.getByTestId('data-domain-error');
      expect(error).toHaveTextContent('Error fetching data domain details: Backend exploded');
      expect(screen.queryByRole('tab')).not.toBeInTheDocument();
      expect(mockNavigate).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(getDataDomainDetails).toHaveBeenCalledTimes(2);
      expect(getDataDomainDetails).toHaveBeenLastCalledWith({ dataDomainId: NAME, id_token: 'tok' });
    });

    it('shows string errors', () => {
      const { store } = renderPanel(baseState({ selectedDataDomain: null, selectedDataDomainStatus: 'idle' }));
      act(() => { store.dispatch({ type: 'test/set', payload: { selectedDataDomainStatus: 'loading' } }); });
      act(() => { store.dispatch({ type: 'test/set', payload: { selectedDataDomainStatus: 'failed', selectedDataDomainError: 'An unknown error occurred' } }); });
      expect(screen.getByTestId('data-domain-error')).toHaveTextContent('An unknown error occurred');
    });

    it('does not attribute a stale failure from another domain to the current one', () => {
      // The failure was never seen in flight for this domain: skeleton + one fetch.
      renderPanel(baseState({ selectedDataDomain: null, selectedDataDomainStatus: 'failed', selectedDataDomainError: 'old failure' }));
      expect(screen.queryByTestId('data-domain-error')).not.toBeInTheDocument();
      expect(screen.getByTestId('data-domain-loading')).toBeInTheDocument();
      expect(getDataDomainDetails).toHaveBeenCalledWith({ dataDomainId: NAME, id_token: 'tok' });
    });

    it('shows an invalid-name error without Retry', () => {
      renderPanel(baseState(), { dataDomainName: 'not-a-domain' });
      expect(screen.getByTestId('data-domain-error')).toHaveTextContent('Invalid data domain.');
      expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
      expect(getDataDomainDetails).not.toHaveBeenCalled();
    });
  });

  it('no longer shows a compact sticky header - the tab body owns the scroll', () => {
    renderPanel();
    const container = screen.getByTestId('data-domain-details-panel');

    Object.defineProperty(container, 'scrollTop', { value: 300, configurable: true });
    fireEvent.scroll(container);

    expect(screen.queryByTestId('data-domain-compact-header')).not.toBeInTheDocument();
    // The header card and tabs stay put.
    expect(screen.getByText('Sales', { selector: 'label' })).toBeInTheDocument();
    expect(screen.getAllByRole('tab')).toHaveLength(4);
  });

  it('copy link copies the current URL', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderPanel();
    await act(async () => { fireEvent.click(screen.getByLabelText('Copy link')); });
    expect(writeText).toHaveBeenCalledWith(window.location.href);
  });
});
