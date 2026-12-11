import React from 'react';
import { Box, Skeleton } from '@mui/material';
import DetailPageOverviewSkeleton from '../DetailPageOverview/DetailPageOverviewSkeleton';

/**
 * Loading state for an explorer's detail panel (Glossaries, Data Domains):
 * Sections pill, header card, tab row and the overview body, laid out on the
 * same grid as the real panel. Renders as a fragment, so its parent must be the
 * panel's flex column - and it draws its own Sections pill, so it replaces the
 * real header rather than sitting alongside it.
 */
const ExplorerPanelSkeleton: React.FC<{
  tabCount?: number;
  /** Header card background, so the placeholder card matches the real one. */
  cardBackground?: string;
}> = ({ tabCount = 3, cardBackground = '#FFFFFF' }) => (
  <>
    <Box sx={{ flexShrink: 0 }}>
      <Box sx={{ padding: '12px 20px 0px' }}>
        <Skeleton variant="rounded" width={105} height={32} sx={{ borderRadius: '59px' }} />
      </Box>

      <Box
        sx={{
          display: 'flex',
          flexDirection: 'column',
          padding: '24px',
          gap: '20px',
          margin: '20px 20px 15px 20px',
          background: cardBackground,
          borderRadius: '16px',
          border: '1px solid #ECEEF4',
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: '20px' }}>
          <Skeleton variant="circular" width={40} height={40} sx={{ flexShrink: 0 }} />
          <Skeleton variant="text" width={300} height={36} />
        </Box>

        <Box sx={{ maxWidth: '800px' }}>
          <Skeleton variant="text" width="100%" height={20} />
          <Skeleton variant="text" width="60%" height={20} />
        </Box>
      </Box>

      <Box sx={{ display: 'flex', gap: '40px', paddingLeft: '36px', paddingBottom: '8px' }}>
        {Array.from({ length: tabCount }, (_, i) => (
          <Skeleton key={i} variant="text" width={100} height={24} sx={{ borderRadius: '4px' }} />
        ))}
      </Box>
      <Box sx={{ mx: '20px', borderBottom: '1px solid #DADCE0' }} />
    </Box>

    <Box sx={{ p: '0px 20px 20px 20px', flex: 1, overflowY: 'auto', minHeight: 0 }}>
      <DetailPageOverviewSkeleton />
    </Box>
  </>
);

export default ExplorerPanelSkeleton;
