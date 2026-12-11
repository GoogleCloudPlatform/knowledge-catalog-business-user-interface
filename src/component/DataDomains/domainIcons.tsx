/**
 * @file domainIcons.tsx
 * @description Sidebar glyphs for the Data Domains tree. The tiers and their
 * colors are the glossary ones; only the glyphs differ - a domain keeps the
 * domain mark, every sub-domain uses the lineage tree mark.
 */
import React from 'react';
import AccountTreeOutlined from '@mui/icons-material/AccountTreeOutlined';
import DomainOutlined from '@mui/icons-material/DomainOutlined';
import { GLOSSARY_COLORS } from '../../constants/glossaryIcons';
import type { ItemType } from '../Glossaries/GlossaryDataType';

const SIZES = { small: '1rem', medium: '1.5rem', large: '2.5rem' } as const;

export const getDomainIcon = (
  type: ItemType,
  fontSize: 'small' | 'medium' | 'large' = 'small',
  color?: string,
): React.ReactElement => {
  const Icon = type === 'glossary' ? DomainOutlined : AccountTreeOutlined;
  return (
    <Icon
      sx={{
        color: color ?? GLOSSARY_COLORS[type],
        fontSize: SIZES[fontSize],
        flex: '0 0 auto',
      }}
    />
  );
};
