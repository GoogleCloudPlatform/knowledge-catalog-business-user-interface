/**
 * @file dataDomainUtils.js
 * @description Pure helpers for the Data Domains routes (Knowledge Catalog
 * `projects.locations.dataDomains` + `bindings`). Kept free of I/O so they can
 * be unit tested with `node --test`.
 */

const DATA_DOMAIN_NAME_RE = /^projects\/([^/\s]+)\/locations\/([^/\s]+)\/dataDomains\/([^/\s]+)$/;
const DATA_PRODUCT_RESOURCE_RE = /^\/\/dataplex\.googleapis\.com\/(projects\/[^/\s]+\/locations\/[^/\s]+\/dataProducts\/[^/\s]+)$/;
const DATA_PRODUCT_NAME_RE = /^projects\/([^/\s]+)\/locations\/([^/\s]+)\/dataProducts\/([^/\s]+)$/;

/** projects/{p}/locations/{l}/dataDomains/{id} -> { project, location, dataDomainId } | null */
function parseDataDomainName(name) {
  const m = String(name || '').match(DATA_DOMAIN_NAME_RE);
  return m ? { project: m[1], location: m[2], dataDomainId: m[3] } : null;
}

/** projects/{p}/locations/{l}/dataProducts/{id} -> { project, location, dataProductId } | null */
function parseDataProductName(name) {
  const m = String(name || '').match(DATA_PRODUCT_NAME_RE);
  return m ? { project: m[1], location: m[2], dataProductId: m[3] } : null;
}

/** Catalog (@dataplex) entry name for a data domain; the inner path needs the project NUMBER. */
function domainEntryName({ project, projectNumber, location, dataDomainId }) {
  return `projects/${project}/locations/${location}/entryGroups/@dataplex/entries/`
    + `projects/${projectNumber || project}/locations/${location}/dataDomains/${dataDomainId}`;
}

/**
 * Parent data domain resource name from a search result's `parentEntry`
 * (".../entries/projects/{n}/locations/{l}/dataDomains/{id}"), or null.
 */
function parentDomainFromEntry(parentEntry) {
  const m = String(parentEntry || '').match(/\/entries\/(projects\/[^/]+\/locations\/[^/]+\/dataDomains\/[^/]+)$/);
  return m ? m[1] : null;
}

/** //dataplex.googleapis.com/projects/n/locations/l/dataProducts/id -> projects/n/locations/l/dataProducts/id */
function dataProductNameFromResource(resource) {
  const m = String(resource || '').match(DATA_PRODUCT_RESOURCE_RE);
  return m ? m[1] : null;
}

/** Split domain bindings into linked data products and linked (other) assets. */
function splitBindings(bindings) {
  const linkedAssets = [];
  const linkedDataProducts = [];
  (Array.isArray(bindings) ? bindings : []).forEach((b) => {
    if (!b?.resource) return;
    const dataProduct = dataProductNameFromResource(b.resource);
    if (dataProduct) linkedDataProducts.push({ ...b, dataProduct });
    else linkedAssets.push(b);
  });
  return { linkedAssets, linkedDataProducts };
}

/** Map a search result (type=DATA_DOMAIN) to a normalized domain item, or null. */
function domainFromSearchResult(result) {
  const entry = result?.dataplexEntry || {};
  const source = entry.entrySource || {};
  const parsed = parseDataDomainName(source.resource);
  if (!parsed) return null;
  return {
    name: source.resource,
    displayName: source.displayName || parsed.dataDomainId,
    description: source.description || '',
    labels: source.labels || {},
    createTime: source.createTime || entry.createTime || null,
    updateTime: entry.updateTime || source.updateTime || null,
    parentDataDomain: parentDomainFromEntry(entry.parentEntry),
    location: parsed.location,
    projectId: result?.projectId || null,
  };
}

/**
 * Merge search items with authoritative list results. Keys are compared by
 * location + domain id (the project segment may be an id in one source and a
 * number in the other). Items only found by search are flagged isOutOfScope.
 */
function mergeDomains(searchItems, listedDomains) {
  const keyOf = (name) => {
    const p = parseDataDomainName(name);
    return p ? `${p.location}/${p.dataDomainId}` : name;
  };
  const byKey = new Map();
  (searchItems || []).forEach((s) => byKey.set(keyOf(s.name), { ...s, isOutOfScope: true }));
  (listedDomains || []).forEach((d) => {
    const key = keyOf(d.name);
    const prev = byKey.get(key) || {};
    byKey.set(key, {
      ...prev,
      ...d,
      // Keep the search-derived parent when the list form omits it.
      parentDataDomain: d.parentDataDomain || prev.parentDataDomain || null,
      location: parseDataDomainName(d.name)?.location || prev.location,
      isOutOfScope: false,
    });
  });
  return [...byKey.values()];
}

module.exports = {
  parseDataDomainName,
  parseDataProductName,
  domainEntryName,
  parentDomainFromEntry,
  dataProductNameFromResource,
  splitBindings,
  domainFromSearchResult,
  mergeDomains,
};
