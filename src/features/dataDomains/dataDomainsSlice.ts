/**
 * @file dataDomainsSlice.ts
 * @description Redux state for the Data Domains module (list page + details
 * page). Mirrors the Data Products slice but without the IndexedDB cache: the
 * backend caches the list per user and this slice refetches when stale.
 */
import { createAsyncThunk, createSlice, type PayloadAction } from '@reduxjs/toolkit';
import axios, { AxiosError } from 'axios';
import { URLS } from '../../constants/urls';

export interface DataDomainContact {
  contactName?: string;
  contactRole?: string;
  contactId?: string;
}

export interface DataDomainItem {
  /** projects/{p}/locations/{l}/dataDomains/{id} */
  name: string;
  displayName: string;
  description?: string;
  labels?: Record<string, string>;
  createTime?: string | null;
  updateTime?: string | null;
  parentDataDomain?: string | null;
  location?: string;
  contacts?: { identities?: DataDomainContact[] };
  projectId?: string | null;
  projectNumber?: string | null;
  /** Found by catalog search only (outside the configured projects / not listable). */
  isOutOfScope?: boolean;
}

export interface DataDomainBinding {
  name: string;
  resource: string;
  createTime?: string;
  uid?: string;
  /** Set for data product bindings: projects/{n}/locations/{l}/dataProducts/{id} */
  dataProduct?: string;
}

export interface LinkedDataProduct {
  name: string;
  displayName?: string;
  description?: string;
  ownerEmails?: string[];
  assetCount?: number;
  icon?: string;
  updateTime?: string;
  createTime?: string;
  labels?: Record<string, string>;
  accessGroups?: Record<string, unknown>;
  projectId?: string | null;
  projectNumber?: string | null;
  /** Set when the product could not be read. */
  error?: 'PERMISSION_DENIED' | 'NOT_FOUND' | 'UNKNOWN';
}

export interface SelectedDataDomain {
  dataDomain: DataDomainItem;
  /** Catalog entry (aspects) for the domain; null when not (yet) indexed. */
  entry: Record<string, unknown> | null;
}

export interface DataDomainsError {
  type?: 'PERMISSION_DENIED' | string;
  message?: string;
  itemId?: string;
}

type Status = 'idle' | 'loading' | 'succeeded' | 'failed';

export interface DataDomainsState {
  dataDomainsItems: DataDomainItem[];
  status: Status;
  error: DataDomainsError | string | null;
  fetchedAt: number | null;
  truncated: boolean;
  selectedDataDomain: SelectedDataDomain | null;
  selectedDataDomainStatus: Status;
  selectedDataDomainError: DataDomainsError | string | null;
  linkedAssets: DataDomainBinding[];
  linkedAssetsStatus: Status;
  /** More bindings exist than the backend page cap returned. */
  linkedAssetsTruncated: boolean;
  linkedDataProducts: LinkedDataProduct[];
  linkedDataProductsStatus: Status;
  /** More linked data products exist than the backend page cap returned. */
  linkedDataProductsTruncated: boolean;
  /**
   * requestId of the latest details / bindings / linked-products request. A
   * response from any other (older) request - e.g. for the domain selected
   * before a quick switch - is ignored, so it can never overwrite the current
   * domain's data. Cleared by resetSelectedDataDomain.
   */
  detailsRequestId: string | null;
  bindingsRequestId: string | null;
  linkedProductsRequestId: string | null;
  detailTabValue: number;
  /** Explorer: selected domain resource name ('' = none). */
  selectedId: string;
  /** Explorer: expanded tree nodes (domain resource names). */
  expandedIds: string[];
}

export const DATA_DOMAINS_STALE_MS = 5 * 60 * 1000;

export const initialState: DataDomainsState = {
  dataDomainsItems: [],
  status: 'idle',
  error: null,
  fetchedAt: null,
  truncated: false,
  selectedDataDomain: null,
  selectedDataDomainStatus: 'idle',
  selectedDataDomainError: null,
  linkedAssets: [],
  linkedAssetsStatus: 'idle',
  linkedAssetsTruncated: false,
  linkedDataProducts: [],
  linkedDataProductsStatus: 'idle',
  linkedDataProductsTruncated: false,
  detailsRequestId: null,
  bindingsRequestId: null,
  linkedProductsRequestId: null,
  detailTabValue: 0,
  selectedId: '',
  expandedIds: [],
};

interface AuthArgs {
  id_token?: string;
  email?: string;
}

type RootLike = { dataDomains?: DataDomainsState };
const sliceOf = (getState: () => unknown): DataDomainsState =>
  (getState() as RootLike).dataDomains ?? initialState;

const setAuth = (token?: string) => {
  axios.defaults.headers.common['Authorization'] = token ? `Bearer ${token}` : '';
};

const toRejection = (error: unknown, itemId?: string): DataDomainsError | string => {
  if (error instanceof AxiosError || (error as { isAxiosError?: boolean })?.isAxiosError) {
    const e = error as AxiosError<{ message?: string }>;
    if (e.response?.status === 403) {
      return { type: 'PERMISSION_DENIED', message: "You don't have access to this resource", itemId };
    }
    return (e.response?.data as DataDomainsError) || e.message;
  }
  return 'An unknown error occurred';
};

/** Strip a catalog entry path down to projects/{p}/locations/{l}/dataDomains/{id}. */
export const toDataDomainName = (value: string): string => {
  const parts = String(value || '').split('/');
  const i = parts.lastIndexOf('dataDomains');
  if (i < 0 || !parts[i + 1]) return value;
  const projectIdx = parts.lastIndexOf('projects', i);
  return parts.slice(projectIdx, i + 2).join('/');
};

export const fetchDataDomainsList = createAsyncThunk<
  { items: DataDomainItem[]; truncated: boolean; fetchedAt: number },
  AuthArgs,
  { rejectValue: DataDomainsError | string }
>('dataDomains/fetchDataDomainsList', async (args, { rejectWithValue }) => {
  setAuth(args?.id_token);
  try {
    const response = await axios.get(URLS.API_URL + URLS.DATA_DOMAINS);
    return {
      items: response.data?.dataDomains || [],
      truncated: Boolean(response.data?.truncated),
      fetchedAt: Date.now(),
    };
  } catch (error) {
    return rejectWithValue(toRejection(error));
  }
}, {
  condition: (_arg, { getState }) => sliceOf(getState).status !== 'loading',
});

/** Fetch the list unless it is already in memory and fresh. */
export const ensureDataDomainsLoaded = createAsyncThunk(
  'dataDomains/ensureDataDomainsLoaded',
  async (args: AuthArgs, { getState, dispatch }) => {
    const s = sliceOf(getState);
    if (s.status === 'loading') return;
    const stale = !s.fetchedAt || Date.now() - s.fetchedAt > DATA_DOMAINS_STALE_MS;
    if (s.status !== 'succeeded' || stale) {
      await dispatch(fetchDataDomainsList(args));
    }
  },
);

export const getDataDomainDetails = createAsyncThunk<
  SelectedDataDomain,
  AuthArgs & { dataDomainId: string },
  { rejectValue: DataDomainsError | string }
>('dataDomains/getDataDomainDetails', async (args, { rejectWithValue }) => {
  setAuth(args.id_token);
  const dataDomain = toDataDomainName(args.dataDomainId);
  try {
    const response = await axios.get(URLS.API_URL + URLS.DATA_DOMAIN_DETAILS, { params: { dataDomain } });
    return { dataDomain: response.data?.dataDomain, entry: response.data?.entry ?? null };
  } catch (error) {
    return rejectWithValue(toRejection(error, dataDomain));
  }
});

export const fetchDataDomainBindings = createAsyncThunk<
  { linkedAssets: DataDomainBinding[]; linkedDataProducts: DataDomainBinding[]; truncated: boolean },
  AuthArgs & { dataDomainId: string },
  { rejectValue: DataDomainsError | string }
>('dataDomains/fetchDataDomainBindings', async (args, { rejectWithValue }) => {
  setAuth(args.id_token);
  try {
    const response = await axios.get(URLS.API_URL + URLS.DATA_DOMAIN_BINDINGS, {
      params: { dataDomain: toDataDomainName(args.dataDomainId) },
    });
    return {
      linkedAssets: response.data?.linkedAssets || [],
      linkedDataProducts: response.data?.linkedDataProducts || [],
      truncated: Boolean(response.data?.truncated),
    };
  } catch (error) {
    return rejectWithValue(toRejection(error));
  }
});

export const fetchDataDomainLinkedProducts = createAsyncThunk<
  { dataProducts: LinkedDataProduct[]; truncated: boolean },
  AuthArgs & { dataDomainId: string },
  { rejectValue: DataDomainsError | string }
>('dataDomains/fetchDataDomainLinkedProducts', async (args, { rejectWithValue }) => {
  setAuth(args.id_token);
  try {
    const response = await axios.get(URLS.API_URL + URLS.DATA_DOMAIN_LINKED_PRODUCTS, {
      params: { dataDomain: toDataDomainName(args.dataDomainId) },
    });
    return { dataProducts: response.data?.dataProducts || [], truncated: Boolean(response.data?.truncated) };
  } catch (error) {
    return rejectWithValue(toRejection(error));
  }
});

const dataDomainsSlice = createSlice({
  name: 'dataDomains',
  initialState,
  reducers: {
    setDataDomainsDetailTabValue(state, action: PayloadAction<number>) {
      state.detailTabValue = action.payload;
    },
    setDataDomainSelectedId(state, action: PayloadAction<string>) {
      state.selectedId = action.payload;
    },
    setDataDomainExpandedIds(state, action: PayloadAction<string[]>) {
      state.expandedIds = action.payload;
    },
    /** Reset page-level UI state when (re)entering the module from the sidebar. */
    resetDataDomainsUIState(state) {
      state.detailTabValue = 0;
      state.selectedId = '';
      state.expandedIds = [];
    },
    resetSelectedDataDomain(state) {
      state.selectedDataDomain = null;
      state.selectedDataDomainStatus = 'idle';
      state.selectedDataDomainError = null;
      state.linkedAssets = [];
      state.linkedAssetsStatus = 'idle';
      state.linkedAssetsTruncated = false;
      state.linkedDataProducts = [];
      state.linkedDataProductsStatus = 'idle';
      state.linkedDataProductsTruncated = false;
      // Requests still in flight belong to the previous domain: drop their results.
      state.detailsRequestId = null;
      state.bindingsRequestId = null;
      state.linkedProductsRequestId = null;
    },
    /** Drop everything (logout). */
    clearDataDomains() {
      return initialState;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchDataDomainsList.pending, (state) => {
        state.status = 'loading';
        state.error = null;
      })
      .addCase(fetchDataDomainsList.fulfilled, (state, action) => {
        state.status = 'succeeded';
        state.dataDomainsItems = action.payload.items;
        state.truncated = action.payload.truncated;
        state.fetchedAt = action.payload.fetchedAt;
      })
      .addCase(fetchDataDomainsList.rejected, (state, action) => {
        state.status = 'failed';
        state.error = action.payload ?? action.error.message ?? 'Failed to load data domains';
      })
      .addCase(getDataDomainDetails.pending, (state, action) => {
        state.detailsRequestId = action.meta.requestId;
        state.selectedDataDomainStatus = 'loading';
        state.selectedDataDomainError = null;
      })
      .addCase(getDataDomainDetails.fulfilled, (state, action) => {
        if (action.meta.requestId !== state.detailsRequestId) return;
        state.detailsRequestId = null;
        state.selectedDataDomainStatus = 'succeeded';
        state.selectedDataDomain = action.payload;
      })
      .addCase(getDataDomainDetails.rejected, (state, action) => {
        if (action.meta.requestId !== state.detailsRequestId) return;
        state.detailsRequestId = null;
        state.selectedDataDomainStatus = 'failed';
        state.selectedDataDomainError = action.payload ?? action.error.message ?? 'Failed to load data domain';
      })
      .addCase(fetchDataDomainBindings.pending, (state, action) => {
        state.bindingsRequestId = action.meta.requestId;
        state.linkedAssetsStatus = 'loading';
      })
      .addCase(fetchDataDomainBindings.fulfilled, (state, action) => {
        if (action.meta.requestId !== state.bindingsRequestId) return;
        state.bindingsRequestId = null;
        state.linkedAssetsStatus = 'succeeded';
        state.linkedAssets = action.payload.linkedAssets;
        state.linkedAssetsTruncated = action.payload.truncated;
      })
      .addCase(fetchDataDomainBindings.rejected, (state, action) => {
        if (action.meta.requestId !== state.bindingsRequestId) return;
        state.bindingsRequestId = null;
        state.linkedAssetsStatus = 'failed';
        state.linkedAssets = [];
        state.linkedAssetsTruncated = false;
      })
      .addCase(fetchDataDomainLinkedProducts.pending, (state, action) => {
        state.linkedProductsRequestId = action.meta.requestId;
        state.linkedDataProductsStatus = 'loading';
      })
      .addCase(fetchDataDomainLinkedProducts.fulfilled, (state, action) => {
        if (action.meta.requestId !== state.linkedProductsRequestId) return;
        state.linkedProductsRequestId = null;
        state.linkedDataProductsStatus = 'succeeded';
        state.linkedDataProducts = action.payload.dataProducts;
        state.linkedDataProductsTruncated = action.payload.truncated;
      })
      .addCase(fetchDataDomainLinkedProducts.rejected, (state, action) => {
        if (action.meta.requestId !== state.linkedProductsRequestId) return;
        state.linkedProductsRequestId = null;
        state.linkedDataProductsStatus = 'failed';
        state.linkedDataProducts = [];
        state.linkedDataProductsTruncated = false;
      });
  },
});

export const {
  setDataDomainsDetailTabValue,
  setDataDomainSelectedId,
  setDataDomainExpandedIds,
  resetDataDomainsUIState,
  resetSelectedDataDomain,
  clearDataDomains,
} = dataDomainsSlice.actions;

export default dataDomainsSlice.reducer;
