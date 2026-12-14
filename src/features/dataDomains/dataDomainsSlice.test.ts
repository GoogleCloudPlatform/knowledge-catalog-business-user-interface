import { describe, it, expect, vi, beforeEach } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import axios, { AxiosError } from 'axios';

vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return {
    ...actual,
    default: { ...actual.default, get: vi.fn(), defaults: { headers: { common: {} as Record<string, string> } } },
  };
});

import reducer, {
  clearDataDomains,
  ensureDataDomainsLoaded,
  fetchDataDomainBindings,
  fetchDataDomainLinkedProducts,
  fetchDataDomainsList,
  getDataDomainDetails,
  initialState,
  resetDataDomainsUIState,
  resetSelectedDataDomain,
  setDataDomainExpandedIds,
  setDataDomainSelectedId,
  setDataDomainsDetailTabValue,
  toDataDomainName,
} from './dataDomainsSlice';

const mockGet = axios.get as unknown as ReturnType<typeof vi.fn>;
const NAME = 'projects/demo/locations/us-central1/dataDomains/acme';

const makeStore = () => configureStore({ reducer: { dataDomains: reducer } });

const forbidden = () =>
  new AxiosError('forbidden', 'ERR', undefined, undefined, { status: 403, data: {}, statusText: '', headers: {}, config: {} } as never);

describe('dataDomainsSlice', () => {
  beforeEach(() => mockGet.mockReset());

  it('toDataDomainName strips catalog entry paths', () => {
    expect(toDataDomainName(NAME)).toBe(NAME);
    expect(toDataDomainName(`projects/demo/locations/us-central1/entryGroups/@dataplex/entries/projects/1/locations/us-central1/dataDomains/acme`))
      .toBe('projects/1/locations/us-central1/dataDomains/acme');
    expect(toDataDomainName('garbage')).toBe('garbage');
  });

  it('fetchDataDomainsList stores items and sets auth header', async () => {
    mockGet.mockResolvedValueOnce({ data: { dataDomains: [{ name: NAME, displayName: 'Acme' }], truncated: false } });
    const store = makeStore();
    await store.dispatch(fetchDataDomainsList({ id_token: 'tok' }));
    expect(mockGet.mock.calls[0][0]).toContain('/data-domains');
    expect(axios.defaults.headers.common['Authorization']).toBe('Bearer tok');
    const s = store.getState().dataDomains;
    expect(s.status).toBe('succeeded');
    expect(s.dataDomainsItems).toHaveLength(1);
    expect(s.fetchedAt).toEqual(expect.any(Number));
  });

  it('fetchDataDomainsList maps 403 to PERMISSION_DENIED', async () => {
    mockGet.mockRejectedValueOnce(forbidden());
    const store = makeStore();
    await store.dispatch(fetchDataDomainsList({ id_token: 'tok' }));
    expect(store.getState().dataDomains.status).toBe('failed');
    expect(store.getState().dataDomains.error).toMatchObject({ type: 'PERMISSION_DENIED' });
  });

  it('ensureDataDomainsLoaded only fetches when missing or stale', async () => {
    mockGet.mockResolvedValue({ data: { dataDomains: [] } });
    const store = makeStore();
    await store.dispatch(ensureDataDomainsLoaded({ id_token: 'tok' }));
    await store.dispatch(ensureDataDomainsLoaded({ id_token: 'tok' }));
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('getDataDomainDetails passes the normalized name and stores the result', async () => {
    mockGet.mockResolvedValueOnce({ data: { dataDomain: { name: NAME, displayName: 'Acme' }, entry: { name: 'e' } } });
    const store = makeStore();
    await store.dispatch(getDataDomainDetails({ dataDomainId: NAME, id_token: 'tok' }));
    expect(mockGet.mock.calls[0][0]).toContain('/data-domain-details');
    expect(mockGet.mock.calls[0][1]).toEqual({ params: { dataDomain: NAME } });
    const s = store.getState().dataDomains;
    expect(s.selectedDataDomainStatus).toBe('succeeded');
    expect(s.selectedDataDomain?.entry).toEqual({ name: 'e' });
  });

  it('getDataDomainDetails rejects with PERMISSION_DENIED + itemId', async () => {
    mockGet.mockRejectedValueOnce(forbidden());
    const store = makeStore();
    await store.dispatch(getDataDomainDetails({ dataDomainId: NAME, id_token: 'tok' }));
    expect(store.getState().dataDomains.selectedDataDomainError).toMatchObject({ type: 'PERMISSION_DENIED', itemId: NAME });
  });

  it('fetchDataDomainBindings and fetchDataDomainLinkedProducts', async () => {
    mockGet
      .mockResolvedValueOnce({ data: { linkedAssets: [{ name: 'b', resource: 'r' }], linkedDataProducts: [] } })
      .mockResolvedValueOnce({ data: { dataProducts: [{ name: 'p' }, { name: 'q', error: 'PERMISSION_DENIED' }] } });
    const store = makeStore();
    await store.dispatch(fetchDataDomainBindings({ dataDomainId: NAME }));
    await store.dispatch(fetchDataDomainLinkedProducts({ dataDomainId: NAME }));
    expect(mockGet.mock.calls[0][0]).toContain('/data-domain-bindings');
    expect(mockGet.mock.calls[1][0]).toContain('/data-domain-linked-products');
    const s = store.getState().dataDomains;
    expect(s.linkedAssetsStatus).toBe('succeeded');
    expect(s.linkedAssets).toHaveLength(1);
    expect(s.linkedDataProducts).toHaveLength(2);
  });

  it('failed bindings clear the list', async () => {
    mockGet.mockRejectedValueOnce(new Error('x'));
    const store = makeStore();
    await store.dispatch(fetchDataDomainBindings({ dataDomainId: NAME }));
    expect(store.getState().dataDomains.linkedAssetsStatus).toBe('failed');
  });

  it('passes the truncated flags through', async () => {
    mockGet
      .mockResolvedValueOnce({ data: { linkedAssets: [], linkedDataProducts: [], truncated: true } })
      .mockResolvedValueOnce({ data: { dataProducts: [], truncated: true } });
    const store = makeStore();
    await store.dispatch(fetchDataDomainBindings({ dataDomainId: NAME }));
    await store.dispatch(fetchDataDomainLinkedProducts({ dataDomainId: NAME }));
    expect(store.getState().dataDomains.linkedAssetsTruncated).toBe(true);
    expect(store.getState().dataDomains.linkedDataProductsTruncated).toBe(true);
  });

  describe('out-of-order responses after a domain switch', () => {
    const OTHER = 'projects/demo/locations/us-central1/dataDomains/other';
    const deferred = <T,>() => {
      let resolve!: (v: T) => void;
      let reject!: (e: unknown) => void;
      const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
      return { promise, resolve, reject };
    };

    it('a late details response for the previous domain is ignored', async () => {
      const slow = deferred<unknown>();
      mockGet
        .mockReturnValueOnce(slow.promise)
        .mockResolvedValueOnce({ data: { dataDomain: { name: OTHER, displayName: 'B' }, entry: null } });
      const store = makeStore();
      const a = store.dispatch(getDataDomainDetails({ dataDomainId: NAME }));
      store.dispatch(resetSelectedDataDomain());
      await store.dispatch(getDataDomainDetails({ dataDomainId: OTHER }));
      slow.resolve({ data: { dataDomain: { name: NAME, displayName: 'A' }, entry: null } });
      await a;
      expect(store.getState().dataDomains.selectedDataDomain?.dataDomain.name).toBe(OTHER);
      expect(store.getState().dataDomains.selectedDataDomainStatus).toBe('succeeded');
    });

    it('a late bindings / linked-products success or failure does not touch the new domain', async () => {
      const slowBindings = deferred<unknown>();
      const slowProducts = deferred<unknown>();
      mockGet
        .mockReturnValueOnce(slowBindings.promise)
        .mockReturnValueOnce(slowProducts.promise)
        .mockResolvedValueOnce({ data: { linkedAssets: [{ name: 'b', resource: 'rb' }], linkedDataProducts: [] } })
        .mockResolvedValueOnce({ data: { dataProducts: [{ name: 'pb' }] } });
      const store = makeStore();
      const a1 = store.dispatch(fetchDataDomainBindings({ dataDomainId: NAME }));
      const a2 = store.dispatch(fetchDataDomainLinkedProducts({ dataDomainId: NAME }));
      store.dispatch(resetSelectedDataDomain());
      await store.dispatch(fetchDataDomainBindings({ dataDomainId: OTHER }));
      await store.dispatch(fetchDataDomainLinkedProducts({ dataDomainId: OTHER }));
      slowBindings.resolve({ data: { linkedAssets: [{ name: 'a', resource: 'ra' }], linkedDataProducts: [] } });
      slowProducts.reject(new Error('late failure'));
      await Promise.all([a1, a2]);
      const s = store.getState().dataDomains;
      expect(s.linkedAssets.map((b) => b.name)).toEqual(['b']);
      expect(s.linkedAssetsStatus).toBe('succeeded');
      expect(s.linkedDataProducts.map((p) => p.name)).toEqual(['pb']);
      expect(s.linkedDataProductsStatus).toBe('succeeded');
    });
  });

  it('explorer selection reducers and reset', () => {
    let s = reducer(initialState, setDataDomainSelectedId(NAME));
    s = reducer(s, setDataDomainExpandedIds([NAME, 'x']));
    s = reducer(s, setDataDomainsDetailTabValue(3));
    expect(s.selectedId).toBe(NAME);
    expect(s.expandedIds).toEqual([NAME, 'x']);
    s = reducer(s, resetDataDomainsUIState());
    expect(s.selectedId).toBe('');
    expect(s.expandedIds).toEqual([]);
    expect(s.detailTabValue).toBe(0);
  });

  it('UI reducers', () => {
    let s = reducer(initialState, setDataDomainsDetailTabValue(2));
    expect(s.detailTabValue).toBe(2);
    s = reducer(s, resetDataDomainsUIState());
    expect(s.detailTabValue).toBe(0);
    s = reducer({ ...s, selectedDataDomainStatus: 'succeeded', linkedAssetsStatus: 'succeeded' }, resetSelectedDataDomain());
    expect(s.selectedDataDomainStatus).toBe('idle');
    expect(s.linkedAssetsStatus).toBe('idle');
    expect(reducer({ ...s, dataDomainsItems: [{ name: NAME, displayName: 'A' }] }, clearDataDomains())).toEqual(initialState);
  });
});
