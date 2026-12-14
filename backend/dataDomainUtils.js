/**
 * @file dataDomainUtils.js
 * @description Pure helpers for the Data Domains routes (Knowledge Catalog
 * `projects.locations.dataDomains` + `bindings`). Kept free of I/O so they can
 * be unit tested with `node --test`.
 */

// One resource-name segment: a GCP identifier (project id/number, location,
// resource id). It must start with a letter or digit, so `.` / `..` are
// rejected, and it cannot carry `/`, `?`, `#`, `%` or whitespace - segments are
// interpolated into upstream Dataplex URLs.
const SEGMENT = '[A-Za-z0-9][A-Za-z0-9._-]*';
const DATA_DOMAIN_NAME_RE = new RegExp(`^projects/(${SEGMENT})/locations/(${SEGMENT})/dataDomains/(${SEGMENT})$`);
const DATA_PRODUCT_RESOURCE_RE = new RegExp(`^//dataplex\\.googleapis\\.com/(projects/${SEGMENT}/locations/${SEGMENT}/dataProducts/${SEGMENT})$`);
const DATA_PRODUCT_NAME_RE = new RegExp(`^projects/(${SEGMENT})/locations/(${SEGMENT})/dataProducts/(${SEGMENT})$`);

/** Resource path from already-validated segments, each URL-encoded as defense in depth. */
function encodePath(...segments) {
  return segments.map((s) => encodeURIComponent(String(s))).join('/');
}

/** projects/{p}/locations/{l}/dataDomains/{id}, URL-encoded, for upstream request URLs. */
function dataDomainPath({ project, location, dataDomainId }) {
  return encodePath('projects', project, 'locations', location, 'dataDomains', dataDomainId);
}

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
  return m && parseDataDomainName(m[1]) ? m[1] : null;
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
  };
}

/**
 * Rewrite the project segment of a domain name with `canonicalProject(segment)`
 * (e.g. project number -> project id). Unparseable values are returned as-is.
 */
function canonicalDomainName(name, canonicalProject = (p) => p) {
  const p = parseDataDomainName(name);
  if (!p) return name;
  return `projects/${canonicalProject(p.project) || p.project}/locations/${p.location}/dataDomains/${p.dataDomainId}`;
}

/**
 * Merge search items with authoritative list results. The two sources may name
 * the same project by id in one and by number in the other, so names are first
 * canonicalized with `canonicalProject` (segment -> canonical project segment,
 * see GET /api/v1/data-domains) and keyed by project + location + domain id -
 * the project is part of the key, so equally named domains in different
 * projects stay distinct. `name` and `parentDataDomain` of the result use the
 * canonical project. Items only found by search are flagged isOutOfScope.
 */
function mergeDomains(searchItems, listedDomains, canonicalProject = (p) => p) {
  const canon = (name) => (name ? canonicalDomainName(name, canonicalProject) : name);
  const byKey = new Map();
  (searchItems || []).forEach((s) => {
    const name = canon(s.name);
    byKey.set(name, { ...s, name, parentDataDomain: canon(s.parentDataDomain) || null, isOutOfScope: true });
  });
  (listedDomains || []).forEach((d) => {
    const name = canon(d.name);
    const prev = byKey.get(name) || {};
    byKey.set(name, {
      ...prev,
      ...d,
      name,
      // Keep the search-derived parent when the list form omits it.
      parentDataDomain: canon(d.parentDataDomain) || prev.parentDataDomain || null,
      location: parseDataDomainName(d.name)?.location || prev.location,
      isOutOfScope: false,
    });
  });
  return [...byKey.values()];
}

module.exports = {
  dataDomainPath,
  encodePath,
  canonicalDomainName,
  parseDataDomainName,
  parseDataProductName,
  domainEntryName,
  parentDomainFromEntry,
  dataProductNameFromResource,
  splitBindings,
  domainFromSearchResult,
  mergeDomains,
};
