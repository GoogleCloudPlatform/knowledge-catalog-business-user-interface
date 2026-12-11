/**
 * @file DataDomainsExplorer.tsx
 * @description The /data-domains page: a Glossaries-style explorer with a
 * fixed left sidebar tree of domains -> subdomains (up to MAX_DOMAIN_DEPTH
 * levels) and the selected domain's details on the right.
 *
 * Selection is driven by the loaded list + the URL
 * (`?domain=<base64 name>&tab=<name>`):
 *  1. a valid `?domain=` selects that node and expands its ancestors;
 *  2. an unknown/invalid `?domain=` shows a toast and falls back to (3);
 *  3. otherwise the current redux selection is kept, or the first root is
 *     selected, and the URL is rewritten (replace) to match.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Button, List, Paper, Typography } from '@mui/material';
import { Close, FormatListBulleted } from '@mui/icons-material';
import { useDispatch, useSelector } from 'react-redux';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { AppDispatch } from '../../app/store';
import { useAuth } from '../../auth/AuthProvider';
import { useNotification } from '../../contexts/NotificationContext';
import FilterBar, { FilterBarChips, type ActiveFilter } from '../Common/FilterBar';
import {
  ensureDataDomainsLoaded,
  fetchDataDomainsList,
  setDataDomainExpandedIds,
  setDataDomainSelectedId,
  setDataDomainsDetailTabValue,
  type DataDomainsState,
} from '../../features/dataDomains/dataDomainsSlice';
import { setSideNavOpen } from '../../features/search/searchSlice';
import ShimmerLoader from '../Shimmer/ShimmerLoader';
import ExplorerPanelSkeleton from '../Common/ExplorerPanelSkeleton';
import SidebarItem, { type SidebarTestIds } from '../Glossaries/SidebarItem';
import type { GlossaryItem } from '../Glossaries/GlossaryDataType';
import DataDomainDetailsPanel from './DataDomainDetailsPanel';
import { getDomainIcon } from './domainIcons';
import {
  ancestorIdsOf,
  buildDomainTree,
  decodeDomainParam,
  descendantIdsOf,
  DOMAIN_HEADER_GRADIENT,
  domainExplorerUrl,
  domainIdOf,
  domainKey,
  filterDomainTree,
  findDomainNode,
  selectionExpansion,
  tabIndexFromName,
  toSidebarItems,
  type DomainTreeNode,
} from './domainUtils';

const SIDEBAR_WIDTH = 252;

const FILTER_PROPERTIES = [
  { name: 'Name', mode: 'text' as const },
  { name: 'Description', mode: 'text' as const },
  { name: 'Location', mode: 'text' as const },
  { name: 'Contact', mode: 'text' as const },
  { name: 'Parent', mode: 'text' as const },
];

const SIDEBAR_TEST_IDS: SidebarTestIds = {
  item: (item: GlossaryItem) => `domain-tree-item-${domainIdOf(item.id)}`,
  chevron: 'domain-tree-chevron',
  group: 'domain-tree-group',
};

/** The raw (URLSearchParams-decoded) `domain` param value our own URLs produce for `name`. */
const rawParamFor = (name: string): string | null => {
  try {
    return btoa(name);
  } catch {
    return null;
  }
};

const isPermissionDenied = (error: DataDomainsState['error']): boolean =>
  !!error && typeof error === 'object' && error.type === 'PERMISSION_DENIED';

const errorMessageOf = (error: DataDomainsState['error']): string => {
  if (!error) return 'Failed to load data domains.';
  if (typeof error === 'string') return error;
  return error.message || 'Failed to load data domains.';
};

const SidebarMessage: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <Box sx={{ p: 3, textAlign: 'center' }}>
    <Typography variant="body2" color="#0C1226CC">
      {children}
    </Typography>
  </Box>
);

const PanelSkeleton: React.FC = () => (
  <Box
    data-testid="data-domain-panel-skeleton"
    sx={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: 'hidden' }}
  >
    <ExplorerPanelSkeleton tabCount={4} cardBackground={DOMAIN_HEADER_GRADIENT} />
  </Box>
);

const DataDomainsExplorer: React.FC = () => {
  const dispatch = useDispatch<AppDispatch>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const { showError } = useNotification();

  const { dataDomainsItems, status, error, truncated, detailTabValue, selectedId, expandedIds } = useSelector(
    (state: { dataDomains: DataDomainsState }) => state.dataDomains,
  );

  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  // Uncommitted text only lives in the filter pill; the list reacts to chips.
  const [filterText, setFilterText] = useState('');
  const [filters, setFilters] = useState<ActiveFilter[]>([]);
  const isSearching = filters.length > 0;
  // Nodes the user collapsed while a filter is active (filter auto-expansion is not persisted).
  const [searchCollapsedIds, setSearchCollapsedIds] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    setSearchCollapsedIds(new Set());
  }, [filters]);

  const domainParam = searchParams.get('domain');
  const tabParam = searchParams.get('tab');
  // Last `?domain=` value already applied (by the effect or by our own navigation).
  const handledParamRef = useRef<string | null>(null);
  // A navigation of ours in flight: `expect` is the `?domain=` it will produce,
  // `stale` the one still in the URL until it lands. Acting on `stale` would
  // re-select - and so re-open - the node we just left, so it is ignored; any
  // OTHER value means something else moved the URL and is handled normally.
  const pendingParamRef = useRef<{ expect: string | null; stale: string | null } | null>(null);

  // ---- data -------------------------------------------------------------
  useEffect(() => {
    if (user?.token) {
      dispatch(ensureDataDomainsLoaded({ id_token: user.token, email: user.email }));
    }
  }, [dispatch, user?.token, user?.email]);

  // Reset the global side nav when leaving the page (same as Glossaries).
  useEffect(() => () => {
    dispatch(setSideNavOpen(true));
  }, [dispatch]);

  const tree = useMemo(() => buildDomainTree(dataDomainsItems), [dataDomainsItems]);
  const filtered = useMemo(() => filterDomainTree(tree, filters), [tree, filters]);
  const visibleTree = isSearching ? filtered.tree : tree;
  const sidebarItems = useMemo(() => toSidebarItems(visibleTree), [visibleTree]);

  const expandedSet = useMemo(() => {
    if (!isSearching) return new Set(expandedIds);
    const set = new Set([...expandedIds, ...filtered.expandIds]);
    searchCollapsedIds.forEach((id) => set.delete(id));
    return set;
  }, [expandedIds, filtered.expandIds, isSearching, searchCollapsedIds]);

  const selectedNode = useMemo(() => findDomainNode(tree, selectedId), [tree, selectedId]);

  // ---- selection --------------------------------------------------------
  const selectNode = useCallback(
    (node: DomainTreeNode, tab: number, expanded: string[]) => {
      handledParamRef.current = rawParamFor(node.id);
      dispatch(setDataDomainSelectedId(node.id));
      dispatch(setDataDomainsDetailTabValue(tab));
      dispatch(setDataDomainExpandedIds([...new Set(expanded)]));
    },
    [dispatch],
  );

  useEffect(() => {
    if (tree.length === 0) return;

    // 0. One of our own navigations is in flight. Its target has already been
    //    applied, and the value it is replacing must not be acted on.
    if (pendingParamRef.current) {
      const { expect, stale } = pendingParamRef.current;
      if (domainParam === stale && domainParam !== expect) return;
      pendingParamRef.current = null;
      if (domainParam === expect) handledParamRef.current = domainParam;
    }

    // 1/2. Deep link (once per distinct param value).
    if (domainParam && handledParamRef.current !== domainParam) {
      const decoded = decodeDomainParam(domainParam);
      const node = decoded ? findDomainNode(tree, decoded) : undefined;
      if (node) {
        // Record the URL value itself: it may name the domain differently from
        // node.id (e.g. project number vs id), and must not be re-applied.
        handledParamRef.current = domainParam;
        // When the URL already names what is selected - our own navigation
        // after a sidebar click - the selection has set the expansion, and
        // re-applying it here would fight it.
        if (domainKey(node.id) !== domainKey(selectedId)) {
          selectNode(node, tabIndexFromName(tabParam), selectionExpansion(tree, node, expandedIds));
        }
        return;
      }
      // The list may still be refreshing; only give up once it has fully loaded.
      if (status !== 'succeeded') return;
      showError('Data domain not found.');
      const first = tree[0];
      selectNode(first, 0, first.children.length > 0 ? [first.id] : []);
      // Never retry the bad value, even before the URL replacement lands.
      handledParamRef.current = domainParam;
      pendingParamRef.current = { expect: rawParamFor(first.id), stale: domainParam };
      navigate(domainExplorerUrl(first.id), { replace: true });
      return;
    }

    // 3. No (new) deep link: keep a valid selection, else select the first root.
    const current = findDomainNode(tree, selectedId);
    if (!current) {
      const first = tree[0];
      selectNode(first, 0, first.children.length > 0 ? [first.id] : []);
      pendingParamRef.current = { expect: rawParamFor(first.id), stale: domainParam };
      navigate(domainExplorerUrl(first.id), { replace: true });
      return;
    }
    if (!domainParam) {
      handledParamRef.current = rawParamFor(current.id);
      pendingParamRef.current = { expect: rawParamFor(current.id), stale: domainParam };
      navigate(domainExplorerUrl(current.id, detailTabValue), { replace: true });
    }
  }, [tree, domainParam, tabParam, status, selectedId, expandedIds, detailTabValue, selectNode, showError, navigate]);

  const handleSelect = useCallback(
    (id: string) => {
      const node = findDomainNode(tree, id);
      const name = node?.id ?? id;
      handledParamRef.current = rawParamFor(name);
      pendingParamRef.current = { expect: rawParamFor(name), stale: domainParam };
      dispatch(setDataDomainSelectedId(name));
      dispatch(setDataDomainsDetailTabValue(0));
      // The selected branch keeps everything it had open - the group box frames
      // it whole - while branches off its path close, so sibling domains stay
      // mutually exclusive.
      if (node) dispatch(setDataDomainExpandedIds(selectionExpansion(tree, node, expandedIds)));
      navigate(domainExplorerUrl(name), { replace: true });
    },
    [dispatch, domainParam, expandedIds, navigate, tree],
  );

  const handleTabChange = useCallback(
    (index: number) => {
      const name = selectedNode?.id ?? selectedId;
      if (!name) return;
      handledParamRef.current = rawParamFor(name);
      navigate(domainExplorerUrl(name, index), { replace: true });
    },
    [navigate, selectedId, selectedNode],
  );

  // ---- expand / collapse ------------------------------------------------
  const handleToggle = useCallback(
    (id: string) => {
      const node = findDomainNode(tree, id);
      if (!node) return;
      const next = new Set(expandedIds);
      const subtree = [node.id, ...descendantIdsOf(node)];

      if (isSearching) {
        const collapsed = new Set(searchCollapsedIds);
        if (expandedSet.has(node.id)) {
          subtree.forEach((x) => next.delete(x));
          collapsed.add(node.id);
        } else {
          next.add(node.id);
          collapsed.delete(node.id);
        }
        setSearchCollapsedIds(collapsed);
        dispatch(setDataDomainExpandedIds([...next]));
        return;
      }

      if (next.has(node.id)) {
        subtree.forEach((x) => next.delete(x));
      } else {
        // Accordion: close the siblings (roots or children of the same parent) and their subtrees.
        const ancestors = ancestorIdsOf(tree, node.id);
        const parent = ancestors.length ? findDomainNode(tree, ancestors[ancestors.length - 1]) : undefined;
        const siblings = parent ? parent.children : tree;
        siblings.forEach((s) => {
          if (s.id === node.id) return;
          next.delete(s.id);
          descendantIdsOf(s).forEach((x) => next.delete(x));
        });
        next.add(node.id);
      }
      dispatch(setDataDomainExpandedIds([...next]));
    },
    [dispatch, expandedIds, expandedSet, isSearching, searchCollapsedIds, tree],
  );

  // ---- render -----------------------------------------------------------
  const isListLoading = (status === 'loading' || status === 'idle') && dataDomainsItems.length === 0;

  const renderSidebarBody = () => {
    if (isListLoading) {
      return (
        <Box sx={{ px: 2, pt: 1 }} data-testid="data-domains-sidebar-shimmer">
          <ShimmerLoader count={6} type="simple-list" />
        </Box>
      );
    }
    if (status === 'failed' && dataDomainsItems.length === 0) {
      if (isPermissionDenied(error)) {
        return <SidebarMessage>You don't have access to data domains.</SidebarMessage>;
      }
      return (
        <Box sx={{ p: 3, textAlign: 'center' }}>
          <Typography variant="body2" color="#0C1226CC">
            {errorMessageOf(error)}
          </Typography>
          <Button
            size="small"
            sx={{ mt: 1, textTransform: 'none' }}
            onClick={() => dispatch(fetchDataDomainsList({ id_token: user?.token, email: user?.email }))}
          >
            Retry
          </Button>
        </Box>
      );
    }
    if (tree.length === 0) {
      return <SidebarMessage>No data domains found</SidebarMessage>;
    }
    if (isSearching && visibleTree.length === 0) {
      return <SidebarMessage>No data domains match the current filters</SidebarMessage>;
    }
    return sidebarItems.map((item) => (
      <SidebarItem
        key={item.id}
        item={item}
        selectedId={selectedNode?.id ?? selectedId}
        expandedIds={expandedSet}
        onSelect={handleSelect}
        onToggle={handleToggle}
        renderIcon={getDomainIcon}
        testIds={SIDEBAR_TEST_IDS}
        selectionDriven
      />
    ));
  };

  const sectionsToggle = (
    <span
      role="button"
      tabIndex={0}
      aria-pressed={isSidebarOpen}
      aria-label={isSidebarOpen ? 'Hide sections' : 'Show sections'}
      data-testid="data-domains-sections-toggle"
      style={{
        boxSizing: 'border-box',
        display: 'inline-flex',
        flexDirection: 'row',
        alignItems: 'center',
        padding: '8px 13px',
        gap: '8px',
        height: '32px',
        border: isSidebarOpen ? 'none' : '1px solid #022FCD',
        borderRadius: '59px',
        background: isSidebarOpen ? '#022FCD' : 'none',
        color: isSidebarOpen ? '#EDF2FC' : '#022FCD',
        cursor: 'pointer',
        transition: 'all 0.2s ease',
      }}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setIsSidebarOpen((open) => !open);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          setIsSidebarOpen((open) => !open);
        }
      }}
    >
      {isSidebarOpen ? (
        <Close style={{ width: '16px', height: '16px', flexShrink: 0 }} />
      ) : (
        <FormatListBulleted style={{ width: '16px', height: '16px', flexShrink: 0 }} />
      )}
      <span
        style={{
          fontFamily: '"Google Sans", sans-serif',
          fontWeight: 500,
          fontSize: '12px',
          lineHeight: '16px',
          letterSpacing: '0.1px',
          whiteSpace: 'nowrap',
        }}
      >
        Sections
      </span>
    </span>
  );

  const renderMain = () => {
    if (selectedNode) {
      return (
        <DataDomainDetailsPanel
          dataDomainName={selectedNode.id}
          headerActions={sectionsToggle}
          onTabChange={handleTabChange}
        />
      );
    }
    if (isListLoading || tree.length > 0) return <PanelSkeleton />;
    // Nothing to show (empty list / load failure): keep the Sections toggle reachable.
    return (
      <Box sx={{ padding: '12px 20px 0px' }}>
        {sectionsToggle}
        <Typography variant="body2" color="#0C1226CC" sx={{ mt: 3 }}>
          No data domain selected.
        </Typography>
      </Box>
    );
  };

  return (
    <Box
      sx={{
        display: 'flex',
        alignItems: 'flex-start',
        px: 0,
        pb: 0,
        pt: 0,
        backgroundColor: '#f8fafc',
        height: 'calc(100vh - 72px)',
        width: '100%',
        overflow: 'hidden',
      }}
    >
      {/* SIDEBAR - fixed position */}
      <Paper
        elevation={0}
        data-testid="data-domains-sidebar"
        aria-hidden={!isSidebarOpen}
        sx={{
          position: 'fixed',
          left: isSidebarOpen ? '96px' : `-${SIDEBAR_WIDTH}px`,
          top: '65px',
          width: `${SIDEBAR_WIDTH}px`,
          height: 'calc(100vh - 72px)',
          backgroundColor: '#F4F5FA',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          overflowY: 'auto',
          scrollbarWidth: 'none',
          borderRadius: 0,
          zIndex: 1100,
          transition: 'left 0.3s ease-in-out',
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            width: '100%',
            position: 'sticky',
            top: 0,
            zIndex: 1,
            backgroundColor: '#F4F5FA',
            padding: '20px 20px 0 20px',
            boxSizing: 'border-box',
          }}
        >
          <Typography
            component="h1"
            sx={{
              fontWeight: 500,
              fontSize: '16px',
              lineHeight: '24px',
              color: '#0C1226',
              fontFamily: '"Google Sans", sans-serif',
            }}
          >
            Data Domains
          </Typography>
        </div>
        <Box sx={{ pt: '12px', pb: '8px', px: '20px' }}>
          <FilterBar
            filterText={filterText}
            onFilterTextChange={setFilterText}
            propertyNames={FILTER_PROPERTIES}
            activeFilters={filters}
            onActiveFiltersChange={setFilters}
            defaultProperty="Name"
            placeholder="Filter Data Domains"
            marginLeft="0px"
            isPreview
            hideChips
            showTextInFilterMenu
          />
          <FilterBarChips
            activeFilters={filters}
            onRemoveFilter={(filter) =>
              setFilters((current) =>
                filter.id
                  ? current.filter((f) => f.id !== filter.id)
                  : current.filter((f) => f.property !== filter.property || f.id))
            }
            onRemoveOrConnector={(filter) =>
              setFilters((current) => current.map((f) => (f.id === filter.id ? { ...f, isOr: false } : f)))
            }
            marginLeft="0px"
          />
          {truncated && (
            <Typography
              data-testid="data-domains-truncated-note"
              sx={{
                display: 'block',
                mt: '6px',
                color: '#5E5E5E',
                fontFamily: '"Google Sans", sans-serif',
                fontWeight: 400,
                fontSize: '11px',
                lineHeight: '16px',
              }}
            >
              Showing a partial list
            </Typography>
          )}
        </Box>
        <List role="tree" aria-label="Data domains" sx={{ overflowY: 'auto', flex: 1, pt: 0, px: 0, scrollbarWidth: 'none' }}>
          {renderSidebarBody()}
        </List>
      </Paper>

      {/* MAIN CONTENT - shifted right for the fixed sidebar */}
      <Paper
        elevation={0}
        sx={{
          marginLeft: isSidebarOpen ? `${SIDEBAR_WIDTH}px` : '0px',
          width: isSidebarOpen ? `calc(100% - ${SIDEBAR_WIDTH}px)` : '100%',
          height: 'calc(100vh - 72px)',
          borderRadius: '0px',
          backgroundColor: '#f8fafc',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          position: 'relative',
          transition: 'margin-left 0.3s ease-in-out, width 0.3s ease-in-out',
        }}
      >
        {renderMain()}
      </Paper>
    </Box>
  );
};

export default DataDomainsExplorer;
