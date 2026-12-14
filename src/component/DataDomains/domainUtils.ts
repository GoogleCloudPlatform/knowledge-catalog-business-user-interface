/**
 * @file domainUtils.ts
 * @description Pure helpers for the Data Domains explorer (/data-domains):
 * domain keys, owners, dates, the sidebar tree (domains + subdomains up to
 * MAX_DOMAIN_DEPTH levels), explorer URLs and the details panel tabs.
 */
import type { DataDomainItem } from '../../features/dataDomains/dataDomainsSlice';
import type { ActiveFilter } from '../Common/FilterBar';
import type { GlossaryItem, ItemType } from '../Glossaries/GlossaryDataType';
import { toJsDate } from '../../utils/resourceUtils';

interface DomainNameParts { project: string; location: string; id: string }

/** project / location / id of `.../projects/{p}/locations/{l}/dataDomains/{id}`, or null. */
const domainNameParts = (name: string | null | undefined): DomainNameParts | null => {
  if (!name) return null;
  const parts = String(name).split('/');
  const i = parts.lastIndexOf('dataDomains');
  if (i < 0 || !parts[i + 1]) return null;
  const locIdx = parts.lastIndexOf('locations', i);
  const projIdx = parts.lastIndexOf('projects', locIdx >= 0 ? locIdx : i);
  return {
    project: projIdx >= 0 ? parts[projIdx + 1] || '' : '',
    location: locIdx >= 0 ? parts[locIdx + 1] || '' : '',
    id: parts[i + 1],
  };
};

/**
 * Stable key for a domain resource name: `${project}/${location}/${domainId}`.
 *
 * The project is part of the key, so equally named domains in different
 * projects stay distinct. The backend names every domain by project id; a name
 * that uses the project NUMBER instead is matched through the domain's
 * projectId / projectNumber (see domainAliasKeys / matchesDomain).
 * Accepts full catalog entry paths too (anything containing
 * `.../projects/{p}/locations/{l}/dataDomains/{id}`). Returns '' for
 * unparseable input.
 */
export const domainKey = (name: string | null | undefined): string => {
  const p = domainNameParts(name);
  return p ? `${p.project}/${p.location}/${p.id}` : '';
};

/**
 * Every key that names this domain: its own name's key plus the same key with
 * the project id and the project number.
 */
export const domainAliasKeys = (
  d: Pick<DataDomainItem, 'name'> & Partial<Pick<DataDomainItem, 'projectId' | 'projectNumber'>>,
): Set<string> => {
  const keys = new Set<string>();
  const p = domainNameParts(d.name);
  if (!p) return keys;
  [p.project, d.projectId, d.projectNumber].forEach((project) => {
    if (project) keys.add(`${project}/${p.location}/${p.id}`);
  });
  return keys;
};

/** Whether `name` names domain `d` (project by id or by number). */
export const matchesDomain = (
  d: (Pick<DataDomainItem, 'name'> & Partial<Pick<DataDomainItem, 'projectId' | 'projectNumber'>>) | null | undefined,
  name: string | null | undefined,
): boolean => {
  const key = domainKey(name);
  return !!d && !!key && domainAliasKeys(d).has(key);
};

type DomainRef = Pick<DataDomainItem, 'name'> & Partial<Pick<DataDomainItem, 'projectId' | 'projectNumber'>>;

/**
 * Resolve resource names to one of `domains`. A name matches a domain whose
 * project (by id or by number) location and id all agree. When the name's
 * project is unknown to every domain (e.g. a project number the list never
 * reported), it falls back to location + id - but only when exactly one domain
 * fits, so equally named domains of different projects are never confused.
 */
export const createDomainResolver = <T extends DomainRef>(domains: T[]): ((name: string | null | undefined) => T | undefined) => {
  const byAlias = new Map<string, T>();
  const byLocId = new Map<string, T[]>();
  const knownProjects = new Set<string>();
  domains.forEach((d) => {
    const p = domainNameParts(d.name);
    if (!p) return;
    domainAliasKeys(d).forEach((alias) => {
      if (!byAlias.has(alias)) byAlias.set(alias, d);
    });
    [p.project, d.projectId, d.projectNumber].forEach((x) => { if (x) knownProjects.add(x); });
    const locId = `${p.location}/${p.id}`;
    byLocId.set(locId, [...(byLocId.get(locId) ?? []), d]);
  });
  return (name) => {
    const p = domainNameParts(name);
    if (!p) return undefined;
    const exact = byAlias.get(`${p.project}/${p.location}/${p.id}`);
    if (exact || knownProjects.has(p.project)) return exact;
    const candidates = byLocId.get(`${p.location}/${p.id}`) ?? [];
    return candidates.length === 1 ? candidates[0] : undefined;
  };
};

/** Last path segment of the domain name (the domain id). */
export const domainIdOf = (name: string | null | undefined): string => domainNameParts(name)?.id ?? '';

/** Location of a domain: the explicit field, else parsed from its name. */
export const domainLocationOf = (d: Pick<DataDomainItem, 'name' | 'location'>): string =>
  d.location || domainNameParts(d.name)?.location || '';

/**
 * Owner identities (contactId, else contactName) of a domain. Contacts with
 * role "owner" come first; other contacts follow. Duplicates and blanks are
 * dropped.
 */
export const getDomainOwners = (d: Pick<DataDomainItem, 'contacts'> | null | undefined): string[] => {
  const identities = d?.contacts?.identities ?? [];
  const isOwner = (role?: string) => (role || '').toLowerCase() === 'owner';
  const ordered = [
    ...identities.filter((c) => isOwner(c.contactRole)),
    ...identities.filter((c) => !isOwner(c.contactRole)),
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of ordered) {
    const id = (c.contactId || c.contactName || '').trim();
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
};

/** "Mar 4, 2025"; '' when the value is missing or invalid. */
export const formatDomainDate = (iso: string | null | undefined): string => {
  const date = toJsDate(iso);
  if (!date) return '';
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
};

// ---------------------------------------------------------------------------
// Details page: tabs + Aspects tab
// ---------------------------------------------------------------------------

/** Tab indexes (also stored in redux as detailTabValue). */
export const DOMAIN_TABS = {
  OVERVIEW: 0,
  ASPECTS: 1,
  LINKED_ASSETS: 2,
  LINKED_DATA_PRODUCTS: 3,
} as const;

/** Aspects shown elsewhere (Overview) or internal markers - hidden from the Aspects tab. */
const HIDDEN_ASPECT_SUFFIXES = ['.global.overview', '.global.glossary-term-aspect', '.data-domain', '.queries'];
const hiddenGlobalAspects = (projectNumber: string) => new Set([
  `${projectNumber}.global.schema`,
  `${projectNumber}.global.contacts`,
  `${projectNumber}.global.usage`,
  `${projectNumber}.global.refresh-cadence`,
]);

export type CatalogEntry = Record<string, unknown> & { entryType?: string; aspects?: Record<string, unknown> };

/** Catalog entry with only the user-facing (displayable) aspects, or null when there is no entry. */
export const toAspectsEntry = (entry: CatalogEntry | null | undefined): CatalogEntry | null => {
  if (!entry?.aspects) return null;
  const hidden = hiddenGlobalAspects(String(entry.entryType ?? '').split('/')[1] ?? '0');
  const aspects = Object.fromEntries(Object.entries(entry.aspects).filter(([key]) =>
    !hidden.has(key) && !HIDDEN_ASPECT_SUFFIXES.some((suffix) => key.endsWith(suffix))));
  return { ...entry, aspects };
};

// ---------------------------------------------------------------------------
// Explorer URL: /data-domains?domain=<encodeURIComponent(btoa(name))>&tab=<name>
// ---------------------------------------------------------------------------

/** Tab names used in the `tab` query param, indexed like DOMAIN_TABS. */
export const DOMAIN_TAB_NAMES = ['overview', 'aspects', 'linked-assets', 'linked-data-products'] as const;
export type DomainTabName = typeof DOMAIN_TAB_NAMES[number];

export const tabIndexFromName = (name: string | null | undefined): number => {
  const i = DOMAIN_TAB_NAMES.indexOf((name || '') as DomainTabName);
  return i >= 0 ? i : DOMAIN_TABS.OVERVIEW;
};

export const tabNameFromIndex = (index: number): DomainTabName => DOMAIN_TAB_NAMES[index] ?? 'overview';

/** Encode a domain resource name for the `domain` query param. */
export const encodeDomainParam = (name: string): string => encodeURIComponent(btoa(name));

/** Decode the `domain` query param (as read by URLSearchParams); null when invalid. */
export const decodeDomainParam = (raw: string | null | undefined): string | null => {
  if (!raw) return null;
  try {
    const decoded = atob(raw);
    return domainKey(decoded) ? decoded : null;
  } catch {
    return null;
  }
};

/** In-app link to a domain in the explorer (tab omitted for Overview). */
export const domainExplorerUrl = (name: string, tab?: number): string => {
  const tabPart = tab && tab !== DOMAIN_TABS.OVERVIEW ? `&tab=${tabNameFromIndex(tab)}` : '';
  return `/data-domains?domain=${encodeDomainParam(name)}${tabPart}`;
};

// ---------------------------------------------------------------------------
// Sidebar tree
// ---------------------------------------------------------------------------

/** Background of the domain header card - shared with its loading skeleton. */
export const DOMAIN_HEADER_GRADIENT = 'linear-gradient(88.29deg, #F6F7FF 0%, #F6FFFC 105.88%)';

/** Knowledge Catalog allows at most 5 levels of domain nesting. */
export const MAX_DOMAIN_DEPTH = 5;

export interface DomainTreeNode {
  /** The domain resource name (DataDomainItem.name). */
  id: string;
  domain: DataDomainItem;
  /** 0-based level; capped at MAX_DOMAIN_DEPTH - 1 for display. */
  depth: number;
  children: DomainTreeNode[];
}

const byDisplayName = (a: DomainTreeNode, b: DomainTreeNode) =>
  (a.domain.displayName || domainIdOf(a.id)).localeCompare(b.domain.displayName || domainIdOf(b.id), undefined, { sensitivity: 'base' });

/**
 * Build the domain tree from the flat list. Parents are matched by
 * domainKey (project + location + id), accepting the parent's project by id or
 * by number (domainAliasKeys). Domains
 * whose parent is not in the list are roots. Children are sorted by display
 * name at every level. Cycles are broken (a domain is placed once).
 */
export const buildDomainTree = (items: DataDomainItem[] | null | undefined): DomainTreeNode[] => {
  const list = items ?? [];
  const byKey = new Map<string, DataDomainItem>();
  list.forEach((d) => {
    const key = domainKey(d.name);
    if (key && !byKey.has(key)) byKey.set(key, d);
  });
  const resolve = createDomainResolver([...byKey.values()]);
  const childrenByKey = new Map<string, DataDomainItem[]>();
  const roots: DataDomainItem[] = [];
  byKey.forEach((d, key) => {
    const parent = resolve(d.parentDataDomain);
    const parentKey = parent ? domainKey(parent.name) : '';
    if (parentKey && parentKey !== key) {
      childrenByKey.set(parentKey, [...(childrenByKey.get(parentKey) ?? []), d]);
    } else {
      roots.push(d);
    }
  });

  const placed = new Set<string>();
  const build = (d: DataDomainItem, depth: number): DomainTreeNode => {
    const key = domainKey(d.name);
    placed.add(key);
    const children = (childrenByKey.get(key) ?? [])
      .filter((c) => !placed.has(domainKey(c.name)))
      .map((c) => build(c, depth + 1))
      .sort(byDisplayName);
    return { id: d.name, domain: d, depth: Math.min(depth, MAX_DOMAIN_DEPTH - 1), children };
  };
  const tree = roots.map((d) => build(d, 0)).sort(byDisplayName);

  // Domains only reachable through a cycle become roots so nothing disappears.
  byKey.forEach((d, key) => {
    if (!placed.has(key)) tree.push(build(d, 0));
  });
  return tree.sort(byDisplayName);
};

/**
 * Which glossary tier a domain renders as - a root domain takes the glossary
 * tier, a sub-domain with children the category tier, and a leaf sub-domain the
 * term tier. This drives the icon and color everywhere a domain is shown, so
 * the sidebar row and the details header always agree.
 */
export const domainTierOf = (node: DomainTreeNode): ItemType =>
  node.depth === 0 ? 'glossary' : node.children.length > 0 ? 'category' : 'term';

/** Domain tree -> the shape the shared Glossaries SidebarItem renders. */
export const toSidebarItems = (nodes: DomainTreeNode[]): GlossaryItem[] =>
  nodes.map((node) => ({
    id: node.id,
    type: domainTierOf(node),
    displayName: node.domain.displayName || domainIdOf(node.id) || node.id,
    children: toSidebarItems(node.children),
  }));

const flattenTree = (nodes: DomainTreeNode[]): DomainTreeNode[] =>
  nodes.flatMap((n) => [n, ...flattenTree(n.children)]);

/** Node for a resource name (project by id or by number - see createDomainResolver). */
export const findDomainNode = (tree: DomainTreeNode[], id: string | null | undefined): DomainTreeNode | undefined => {
  if (!domainKey(id)) return undefined;
  const nodes = flattenTree(tree);
  const domain = createDomainResolver(nodes.map((n) => n.domain))(id);
  return domain ? nodes.find((n) => n.domain === domain) : undefined;
};

/** Resource names of the ancestors of `id` (root first); [] when not found or a root. */
export const ancestorIdsOf = (tree: DomainTreeNode[], id: string | null | undefined): string[] => {
  const target = findDomainNode(tree, id);
  const walk = (nodes: DomainTreeNode[], path: string[]): string[] | null => {
    for (const node of nodes) {
      if (node === target) return path;
      const found = walk(node.children, [...path, node.id]);
      if (found) return found;
    }
    return null;
  };
  return target ? walk(tree, []) ?? [] : [];
};

/** All descendant resource names of a node. */
export const descendantIdsOf = (node: DomainTreeNode | undefined): string[] =>
  node ? node.children.flatMap((c) => [c.id, ...descendantIdsOf(c)]) : [];

/**
 * Expansion after selecting `node`: whatever is already open *underneath* it
 * stays open, the path down to it is opened, and every branch hanging off that
 * path is closed - so a selected domain and its siblings stay mutually
 * exclusive, the same way expanding via the chevron does.
 */
export const selectionExpansion = (
  tree: DomainTreeNode[],
  node: DomainTreeNode,
  expanded: Iterable<string>,
): string[] => {
  const next = new Set(expanded);
  const ancestors = ancestorIdsOf(tree, node.id);
  const lineage = [...ancestors, node.id];
  lineage.forEach((id, i) => {
    const parent = i === 0 ? undefined : findDomainNode(tree, lineage[i - 1]);
    (parent ? parent.children : tree).forEach((sibling) => {
      if (sibling.id === id) return;
      next.delete(sibling.id);
      descendantIdsOf(sibling).forEach((x) => next.delete(x));
    });
  });
  ancestors.forEach((id) => next.add(id));
  if (node.children.length > 0) next.add(node.id);
  return [...next];
};

/** The filter properties the sidebar offers, and the values each one reads. */
const filterFieldValues = (
  node: DomainTreeNode,
  parent: DomainTreeNode | undefined,
  property: string,
): string[] => {
  switch (property) {
    case 'Description':
      return [node.domain.description || ''];
    case 'Location':
      return [domainLocationOf(node.domain)];
    case 'Contact':
      return getDomainOwners(node.domain);
    case 'Parent':
      return [parent?.domain.displayName || '', domainIdOf(node.domain.parentDataDomain)];
    default:
      return [node.domain.displayName || '', domainIdOf(node.id)];
  }
};

/**
 * Client-side tree filter over the loaded domains - no request is made.
 * Keeps matching nodes with all their descendants, plus the ancestors of
 * matches; `expandIds` are the ancestors to auto-expand. No filters returns
 * the tree unchanged.
 *
 * Filters combine the way the Aspects page combines them: AND within a group,
 * OR between groups, where an `isOr` filter starts a new group.
 */
export const filterDomainTree = (
  tree: DomainTreeNode[],
  filters: ActiveFilter[] | null | undefined,
): { tree: DomainTreeNode[]; expandIds: string[]; matchCount: number } => {
  const active = (filters ?? []).filter((f) => f.values.some((v) => (v || '').trim()));
  if (active.length === 0) return { tree, expandIds: [], matchCount: 0 };

  const groups: ActiveFilter[][] = [];
  for (const filter of active) {
    if (filter.isOr && groups.length > 0) groups.push([filter]);
    else if (groups.length === 0) groups.push([filter]);
    else groups[groups.length - 1].push(filter);
  }

  const expandIds = new Set<string>();
  let matchCount = 0;
  const matches = (node: DomainTreeNode, parent: DomainTreeNode | undefined) =>
    groups.some((group) =>
      group.every((filter) => {
        const values = filterFieldValues(node, parent, filter.property);
        return filter.values.some((raw) => {
          const q = (raw || '').trim().toLowerCase();
          return !q || values.some((v) => (v || '').toLowerCase().includes(q));
        });
      }));

  const walk = (nodes: DomainTreeNode[], parent: DomainTreeNode | undefined): DomainTreeNode[] =>
    nodes.flatMap((n) => {
      if (matches(n, parent)) {
        matchCount += 1;
        return [n];
      }
      const children = walk(n.children, n);
      if (children.length) {
        expandIds.add(n.id);
        return [{ ...n, children }];
      }
      return [];
    });
  const filtered = walk(tree, undefined);
  return { tree: filtered, expandIds: [...expandIds], matchCount };
};
