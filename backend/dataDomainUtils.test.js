const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseDataDomainName,
  parseDataProductName,
  domainEntryName,
  parentDomainFromEntry,
  dataProductNameFromResource,
  splitBindings,
  domainFromSearchResult,
  mergeDomains,
} = require('./dataDomainUtils');

const D = 'projects/demo/locations/us-central1/dataDomains/acme';

test('parseDataDomainName / parseDataProductName', () => {
  assert.deepEqual(parseDataDomainName(D), { project: 'demo', location: 'us-central1', dataDomainId: 'acme' });
  assert.equal(parseDataDomainName('projects/demo/locations/us/dataProducts/x'), null);
  assert.equal(parseDataDomainName(`${D}/bindings/b`), null);
  assert.deepEqual(parseDataProductName('projects/1/locations/eu/dataProducts/p'), { project: '1', location: 'eu', dataProductId: 'p' });
});

test('domainEntryName uses the project number in the inner path', () => {
  assert.equal(
    domainEntryName({ project: 'demo', projectNumber: '123', location: 'us-central1', dataDomainId: 'acme' }),
    'projects/demo/locations/us-central1/entryGroups/@dataplex/entries/projects/123/locations/us-central1/dataDomains/acme',
  );
});

test('parentDomainFromEntry', () => {
  assert.equal(
    parentDomainFromEntry('projects/demo/locations/eu/entryGroups/@dataplex/entries/projects/1/locations/eu/dataDomains/root'),
    'projects/1/locations/eu/dataDomains/root',
  );
  assert.equal(parentDomainFromEntry(undefined), null);
});

test('splitBindings separates data products from other assets', () => {
  const bindings = [
    { name: 'b1', resource: '//bigquery.googleapis.com/projects/p/datasets/d' },
    { name: 'b2', resource: '//dataplex.googleapis.com/projects/1/locations/us-central1/dataProducts/dp' },
    { name: 'b3', resource: '//bigquery.googleapis.com/projects/p/datasets/d/tables/t' },
    { name: 'b4' },
  ];
  const { linkedAssets, linkedDataProducts } = splitBindings(bindings);
  assert.deepEqual(linkedAssets.map((b) => b.name), ['b1', 'b3']);
  assert.deepEqual(linkedDataProducts, [{ ...bindings[1], dataProduct: 'projects/1/locations/us-central1/dataProducts/dp' }]);
  assert.equal(dataProductNameFromResource('//bigquery.googleapis.com/projects/p'), null);
});

test('domainFromSearchResult normalizes a catalog entry', () => {
  const item = domainFromSearchResult({
    projectId: 'demo',
    dataplexEntry: {
      updateTime: '2026-01-02T00:00:00Z',
      parentEntry: 'projects/demo/locations/eu/entryGroups/@dataplex/entries/projects/1/locations/eu/dataDomains/root',
      entrySource: { resource: 'projects/1/locations/eu/dataDomains/sub', displayName: 'Sub', description: 'd', createTime: '2026-01-01T00:00:00Z' },
    },
  });
  assert.deepEqual(item, {
    name: 'projects/1/locations/eu/dataDomains/sub',
    displayName: 'Sub',
    description: 'd',
    labels: {},
    createTime: '2026-01-01T00:00:00Z',
    updateTime: '2026-01-02T00:00:00Z',
    parentDataDomain: 'projects/1/locations/eu/dataDomains/root',
    location: 'eu',
    projectId: 'demo',
  });
  assert.equal(domainFromSearchResult({ dataplexEntry: { entrySource: { resource: 'bad' } } }), null);
});

test('mergeDomains prefers listed records and flags search-only items', () => {
  const merged = mergeDomains(
    [
      { name: 'projects/1/locations/us-central1/dataDomains/acme', displayName: 'S', parentDataDomain: 'projects/1/locations/us-central1/dataDomains/root' },
      { name: 'projects/2/locations/eu/dataDomains/other', displayName: 'Other' },
    ],
    [{ name: D, displayName: 'Listed', contacts: { identities: [] } }],
  );
  assert.equal(merged.length, 2);
  const acme = merged.find((m) => m.displayName === 'Listed');
  assert.equal(acme.name, D);
  assert.equal(acme.isOutOfScope, false);
  assert.equal(acme.parentDataDomain, 'projects/1/locations/us-central1/dataDomains/root');
  assert.equal(merged.find((m) => m.displayName === 'Other').isOutOfScope, true);
});
