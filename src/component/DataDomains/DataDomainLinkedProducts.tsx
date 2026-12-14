/**
 * @file DataDomainLinkedProducts.tsx
 * @description "Linked Data Products" tab of the data domain details page, laid
 * out like the Glossaries Categories tab (filter + sort + card grid) over the
 * data products bound to the domain. Products the user can't read are shown as
 * locked placeholders so the domain's footprint is still visible.
 */
import React, { useCallback, useMemo, useState } from 'react';
import { Box, Skeleton, Typography } from '@mui/material';
import { LockOutlined, ErrorOutline } from '@mui/icons-material';
import { useDispatch } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import type { AppDispatch } from '../../app/store';
import { useAuth } from '../../auth/AuthProvider';
import { DataProductCard, type DataProduct } from '../DataProducts/DataProducts';
import CardGridTab, { type CardGridSortBy } from '../Common/CardGridTab';
import { toJsDate } from '../../utils/resourceUtils';
import { getDataProductDetails, setDataProductsDetailTabValue } from '../../features/dataProducts/dataProductsSlice';
import type { LinkedDataProduct } from '../../features/dataDomains/dataDomainsSlice';

type Status = 'idle' | 'loading' | 'succeeded' | 'failed';

export interface DataDomainLinkedProductsProps {
  products: LinkedDataProduct[];
  status: Status;
}

const lastSegment = (name: string): string => String(name || '').split('/').filter(Boolean).pop() || name;

const nameOf = (p: LinkedDataProduct): string => p.displayName || lastSegment(p.name);

const getFilterValues = (p: LinkedDataProduct, property: string): string[] => {
  switch (property) {
    case 'Name': return [nameOf(p)];
    case 'Description': return [p.description || ''];
    default: return [nameOf(p), p.description || ''];
  }
};

/** Same grid as the card tab, so the loading placeholders sit where the cards will. */
const GRID_SX = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))',
  gap: '16px',
  width: '100%',
};

/** Placeholder laid out on the real card's grid: icon, title, 3 description lines, footer. */
const SkeletonCard: React.FC = () => (
  <Box
    sx={{
      boxSizing: 'border-box',
      height: '197px',
      display: 'flex',
      flexDirection: 'column',
      padding: '24px',
      gap: '12px',
      background: '#FFFFFF',
      border: '1px solid #DADCE0',
      borderRadius: '16px',
    }}
  >
    <Box sx={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
      <Skeleton variant="rounded" width={32} height={32} sx={{ borderRadius: '8px', flexShrink: 0 }} />
      <Skeleton variant="text" width="60%" height={24} />
    </Box>
    <Box sx={{ flexShrink: 0 }}>
      <Skeleton variant="text" width="100%" height={20} />
      <Skeleton variant="text" width="100%" height={20} />
      <Skeleton variant="text" width="80%" height={20} />
    </Box>
    <Box sx={{ marginTop: 'auto' }}>
      <Box sx={{ height: '1px', background: '#DADCE0', mb: '8px' }} />
      <Box sx={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
        <Skeleton variant="rounded" width={104} height={24} sx={{ borderRadius: '12px' }} />
        <Skeleton variant="text" width={96} height={20} />
      </Box>
    </Box>
  </Box>
);

/** LinkedDataProduct -> the DataProduct shape expected by DataProductCard. */
const toDataProduct = (p: LinkedDataProduct): DataProduct => ({
  name: p.name,
  displayName: p.displayName || lastSegment(p.name),
  description: p.description,
  updateTime: p.updateTime ?? '',
  ownerEmails: p.ownerEmails ?? [],
  assetCount: p.assetCount,
  icon: p.icon,
  accessGroups: p.accessGroups as DataProduct['accessGroups'],
});

const messageStyle = {
  display: 'flex',
  flexDirection: 'column' as const,
  alignItems: 'center',
  justifyContent: 'center',
  gap: '8px',
  minHeight: '200px',
  color: '#0C1226CC',
  fontFamily: '"Google Sans", sans-serif',
};

const LockedProductCard: React.FC<{ product: LinkedDataProduct }> = ({ product }) => {
  const message = product.error === 'NOT_FOUND'
    ? 'Data product not found'
    : product.error === 'PERMISSION_DENIED'
      ? "You don't have access to this data product"
      : 'This data product could not be loaded';
  return (
    <Box
      data-testid="locked-data-product"
      aria-disabled="true"
      sx={{
        height: '197px',
        boxSizing: 'border-box',
        borderRadius: '16px',
        border: '1px dashed #DADCE0',
        backgroundColor: '#F8F9FA',
        padding: '24px',
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
        cursor: 'not-allowed',
        opacity: 0.85,
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
        <Box sx={{
          width: 48, height: 48, borderRadius: '8px', backgroundColor: '#E8EAED',
          display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
        }}>
          {product.error === 'NOT_FOUND'
            ? <ErrorOutline sx={{ color: '#5F6368' }} />
            : <LockOutlined sx={{ color: '#5F6368' }} />}
        </Box>
        <Typography sx={{ fontFamily: '"Google Sans", sans-serif', fontSize: '16px', fontWeight: 500, color: '#3C4043', wordBreak: 'break-all' }}>
          {product.displayName || lastSegment(product.name)}
        </Typography>
      </Box>
      <Typography sx={{ fontSize: '14px', color: '#5F6368' }}>{message}</Typography>
      <Typography sx={{ fontSize: '12px', color: '#80868B', wordBreak: 'break-all', fontFamily: 'monospace' }}>
        {product.name}
      </Typography>
    </Box>
  );
};

const DataDomainLinkedProducts: React.FC<DataDomainLinkedProductsProps> = ({ products, status }) => {
  const dispatch = useDispatch<AppDispatch>();
  const navigate = useNavigate();
  const { user } = useAuth();
  const id_token = user?.token;
  const [searchTerm, setSearchTerm] = useState('');
  const [sortBy, setSortBy] = useState<CardGridSortBy>('name');

  const handleCardClick = useCallback((p: LinkedDataProduct) => {
    dispatch(getDataProductDetails({ dataProductId: p.name, id_token }));
    dispatch(setDataProductsDetailTabValue(0));
    // Keep labels/createTime etc. (read by the product details page) alongside
    // the card fields.
    localStorage.setItem('selectedDataProduct', JSON.stringify({ ...p, ...toDataProduct(p) }));
    navigate(`/data-products-details?dataProductId=${encodeURIComponent(btoa(p.name))}`);
  }, [dispatch, navigate, id_token]);

  const sortedProducts = useMemo(() => {
    const list = [...(products ?? [])];
    list.sort((a, b) => (sortBy === 'name'
      ? nameOf(a).toLowerCase().localeCompare(nameOf(b).toLowerCase())
      : (toJsDate(b.updateTime)?.getTime() ?? 0) - (toJsDate(a.updateTime)?.getTime() ?? 0)));
    return list;
  }, [products, sortBy]);

  const renderCard = useCallback((p: LinkedDataProduct) => (
    p.error
      ? <LockedProductCard product={p} />
      : <DataProductCard dataProduct={toDataProduct(p)} onClick={() => handleCardClick(p)} variant="flat" />
  ), [handleCardClick]);

  if (status === 'loading' || status === 'idle') {
    return (
      <Box sx={{ height: '100%' }} data-testid="linked-products-loading">
        {/* Mirrors the filter pill + sort control the loaded tab shows. */}
        <Box sx={{ display: 'flex', alignItems: 'center', gap: '8px', mb: 3, flexShrink: 0 }}>
          <Skeleton variant="rounded" width={280} height={32} sx={{ borderRadius: '54px' }} />
          <Skeleton variant="rounded" width={140} height={36} sx={{ borderRadius: '7.5px' }} />
        </Box>
        <Box sx={GRID_SX}>
          {[0, 1, 2, 3, 4, 5].map((i) => <SkeletonCard key={i} />)}
        </Box>
      </Box>
    );
  }

  if (status === 'failed') {
    return (
      <Box sx={messageStyle}>
        <ErrorOutline sx={{ fontSize: 40, color: '#5F6368' }} />
        <Typography>Failed to load linked data products.</Typography>
      </Box>
    );
  }

  return (
    <CardGridTab
      items={sortedProducts}
      getKey={(p) => p.name}
      searchTerm={searchTerm}
      onSearchTermChange={setSearchTerm}
      sortBy={sortBy}
      onSortByChange={setSortBy}
      getFilterValues={getFilterValues}
      placeholder="Filter data products"
      emptyMessage="No linked data products available"
      renderCard={renderCard}
    />
  );
};

export default DataDomainLinkedProducts;
