/**
 * @file DataDomainDetailsPanel.tsx
 * @description Right-side details panel of the Data Domains explorer
 * (/data-domains). Shows a single data domain, identified by the
 * `dataDomainName` prop (it never reads the URL).
 *
 * Laid out like the Glossaries detail panel: optional `headerActions` (the
 * explorer's "Sections" toggle) above a header card (icon / name / description
 * / copy link), the tab bar, then tabbed content that owns its own scrolling.
 * Also an asset preview side panel and permission-denied / error / loading
 * states.
 * Tabs (indexes from DOMAIN_TABS, stored in redux as detailTabValue):
 *  0. Overview             - catalog entry overview (or a fallback built from
 *                            the domain resource).
 *  1. Aspects              - aspects attached to the domain's catalog entry
 *                            (system aspects hidden), like the product page.
 *  2. Linked Assets        - resources bound to the domain.
 *  3. Linked Data Products - data products bound to the domain.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Box, Button, IconButton, Paper, Tab, Tabs, Tooltip, Typography } from '@mui/material';
import {
  KeyboardArrowUp, KeyboardArrowDown, DashboardOutlined, Inventory2Outlined, LinkOutlined, LockOutlined,
} from '@mui/icons-material';
import { useDispatch, useSelector } from 'react-redux';
import CustomTabPanel from '../TabPanel/CustomTabPanel';
import type { AppDispatch } from '../../app/store';
import { useAuth } from '../../auth/AuthProvider';
import DetailPageOverview from '../DetailPageOverview/DetailPageOverview';
import ExplorerPanelSkeleton from '../Common/ExplorerPanelSkeleton';
import ThemedIconContainer from '../Common/ThemedIconContainer';
import DataProductGlyph from '../Common/DataProductGlyph';
import Assets from '../DataProducts/Assets';
import PreviewAnnotation from '../Annotation/PreviewAnnotation';
import AnnotationFilter from '../Annotation/AnnotationFilter';
import ResourcePreview from '../Common/ResourcePreview';
import {
  ensureDataDomainsLoaded,
  getDataDomainDetails,
  fetchDataDomainBindings,
  fetchDataDomainLinkedProducts,
  setDataDomainsDetailTabValue,
  resetSelectedDataDomain,
  type DataDomainItem,
  type DataDomainsState,
  type DataDomainsError,
} from '../../features/dataDomains/dataDomainsSlice';
import DataDomainLinkedProducts from './DataDomainLinkedProducts';
import { GLOSSARY_COLORS } from '../../constants/glossaryIcons';
import { getDomainIcon } from './domainIcons';
import {
  domainKey, domainIdOf, domainLocationOf, matchesDomain, createDomainResolver, formatDomainDate, DOMAIN_TABS, DOMAIN_HEADER_GRADIENT,
  buildDomainTree, findDomainNode, domainTierOf, toAspectsEntry, type CatalogEntry,
} from './domainUtils';

export interface DataDomainDetailsPanelProps {
  /** Resource name of the domain to show: projects/{p}/locations/{l}/dataDomains/{id} */
  dataDomainName: string;
  /** Extra controls rendered at the left of the header card title row (explorer passes a "Sections" sidebar toggle). */
  headerActions?: React.ReactNode;
  /** Called after the active tab changes (explorer syncs `?tab=`). */
  onTabChange?: (index: number) => void;
}

const DATA_DOMAIN_ENTRY_TYPE = 'projects/655216118709/locations/global/entryTypes/data-domain';
const FONT = '"Google Sans", sans-serif';

const lastSegment = (name?: string | null): string =>
  domainIdOf(name) || String(name || '').split('/').filter(Boolean).pop() || '';

const formatDate = (iso?: string | null): string => formatDomainDate(iso) || '-';

const tabProps = (index: number) => ({ id: `tab-${index}`, 'aria-controls': `tabpanel-${index}` });

const cardSx = {
  backgroundColor: '#FFFFFF',
  border: '1px solid #ECEEF4',
  borderRadius: '12px',
  padding: '24px',
  boxSizing: 'border-box' as const,
};

const sectionTitleSx = { fontFamily: FONT, fontSize: '18px', fontWeight: 600, color: '#3D4151', mb: 1.5 };
const labelSx = { fontFamily: FONT, fontSize: '12px', fontWeight: 500, color: '#575757', mb: 0.5 };
const valueSx = { fontFamily: FONT, fontSize: '14px', color: '#1F1F1F' };

const tabsBarSx = {
  paddingLeft: '1.75rem',
  position: 'relative',
  '& .MuiTabs-root': {
    minHeight: '47px', height: '47px', display: 'flex', flexDirection: 'row', alignItems: 'flex-start',
    '& .MuiTabs-flexContainer': { gap: '4px' },
  },
  '& .MuiTab-root': {
    fontFamily: FONT, fontSize: '14px', fontWeight: 500, color: '#0C1226', textTransform: 'none',
    minHeight: '47px', padding: '0px 16px', display: 'inline-flex', flexDirection: 'row',
    alignItems: 'center', justifyContent: 'center', gap: '4px',
    '&.Mui-selected': { color: '#022FCD' },
    '&.Mui-disabled': { color: '#BDBDBD' },
  },
  '& .MuiTabs-indicator': {
    backgroundColor: 'transparent',
    '&::after': {
      content: '""', position: 'absolute', left: '16px', right: '16px', bottom: '0px', height: '3px',
      backgroundColor: '#022FCD', borderRadius: '3px 3px 0 0',
    },
  },
};

/** Same geometry as the Glossaries header card; only the background differs. */
const headerCardStyle: React.CSSProperties = {
  position: 'relative', boxSizing: 'border-box', display: 'flex', flexDirection: 'column',
  justifyContent: 'flex-start', alignItems: 'flex-start', padding: '24px', gap: '20px',
  background: DOMAIN_HEADER_GRADIENT, borderRadius: '16px',
  width: 'auto', margin: '20px 20px 15px 20px', border: '1px solid #ECEEF4',
};

const titleRowStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: '20px', width: '100%', minHeight: '40px' };
const titleLabelStyle: React.CSSProperties = { fontFamily: FONT, color: '#1F1F1F', fontSize: '24px', fontWeight: 500, lineHeight: '32px' };
const headerRightStyle: React.CSSProperties = { position: 'absolute', top: '24px', right: '24px', display: 'flex', alignItems: 'center', gap: '8px' };
/** Outer container of the non-scrolling states (permission denied / error / loading). */
const staticRootStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', background: '#F8FAFC', height: '100%', overflow: 'hidden' };

const copyButtonSx = {
  border: '1px solid #DADCE0', borderRadius: '100px', padding: '8px 12px', color: '#022FCD',
  '&:hover': { backgroundColor: 'rgba(0,0,0,0.04)' },
};

// ---------------------------------------------------------------------------
// Sub-sections
// ---------------------------------------------------------------------------

const FallbackOverview: React.FC<{ dataDomain: DataDomainItem }> = ({ dataDomain }) => {
  const owners = (dataDomain.contacts?.identities ?? []).filter((c) => c.contactName || c.contactId);
  const labels = Object.entries(dataDomain.labels ?? {});
  return (
    <Box sx={cardSx} data-testid="data-domain-fallback-overview">
      <Typography sx={sectionTitleSx}>Overview</Typography>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: '2fr 1fr' }, gap: 3 }}>
        <Box>
          <Typography sx={labelSx}>Description</Typography>
          <Typography sx={{ ...valueSx, whiteSpace: 'pre-wrap', color: dataDomain.description ? '#1F1F1F' : '#5F6368' }}>
            {dataDomain.description || 'No description provided for this data domain.'}
          </Typography>
          {labels.length > 0 && (
            <Box sx={{ mt: 2 }}>
              <Typography sx={labelSx}>Labels</Typography>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                {labels.map(([k, v]) => (
                  <Box key={k} sx={{ fontSize: '12px', px: 1, py: 0.25, borderRadius: '8px', backgroundColor: '#E8F0FE', color: '#1A73E8' }}>
                    {v ? `${k}: ${v}` : k}
                  </Box>
                ))}
              </Box>
            </Box>
          )}
        </Box>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <Box>
            <Typography sx={labelSx}>Owners</Typography>
            {owners.length > 0 ? owners.map((c, i) => (
              <Typography key={`${c.contactId ?? c.contactName}-${i}`} sx={valueSx}>
                {c.contactName || c.contactId}
                {c.contactName && c.contactId && c.contactId !== c.contactName ? ` (${c.contactId})` : ''}
                {c.contactRole ? ` - ${c.contactRole}` : ''}
              </Typography>
            )) : <Typography sx={{ ...valueSx, color: '#5F6368' }}>No owners</Typography>}
          </Box>
          <Box>
            <Typography sx={labelSx}>Created</Typography>
            <Typography sx={valueSx}>{formatDate(dataDomain.createTime)}</Typography>
          </Box>
          <Box>
            <Typography sx={labelSx}>Last updated</Typography>
            <Typography sx={valueSx}>{formatDate(dataDomain.updateTime)}</Typography>
          </Box>
          <Box>
            <Typography sx={labelSx}>Location</Typography>
            <Typography sx={valueSx}>{domainLocationOf(dataDomain) || '-'}</Typography>
          </Box>
        </Box>
      </Box>
    </Box>
  );
};

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

type RootLike = { dataDomains: DataDomainsState };

/** Shown when the backend stopped paging before reading every binding. */
const TruncatedNotice = ({ what, testId }: { what: string; testId: string }) => (
  <Typography data-testid={testId} sx={{ fontSize: '12px', color: '#575757', mb: '8px', flexShrink: 0 }}>
    {`Showing the first ${what} only: this domain has more than can be listed here.`}
  </Typography>
);

export default function DataDomainDetailsPanel({
  dataDomainName,
  headerActions,
  onTabChange,
}: DataDomainDetailsPanelProps): React.JSX.Element {
  const { user } = useAuth();
  const id_token = user?.token || '';
  const dispatch = useDispatch<AppDispatch>();

  const {
    dataDomainsItems,
    selectedDataDomain,
    selectedDataDomainStatus,
    selectedDataDomainError,
    linkedAssets,
    linkedAssetsStatus,
    linkedAssetsTruncated,
    linkedDataProducts,
    linkedDataProductsStatus,
    linkedDataProductsTruncated,
  } = useSelector((state: RootLike) => state.dataDomains);
  const tabValue = (useSelector((state: RootLike) => state.dataDomains.detailTabValue) ?? 0) as number;

  const currentKey = domainKey(dataDomainName) || null;
  // The loaded domain may name its project by number where the URL uses the id
  // (or vice versa); matchesDomain accepts either.
  const isCurrent = !!currentKey && matchesDomain(selectedDataDomain?.dataDomain, dataDomainName);
  // Identity of the shown domain that does not change between the project id
  // and project number forms of the same name.
  const domainIdentity = isCurrent && selectedDataDomain ? domainKey(selectedDataDomain.dataDomain.name) : currentKey;

  const [copyLinkSuccess, setCopyLinkSuccess] = useState(false);
  const [descriptionExpanded, setDescriptionExpanded] = useState(false);
  const [assetPreviewData, setAssetPreviewData] = useState<unknown>(null);
  const [isAssetPreviewOpen, setIsAssetPreviewOpen] = useState(false);
  const [filteredAspectsEntry, setFilteredAspectsEntry] = useState<CatalogEntry | null>(null);
  const [expandedAspects, setExpandedAspects] = useState<Set<string>>(new Set());
  // Domain whose details request was last seen in flight; a non-permission
  // failure (which carries no itemId) is only attributed to that domain.
  const [loadSeenKey, setLoadSeenKey] = useState<string | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const requestedKeyRef = useRef<string | null>(null);
  const assetsFetchedKeyRef = useRef<string | null>(null);
  const productsFetchedKeyRef = useRef<string | null>(null);

  const errorInfo = (selectedDataDomainError && typeof selectedDataDomainError === 'object'
    ? selectedDataDomainError : null) as DataDomainsError | null;
  // Ignore a stale permission error left over from another domain.
  const isPermissionDeniedError = selectedDataDomainStatus === 'failed' && errorInfo?.type === 'PERMISSION_DENIED'
    && (!errorInfo.itemId || domainKey(errorInfo.itemId) === currentKey);
  const failureIsForCurrent = errorInfo?.itemId ? domainKey(errorInfo.itemId) === currentKey : loadSeenKey === currentKey;
  const isLoadError = selectedDataDomainStatus === 'failed' && !!currentKey
    && errorInfo?.type !== 'PERMISSION_DENIED' && failureIsForCurrent;
  const loadErrorMessage = errorInfo?.message
    ?? (typeof selectedDataDomainError === 'string' ? selectedDataDomainError : '');

  // Domain list (display-name fallback while details load). No-op when already loaded.
  useEffect(() => {
    if (id_token) dispatch(ensureDataDomainsLoaded({ id_token, email: user?.email }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dispatch, id_token]);

  // Switching domains: reset local UI state and scroll back to the top.
  useEffect(() => {
    setFilteredAspectsEntry(null);
    setExpandedAspects(new Set());
    setAssetPreviewData(null);
    setIsAssetPreviewOpen(false);
    setDescriptionExpanded(false);
    scrollContainerRef.current?.scrollTo?.({ top: 0 });
  }, [domainIdentity]);

  // Load details when the prop names a domain other than the selected one.
  useEffect(() => {
    if (!currentKey || !id_token) return;
    if (isCurrent) return;
    if (selectedDataDomainStatus === 'loading') return; // in flight (e.g. dispatched by the explorer)
    if (requestedKeyRef.current === currentKey) return; // already requested (avoid loops on failure)
    requestedKeyRef.current = currentKey;
    dispatch(resetSelectedDataDomain());
    dispatch(getDataDomainDetails({ dataDomainId: dataDomainName, id_token }));
  }, [dispatch, currentKey, dataDomainName, id_token, isCurrent, selectedDataDomainStatus]);

  // Linked assets / linked data products: loaded lazily, once per domain, when
  // their tab is opened (the Overview never needs them). Refetched if the
  // slice was reset since (status back to 'idle').
  useEffect(() => {
    if (selectedDataDomainStatus !== 'succeeded' || !isCurrent || !selectedDataDomain) return;
    const dataDomainId = selectedDataDomain.dataDomain.name;
    if (tabValue === DOMAIN_TABS.LINKED_ASSETS
      && (assetsFetchedKeyRef.current !== domainIdentity || linkedAssetsStatus === 'idle')) {
      assetsFetchedKeyRef.current = domainIdentity;
      dispatch(fetchDataDomainBindings({ dataDomainId, id_token }));
    }
    if (tabValue === DOMAIN_TABS.LINKED_DATA_PRODUCTS
      && (productsFetchedKeyRef.current !== domainIdentity || linkedDataProductsStatus === 'idle')) {
      productsFetchedKeyRef.current = domainIdentity;
      dispatch(fetchDataDomainLinkedProducts({ dataDomainId, id_token }));
    }
  }, [dispatch, selectedDataDomainStatus, isCurrent, selectedDataDomain, domainIdentity, id_token, tabValue,
    linkedAssetsStatus, linkedDataProductsStatus]);

  useEffect(() => {
    // Only our own request: a request still in flight for the previous domain
    // must not be attributed to the new one.
    if (selectedDataDomainStatus === 'loading' && currentKey && requestedKeyRef.current === currentKey) {
      setLoadSeenKey(currentKey);
    }
  }, [selectedDataDomainStatus, currentKey]);

  const handleRetry = () => {
    if (!currentKey) return;
    requestedKeyRef.current = currentKey;
    dispatch(getDataDomainDetails({ dataDomainId: dataDomainName, id_token }));
  };

  const handleCopyLink = () => {
    navigator.clipboard?.writeText(window.location.href).then(() => {
      setCopyLinkSuccess(true);
      setTimeout(() => setCopyLinkSuccess(false), 2000);
    }).catch(() => undefined);
  };

  const handleTabChange = (_event: React.SyntheticEvent, newValue: number) => {
    setIsAssetPreviewOpen(false);
    setAssetPreviewData(null);
    dispatch(setDataDomainsDetailTabValue(newValue));
    onTabChange?.(newValue);
  };

  // ---- Derived data -------------------------------------------------------
  const dataDomain = isCurrent ? selectedDataDomain?.dataDomain : undefined;
  const entry = isCurrent ? selectedDataDomain?.entry ?? null : null;
  // Spread into plain objects so they satisfy Assets' indexable asset type.
  const linkedAssetItems = useMemo(() => (linkedAssets ?? []).map((b) => ({ ...b })), [linkedAssets]);
  const assetsEntry = useMemo(() => entry ?? { entryType: DATA_DOMAIN_ENTRY_TYPE, aspects: {} }, [entry]);
  const aspectsEntry = useMemo(() => toAspectsEntry(entry as CatalogEntry | null), [entry]);
  const aspectCount = aspectsEntry?.aspects ? Object.keys(aspectsEntry.aspects).length : 0;

  const resolveListItem = useMemo(() => createDomainResolver(dataDomainsItems ?? []), [dataDomainsItems]);
  const listItem = resolveListItem(dataDomainName);
  // Same tier the sidebar row uses, so the header icon matches it: domain blue,
  // branch sub-domain green, leaf sub-domain amber.
  const tier = useMemo(() => {
    const node = findDomainNode(buildDomainTree(dataDomainsItems), dataDomainName);
    return node ? domainTierOf(node) : 'glossary';
  }, [dataDomainsItems, dataDomainName]);
  const displayName = dataDomain?.displayName
    || (entry?.entrySource as { displayName?: string } | undefined)?.displayName
    || listItem?.displayName
    || lastSegment(dataDomainName);
  const headerDescription = String(
    dataDomain?.description || (entry?.entrySource as { description?: string } | undefined)?.description || '',
  ).trim();

  const renderTabs = () => (
    <Tabs
      value={tabValue}
      onChange={handleTabChange}
      aria-label="data domain tabs"
      variant="scrollable"
      scrollButtons={false}
      TabIndicatorProps={{ children: <span className="indicator" /> }}
    >
      <Tab value={DOMAIN_TABS.OVERVIEW} icon={<DashboardOutlined sx={{ fontSize: '20px' }} />} iconPosition="start" label="Overview" {...tabProps(DOMAIN_TABS.OVERVIEW)} />
      <Tab value={DOMAIN_TABS.LINKED_ASSETS} icon={<Inventory2Outlined sx={{ fontSize: '20px' }} />} iconPosition="start" label="Linked Assets" {...tabProps(DOMAIN_TABS.LINKED_ASSETS)} />
      <Tab
        value={DOMAIN_TABS.LINKED_DATA_PRODUCTS}
        icon={<DataProductGlyph size={20} />}
        iconPosition="start"
        label="Linked Data Products"
        {...tabProps(DOMAIN_TABS.LINKED_DATA_PRODUCTS)}
      />
      <Tab
        value={DOMAIN_TABS.ASPECTS}
        icon={<span className="material-symbols-outlined" style={{ fontSize: '20px', display: 'inline-block', verticalAlign: 'middle' }}>newsmode</span>}
        iconPosition="start"
        label="Aspects"
        {...tabProps(DOMAIN_TABS.ASPECTS)}
      />
    </Tabs>
  );

  const copyLinkButton = (
    <Tooltip title={copyLinkSuccess ? 'Link copied!' : 'Copy link'} placement="bottom">
      <IconButton aria-label="Copy link" onClick={handleCopyLink} size="small" sx={copyButtonSx}>
        <LinkOutlined sx={{ fontSize: '20px' }} />
      </IconButton>
    </Tooltip>
  );

  // Explorer controls (the "Sections" toggle) sit in their own row above the
  // header card, as on the Glossaries page.
  const headerActionsBar = headerActions ? (
    <Box data-testid="data-domain-header-actions" sx={{ padding: '12px 20px 0px' }}>{headerActions}</Box>
  ) : null;

  const titleRow = (
    <div style={titleRowStyle}>
      <ThemedIconContainer iconColor={GLOSSARY_COLORS[tier]}>
        {getDomainIcon(tier, 'medium')}
      </ThemedIconContainer>
      <Tooltip title={displayName} arrow placement="top">
        <label style={titleLabelStyle}>{displayName}</label>
      </Tooltip>
    </div>
  );

  // ---- Succeeded ------------------------------------------------------------
  if (selectedDataDomainStatus === 'succeeded' && isCurrent && dataDomain) {
    return (
      <div
        data-testid="data-domain-details-panel"
        style={{ display: 'flex', flexDirection: 'row', gap: '2px', background: '#F8FAFC', height: '100%', overflow: 'hidden' }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, overflow: 'hidden' }}>
          <Box sx={{ flexShrink: 0 }}>
            {headerActionsBar}
            {/* Header card */}
            <div style={headerCardStyle}>
              {titleRow}
              <div style={headerRightStyle}>{copyLinkButton}</div>
              <div style={{ width: '100%' }}>
                {headerDescription ? (
                  <>
                    <div style={{
                      fontFamily: FONT, fontSize: '14px', lineHeight: '20px', color: '#0C1226', fontWeight: 400,
                      maxHeight: descriptionExpanded ? 'none' : '60px', overflow: 'hidden', position: 'relative',
                    }}>
                      {headerDescription}
                    </div>
                    {headerDescription.length > 600 && (
                      <button
                        onClick={() => setDescriptionExpanded(!descriptionExpanded)}
                        style={{
                          background: 'none', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px',
                          padding: '6px 0px', color: '#0B57D0', fontFamily: FONT, fontSize: '14px', fontWeight: 500,
                          lineHeight: '20px', marginTop: '4px',
                        }}
                      >
                        {descriptionExpanded ? <KeyboardArrowUp sx={{ fontSize: '20px' }} /> : <KeyboardArrowDown sx={{ fontSize: '20px' }} />}
                        {descriptionExpanded ? 'Show less' : 'Show more'}
                      </button>
                    )}
                  </>
                ) : (
                  <div style={{ fontFamily: FONT, fontSize: '14px', lineHeight: '20px', color: '#0C1226CC', fontWeight: 400 }}>
                    No description provided for this data domain.
                  </div>
                )}
              </div>
            </div>

            {/* Tab bar */}
            <Box sx={tabsBarSx}>{renderTabs()}</Box>
            <Box sx={{ mx: '20px', borderBottom: '1px solid #DADCE0' }} />
          </Box>

          {/* Tab content - the body itself never scrolls; each tab owns its scroller. */}
          <Box sx={{
            p: '0px 20px 20px 20px',
            pt: tabValue !== DOMAIN_TABS.OVERVIEW ? '20px' : '0px',
            overflowY: 'hidden',
            flex: 1,
          }}>
            <CustomTabPanel value={tabValue} index={DOMAIN_TABS.OVERVIEW} padding="0px">
              <Box ref={scrollContainerRef} sx={{ height: '100%', overflowY: 'auto', minHeight: 0 }}>
                {entry
                  ? <DetailPageOverview entry={entry} css={{ width: '100%' }} />
                  : <FallbackOverview dataDomain={dataDomain} />}
              </Box>
            </CustomTabPanel>
            <CustomTabPanel value={tabValue} index={DOMAIN_TABS.ASPECTS} padding="0px">
              {aspectsEntry && aspectCount > 0 ? (
                <Box sx={{ overflow: 'hidden', maxHeight: '100%', display: 'flex', flexDirection: 'column' }}>
                  <Box sx={{ flexShrink: 0 }}>
                    <AnnotationFilter
                      entry={aspectsEntry}
                      onFilteredEntryChange={setFilteredAspectsEntry}
                      onCollapseAll={() => setExpandedAspects(new Set())}
                      onExpandAll={() => setExpandedAspects(new Set(Object.keys(aspectsEntry.aspects ?? {})))}
                    />
                  </Box>
                  <Box sx={{
                    flex: 1, overflowY: 'auto', minHeight: 0, border: '1px solid #DADCE0',
                    borderRadius: '12px', backgroundColor: '#FFFFFF', marginTop: '12px',
                  }}>
                    <PreviewAnnotation
                      entry={filteredAspectsEntry || aspectsEntry}
                      css={{ border: 'none', margin: 0, background: 'transparent', borderRadius: '0px', height: 'auto', overflow: 'visible' }}
                      expandedItems={expandedAspects}
                      setExpandedItems={setExpandedAspects}
                      isDataProduct={true}
                    />
                  </Box>
                </Box>
              ) : (
                <Box
                  data-testid="data-domain-no-aspects"
                  sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', gap: 2 }}
                >
                  <Typography variant="body1" color="#0C1226CC">No aspects available for this data domain.</Typography>
                </Box>
              )}
            </CustomTabPanel>
            <CustomTabPanel value={tabValue} index={DOMAIN_TABS.LINKED_ASSETS} padding="0px">
              <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
                {linkedAssetsTruncated && linkedAssetsStatus === 'succeeded' && (
                  <TruncatedNotice testId="linked-assets-truncated" what="linked assets" />
                )}
                <Assets
                  entry={assetsEntry}
                  css={{ width: '100%' }}
                  assets={linkedAssetItems}
                  assetsStatus={linkedAssetsStatus}
                  emptyMessage="No linked assets found."
                  fallbackDescription="Not found in Knowledge Catalog search - showing the details provided by the data domain binding."
                  variant="linked"
                  onAssetPreviewChange={(data) => {
                    setAssetPreviewData(data);
                    setIsAssetPreviewOpen(!!data);
                  }}
                />
              </Box>
            </CustomTabPanel>
            <CustomTabPanel value={tabValue} index={DOMAIN_TABS.LINKED_DATA_PRODUCTS} padding="0px">
              <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
                {linkedDataProductsTruncated && linkedDataProductsStatus === 'succeeded' && (
                  <TruncatedNotice testId="linked-products-truncated" what="linked data products" />
                )}
                <DataDomainLinkedProducts products={linkedDataProducts} status={linkedDataProductsStatus} />
              </Box>
            </CustomTabPanel>
          </Box>
        </div>

        {/* Asset preview side panel - same treatment as the Glossaries page. */}
        {tabValue === DOMAIN_TABS.LINKED_ASSETS && (
          <Paper
            elevation={0}
            sx={{
              width: isAssetPreviewOpen ? 'clamp(300px, 22vw, 360px)' : '0px',
              minWidth: isAssetPreviewOpen ? 'clamp(300px, 22vw, 360px)' : '0px',
              height: 'calc(100vh - 100px)',
              borderRadius: '0px',
              backgroundColor: 'transparent',
              border: 'transparent',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              flexShrink: 0,
              transition:
                'width 0.3s ease-in-out, min-width 0.3s ease-in-out, opacity 0.3s ease-in-out, margin-left 0.3s ease-in-out',
              marginLeft: isAssetPreviewOpen ? '2px' : 0,
              marginRight: isAssetPreviewOpen ? '16px' : 0,
              opacity: isAssetPreviewOpen ? 1 : 0,
              borderWidth: isAssetPreviewOpen ? undefined : 0,
            }}
          >
            <ResourcePreview
              previewData={assetPreviewData}
              onPreviewDataChange={(data) => {
                if (data) {
                  setAssetPreviewData(data);
                  setIsAssetPreviewOpen(true);
                } else {
                  setIsAssetPreviewOpen(false);
                }
              }}
              id_token={id_token}
              isGlossary={true}
            />
          </Paper>
        )}
      </div>
    );
  }

  // ---- Permission denied -----------------------------------------------------
  if (isPermissionDeniedError) {
    return (
      <div data-testid="data-domain-access-denied" style={staticRootStyle}>
        <Box sx={{ flexShrink: 0 }}>
          {headerActionsBar}
          <div style={headerCardStyle}>
            {titleRow}
            <div style={headerRightStyle}>{copyLinkButton}</div>
            <div style={{ width: '100%', fontFamily: FONT, fontSize: '14px', lineHeight: '20px', color: '#0C1226CC', fontWeight: 400 }}>
              {listItem?.description || 'No description available.'}
            </div>
          </div>
          <Box sx={tabsBarSx}>{renderTabs()}</Box>
          <Box sx={{ mx: '20px', borderBottom: '1px solid #DADCE0' }} />
        </Box>
        <Box sx={{ p: '20px 20px 20px 20px', flex: 1, overflowY: 'auto', minHeight: 0 }}>
          <Box sx={{
            display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '40px',
            gap: '12px', minHeight: '200px', backgroundColor: '#FAFAFA', borderRadius: '8px',
          }}>
            <LockOutlined sx={{ fontSize: 48, color: '#5F6368' }} />
            <Typography variant="h6" sx={{ color: '#3C4043', fontWeight: 500 }}>Access Denied</Typography>
            <Typography variant="body2" sx={{ color: '#5F6368', textAlign: 'center', maxWidth: '400px' }}>
              You don&apos;t have permission to view this data domain.
            </Typography>
          </Box>
        </Box>
      </div>
    );
  }

  // ---- Invalid name / load error ---------------------------------------------
  if (!currentKey || isLoadError) {
    return (
      <div data-testid="data-domain-error" style={staticRootStyle}>
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {headerActionsBar}
          <div style={headerCardStyle}>{titleRow}</div>
          <Box sx={{ mx: '20px' }}>
            <Alert
              severity="error"
              action={currentKey ? (
                <Button color="inherit" size="small" onClick={handleRetry} sx={{ textTransform: 'none' }}>Retry</Button>
              ) : undefined}
            >
              {currentKey
                ? `Error fetching data domain details${loadErrorMessage ? `: ${loadErrorMessage}` : '.'}`
                : 'Invalid data domain.'}
            </Alert>
          </Box>
        </div>
      </div>
    );
  }

  // ---- Loading skeleton ------------------------------------------------------
  return (
    <div data-testid="data-domain-loading" style={staticRootStyle}>
      <ExplorerPanelSkeleton tabCount={4} cardBackground={DOMAIN_HEADER_GRADIENT} />
    </div>
  );
}
