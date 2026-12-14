import { describe, it, expect } from 'vitest';
import type { DataDomainItem } from '../../features/dataDomains/dataDomainsSlice';
import {
  ancestorIdsOf,
  buildDomainTree,
  decodeDomainParam,
  descendantIdsOf,
  domainExplorerUrl,
  domainIdOf,
  domainKey,
  domainLocationOf,
  matchesDomain,
  encodeDomainParam,
  filterDomainTree,
  findDomainNode,
  formatDomainDate,
  getDomainOwners,
  MAX_DOMAIN_DEPTH,
  tabIndexFromName,
  tabNameFromIndex,
  toAspectsEntry,
  toSidebarItems,
  domainTierOf,
  selectionExpansion,
  DOMAIN_TABS,
  DOMAIN_HEADER_GRADIENT,
} from './domainUtils';
import type { ActiveFilter } from '../Common/FilterBar';

/** filterDomainTree now takes FilterBar filters, not a bare search string. */
const f = (property: string, value: string, isOr = false): ActiveFilter => ({
  property,
  values: [value],
  isOr,
});

const mk = (id: string, overrides: Partial<DataDomainItem> = {}): DataDomainItem => ({
  name: `projects/my-proj/locations/us-central1/dataDomains/${id}`,
  displayName: id,
  location: 'us-central1',
  ...overrides,
});

describe('domainKey / domainIdOf / domainLocationOf', () => {
  it('builds project/location/id', () => {
    expect(domainKey('projects/my-proj/locations/us-central1/dataDomains/acme')).toBe('my-proj/us-central1/acme');
    expect(domainKey('projects/12345/locations/us-central1/dataDomains/acme')).toBe('12345/us-central1/acme');
  });

  it('handles catalog entry paths and bad input', () => {
    expect(domainKey('projects/p/locations/global/entryGroups/@dataplex/entries/projects/9/locations/eu/dataDomains/x'))
      .toBe('9/eu/x');
    expect(domainKey('')).toBe('');
    expect(domainKey(null)).toBe('');
    expect(domainKey('projects/p/locations/l/dataProducts/x')).toBe('');
    expect(domainKey('projects/p/locations/l/dataDomains/')).toBe('');
  });

  it('matchesDomain accepts the project id or number form', () => {
    const d = { name: 'projects/my-proj/locations/us/dataDomains/a', projectId: 'my-proj', projectNumber: '42' };
    expect(matchesDomain(d, 'projects/my-proj/locations/us/dataDomains/a')).toBe(true);
    expect(matchesDomain(d, 'projects/42/locations/us/dataDomains/a')).toBe(true);
    expect(matchesDomain(d, 'projects/other/locations/us/dataDomains/a')).toBe(false);
    expect(matchesDomain(null, 'projects/42/locations/us/dataDomains/a')).toBe(false);
  });

  it('extracts id and location', () => {
    expect(domainIdOf('projects/p/locations/l/dataDomains/abc')).toBe('abc');
    expect(domainLocationOf({ name: 'projects/p/locations/eu/dataDomains/abc' })).toBe('eu');
    expect(domainLocationOf({ name: 'projects/p/locations/eu/dataDomains/abc', location: 'us' })).toBe('us');
  });
});

describe('getDomainOwners', () => {
  it('puts owners first, dedupes and falls back to contactName', () => {
    const d = mk('a', {
      contacts: {
        identities: [
          { contactId: 'steward@x.com', contactRole: 'steward' },
          { contactId: 'owner@x.com', contactRole: 'Owner' },
          { contactName: 'name-only@x.com', contactRole: 'owner' },
          { contactId: 'owner@x.com', contactRole: 'owner' },
          { contactRole: 'owner' },
        ],
      },
    });
    expect(getDomainOwners(d)).toEqual(['owner@x.com', 'name-only@x.com', 'steward@x.com']);
  });

  it('returns [] without contacts', () => {
    expect(getDomainOwners(mk('a'))).toEqual([]);
    expect(getDomainOwners(null)).toEqual([]);
  });
});

describe('formatDomainDate', () => {
  it('formats ISO dates and returns empty for missing / invalid', () => {
    expect(formatDomainDate('2025-03-04T12:00:00Z')).toBe('Mar 4, 2025');
    expect(formatDomainDate(undefined)).toBe('');
    expect(formatDomainDate(null)).toBe('');
    expect(formatDomainDate('not-a-date')).toBe('');
  });
});

describe('DOMAIN_TABS', () => {
  it('puts Aspects right after Overview', () => {
    expect(DOMAIN_TABS).toEqual({ OVERVIEW: 0, ASPECTS: 1, LINKED_ASSETS: 2, LINKED_DATA_PRODUCTS: 3 });
  });
});

describe('toAspectsEntry', () => {
  const N = '655216118709';
  const entryType = `projects/${N}/locations/global/entryTypes/data-domain`;

  it('keeps custom aspects and drops system aspects and the data-domain marker', () => {
    const entry = {
      name: 'e',
      entryType,
      aspects: {
        [`${N}.global.contacts`]: {},
        [`${N}.global.overview`]: {},
        [`${N}.global.schema`]: {},
        [`${N}.global.usage`]: {},
        [`${N}.global.refresh-cadence`]: {},
        [`${N}.global.glossary-term-aspect`]: {},
        [`${N}.global.data-domain`]: {},
        '123.us.queries': {},
        '123.us.governance': { data: { tier: 'gold' } },
      },
    };
    const result = toAspectsEntry(entry);
    expect(Object.keys(result?.aspects ?? {})).toEqual(['123.us.governance']);
    expect(result?.name).toBe('e');
    // Input is not mutated.
    expect(Object.keys(entry.aspects)).toHaveLength(9);
  });

  it('returns null without an entry or aspects', () => {
    expect(toAspectsEntry(null)).toBeNull();
    expect(toAspectsEntry(undefined)).toBeNull();
    expect(toAspectsEntry({ entryType })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Explorer URL helpers
// ---------------------------------------------------------------------------
describe('explorer URL helpers', () => {
  const NAME = 'projects/p/locations/us-central1/dataDomains/acme';

  it('round-trips the domain param', () => {
    const encoded = encodeDomainParam(NAME);
    expect(decodeDomainParam(decodeURIComponent(encoded))).toBe(NAME);
  });

  it('rejects invalid params', () => {
    expect(decodeDomainParam(null)).toBeNull();
    expect(decodeDomainParam('%%%not-base64')).toBeNull();
    expect(decodeDomainParam(btoa('projects/p/locations/us/dataProducts/x'))).toBeNull();
  });

  it('builds explorer URLs (tab omitted for Overview)', () => {
    expect(domainExplorerUrl(NAME)).toBe(`/data-domains?domain=${encodeDomainParam(NAME)}`);
    expect(domainExplorerUrl(NAME, 0)).toBe(`/data-domains?domain=${encodeDomainParam(NAME)}`);
    expect(domainExplorerUrl(NAME, 2)).toBe(`/data-domains?domain=${encodeDomainParam(NAME)}&tab=linked-assets`);
  });

  it('maps tab names and indexes', () => {
    expect(tabIndexFromName('aspects')).toBe(1);
    expect(tabIndexFromName('linked-data-products')).toBe(3);
    expect(tabIndexFromName('bogus')).toBe(0);
    expect(tabIndexFromName(null)).toBe(0);
    expect(tabNameFromIndex(2)).toBe('linked-assets');
    expect(tabNameFromIndex(99)).toBe('overview');
  });
});

// ---------------------------------------------------------------------------
// Tree helpers
// ---------------------------------------------------------------------------
describe('domain tree', () => {
  const n = (id: string, displayName: string, parent?: string, extra: Partial<DataDomainItem> = {}): DataDomainItem => ({
    name: `projects/demo/locations/us/dataDomains/${id}`,
    displayName,
    // Parents may reference the project NUMBER - must still match.
    parentDataDomain: parent ? `projects/123/locations/us/dataDomains/${parent}` : null,
    ...extra,
  });

  const items = [
    n('zeta', 'Zeta'),
    n('alpha', 'Alpha'),
    n('a2', 'b child', 'alpha'),
    n('a1', 'A child', 'alpha', { description: 'logistics and supply' }),
    n('a1x', 'Grandchild', 'a1'),
    n('orphan', 'Orphan', 'missing-parent'),
  ];

  it('builds roots, nesting and alphabetical order (project id vs number agnostic)', () => {
    const tree = buildDomainTree(items);
    expect(tree.map((t) => t.domain.displayName)).toEqual(['Alpha', 'Orphan', 'Zeta']);
    const alpha = tree[0];
    expect(alpha.depth).toBe(0);
    expect(alpha.children.map((c) => c.domain.displayName)).toEqual(['A child', 'b child']);
    expect(alpha.children[0].children[0].domain.displayName).toBe('Grandchild');
    expect(alpha.children[0].children[0].depth).toBe(2);
    expect(alpha.id).toBe('projects/demo/locations/us/dataDomains/alpha');
  });

  it('treats domains with an unknown parent as roots', () => {
    const orphan = buildDomainTree(items).find((t) => t.domain.displayName === 'Orphan');
    expect(orphan?.depth).toBe(0);
  });

  it('supports 5 levels and caps the display depth beyond that', () => {
    const chain = Array.from({ length: 7 }, (_, i) => n(`l${i}`, `Level ${i}`, i ? `l${i - 1}` : undefined));
    const tree = buildDomainTree(chain);
    let node = tree[0];
    const depths = [node.depth];
    while (node.children.length) {
      node = node.children[0];
      depths.push(node.depth);
    }
    expect(depths).toEqual([0, 1, 2, 3, 4, 4, 4]);
    expect(MAX_DOMAIN_DEPTH).toBe(5);
  });

  it('breaks cycles without dropping domains', () => {
    const tree = buildDomainTree([n('x', 'X', 'y'), n('y', 'Y', 'x')]);
    const all = (nodes: typeof tree): string[] => nodes.flatMap((t) => [t.domain.displayName, ...all(t.children)]);
    expect(all(tree).sort()).toEqual(['X', 'Y']);
  });

  it('ignores self-parenting and duplicate entries', () => {
    const tree = buildDomainTree([n('s', 'Self', 's'), n('s', 'Self dup')]);
    expect(tree).toHaveLength(1);
    expect(tree[0].children).toEqual([]);
  });

  it('handles null / empty input', () => {
    expect(buildDomainTree(null)).toEqual([]);
    expect(buildDomainTree([])).toEqual([]);
  });

  it('finds nodes and their ancestors / descendants', () => {
    const tree = buildDomainTree(items);
    const gc = findDomainNode(tree, 'projects/123/locations/us/dataDomains/a1x');
    expect(gc?.domain.displayName).toBe('Grandchild');
    expect(ancestorIdsOf(tree, gc?.id)).toEqual([
      'projects/demo/locations/us/dataDomains/alpha',
      'projects/demo/locations/us/dataDomains/a1',
    ]);
    expect(ancestorIdsOf(tree, tree[0].id)).toEqual([]);
    expect(ancestorIdsOf(tree, 'projects/demo/locations/us/dataDomains/nope')).toEqual([]);
    expect(findDomainNode(tree, null)).toBeUndefined();
    expect(descendantIdsOf(tree[0]).map(domainIdOf)).toEqual(['a1', 'a1x', 'a2']);
    expect(descendantIdsOf(undefined)).toEqual([]);
  });

  it('filters the tree keeping ancestors of matches', () => {
    const tree = buildDomainTree(items);
    const { tree: filtered, expandIds, matchCount } = filterDomainTree(tree, [f('Name', 'grand')]);
    expect(matchCount).toBe(1);
    expect(filtered.map((t) => t.domain.displayName)).toEqual(['Alpha']);
    expect(filtered[0].children.map((c) => c.domain.displayName)).toEqual(['A child']);
    expect(expandIds.map(domainIdOf).sort()).toEqual(['a1', 'alpha']);
  });

  it('matches description and domain id; a matching node keeps its subtree', () => {
    const tree = buildDomainTree(items);
    const byDesc = filterDomainTree(tree, [f('Description', 'SUPPLY')]);
    expect(byDesc.tree[0].children[0].children.map((c) => c.domain.displayName)).toEqual(['Grandchild']);
    expect(filterDomainTree(tree, [f('Name', 'zeta')]).tree.map((t) => domainIdOf(t.id))).toEqual(['zeta']);
  });

  it('returns the tree unchanged for blank / absent filters and empty for no match', () => {
    const tree = buildDomainTree(items);
    expect(filterDomainTree(tree, []).tree).toBe(tree);
    expect(filterDomainTree(tree, null).tree).toBe(tree);
    expect(filterDomainTree(tree, undefined).tree).toBe(tree);
    // A filter whose only value is whitespace is not "active".
    expect(filterDomainTree(tree, [f('Name', '  ')]).tree).toBe(tree);
    expect(filterDomainTree(tree, [f('Name', 'nothing-matches')]).tree).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // filterDomainTree: the new per-property filters
  // -------------------------------------------------------------------------
  describe('filterDomainTree properties', () => {
    const propItems = [
      n('sales', 'Sales', undefined, { description: 'revenue', location: 'us-central1' }),
      n('emea', 'EMEA', 'sales', {
        location: 'europe-west1',
        contacts: { identities: [{ contactRole: 'owner', contactId: 'ana@corp.com' }] },
      }),
      n('ops', 'Ops', undefined, { description: 'logistics', location: 'us-central1' }),
    ];

    it('filters on Location', () => {
      const tree = buildDomainTree(propItems);
      const { tree: filtered, matchCount } = filterDomainTree(tree, [f('Location', 'europe')]);
      expect(matchCount).toBe(1);
      expect(filtered.map((t) => t.domain.displayName)).toEqual(['Sales']);
      expect(filtered[0].children.map((c) => c.domain.displayName)).toEqual(['EMEA']);
    });

    it('filters on Contact (domain owners)', () => {
      const tree = buildDomainTree(propItems);
      const { matchCount } = filterDomainTree(tree, [f('Contact', 'ana@corp.com')]);
      expect(matchCount).toBe(1);
    });

    it('filters a child on its Parent display name', () => {
      const tree = buildDomainTree(propItems);
      const { tree: filtered, matchCount } = filterDomainTree(tree, [f('Parent', 'Sales')]);
      expect(matchCount).toBe(1);
      expect(filtered[0].children.map((c) => c.domain.displayName)).toEqual(['EMEA']);
    });

    it('falls back to name + id for an unknown property', () => {
      const tree = buildDomainTree(propItems);
      expect(
        filterDomainTree(tree, [f('Whatever', 'ops')]).tree.map((t) => domainIdOf(t.id))
      ).toEqual(['ops']);
    });

    it('ANDs filters inside a group', () => {
      const tree = buildDomainTree(propItems);
      // Both true of Ops, so Ops survives; Sales fails the Description clause.
      const both = filterDomainTree(tree, [f('Location', 'us-central1'), f('Description', 'logistics')]);
      expect(both.tree.map((t) => t.domain.displayName)).toEqual(['Ops']);
    });

    it('ORs across groups when a filter is marked isOr', () => {
      const tree = buildDomainTree(propItems);
      const either = filterDomainTree(tree, [
        f('Description', 'logistics'),
        f('Description', 'revenue', true),
      ]);
      expect(either.tree.map((t) => t.domain.displayName).sort()).toEqual(['Ops', 'Sales']);
      expect(either.matchCount).toBe(2);
    });

    it('treats a leading isOr filter as the first group rather than dropping it', () => {
      const tree = buildDomainTree(propItems);
      const leading = filterDomainTree(tree, [f('Description', 'logistics', true)]);
      expect(leading.tree.map((t) => t.domain.displayName)).toEqual(['Ops']);
    });

    it('a multi-value filter matches any of its values', () => {
      const tree = buildDomainTree(propItems);
      const { tree: filtered } = filterDomainTree(tree, [
        { property: 'Name', values: ['ops', 'sales'] },
      ]);
      expect(filtered.map((t) => t.domain.displayName).sort()).toEqual(['Ops', 'Sales']);
    });
  });

  // -------------------------------------------------------------------------
  // domainTierOf - drives the icon and color in both the sidebar and the header
  // -------------------------------------------------------------------------
  describe('domainTierOf', () => {
    const tree = buildDomainTree(items);
    const id = (x: string) => `projects/demo/locations/us/dataDomains/${x}`;
    const tierOf = (x: string) => domainTierOf(findDomainNode(tree, id(x))!);

    it('gives a root domain the glossary tier', () => {
      expect(tierOf('alpha')).toBe('glossary');
      expect(tierOf('zeta')).toBe('glossary');
    });

    it('gives a sub-domain with children the category tier', () => {
      expect(tierOf('a1')).toBe('category');
    });

    it('gives a leaf sub-domain the term tier', () => {
      expect(tierOf('a2')).toBe('term');
      expect(tierOf('a1x')).toBe('term');
    });

    it('treats a childless root as a glossary, not a term', () => {
      // Depth wins over child count at the root.
      expect(tierOf('zeta')).toBe('glossary');
    });

    it('agrees with the tier toSidebarItems assigns', () => {
      const sidebar = toSidebarItems(tree);
      const alpha = sidebar.find((s) => s.displayName === 'Alpha')!;
      expect(alpha.type).toBe(tierOf('alpha'));
      expect(alpha.children!.find((c) => c.displayName === 'A child')!.type).toBe(tierOf('a1'));
    });
  });

  // -------------------------------------------------------------------------
  // toSidebarItems
  // -------------------------------------------------------------------------
  describe('toSidebarItems', () => {
    it('maps depth to the glossary / category / term tiers', () => {
      const tree = buildDomainTree(items);
      const sidebar = toSidebarItems(tree);
      const alpha = sidebar.find((s) => s.displayName === 'Alpha')!;

      // Root -> glossary tier.
      expect(alpha.type).toBe('glossary');
      // Sub-domain WITH children -> category tier.
      const aChild = alpha.children!.find((c) => c.displayName === 'A child')!;
      expect(aChild.type).toBe('category');
      // Leaf sub-domain -> term tier.
      expect(aChild.children![0].type).toBe('term');
      expect(aChild.children![0].displayName).toBe('Grandchild');
      // A childless sub-domain is also a term.
      expect(alpha.children!.find((c) => c.displayName === 'b child')!.type).toBe('term');
    });

    it('keeps the full resource name as the id', () => {
      const sidebar = toSidebarItems(buildDomainTree(items));
      expect(sidebar.find((s) => s.displayName === 'Zeta')!.id)
        .toBe('projects/demo/locations/us/dataDomains/zeta');
    });

    it('falls back to the domain id when displayName is blank', () => {
      const tree = buildDomainTree([n('no-name', '')]);
      expect(toSidebarItems(tree)[0].displayName).toBe('no-name');
    });

    it('returns an empty list for an empty tree', () => {
      expect(toSidebarItems([])).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // selectionExpansion
  // -------------------------------------------------------------------------
  describe('selectionExpansion', () => {
    const tree = buildDomainTree(items);
    const id = (x: string) => `projects/demo/locations/us/dataDomains/${x}`;

    it('opens the path down to the selected node and the node itself', () => {
      const gc = findDomainNode(tree, id('a1'))!;
      const next = selectionExpansion(tree, gc, []);
      // Ancestors opened, plus a1 itself since it has children.
      expect(next.map(domainIdOf).sort()).toEqual(['a1', 'alpha']);
    });

    it('does not open a leaf selection, but still opens its ancestors', () => {
      const leaf = findDomainNode(tree, id('a1x'))!;
      const next = selectionExpansion(tree, leaf, []);
      expect(next.map(domainIdOf).sort()).toEqual(['a1', 'alpha']);
    });

    it('closes sibling branches on the path', () => {
      const zeta = findDomainNode(tree, id('zeta'))!;
      // Alpha's branch is open; selecting the root sibling Zeta closes it.
      const next = selectionExpansion(tree, zeta, [id('alpha'), id('a1')]);
      expect(next.map(domainIdOf)).not.toContain('alpha');
      expect(next.map(domainIdOf)).not.toContain('a1');
    });

    it('leaves what is already open underneath the selection alone', () => {
      const alpha = findDomainNode(tree, id('alpha'))!;
      const next = selectionExpansion(tree, alpha, [id('alpha'), id('a1')]);
      expect(next.map(domainIdOf).sort()).toEqual(['a1', 'alpha']);
    });

    it('closes a sibling\'s whole subtree, not just the sibling row', () => {
      const a2 = findDomainNode(tree, id('a2'))!;
      // a1 (sibling of a2) and its child a1x are open; both must close.
      const next = selectionExpansion(tree, a2, [id('alpha'), id('a1'), id('a1x')]);
      const ids = next.map(domainIdOf);
      expect(ids).toContain('alpha');
      expect(ids).not.toContain('a1');
      expect(ids).not.toContain('a1x');
    });

    it('returns a de-duplicated list', () => {
      const alpha = findDomainNode(tree, id('alpha'))!;
      const next = selectionExpansion(tree, alpha, [id('alpha'), id('alpha')]);
      expect(next).toHaveLength(new Set(next).size);
    });
  });

  it('exposes the shared domain header gradient', () => {
    expect(DOMAIN_HEADER_GRADIENT).toContain('linear-gradient');
  });
});

describe('cross-project domains with the same location and id', () => {
  const inProject = (project: string, number: string, id: string, parent?: string): DataDomainItem => ({
    name: `projects/${project}/locations/us/dataDomains/${id}`,
    displayName: `${id}@${project}`,
    projectId: project,
    projectNumber: number,
    parentDataDomain: parent ? `projects/${number}/locations/us/dataDomains/${parent}` : null,
  });

  it('keeps both domains in the tree', () => {
    const tree = buildDomainTree([inProject('proj-a', '1', 'finance'), inProject('proj-b', '2', 'finance')]);
    expect(tree.map((n) => n.domain.displayName).sort()).toEqual(['finance@proj-a', 'finance@proj-b']);
  });

  it('nests a sub-domain under the parent of its own project (number form)', () => {
    const tree = buildDomainTree([
      inProject('proj-a', '1', 'finance'),
      inProject('proj-b', '2', 'finance'),
      inProject('proj-b', '2', 'ap', 'finance'),
    ]);
    const b = tree.find((n) => n.domain.projectId === 'proj-b');
    expect(b?.children.map((c) => c.domain.displayName)).toEqual(['ap@proj-b']);
    expect(tree.find((n) => n.domain.projectId === 'proj-a')?.children).toEqual([]);
  });

  it('does not nest an orphan under an equally named domain of another project', () => {
    const tree = buildDomainTree([inProject('proj-a', '1', 'finance'), inProject('proj-b', '2', 'ap', 'finance')]);
    expect(tree).toHaveLength(2);
    tree.forEach((n) => expect(n.children).toEqual([]));
  });

  it('deep links resolve to the right project', () => {
    const tree = buildDomainTree([inProject('proj-a', '1', 'finance'), inProject('proj-b', '2', 'finance')]);
    expect(findDomainNode(tree, 'projects/proj-b/locations/us/dataDomains/finance')?.domain.projectId).toBe('proj-b');
    expect(findDomainNode(tree, 'projects/2/locations/us/dataDomains/finance')?.domain.projectId).toBe('proj-b');
    // An unknown project form is ambiguous here, so it resolves to nothing.
    expect(findDomainNode(tree, 'projects/3/locations/us/dataDomains/finance')).toBeUndefined();
  });
});
