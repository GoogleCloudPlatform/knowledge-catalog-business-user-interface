/**
 * Tests for backend/server.js (node:test). Run: `cd backend && npm test`.
 *
 * Part 1 - harness.
 *
 * Every external dependency is replaced BEFORE server.js is loaded, so no test
 * ever reaches Google Cloud:
 *   - axios                         -> mocks.axios.handler(config)
 *   - @google-cloud/* SDK clients   -> mocks.sdk.<ClientName>.<method>(...args)
 *   - googleapis (google.<api>)     -> mocks.googleapis.<api>(options)
 *   - ./services/emailService       -> mocks.email.<fn>
 *   - ./utility                     -> mocks.utility.<fn>
 *   - configData.json reads         -> mocks.config (object | string | Error)
 *   - OAuth token verification      -> any Bearer token is valid except 'invalid-token';
 *                                      the verified email is `${token}@test.dev`
 *   - Service-account token minting -> 'sa-token'
 * The app is served on an ephemeral port; `api()` performs real HTTP calls.
 */
const path = require('node:path');
const Module = require('node:module');
const fsModule = require('node:fs');

const BACKEND_DIR = __dirname;
const backendRequire = Module.createRequire(path.join(BACKEND_DIR, 'server.js'));
const CONFIG_PATH = path.join(BACKEND_DIR, 'configData.json');

process.env.GOOGLE_CLOUD_PROJECT_ID = process.env.GOOGLE_CLOUD_PROJECT_ID || 'test-project';
process.env.GCP_LOCATION = process.env.GCP_LOCATION || 'global';
delete process.env.DISABLE_AUTH;
delete process.env.GOOGLE_OAUTH_CLIENT_ID;
delete process.env.GOOGLE_OAUTH_AUDIENCE;
delete process.env.ALLOWED_EMAIL_DOMAINS;
delete process.env.IS_SERVICE_ACCOUNT;

// ---------------------------------------------------------------------------
// Mock registry
// ---------------------------------------------------------------------------
const SDK_CLIENTS = [
  'CatalogServiceClient', 'DataScanServiceClient', 'DataplexServiceClient',
  'LineageClient', 'ProjectsClient', 'DataCatalogClient', 'BigQuery',
];

const mocks = {
  axios: { handler: null, calls: [] },
  sdk: {},
  sdkCalls: [],          // { client, method, args }
  sdkInstances: [],      // { client, options }
  googleapis: {},
  googleapisCalls: [],   // { api, options }
  email: {},
  emailCalls: [],        // { fn, args }
  utility: {},
  utilityCalls: [],
  config: {},
};

function resetMocks() {
  mocks.axios.handler = null;
  mocks.axios.calls = [];
  SDK_CLIENTS.forEach((c) => { mocks.sdk[c] = {}; });
  mocks.sdkCalls = [];
  mocks.sdkInstances = [];
  mocks.googleapis = {};
  mocks.googleapisCalls = [];
  mocks.email = {};
  mocks.emailCalls = [];
  mocks.utility = {};
  mocks.utilityCalls = [];
  mocks.config = {};
}
resetMocks();

const notMocked = (what) => Object.assign(new Error(`${what} is not mocked in this test`), { code: 'NOT_MOCKED' });

// ---------------------------------------------------------------------------
// Error builders
// ---------------------------------------------------------------------------
/** axios-style HTTP error, e.g. httpError(403, 'denied', { status: 'PERMISSION_DENIED' }). */
function httpError(status, message = `HTTP ${status}`, errorBody = {}) {
  const err = new Error(message);
  err.isAxiosError = true;
  err.response = { status, data: { error: { code: status, message, ...errorBody } } };
  return err;
}

/** gRPC-style SDK error, e.g. grpcError(7, 'PERMISSION_DENIED: denied'). */
function grpcError(code, message = `gRPC ${code}`) {
  return Object.assign(new Error(message), { code });
}

// ---------------------------------------------------------------------------
// Fake axios
// ---------------------------------------------------------------------------
async function dispatchAxios(config) {
  const normalized = {
    method: String(config.method || 'get').toLowerCase(),
    url: config.url,
    data: config.data,
    params: config.params,
    headers: config.headers || {},
  };
  mocks.axios.calls.push(normalized);
  if (!mocks.axios.handler) throw notMocked(`axios ${normalized.method.toUpperCase()} ${normalized.url}`);
  const result = await mocks.axios.handler(normalized);
  if (result instanceof Error) throw result;
  if (result && Object.prototype.hasOwnProperty.call(result, 'data')) {
    return { status: 200, headers: {}, ...result };
  }
  return { status: 200, headers: {}, data: result };
}

const fakeAxios = (configOrUrl, maybeConfig) => (typeof configOrUrl === 'string'
  ? dispatchAxios({ ...(maybeConfig || {}), url: configOrUrl })
  : dispatchAxios(configOrUrl));
fakeAxios.request = (config) => dispatchAxios(config);
['get', 'delete', 'head', 'options'].forEach((m) => {
  fakeAxios[m] = (url, config = {}) => dispatchAxios({ ...config, method: m, url });
});
['post', 'put', 'patch'].forEach((m) => {
  fakeAxios[m] = (url, data, config = {}) => dispatchAxios({ ...config, method: m, url, data });
});
fakeAxios.defaults = { headers: { common: {} } };
fakeAxios.create = () => fakeAxios;
fakeAxios.isAxiosError = (e) => Boolean(e && e.isAxiosError);
fakeAxios.isCancel = () => false;

/**
 * Route table for mocks.axios.handler. Each route: { method?, url: string|RegExp|fn, reply }.
 * `reply` may be data, an Error (thrown), { data, status }, or fn(config) returning any of those.
 * The first matching route wins; unmatched calls throw.
 */
function axiosRoutes(routes) {
  mocks.axios.handler = async (config) => {
    const route = routes.find((r) => {
      if (r.method && r.method.toLowerCase() !== config.method) return false;
      if (typeof r.url === 'function') return r.url(config.url, config);
      if (r.url instanceof RegExp) return r.url.test(config.url);
      return config.url === r.url || String(config.url).includes(r.url);
    });
    if (!route) throw notMocked(`axios ${config.method.toUpperCase()} ${config.url}`);
    return typeof route.reply === 'function' ? route.reply(config) : route.reply;
  };
}

// ---------------------------------------------------------------------------
// Fake SDK clients
// ---------------------------------------------------------------------------
function makeFakeClient(name) {
  return class FakeClient {
    constructor(options) {
      mocks.sdkInstances.push({ client: name, options });
      return new Proxy(this, {
        get(target, prop) {
          if (prop === 'then' || typeof prop === 'symbol') return undefined;
          return (...args) => {
            mocks.sdkCalls.push({ client: name, method: String(prop), args });
            const impl = mocks.sdk[name][prop];
            if (typeof impl !== 'function') {
              return Promise.reject(notMocked(`${name}.${String(prop)}`));
            }
            return impl(...args);
          };
        },
      });
    }
  };
}

function overrideModule(request, buildExports) {
  const resolved = backendRequire.resolve(request);
  const exportsObj = buildExports();
  const m = new Module(resolved, module);
  m.filename = resolved;
  m.loaded = true;
  m.exports = exportsObj;
  require.cache[resolved] = m;
}

const withFakes = (request, names) => overrideModule(request, () => {
  const real = backendRequire(request);
  const out = { ...real };
  names.forEach((n) => { out[n] = makeFakeClient(n); });
  return out;
});

withFakes('@google-cloud/dataplex', ['CatalogServiceClient', 'DataScanServiceClient', 'DataplexServiceClient']);
withFakes('@google-cloud/lineage', ['LineageClient']);
withFakes('@google-cloud/resource-manager', ['ProjectsClient']);
withFakes('@google-cloud/datacatalog', ['DataCatalogClient']);
withFakes('@google-cloud/bigquery', ['BigQuery']);
overrideModule('axios', () => ({ __esModule: true, default: fakeAxios, AxiosError: Error }));
overrideModule('googleapis', () => ({
  google: new Proxy({}, {
    get(_t, api) {
      return (options) => {
        mocks.googleapisCalls.push({ api: String(api), options });
        const impl = mocks.googleapis[api];
        if (typeof impl !== 'function') throw notMocked(`google.${String(api)}`);
        return impl(options);
      };
    },
  }),
}));

const stubExports = (request, registry, callsKey) => overrideModule(request, () => {
  const real = backendRequire(request);
  const out = {};
  Object.keys(real).forEach((fn) => {
    out[fn] = (...args) => {
      mocks[callsKey].push({ fn, args });
      const impl = mocks[registry][fn];
      if (typeof impl !== 'function') return Promise.reject(notMocked(`${request}.${fn}`));
      return impl(...args);
    };
  });
  return out;
});
stubExports('./services/emailService', 'email', 'emailCalls');
stubExports('./utility', 'utility', 'utilityCalls');

// Token verification + service-account token minting.
const { OAuth2Client, GoogleAuth } = backendRequire('google-auth-library');
OAuth2Client.prototype.getTokenInfo = async function getTokenInfo(token) {
  if (token === 'invalid-token') throw new Error('invalid_token');
  return { email: `${token}@test.dev`, sub: token, email_verified: true, scopes: [], expiry_date: Date.now() + 3600_000 };
};
GoogleAuth.prototype.getAccessToken = async function getAccessToken() { return 'sa-token'; };

// configData.json reads.
const realReadFile = fsModule.promises.readFile.bind(fsModule.promises);
fsModule.promises.readFile = async (file, ...rest) => {
  if (path.resolve(String(file)) === CONFIG_PATH) {
    const cfg = mocks.config;
    if (cfg instanceof Error) throw cfg;
    return typeof cfg === 'string' ? cfg : JSON.stringify(cfg ?? {});
  }
  return realReadFile(file, ...rest);
};

// Keep test output readable (routes log heavily). Set SERVER_TEST_VERBOSE=1 to see logs.
if (!process.env.SERVER_TEST_VERBOSE) {
  console.log = () => {};
  console.info = () => {};
  console.warn = () => {};
  console.error = () => {};
}

// ---------------------------------------------------------------------------
// App + HTTP helper
// ---------------------------------------------------------------------------
const app = backendRequire('./server.js');
let server = null;
let baseUrl = '';

async function startServer() {
  if (server) return;
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
}

async function stopServer() {
  if (!server) return;
  await new Promise((resolve) => server.close(resolve));
  server = null;
}

let tokenCounter = 0;
/** A token unused so far (so per-user caches in server.js never leak between tests). */
const freshToken = () => `tok-${process.pid}-${++tokenCounter}`;

/**
 * Perform an HTTP request against the app.
 * opts: { body, query, token (default: fresh; null = no Authorization header), headers }
 * Returns { status, headers, body, text }.
 */
async function api(method, urlPath, opts = {}) {
  await startServer();
  const url = new URL(urlPath, baseUrl);
  Object.entries(opts.query || {}).forEach(([k, v]) => {
    if (v !== undefined) url.searchParams.set(k, String(v));
  });
  const token = opts.token === undefined ? freshToken() : opts.token;
  const headers = { ...(opts.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (opts.body !== undefined) {
    headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
  }
  const res = await fetch(url, { method: method.toUpperCase(), headers, body, redirect: 'manual' });
  const text = await res.text();
  let parsed = text;
  try { parsed = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  return { status: res.status, headers: Object.fromEntries(res.headers.entries()), body: parsed, text };
}

/** Temporarily set env vars; returns a restore function. */
function setEnv(vars) {
  const previous = {};
  Object.entries(vars).forEach(([k, v]) => {
    previous[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  });
  return () => Object.entries(previous).forEach(([k, v]) => {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  });
}

/** SDK calls made to `client.method` in the current test. */
const sdkCallsTo = (client, method) => mocks.sdkCalls.filter((c) => c.client === client && c.method === method);
/** axios calls whose URL contains / matches `pattern`. */
const axiosCallsTo = (pattern, method) => mocks.axios.calls.filter((c) =>
  (pattern instanceof RegExp ? pattern.test(c.url) : String(c.url).includes(pattern))
  && (!method || c.method === method.toLowerCase()));

// ===========================================================================
// Part 2 - tests
// ===========================================================================
const { describe, it, beforeEach, afterEach, after } = require('node:test');
const assert = require('node:assert/strict');

after(() => stopServer());
beforeEach(() => resetMocks());

// ===========================================================================
// core
// ===========================================================================
describe('Core: middleware, health, SPA fallback, entries & aspects', () => {
  beforeEach(() => resetMocks());

  // protos.google.cloud.dataplex.v1.EntryView values
  const VIEW_BASIC = 1;
  const VIEW_ALL = 4;
  const NO_STORE = 'no-store, no-cache, must-revalidate, max-age=0';
  const ENTRY = 'projects/core-p1/locations/us/entryGroups/@bigquery/entries/bigquery.googleapis.com/projects/core-p1/datasets/d/tables/t';

  const catalogInstances = () => mocks.sdkInstances.filter((i) => i.client === 'CatalogServiceClient');
  const lastCatalogAuth = () => catalogInstances().at(-1).options.auth;

  const GENERIC = {
    403: 'Permission Denied: The service account does not have the necessary permissions to perform this action.',
    401: 'Unauthorized: Authentication is required and has failed or has not yet been provided.',
    404: 'Resource Not Found: The specified resource could not be found.',
    400: 'Bad Request: The request was invalid or cannot be served.',
    500: 'An internal server error occurred.',
  };
  const assertMapped = (r, status, details) => {
    assert.equal(r.status, status);
    assert.equal(r.body.error, GENERIC[status]);
    if (details !== undefined) assert.equal(r.body.details, details);
  };

  // -------------------------------------------------------------------------
  describe('auth middleware on /api', () => {
    it('401 when Authorization header is missing', async () => {
      const r = await api('GET', '/api/v1/aspect-types', { token: null });
      assert.equal(r.status, 401);
      assert.deepEqual(r.body, { error: 'Unauthorized', message: 'Missing Bearer access token in the Authorization header.' });
      assert.equal(mocks.sdkCalls.length, 0);
    });

    it('401 when the scheme is not Bearer', async () => {
      const r = await api('GET', '/api/v1/aspect-types', { token: null, headers: { Authorization: 'Basic abc' } });
      assert.equal(r.status, 401);
      assert.equal(r.body.message, 'Missing Bearer access token in the Authorization header.');
    });

    it('401 when the token fails verification', async () => {
      const r = await api('GET', '/api/v1/aspect-types', { token: 'invalid-token' });
      assert.equal(r.status, 401);
      assert.deepEqual(r.body, { error: 'Unauthorized', message: 'Invalid or expired Google access token.' });
      assert.equal(mocks.sdkCalls.length, 0);
    });

    it('/api/health is public (also with trailing slash and query)', async () => {
      for (const p of ['/api/health', '/api/health/', '/api/health?x=1']) {
        const r = await api('GET', p, { token: null });
        assert.equal(r.status, 200, p);
        assert.equal(r.text, 'API is running!');
      }
    });

    it('/api/access-request/health is public and returns service info', async () => {
      const r = await api('GET', '/api/access-request/health', { token: null });
      assert.equal(r.status, 200);
      assert.equal(r.body.success, true);
      assert.equal(r.body.message, 'Access request service is healthy');
      assert.equal(r.body.service, 'email-service');
      assert.equal(r.body.version, '1.0.0');
      assert.ok(!Number.isNaN(Date.parse(r.body.timestamp)));
    });

    it('health endpoints also work with a token', async () => {
      const r = await api('GET', '/api/health');
      assert.equal(r.status, 200);
      assert.equal(r.text, 'API is running!');
    });

    it('OPTIONS preflight on /api passes without a token (handled by CORS)', async () => {
      const r = await api('OPTIONS', '/api/v1/search', { token: null });
      assert.equal(r.status, 204);
    });

    it('non-/api paths do not require auth', async () => {
      const r = await api('GET', '/home', { token: null });
      assert.notEqual(r.status, 401);
    });
  });

  // -------------------------------------------------------------------------
  describe('CORS + JSON parsing middleware', () => {
    it('echoes an origin whose hostname matches the Host header', async () => {
      const r = await api('GET', '/api/health', { token: null, headers: { Origin: 'http://127.0.0.1:5173' } });
      assert.equal(r.status, 200);
      assert.equal(r.headers['access-control-allow-origin'], 'http://127.0.0.1:5173');
      assert.equal(r.headers['access-control-allow-credentials'], 'true');
    });

    it('no Origin header -> request allowed', async () => {
      const r = await api('GET', '/api/health', { token: null });
      assert.equal(r.status, 200);
      assert.equal(r.headers['access-control-allow-credentials'], 'true');
    });

    it('rejects a foreign origin with 500 (CORS unauthorized error)', async () => {
      const r = await api('GET', '/api/health', { token: null, headers: { Origin: 'http://evil.example.com' } });
      assert.equal(r.status, 500);
      assert.match(r.text, /CORS unauthorized/);
      assert.equal(r.headers['access-control-allow-origin'], undefined);
    });

    it('a malformed Origin header causes a 500 (new URL throws)', async () => {
      const r = await api('GET', '/api/health', { token: null, headers: { Origin: 'not-a-url' } });
      assert.equal(r.status, 500);
    });

    it('preflight from an allowed origin returns CORS headers', async () => {
      const r = await api('OPTIONS', '/api/v1/search', {
        token: null,
        headers: { Origin: 'http://127.0.0.1:3000', 'Access-Control-Request-Method': 'POST' },
      });
      assert.equal(r.status, 204);
      assert.equal(r.headers['access-control-allow-origin'], 'http://127.0.0.1:3000');
      assert.match(r.headers['access-control-allow-methods'], /POST/);
    });

    it('malformed JSON body -> 400 from express.json (before auth runs)', async () => {
      const r = await api('POST', '/api/v1/search', { token: null, body: '{bad json' });
      assert.equal(r.status, 400);
      assert.equal(mocks.sdkCalls.length, 0);
    });
  });

  // -------------------------------------------------------------------------
  describe('static files, redirect and SPA fallback', () => {
    it('GET / redirects to /home', async () => {
      const r = await api('GET', '/', { token: null });
      assert.equal(r.status, 302);
      assert.equal(r.headers.location, '/home');
    });

    it('missing file with an extension -> 404 "Not found" with no-store headers', async () => {
      const r = await api('GET', '/assets/app-abcdefgh.js', { token: null });
      assert.equal(r.status, 404);
      assert.equal(r.text, 'Not found');
      assert.equal(r.headers['cache-control'], NO_STORE);
      assert.equal(r.headers.pragma, 'no-cache');
      assert.equal(r.headers.expires, '0');
    });

    it('HEAD on a missing file -> 404', async () => {
      const r = await api('HEAD', '/favicon.ico', { token: null });
      assert.equal(r.status, 404);
      assert.equal(r.headers['cache-control'], NO_STORE);
    });

    it('POST to a path with an extension is not intercepted (express 404)', async () => {
      const r = await api('POST', '/missing.js', { token: null });
      assert.equal(r.status, 404);
      assert.match(r.text, /Cannot POST \/missing\.js/);
    });

    it('/api/ paths with an extension skip the static 404 middleware (auth applies)', async () => {
      const r = await api('GET', '/api/thing.json', { token: null });
      assert.equal(r.status, 401);
    });

    it('SPA catch-all: dist/index.html absent in backend -> 404 from sendFile', async () => {
      // dist/ is only present in the built container; in the repo sendFile fails with ENOENT.
      const r = await api('GET', '/home', { token: null });
      assert.equal(r.status, 404);
      assert.match(r.text, /ENOENT|Not Found/i);
    });

    it('SPA catch-all handles nested client routes too', async () => {
      const r = await api('GET', '/search/results/abc', { token: null });
      assert.equal(r.status, 404);
    });

    it('unknown /api route with token falls through to the SPA catch-all', async () => {
      const r = await api('GET', '/api/v1/does-not-exist');
      assert.equal(r.status, 404);
    });
  });

  // -------------------------------------------------------------------------
  describe('checkErrorAndSendResponse mapping (via GET /api/v1/aspect-types)', () => {
    const cases = [
      ['code 403', Object.assign(new Error('nope'), { code: 403 }), 403],
      ['PERMISSION_DENIED in message', grpcError(7, '7 PERMISSION_DENIED: denied'), 403],
      ['errors[0].reason FORBIDDEN', Object.assign(new Error('x'), { errors: [{ reason: 'FORBIDDEN' }] }), 403],
      ['code 401', Object.assign(new Error('x'), { code: 401 }), 401],
      ['unauthorized in message', new Error('Request is Unauthorized'), 401],
      ['errors[0].reason UNAUTHENTICATED', Object.assign(new Error('x'), { errors: [{ reason: 'UNAUTHENTICATED' }] }), 401],
      ['code 404', Object.assign(new Error('x'), { code: 404 }), 404],
      ['gRPC NOT_FOUND code 5', grpcError(5, 'missing'), 404],
      ['"5 NOT_FOUND:" in message', new Error('5 NOT_FOUND: missing'), 404],
      ['"not found" in message', new Error('Entry not found'), 404],
      ['"notfound" in message', new Error('notFound: entry'), 404],
      ['"not found" inside a word does not match', new Error('xnot foundx'), 500],
      ['axios response.status 404', httpError(404, 'gone upstream'), 404],
      ['gRPC PERMISSION_DENIED code 7 (no text)', grpcError(7, 'denied'), 403],
      ['axios response.status 403', httpError(403, 'forbidden upstream'), 403],
      ['axios response.status 400', httpError(400, 'bad upstream'), 400],
      ['axios response.status 401 (deliberately NOT 401)', httpError(401, 'upstream creds'), 500],
      ['axios response.status 500', httpError(500, 'upstream down'), 500],
      ['code 400', Object.assign(new Error('x'), { code: 400 }), 400],
      ['errors[0].reason badRequest', Object.assign(new Error('x'), { errors: [{ reason: 'badRequest' }] }), 400],
      ['anything else', new Error('boom'), 500],
    ];
    for (const [name, err, status] of cases) {
      it(`${name} -> ${status}`, async () => {
        mocks.sdk.CatalogServiceClient.listAspectTypes = async () => { throw err; };
        const r = await api('GET', '/api/v1/aspect-types');
        assertMapped(r, status, err.message);
      });
    }

    it('axios 401 with an "unauthorized" message still maps to 401 (message rule)', async () => {
      mocks.sdk.CatalogServiceClient.listAspectTypes = async () => { throw httpError(401, 'Unauthorized upstream'); };
      assertMapped(await api('GET', '/api/v1/aspect-types'), 401, 'Unauthorized upstream');
    });

    it('error without a message (non-403) -> 500 JSON with empty details', async () => {
      mocks.sdk.CatalogServiceClient.listAspectTypes = async () => { throw { code: 500 }; };
      assertMapped(await api('GET', '/api/v1/aspect-types'), 500, '');
    });

    it('null / undefined rejection -> 500 JSON with empty details', async () => {
      for (const value of [null, undefined]) {
        mocks.sdk.CatalogServiceClient.listAspectTypes = () => Promise.reject(value);
        assertMapped(await api('GET', '/api/v1/aspect-types'), 500, '');
      }
    });

    it('string rejection -> details is the string (and is pattern-matched)', async () => {
      mocks.sdk.CatalogServiceClient.listAspectTypes = () => Promise.reject('plain failure');
      assertMapped(await api('GET', '/api/v1/aspect-types'), 500, 'plain failure');
      mocks.sdk.CatalogServiceClient.listAspectTypes = () => Promise.reject('PERMISSION_DENIED: str');
      assertMapped(await api('GET', '/api/v1/aspect-types'), 403, 'PERMISSION_DENIED: str');
    });

    it('message-less gRPC code 5 -> 404 with empty details', async () => {
      mocks.sdk.CatalogServiceClient.listAspectTypes = async () => { throw { code: 5 }; };
      assertMapped(await api('GET', '/api/v1/aspect-types'), 404, '');
    });

    it('error without a message but code 403 still maps to 403', async () => {
      mocks.sdk.CatalogServiceClient.listAspectTypes = async () => { throw { code: 403 }; };
      const r = await api('GET', '/api/v1/aspect-types');
      assert.equal(r.status, 403);
      assert.equal(r.body.error, GENERIC[403]);
    });
  });

  // -------------------------------------------------------------------------
  describe('POST /api/v1/check-permissions', () => {
    const setupCrm = (impl) => {
      const calls = [];
      mocks.googleapis.cloudresourcemanager = () => ({
        projects: {
          testIamPermissions: async (args) => { calls.push(args); return impl(args); },
        },
      });
      return calls;
    };

    it('all permissions granted', async () => {
      const calls = setupCrm(() => ({ data: { permissions: ['a.b', 'c.d'] } }));
      const token = freshToken();
      const r = await api('POST', '/api/v1/check-permissions', { token, body: { permissions: ['a.b', 'c.d'] } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, {
        hasPermission: true,
        grantedPermissions: ['a.b', 'c.d'],
        missingPermissions: [],
        message: 'User has all required permissions on project test-project.',
      });
      assert.deepEqual(calls, [{ resource: 'test-project', requestBody: { permissions: ['a.b', 'c.d'] } }]);
      const opts = mocks.googleapisCalls[0];
      assert.equal(opts.api, 'cloudresourcemanager');
      assert.equal(opts.options.version, 'v1');
      assert.equal(opts.options.auth.token, token);
    });

    it('some permissions missing', async () => {
      setupCrm(() => ({ data: { permissions: ['a.b'] } }));
      const r = await api('POST', '/api/v1/check-permissions', { body: { permissions: ['a.b', 'c.d', 'e.f'] } });
      assert.equal(r.status, 200);
      assert.equal(r.body.hasPermission, false);
      assert.deepEqual(r.body.grantedPermissions, ['a.b']);
      assert.deepEqual(r.body.missingPermissions, ['c.d', 'e.f']);
      assert.equal(r.body.message, 'User is missing 2 permission(s) on project test-project.');
    });

    it('no permissions in response -> all missing', async () => {
      setupCrm(() => ({ data: {} }));
      const r = await api('POST', '/api/v1/check-permissions', { body: { permissions: ['a.b'] } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.grantedPermissions, []);
      assert.deepEqual(r.body.missingPermissions, ['a.b']);
      assert.equal(r.body.hasPermission, false);
    });

    it('uses GOOGLE_CLOUD_PROJECT_ID as the resource', async () => {
      const restore = setEnv({ GOOGLE_CLOUD_PROJECT_ID: 'core-other-proj' });
      try {
        const calls = setupCrm(() => ({ data: { permissions: ['x'] } }));
        const r = await api('POST', '/api/v1/check-permissions', { body: { permissions: ['x'] } });
        assert.equal(r.status, 200);
        assert.equal(calls[0].resource, 'core-other-proj');
        assert.match(r.body.message, /core-other-proj/);
      } finally { restore(); }
    });

    it('service-account mode uses the service-account auth', async () => {
      const restore = setEnv({ IS_SERVICE_ACCOUNT: 'true' });
      try {
        setupCrm(() => ({ data: { permissions: ['x'] } }));
        const r = await api('POST', '/api/v1/check-permissions', { body: { permissions: ['x'] } });
        assert.equal(r.status, 200);
        const auth = mocks.googleapisCalls[0].options.auth;
        assert.equal(auth.token, undefined);
        assert.equal(auth.constructor.name, 'GoogleAuth');
      } finally { restore(); }
    });

    for (const [name, env] of [['unset', undefined], ['blank', '   ']]) {
      it(`400 when GOOGLE_CLOUD_PROJECT_ID is ${name}`, async () => {
        const restore = setEnv({ GOOGLE_CLOUD_PROJECT_ID: env });
        try {
          const r = await api('POST', '/api/v1/check-permissions', { body: { permissions: ['x'] } });
          assert.equal(r.status, 400);
          assert.deepEqual(r.body, { error: 'projectId is required and must be a non-empty string.' });
        } finally { restore(); }
      });
    }

    for (const [name, permissions] of [
      ['missing', undefined], ['not an array', 'a.b'], ['empty', []], ['non-string item', ['a', 3]], ['blank item', ['a', '  ']],
    ]) {
      it(`400 when permissions is ${name}`, async () => {
        const r = await api('POST', '/api/v1/check-permissions', { body: { permissions } });
        assert.equal(r.status, 400);
        assert.deepEqual(r.body, { error: 'permissions is required and must be a non-empty array of strings.' });
        assert.equal(mocks.googleapisCalls.length, 0);
      });
    }

    it('no request body at all -> 400 permissions validation error', async () => {
      const r = await api('POST', '/api/v1/check-permissions');
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { error: 'permissions is required and must be a non-empty array of strings.' });
      assert.equal(mocks.googleapisCalls.length, 0);
    });

    it('error code 403 -> route-specific 403', async () => {
      setupCrm(() => { throw Object.assign(new Error('denied'), { code: 403 }); });
      const r = await api('POST', '/api/v1/check-permissions', { body: { permissions: ['x'] } });
      assert.equal(r.status, 403);
      assert.deepEqual(r.body, { error: 'Permission Denied: Unable to test permissions for this project.', details: 'denied' });
    });

    it('errors[0].reason FORBIDDEN -> route-specific 403', async () => {
      setupCrm(() => { throw Object.assign(new Error('forb'), { errors: [{ reason: 'FORBIDDEN' }] }); });
      const r = await api('POST', '/api/v1/check-permissions', { body: { permissions: ['x'] } });
      assert.equal(r.status, 403);
      assert.equal(r.body.error, 'Permission Denied: Unable to test permissions for this project.');
    });

    it('PERMISSION_DENIED message only -> generic 403 via mapper', async () => {
      setupCrm(() => { throw new Error('PERMISSION_DENIED: x'); });
      const r = await api('POST', '/api/v1/check-permissions', { body: { permissions: ['x'] } });
      assertMapped(r, 403, 'PERMISSION_DENIED: x');
    });

    it('401 and 500 via mapper', async () => {
      setupCrm(() => { throw Object.assign(new Error('auth'), { code: 401 }); });
      assertMapped(await api('POST', '/api/v1/check-permissions', { body: { permissions: ['x'] } }), 401, 'auth');
      setupCrm(() => { throw new Error('boom'); });
      assertMapped(await api('POST', '/api/v1/check-permissions', { body: { permissions: ['x'] } }), 500, 'boom');
    });
  });

  // -------------------------------------------------------------------------
  describe('POST /api/v1/search', () => {
    it('happy path with defaults', async () => {
      mocks.sdk.CatalogServiceClient.searchEntries = async () => [[{ id: 1 }], { pageToken: 'n' }, { nextPageToken: 'n', totalSize: 1 }];
      const token = freshToken();
      const r = await api('POST', '/api/v1/search', { token, body: { query: 'type=TABLE' } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { data: [{ id: 1 }], requestData: { pageToken: 'n' }, results: { nextPageToken: 'n', totalSize: 1 } });
      const [call] = sdkCallsTo('CatalogServiceClient', 'searchEntries');
      assert.deepEqual(call.args, [
        { name: 'projects/test-project/locations/global', query: 'type=TABLE', pageSize: 20, pageToken: '', orderBy: '' },
        { autoPaginate: false },
      ]);
      assert.equal(lastCatalogAuth().token, token);
    });

    it('passes pageSize, pageToken, orderBy and env location', async () => {
      const restore = setEnv({ GCP_LOCATION: 'us-central1', GOOGLE_CLOUD_PROJECT_ID: 'core-search-proj' });
      try {
        mocks.sdk.CatalogServiceClient.searchEntries = async () => [[], null, {}];
        const r = await api('POST', '/api/v1/search', { body: { query: 'q', pageSize: 5, pageToken: 'tok', orderBy: 'relevance' } });
        assert.equal(r.status, 200);
        assert.deepEqual(r.body, { data: [], requestData: null, results: {} });
        assert.deepEqual(sdkCallsTo('CatalogServiceClient', 'searchEntries')[0].args[0], {
          name: 'projects/core-search-proj/locations/us-central1', query: 'q', pageSize: 5, pageToken: 'tok', orderBy: 'relevance',
        });
      } finally { restore(); }
    });

    it('400 when query is missing or empty', async () => {
      for (const body of [{}, { query: '' }]) {
        const r = await api('POST', '/api/v1/search', { body });
        assert.equal(r.status, 400);
        assert.deepEqual(r.body, { message: 'Bad Request: A "query" field is required in the request body.' });
      }
      assert.equal(mocks.sdkCalls.length, 0);
    });

    it('500 config error when project or location env is missing', async () => {
      for (const vars of [{ GOOGLE_CLOUD_PROJECT_ID: undefined }, { GCP_LOCATION: undefined }]) {
        const restore = setEnv(vars);
        try {
          const r = await api('POST', '/api/v1/search', { body: { query: 'q' } });
          assert.equal(r.status, 500);
          assert.match(r.body.message, /Server Configuration Error/);
        } finally { restore(); }
      }
      assert.equal(sdkCallsTo('CatalogServiceClient', 'searchEntries').length, 0);
    });

    it('service-account mode passes GoogleAuth to the client', async () => {
      const restore = setEnv({ IS_SERVICE_ACCOUNT: 'true' });
      try {
        mocks.sdk.CatalogServiceClient.searchEntries = async () => [[], {}, {}];
        const r = await api('POST', '/api/v1/search', { body: { query: 'q' } });
        assert.equal(r.status, 200);
        assert.equal(lastCatalogAuth().constructor.name, 'GoogleAuth');
      } finally { restore(); }
    });

    it('maps SDK errors', async () => {
      mocks.sdk.CatalogServiceClient.searchEntries = async () => { throw grpcError(7, 'PERMISSION_DENIED: no'); };
      assertMapped(await api('POST', '/api/v1/search', { body: { query: 'q' } }), 403, 'PERMISSION_DENIED: no');
      mocks.sdk.CatalogServiceClient.searchEntries = async () => { throw grpcError(400, 'bad query'); };
      assertMapped(await api('POST', '/api/v1/search', { body: { query: 'q' } }), 400, 'bad query');
      mocks.sdk.CatalogServiceClient.searchEntries = async () => { throw new Error('boom'); };
      assertMapped(await api('POST', '/api/v1/search', { body: { query: 'q' } }), 500, 'boom');
    });

    it('no request body -> 400 (query required)', async () => {
      const r = await api('POST', '/api/v1/search');
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { message: 'Bad Request: A "query" field is required in the request body.' });
      assert.equal(mocks.sdkCalls.length, 0);
    });
  });

  // -------------------------------------------------------------------------
  describe('POST /api/v1/aspects', () => {
    it('returns the entry aspects', async () => {
      const aspects = { 'p.global.schema': { data: { fields: [] } } };
      mocks.sdk.CatalogServiceClient.getEntry = async () => [{ name: ENTRY, aspects }];
      const token = freshToken();
      const r = await api('POST', '/api/v1/aspects', { token, body: { entryName: ENTRY } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, aspects);
      assert.deepEqual(sdkCallsTo('CatalogServiceClient', 'getEntry')[0].args, [{ name: ENTRY, view: 'FULL' }]);
      assert.equal(lastCatalogAuth().token, token);
    });

    it('returns {} when the entry has no aspects', async () => {
      mocks.sdk.CatalogServiceClient.getEntry = async () => [{ name: ENTRY }];
      const r = await api('POST', '/api/v1/aspects', { body: { entryName: ENTRY } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, {});
    });

    it('missing entryName (or no body) -> 400 via sendBadRequest', async () => {
      const msg = 'An "entryName" field is required in the request body.';
      for (const body of [{}, undefined]) {
        const r = await api('POST', '/api/v1/aspects', { body });
        assert.equal(r.status, 400);
        assert.deepEqual(r.body, { error: GENERIC[400], message: msg, details: msg });
      }
      assert.equal(mocks.sdkCalls.length, 0);
    });

    it('maps SDK errors', async () => {
      mocks.sdk.CatalogServiceClient.getEntry = async () => { throw Object.assign(new Error('gone'), { code: 404 }); };
      assertMapped(await api('POST', '/api/v1/aspects', { body: { entryName: ENTRY } }), 404, 'gone');
      mocks.sdk.CatalogServiceClient.getEntry = async () => { throw grpcError(7, 'PERMISSION_DENIED'); };
      assertMapped(await api('POST', '/api/v1/aspects', { body: { entryName: ENTRY } }), 403);
    });

    it('undefined entry -> TypeError mapped to 500', async () => {
      mocks.sdk.CatalogServiceClient.getEntry = async () => [undefined];
      const r = await api('POST', '/api/v1/aspects', { body: { entryName: ENTRY } });
      assertMapped(r, 500);
      assert.match(r.body.details, /Cannot read properties of undefined/);
    });
  });

  // -------------------------------------------------------------------------
  describe('POST /api/v1/batch-entry-aspects', () => {
    it('returns aspects per entry, {} for none, null for failures', async () => {
      mocks.sdk.CatalogServiceClient.getEntry = async ({ name }) => {
        if (name === 'e1') return [{ aspects: { a: { data: 1 } } }];
        if (name === 'e2') return [{}];
        throw grpcError(7, 'PERMISSION_DENIED');
      };
      const token = freshToken();
      const r = await api('POST', '/api/v1/batch-entry-aspects', { token, body: { entryNames: ['e1', 'e2', 'e3'] } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { e1: { a: { data: 1 } }, e2: {}, e3: null });
      assert.deepEqual(sdkCallsTo('CatalogServiceClient', 'getEntry').map((c) => c.args[0]), [
        { name: 'e1', view: VIEW_ALL }, { name: 'e2', view: VIEW_ALL }, { name: 'e3', view: VIEW_ALL },
      ]);
      assert.equal(lastCatalogAuth().token, token);
    });

    it('empty result value -> {}', async () => {
      mocks.sdk.CatalogServiceClient.getEntry = async () => undefined;
      const r = await api('POST', '/api/v1/batch-entry-aspects', { body: { entryNames: ['e1'] } });
      assert.deepEqual(r.body, { e1: {} });
    });

    it('empty array -> {} without SDK calls', async () => {
      const r = await api('POST', '/api/v1/batch-entry-aspects', { body: { entryNames: [] } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, {});
      assert.equal(sdkCallsTo('CatalogServiceClient', 'getEntry').length, 0);
    });

    it('missing / non-array entryNames -> 400 via sendBadRequest', async () => {
      const msg = 'An "entryNames" field (array of strings) is required.';
      for (const body of [{}, { entryNames: 'e1' }, undefined]) {
        const r = await api('POST', '/api/v1/batch-entry-aspects', { body });
        assert.equal(r.status, 400);
        assert.deepEqual(r.body, { error: GENERIC[400], message: msg, details: msg });
      }
      assert.equal(mocks.sdkCalls.length, 0);
    });

    it('synchronous SDK throw hits the outer catch and is mapped', async () => {
      mocks.sdk.CatalogServiceClient.getEntry = () => { throw Object.assign(new Error('sync'), { code: 403 }); };
      assertMapped(await api('POST', '/api/v1/batch-entry-aspects', { body: { entryNames: ['e1'] } }), 403, 'sync');
    });
  });

  // -------------------------------------------------------------------------
  describe('POST /api/v1/batch-aspects', () => {
    it('maps aspect types to their record field names', async () => {
      mocks.sdk.CatalogServiceClient.getAspectType = async ({ name }) => {
        if (name === 'at1') return [{ displayName: 'Schema', metadataTemplate: { recordFields: [{ name: 'f1' }, { name: 'f2' }] } }];
        if (name === 'at2') return [{ metadataTemplate: { recordFields: [{ name: 'g' }] } }];
        return [{ displayName: 'NoTemplate' }];
      };
      const token = freshToken();
      const r = await api('POST', '/api/v1/batch-aspects', { token, body: { entryNames: ['at1', 'at2', 'at3'] } });
      assert.equal(r.status, 200);
      // NoTemplate maps to undefined and is dropped by JSON serialisation.
      assert.deepEqual(r.body, { Schema: ['f1', 'f2'], at2: ['g'] });
      assert.deepEqual(sdkCallsTo('CatalogServiceClient', 'getAspectType').map((c) => c.args), [[{ name: 'at1' }], [{ name: 'at2' }], [{ name: 'at3' }]]);
      assert.equal(lastCatalogAuth().token, token);
    });

    it('empty array -> {}', async () => {
      const r = await api('POST', '/api/v1/batch-aspects', { body: { entryNames: [] } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, {});
    });

    it('any failure fails the whole batch (mapped)', async () => {
      mocks.sdk.CatalogServiceClient.getAspectType = async ({ name }) => {
        if (name === 'bad') throw grpcError(7, 'PERMISSION_DENIED: at');
        return [{ displayName: 'ok' }];
      };
      assertMapped(await api('POST', '/api/v1/batch-aspects', { body: { entryNames: ['ok', 'bad'] } }), 403, 'PERMISSION_DENIED: at');
      mocks.sdk.CatalogServiceClient.getAspectType = async () => { throw new Error('boom'); };
      assertMapped(await api('POST', '/api/v1/batch-aspects', { body: { entryNames: ['x'] } }), 500, 'boom');
    });

    it('missing / non-array entryNames -> 400 via sendBadRequest', async () => {
      const msg = 'An "entryNames" field (array of strings) is required.';
      for (const body of [{}, { entryNames: { a: 1 } }, undefined]) {
        const r = await api('POST', '/api/v1/batch-aspects', { body });
        assert.equal(r.status, 400);
        assert.deepEqual(r.body, { error: GENERIC[400], message: msg, details: msg });
      }
      assert.equal(mocks.sdkCalls.length, 0);
    });
  });

  // -------------------------------------------------------------------------
  for (const [route, method] of [
    ['/api/v1/aspect-types', 'listAspectTypes'],
    ['/api/v1/entry-list', 'listEntries'],
    ['/api/v1/entry-types', 'listEntryTypes'],
  ]) {
    describe(`GET ${route}`, () => {
      it('returns the first element of the SDK result', async () => {
        mocks.sdk.CatalogServiceClient[method] = async () => [[{ name: 'x1' }, { name: 'x2' }], null, {}];
        const token = freshToken();
        const r = await api('GET', route, { token });
        assert.equal(r.status, 200);
        assert.deepEqual(r.body, [{ name: 'x1' }, { name: 'x2' }]);
        assert.deepEqual(sdkCallsTo('CatalogServiceClient', method)[0].args, [{ parent: 'projects/test-project/locations/global' }]);
        assert.equal(lastCatalogAuth().token, token);
      });

      it('uses env project/location for parent', async () => {
        const restore = setEnv({ GOOGLE_CLOUD_PROJECT_ID: 'core-list-proj', GCP_LOCATION: 'europe-west1' });
        try {
          mocks.sdk.CatalogServiceClient[method] = async () => [[]];
          const r = await api('GET', route);
          assert.equal(r.status, 200);
          assert.deepEqual(r.body, []);
          assert.deepEqual(sdkCallsTo('CatalogServiceClient', method)[0].args[0], { parent: 'projects/core-list-proj/locations/europe-west1' });
        } finally { restore(); }
      });

      it('500 config error when env is missing', async () => {
        for (const vars of [{ GOOGLE_CLOUD_PROJECT_ID: undefined }, { GCP_LOCATION: undefined }]) {
          const restore = setEnv(vars);
          try {
            const r = await api('GET', route);
            assert.equal(r.status, 500);
            assert.equal(r.body.message, 'Server Configuration Error: GOOGLE_CLOUD_PROJECT_ID and GCP_LOCATION must be set in the .env file.');
          } finally { restore(); }
        }
        assert.equal(sdkCallsTo('CatalogServiceClient', method).length, 0);
      });

      it('service-account mode', async () => {
        const restore = setEnv({ IS_SERVICE_ACCOUNT: 'true' });
        try {
          mocks.sdk.CatalogServiceClient[method] = async () => [[]];
          const r = await api('GET', route);
          assert.equal(r.status, 200);
          assert.equal(lastCatalogAuth().constructor.name, 'GoogleAuth');
        } finally { restore(); }
      });

      it('maps SDK errors (403/401/500)', async () => {
        mocks.sdk.CatalogServiceClient[method] = async () => { throw grpcError(7, 'PERMISSION_DENIED: list'); };
        assertMapped(await api('GET', route), 403, 'PERMISSION_DENIED: list');
        mocks.sdk.CatalogServiceClient[method] = async () => { throw Object.assign(new Error('a'), { code: 401 }); };
        assertMapped(await api('GET', route), 401, 'a');
        mocks.sdk.CatalogServiceClient[method] = async () => { throw new Error('boom'); };
        assertMapped(await api('GET', route), 500, 'boom');
      });
    });
  }

  // -------------------------------------------------------------------------
  describe('GET /api/v1/get-entry', () => {
    it('returns the entry fetched with EntryView.ALL', async () => {
      mocks.sdk.CatalogServiceClient.getEntry = async () => [{ name: ENTRY, entryType: 't' }];
      const token = freshToken();
      const r = await api('GET', '/api/v1/get-entry', { token, query: { entryName: ENTRY } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { name: ENTRY, entryType: 't' });
      assert.deepEqual(sdkCallsTo('CatalogServiceClient', 'getEntry')[0].args, [{ name: ENTRY, view: VIEW_ALL }]);
      assert.equal(lastCatalogAuth().token, token);
    });

    it('missing entryName -> 400 via sendBadRequest', async () => {
      const r = await api('GET', '/api/v1/get-entry');
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { error: GENERIC[400], message: 'Entry name is required', details: 'Entry name is required' });
      assert.equal(sdkCallsTo('CatalogServiceClient', 'getEntry').length, 0);
    });

    it('maps SDK errors', async () => {
      mocks.sdk.CatalogServiceClient.getEntry = async () => { throw Object.assign(new Error('nf'), { code: 404 }); };
      assertMapped(await api('GET', '/api/v1/get-entry', { query: { entryName: ENTRY } }), 404, 'nf');
      mocks.sdk.CatalogServiceClient.getEntry = async () => { throw grpcError(7, 'PERMISSION_DENIED'); };
      assertMapped(await api('GET', '/api/v1/get-entry', { query: { entryName: ENTRY } }), 403);
    });
  });

  // -------------------------------------------------------------------------
  describe('GET /api/v1/check-entry-access', () => {
    it('returns accessible + name + entryType using EntryView.BASIC', async () => {
      mocks.sdk.CatalogServiceClient.getEntry = async () => [{ name: ENTRY, entryType: 'projects/x/entryTypes/table', aspects: { big: 1 } }];
      const token = freshToken();
      const r = await api('GET', '/api/v1/check-entry-access', { token, query: { entryName: ENTRY } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { accessible: true, name: ENTRY, entryType: 'projects/x/entryTypes/table' });
      assert.deepEqual(sdkCallsTo('CatalogServiceClient', 'getEntry')[0].args, [{ name: ENTRY, view: VIEW_BASIC }]);
      assert.equal(lastCatalogAuth().token, token);
    });

    it('400 when entryName is missing', async () => {
      const r = await api('GET', '/api/v1/check-entry-access');
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { error: 'Entry name is required' });
    });

    it('permission denied -> 403', async () => {
      mocks.sdk.CatalogServiceClient.getEntry = async () => { throw grpcError(7, '7 PERMISSION_DENIED: no access'); };
      assertMapped(await api('GET', '/api/v1/check-entry-access', { query: { entryName: ENTRY } }), 403, '7 PERMISSION_DENIED: no access');
    });

    it('other errors -> 500', async () => {
      mocks.sdk.CatalogServiceClient.getEntry = async () => { throw new Error('boom'); };
      assertMapped(await api('GET', '/api/v1/check-entry-access', { query: { entryName: ENTRY } }), 500, 'boom');
    });
  });

  // -------------------------------------------------------------------------
  describe('GET /api/v1/get-entry-by-fqn', () => {
    const FQN = 'bigquery:core-p1.d.t';

    it('searches by FQN then fetches the first result', async () => {
      mocks.sdk.CatalogServiceClient.searchEntries = async () => [[{ dataplexEntry: { name: ENTRY } }, { dataplexEntry: { name: 'other' } }]];
      mocks.sdk.CatalogServiceClient.getEntry = async () => [{ name: ENTRY, aspects: {} }];
      const token = freshToken();
      const r = await api('GET', '/api/v1/get-entry-by-fqn', { token, query: { fqn: FQN } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { name: ENTRY, aspects: {} });
      assert.deepEqual(sdkCallsTo('CatalogServiceClient', 'searchEntries')[0].args, [{
        name: 'projects/test-project/locations/global', query: `fully_qualified_name=${FQN}`, pageSize: 10,
      }]);
      assert.deepEqual(sdkCallsTo('CatalogServiceClient', 'getEntry')[0].args, [{ name: ENTRY, view: VIEW_ALL }]);
      assert.equal(lastCatalogAuth().token, token);
    });

    it('missing fqn -> 400 via sendBadRequest (no SDK call)', async () => {
      const msg = 'An "fqn" query parameter is required.';
      const r = await api('GET', '/api/v1/get-entry-by-fqn');
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { error: GENERIC[400], message: msg, details: msg });
      assert.equal(mocks.sdkCalls.length, 0);
    });

    it('no search results -> 404 JSON (no getEntry call)', async () => {
      mocks.sdk.CatalogServiceClient.searchEntries = async () => [[]];
      const r = await api('GET', '/api/v1/get-entry-by-fqn', { query: { fqn: FQN } });
      assertMapped(r, 404, `No catalog entry found for fully qualified name "${FQN}".`);
      assert.equal(sdkCallsTo('CatalogServiceClient', 'getEntry').length, 0);
    });

    it('500 config error when env missing', async () => {
      const restore = setEnv({ GCP_LOCATION: undefined });
      try {
        const r = await api('GET', '/api/v1/get-entry-by-fqn', { query: { fqn: FQN } });
        assert.equal(r.status, 500);
        assert.match(r.body.message, /Server Configuration Error/);
      } finally { restore(); }
    });

    it('search error is mapped', async () => {
      mocks.sdk.CatalogServiceClient.searchEntries = async () => { throw grpcError(7, 'PERMISSION_DENIED: s'); };
      assertMapped(await api('GET', '/api/v1/get-entry-by-fqn', { query: { fqn: FQN } }), 403, 'PERMISSION_DENIED: s');
    });

    it('getEntry error is mapped', async () => {
      mocks.sdk.CatalogServiceClient.searchEntries = async () => [[{ dataplexEntry: { name: ENTRY } }]];
      mocks.sdk.CatalogServiceClient.getEntry = async () => { throw Object.assign(new Error('nf'), { code: 404 }); };
      assertMapped(await api('GET', '/api/v1/get-entry-by-fqn', { query: { fqn: FQN } }), 404, 'nf');
    });
  });

  // -------------------------------------------------------------------------
  describe('GET /api/v1/lookup-entry', () => {
    it('calls lookupEntry with location name + entry + EntryView.ALL', async () => {
      mocks.sdk.CatalogServiceClient.lookupEntry = async () => [{ name: ENTRY }];
      const token = freshToken();
      const r = await api('GET', '/api/v1/lookup-entry', { token, query: { entryName: ENTRY } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { name: ENTRY });
      assert.deepEqual(sdkCallsTo('CatalogServiceClient', 'lookupEntry')[0].args, [
        { name: 'projects/core-p1/locations/us', entry: ENTRY, view: VIEW_ALL },
      ]);
      assert.equal(lastCatalogAuth().token, token);
    });

    it('missing entryName -> 400 via sendBadRequest', async () => {
      const r = await api('GET', '/api/v1/lookup-entry');
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { error: GENERIC[400], message: 'Entry name is required', details: 'Entry name is required' });
      assert.equal(mocks.sdkCalls.length, 0);
    });

    it('malformed entryName (not projects/{p}/locations/{l}/entryGroups/...) -> 400', async () => {
      const msg = 'Entry name must be projects/{p}/locations/{l}/entryGroups/{g}/entries/{e}.';
      for (const entryName of ['just-a-name', 'projects/p/locations/us', 'projects/p/locations/us/entryGroups/', 'locations/us/entryGroups/g/entries/e']) {
        const r = await api('GET', '/api/v1/lookup-entry', { query: { entryName } });
        assert.equal(r.status, 400, entryName);
        assert.deepEqual(r.body, { error: GENERIC[400], message: msg, details: msg });
      }
      assert.equal(mocks.sdkCalls.length, 0);
    });

    it('maps SDK errors', async () => {
      mocks.sdk.CatalogServiceClient.lookupEntry = async () => { throw Object.assign(new Error('bad'), { code: 400 }); };
      assertMapped(await api('GET', '/api/v1/lookup-entry', { query: { entryName: ENTRY } }), 400, 'bad');
      mocks.sdk.CatalogServiceClient.lookupEntry = async () => { throw grpcError(7, 'PERMISSION_DENIED'); };
      assertMapped(await api('GET', '/api/v1/lookup-entry', { query: { entryName: ENTRY } }), 403);
    });
  });

  // -------------------------------------------------------------------------
  describe('GET /api/v1/lookup-entry-links', () => {
    const LINKS_URL = 'https://dataplex.googleapis.com/v1/projects/core-p1/locations/us:lookupEntryLinks';
    const link = (target, path) => ({
      name: `link-${target}-${path}`,
      entryReferences: [
        { name: ENTRY, type: 'SOURCE', ...(path ? { path } : {}) },
        ...(target ? [{ name: target, type: 'TARGET' }] : []),
      ],
    });

    it('happy path: dedupes targets, collects paths, fetches terms', async () => {
      const entryLinks = [
        link('term1', ''),
        link('term1', 'Schema.col_a'),
        link('term1', 'Schema.col_a'),
        link('term2', 'Schema.col_b'),
        link(null, 'Schema.x'),
        link('term3', 'Schema.col_c'),
      ];
      axiosRoutes([{ method: 'get', url: ':lookupEntryLinks', reply: { entryLinks } }]);
      mocks.sdk.CatalogServiceClient.getEntry = async ({ name }) => {
        if (name === 'term3') throw new Error('no access');
        return [{ name, entryType: 'glossary-term' }];
      };
      const token = freshToken();
      const r = await api('GET', '/api/v1/lookup-entry-links', { token, query: { entryName: ENTRY } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.entryLinks, entryLinks);
      assert.deepEqual(r.body.terms, [
        { name: 'term1', entryType: 'glossary-term', linkedPaths: ['Schema.col_a'] },
        { name: 'term2', entryType: 'glossary-term', linkedPaths: ['Schema.col_b'] },
      ]);
      const [call] = axiosCallsTo(':lookupEntryLinks', 'get');
      assert.equal(call.url, LINKS_URL);
      assert.deepEqual(call.params, {
        entry: ENTRY,
        entry_link_types: 'projects/dataplex-types/locations/global/entryLinkTypes/definition',
        entry_mode: 'SOURCE',
        page_size: 50,
      });
      assert.equal(call.headers.Authorization, `Bearer ${token}`);
      assert.equal(call.headers['Content-Type'], 'application/json');
      assert.deepEqual(sdkCallsTo('CatalogServiceClient', 'getEntry').map((c) => c.args[0]), [
        { name: 'term1', view: VIEW_ALL }, { name: 'term2', view: VIEW_ALL }, { name: 'term3', view: VIEW_ALL },
      ]);
      assert.equal(lastCatalogAuth().token, token);
    });

    it('target with no path anywhere gets empty linkedPaths', async () => {
      axiosRoutes([{ url: ':lookupEntryLinks', reply: { entryLinks: [link('t', '')] } }]);
      mocks.sdk.CatalogServiceClient.getEntry = async ({ name }) => [{ name }];
      const r = await api('GET', '/api/v1/lookup-entry-links', { query: { entryName: ENTRY } });
      assert.deepEqual(r.body.terms, [{ name: 't', linkedPaths: [] }]);
    });

    it('link with no entryReferences is ignored', async () => {
      axiosRoutes([{ url: ':lookupEntryLinks', reply: { entryLinks: [{ name: 'l' }] } }]);
      const r = await api('GET', '/api/v1/lookup-entry-links', { query: { entryName: ENTRY } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { entryLinks: [{ name: 'l' }], terms: [] });
      assert.equal(sdkCallsTo('CatalogServiceClient', 'getEntry').length, 0);
    });

    it('no entryLinks in response -> empty arrays', async () => {
      axiosRoutes([{ url: ':lookupEntryLinks', reply: {} }]);
      const r = await api('GET', '/api/v1/lookup-entry-links', { query: { entryName: ENTRY } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { entryLinks: [], terms: [] });
    });

    it('service-account mode uses the minted token', async () => {
      const restore = setEnv({ IS_SERVICE_ACCOUNT: 'true' });
      try {
        axiosRoutes([{ url: ':lookupEntryLinks', reply: { entryLinks: [] } }]);
        const r = await api('GET', '/api/v1/lookup-entry-links', { query: { entryName: ENTRY } });
        assert.equal(r.status, 200);
        assert.equal(mocks.axios.calls[0].headers.Authorization, 'Bearer sa-token');
        assert.equal(lastCatalogAuth().constructor.name, 'GoogleAuth');
      } finally { restore(); }
    });

    it('400 when entryName missing', async () => {
      const r = await api('GET', '/api/v1/lookup-entry-links');
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { error: 'entryName is required' });
      assert.equal(mocks.axios.calls.length, 0);
    });

    it('400 when entryName has an invalid format', async () => {
      const r = await api('GET', '/api/v1/lookup-entry-links', { query: { entryName: 'entries/foo' } });
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { error: 'Invalid entryName format' });
      assert.equal(mocks.axios.calls.length, 0);
    });

    for (const [status, message] of [[403, 'denied'], [404, 'missing'], [400, 'bad'], [401, 'unauth']]) {
      it(`axios ${status} uses response.data.error and maps to ${status}`, async () => {
        axiosRoutes([{ url: ':lookupEntryLinks', reply: httpError(status, message) }]);
        const r = await api('GET', '/api/v1/lookup-entry-links', { query: { entryName: ENTRY } });
        assertMapped(r, status, message);
      });
    }

    it('axios 503 -> 500', async () => {
      axiosRoutes([{ url: ':lookupEntryLinks', reply: httpError(503, 'unavailable') }]);
      assertMapped(await api('GET', '/api/v1/lookup-entry-links', { query: { entryName: ENTRY } }), 500, 'unavailable');
    });

    it('non-HTTP error falls back to the error itself', async () => {
      axiosRoutes([{ url: ':lookupEntryLinks', reply: new Error('ECONNRESET') }]);
      assertMapped(await api('GET', '/api/v1/lookup-entry-links', { query: { entryName: ENTRY } }), 500, 'ECONNRESET');
    });
  });
});

// ===========================================================================
// products_domains
// ===========================================================================
describe('Data products & data domains', () => {
  beforeEach(() => resetMocks());

  const DPX = 'https://dataplex.googleapis.com/v1';
  const SEARCH_URL = `${DPX}/projects/test-project/locations/global:searchEntries`;
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));

  /**
   * Mock ProjectsClient.getProject from a table { key: [projectId, projectNumber, displayName] }.
   * Both the id and the number resolve. Unknown keys reject with PERMISSION_DENIED.
   */
  function mockProjects(table, { delayMs = 0 } = {}) {
    mocks.sdk.ProjectsClient.getProject = async ({ name }) => {
      if (delayMs) await delay(delayMs);
      const key = name.replace(/^projects\//, '');
      const hit = Object.values(table).find(([id, num]) => id === key || num === key);
      if (!hit) throw grpcError(7, `PERMISSION_DENIED: ${key}`);
      const [projectId, projectNumber, displayName] = hit;
      return [{ name: `projects/${projectNumber}`, projectId, displayName }];
    };
  }
  const getProjectNames = () => sdkCallsTo('ProjectsClient', 'getProject').map((c) => c.args[0].name);

  const searchResult = (resource, extra = {}) => ({
    dataplexEntry: {
      createTime: extra.createTime,
      updateTime: extra.updateTime,
      parentEntry: extra.parentEntry,
      entrySource: {
        resource,
        displayName: extra.displayName,
        description: extra.description,
        labels: extra.labels,
      },
    },
    ...(extra.projectId ? { projectId: extra.projectId } : {}),
  });

  const ERROR_CASES = [
    { name: '403 -> 403', err: () => httpError(403, 'denied'), status: 403, error: /^Permission Denied/ },
    { name: '401 -> 401', err: () => httpError(401, 'nope'), status: 401, error: /^Unauthorized/ },
    { name: '404 -> 404', err: () => httpError(404, 'missing'), status: 404, error: /^Resource Not Found/ },
    { name: '400 -> 400', err: () => httpError(400, 'bad'), status: 400, error: /^Bad Request/ },
    { name: '500 -> 500', err: () => httpError(500, 'boom'), status: 500, error: /^An internal server error/ },
    { name: 'PERMISSION_DENIED message -> 403', err: () => httpError(409, 'PERMISSION_DENIED on thing'), status: 403, error: /^Permission Denied/ },
    { name: 'network error (no response) -> 500', err: () => new Error('socket hang up'), status: 500, error: /^An internal server error/ },
  ];
  // Data Domain routes never forward an upstream 401 (the client logs out on any 401).
  const DOMAIN_ERROR_CASES = ERROR_CASES.map((tc) => (tc.name === '401 -> 401'
    ? { name: 'upstream 401 -> 502 (never 401)', err: tc.err, status: 502, error: /^Bad Gateway/ }
    : tc));

  // -------------------------------------------------------------------------
  describe('GET /api/v1/data-products', () => {
    it('lists products for ?projectId, tags them with resolved identity and returns projects', async () => {
      mockProjects({ a: ['pd-dp-happy', '9100001', 'Happy Project'] });
      axiosRoutes([{ method: 'get', url: '/dataProducts', reply: { dataProducts: [
        { name: 'projects/9100001/locations/us/dataProducts/p1', displayName: 'P1' },
        { name: 'projects/9100001/locations/eu/dataProducts/p2' },
      ] } }]);
      const token = freshToken();
      const r = await api('GET', '/api/v1/data-products', { token, query: { projectId: 'pd-dp-happy' } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, {
        dataProducts: [
          { name: 'projects/9100001/locations/us/dataProducts/p1', displayName: 'P1', projectId: 'pd-dp-happy', projectNumber: '9100001' },
          { name: 'projects/9100001/locations/eu/dataProducts/p2', projectId: 'pd-dp-happy', projectNumber: '9100001' },
        ],
        projects: [{ projectId: 'pd-dp-happy', projectNumber: '9100001', displayName: 'Happy Project' }],
      });
      assert.equal(mocks.axios.calls.length, 1);
      const call = mocks.axios.calls[0];
      assert.equal(call.url, `${DPX}/projects/pd-dp-happy/locations/-/dataProducts`);
      assert.equal(call.headers.Authorization, `Bearer ${token}`);
      assert.equal(call.headers['Content-Type'], 'application/json');
      assert.deepEqual(getProjectNames(), ['projects/pd-dp-happy']);
      const inst = mocks.sdkInstances.find((i) => i.client === 'ProjectsClient');
      assert.equal(inst.options.auth.token, token, 'user-token mode uses CustomGoogleAuth with caller token');
    });

    it('falls back to GOOGLE_CLOUD_PROJECT_ID when no config and no ?projectId', async () => {
      const restore = setEnv({ GOOGLE_CLOUD_PROJECT_ID: 'pd-dp-envproj' });
      try {
        mockProjects({});
        axiosRoutes([{ url: '/dataProducts', reply: { dataProducts: [] } }]);
        const r = await api('GET', '/api/v1/data-products');
        assert.equal(r.status, 200);
        assert.deepEqual(r.body, { dataProducts: [], projects: [] });
        assert.equal(mocks.axios.calls[0].url, `${DPX}/projects/pd-dp-envproj/locations/-/dataProducts`);
      } finally { restore(); }
    });

    it('returns 500 when no config, no ?projectId and GOOGLE_CLOUD_PROJECT_ID unset', async () => {
      const restore = setEnv({ GOOGLE_CLOUD_PROJECT_ID: undefined });
      try {
        const r = await api('GET', '/api/v1/data-products');
        assert.equal(r.status, 500);
        assert.match(r.body.message, /GOOGLE_CLOUD_PROJECT_ID must be set/);
        assert.equal(mocks.axios.calls.length, 0);
      } finally { restore(); }
    });

    it('uses configured projects (trimmed, de-duplicated, empty dropped) and ignores ?projectId', async () => {
      mocks.config = { projects: [' pd-dp-cfg-a ', 'pd-dp-cfg-a', 'pd-dp-cfg-b', '', '  '] };
      mockProjects({ a: ['pd-dp-cfg-a', '9100011', 'A'], b: ['pd-dp-cfg-b', '9100012', 'B'] });
      axiosRoutes([
        { url: '/projects/pd-dp-cfg-a/', reply: { dataProducts: [{ name: 'projects/9100011/locations/us/dataProducts/x' }] } },
        { url: '/projects/pd-dp-cfg-b/', reply: { dataProducts: [{ name: 'projects/9100012/locations/us/dataProducts/y' }] } },
      ]);
      const r = await api('GET', '/api/v1/data-products', { query: { projectId: 'ignored-project' } });
      assert.equal(r.status, 200);
      assert.deepEqual(mocks.axios.calls.map((c) => c.url).sort(), [
        `${DPX}/projects/pd-dp-cfg-a/locations/-/dataProducts`,
        `${DPX}/projects/pd-dp-cfg-b/locations/-/dataProducts`,
      ]);
      assert.deepEqual(r.body.dataProducts.map((p) => [p.projectId, p.projectNumber]), [['pd-dp-cfg-a', '9100011'], ['pd-dp-cfg-b', '9100012']]);
      assert.deepEqual(r.body.projects, [
        { projectId: 'pd-dp-cfg-a', projectNumber: '9100011', displayName: 'A' },
        { projectId: 'pd-dp-cfg-b', projectNumber: '9100012', displayName: 'B' },
      ]);
    });

    for (const [label, cfg] of [
      ['config read error', Object.assign(new Error('ENOENT'), { code: 'ENOENT' })],
      ['invalid JSON config', '{not json'],
      ['config.projects not an array', { projects: 'pd-dp-x' }],
      ['empty config file', ''],
      ['configured projects all blank', { projects: ['', ' '] }],
    ]) {
      it(`falls back to ?projectId on ${label}`, async () => {
        mocks.config = cfg;
        mockProjects({});
        axiosRoutes([{ url: '/dataProducts', reply: { dataProducts: [] } }]);
        const pid = `pd-dp-fallback-${label.replace(/\W+/g, '-')}`;
        const r = await api('GET', '/api/v1/data-products', { query: { projectId: pid } });
        assert.equal(r.status, 200);
        assert.equal(mocks.axios.calls.length, 1);
        assert.equal(mocks.axios.calls[0].url, `${DPX}/projects/${pid}/locations/-/dataProducts`);
      });
    }

    it('when identity lookup fails, derives id from request and number from product name, and remembers the mapping', async () => {
      mockProjects({}); // every getProject rejects
      axiosRoutes([
        { url: '/projects/pd-dp-noident/locations/-/dataProducts', reply: { dataProducts: [{ name: 'projects/9100021/locations/us/dataProducts/p' }] } },
        { url: '/projects/pd-dp-noident/locations/us/dataProducts/p/dataAssets', reply: { dataAssets: [] } },
      ]);
      const r = await api('GET', '/api/v1/data-products', { query: { projectId: 'pd-dp-noident' } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.dataProducts, [{ name: 'projects/9100021/locations/us/dataProducts/p', projectId: 'pd-dp-noident', projectNumber: '9100021' }]);
      assert.deepEqual(r.body.projects, [{ projectId: 'pd-dp-noident', projectNumber: '9100021', displayName: 'pd-dp-noident' }]);
      // The free id<->number mapping is now in the identity cache: a number lookup needs no getProject.
      mocks.sdkCalls = [];
      const r2 = await api('GET', '/api/v1/data-product-assets', { query: { dataProduct: 'projects/9100021/locations/us/dataProducts/p' } });
      assert.equal(r2.status, 200);
      assert.equal(getProjectNames().length, 0);
    });

    it('numeric ?projectId with failed identity lookup: projectId null, number from name, not listed in projects', async () => {
      mockProjects({});
      axiosRoutes([{ url: '/dataProducts', reply: { dataProducts: [{ name: 'projects/9100031/locations/us/dataProducts/p' }] } }]);
      const r = await api('GET', '/api/v1/data-products', { query: { projectId: '9100031' } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.dataProducts, [{ name: 'projects/9100031/locations/us/dataProducts/p', projectId: null, projectNumber: '9100031' }]);
      assert.deepEqual(r.body.projects, []);
    });

    it('numeric ?projectId with id-form product names: projectId taken from the name segment', async () => {
      mockProjects({});
      axiosRoutes([{ url: '/dataProducts', reply: { dataProducts: [{ name: 'projects/pd-dp-seg/locations/us/dataProducts/p' }, {}] } }]);
      const r = await api('GET', '/api/v1/data-products', { query: { projectId: '9100041' } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.dataProducts, [
        { name: 'projects/pd-dp-seg/locations/us/dataProducts/p', projectId: 'pd-dp-seg', projectNumber: null },
        // A product without a name has no project segment: projectId is null.
        { projectId: null, projectNumber: null },
      ]);
      assert.deepEqual(r.body.projects, []);
    });

    it('treats a response without dataProducts as an empty list', async () => {
      mockProjects({});
      axiosRoutes([{ url: '/dataProducts', reply: {} }]);
      const r = await api('GET', '/api/v1/data-products', { query: { projectId: 'pd-dp-empty' } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { dataProducts: [], projects: [] });
    });

    it('a failing project yields a partial 200 result that is NOT cached', async () => {
      mocks.config = { projects: ['pd-dp-part-ok', 'pd-dp-part-bad'] };
      mockProjects({ a: ['pd-dp-part-ok', '9100051', 'OK'] });
      axiosRoutes([
        { url: '/projects/pd-dp-part-ok/', reply: { dataProducts: [{ name: 'projects/9100051/locations/us/dataProducts/p' }] } },
        { url: '/projects/pd-dp-part-bad/', reply: httpError(403, 'denied') },
      ]);
      const token = freshToken();
      const r = await api('GET', '/api/v1/data-products', { token });
      assert.equal(r.status, 200);
      assert.equal(r.body.dataProducts.length, 1);
      assert.equal(r.body.dataProducts[0].projectId, 'pd-dp-part-ok');
      const r2 = await api('GET', '/api/v1/data-products', { token });
      assert.equal(r2.status, 200);
      assert.equal(mocks.axios.calls.length, 4, 'partial result was not cached; second request refetched both');
    });

    it('caches a full result per user; ?fresh=1 bypasses; a different user is not served from cache', async () => {
      mockProjects({ a: ['pd-dp-cache', '9100061', 'C'] });
      let n = 0;
      axiosRoutes([{ url: '/dataProducts', reply: () => ({ dataProducts: [{ name: `projects/9100061/locations/us/dataProducts/p${++n}` }] }) }]);
      const token = freshToken();
      const q = { projectId: 'pd-dp-cache' };
      const r1 = await api('GET', '/api/v1/data-products', { token, query: q });
      const r2 = await api('GET', '/api/v1/data-products', { token, query: q });
      assert.equal(mocks.axios.calls.length, 1);
      assert.deepEqual(r2.body, r1.body);
      const r3 = await api('GET', '/api/v1/data-products', { token, query: { ...q, fresh: '1' } });
      assert.equal(mocks.axios.calls.length, 2);
      assert.match(r3.body.dataProducts[0].name, /p2$/);
      // fresh result replaced the cached entry
      const r4 = await api('GET', '/api/v1/data-products', { token, query: q });
      assert.equal(mocks.axios.calls.length, 2);
      assert.match(r4.body.dataProducts[0].name, /p2$/);
      // other user
      await api('GET', '/api/v1/data-products', { query: q });
      assert.equal(mocks.axios.calls.length, 3);
      // different project list -> different cache key
      await api('GET', '/api/v1/data-products', { token, query: { projectId: 'pd-dp-cache-other' } });
      assert.equal(mocks.axios.calls.length, 4);
    });

    it('de-duplicates concurrent identical requests from the same user (in-flight sharing)', async () => {
      mockProjects({ a: ['pd-dp-inflight', '9100071', 'I'] });
      axiosRoutes([{ url: '/dataProducts', reply: async () => { await delay(40); return { dataProducts: [] }; } }]);
      const token = freshToken();
      const q = { projectId: 'pd-dp-inflight' };
      const [a, b] = await Promise.all([
        api('GET', '/api/v1/data-products', { token, query: q }),
        api('GET', '/api/v1/data-products', { token, query: q }),
      ]);
      assert.equal(a.status, 200);
      assert.equal(b.status, 200);
      assert.equal(mocks.axios.calls.length, 1);
      assert.equal(getProjectNames().length, 1);
    });

    it('uses the service-account token and auth in IS_SERVICE_ACCOUNT mode', async () => {
      const restore = setEnv({ IS_SERVICE_ACCOUNT: 'true' });
      try {
        mockProjects({ a: ['pd-dp-sa', '9100081', 'SA'] });
        axiosRoutes([{ url: '/dataProducts', reply: { dataProducts: [] } }]);
        const r = await api('GET', '/api/v1/data-products', { query: { projectId: 'pd-dp-sa' } });
        assert.equal(r.status, 200);
        assert.equal(mocks.axios.calls[0].headers.Authorization, 'Bearer sa-token');
        const inst = mocks.sdkInstances.find((i) => i.client === 'ProjectsClient');
        assert.equal(inst.options.auth.token, undefined, 'service-account GoogleAuth, not CustomGoogleAuth');
      } finally { restore(); }
    });

    it('returns 500 via checkErrorAndSendResponse when the upstream payload is malformed', async () => {
      mockProjects({});
      axiosRoutes([{ url: '/dataProducts', reply: { dataProducts: 'not-an-array' } }]);
      const r = await api('GET', '/api/v1/data-products', { query: { projectId: 'pd-dp-malformed' } });
      assert.equal(r.status, 500);
      assert.equal(r.body.error, 'An internal server error occurred.');
      assert.match(r.body.details, /map is not a function/);
    });

    it('rejects requests without a token (401)', async () => {
      const r = await api('GET', '/api/v1/data-products', { token: null });
      assert.equal(r.status, 401);
      assert.equal(mocks.axios.calls.length, 0);
    });
  });

  // -------------------------------------------------------------------------
  describe('GET /api/v1/data-products/search', () => {
    it('searches DATA_PRODUCT entries and normalizes results with best-effort identities', async () => {
      mockProjects({ a: ['pd-ps-a', '9200001', 'A'] });
      axiosRoutes([{ method: 'post', url: SEARCH_URL, reply: { results: [
        searchResult('projects/pd-ps-a/locations/us/dataProducts/p1', { displayName: 'P1', description: 'd', labels: { k: 'v' }, createTime: 'c1', updateTime: 'u1' }),
        searchResult('projects/9200002/locations/eu/dataProducts/p2'),
        searchResult(''), // no resource -> dropped
        searchResult('//bigquery/x'), // no projects/ segment -> dropped
        {}, // no entry -> dropped
      ] } }]);
      const token = freshToken();
      const r = await api('GET', '/api/v1/data-products/search', { token });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, {
        items: [
          { resource: 'projects/pd-ps-a/locations/us/dataProducts/p1', displayName: 'P1', description: 'd', createTime: 'c1', updateTime: 'u1', labels: { k: 'v' }, projectNumber: '9200001', projectId: 'pd-ps-a' },
          { resource: 'projects/9200002/locations/eu/dataProducts/p2', displayName: null, description: null, createTime: null, updateTime: null, labels: null, projectNumber: '9200002', projectId: null },
        ],
        truncated: false,
      });
      assert.equal(mocks.axios.calls.length, 1);
      const call = mocks.axios.calls[0];
      assert.equal(call.method, 'post');
      assert.equal(call.url, SEARCH_URL);
      assert.deepEqual(call.data, { query: '(type=DATA_PRODUCT)', orderBy: 'relevance', pageSize: 1000 });
      assert.equal(call.headers.Authorization, `Bearer ${token}`);
      assert.deepEqual(getProjectNames().sort(), ['projects/9200002', 'projects/pd-ps-a']);
    });

    it('scopes the query to configured projects', async () => {
      mocks.config = { projects: ['pd-ps-cfg-a', 'pd-ps-cfg-b', 'pd-ps-cfg-a'] };
      axiosRoutes([{ method: 'post', url: SEARCH_URL, reply: { results: [] } }]);
      const r = await api('GET', '/api/v1/data-products/search');
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { items: [], truncated: false });
      assert.equal(mocks.axios.calls[0].data.query, '(type=DATA_PRODUCT) (projectid=(pd-ps-cfg-a|pd-ps-cfg-b))');
      assert.equal(getProjectNames().length, 0, 'no items -> no identity lookups');
    });

    it('follows nextPageToken and sends it on the next page', async () => {
      mockProjects({});
      axiosRoutes([{ method: 'post', url: SEARCH_URL, reply: (c) => (c.data.pageToken
        ? { results: [searchResult('projects/pd-ps-pg/locations/us/dataProducts/b')] }
        : { results: [searchResult('projects/pd-ps-pg/locations/us/dataProducts/a')], nextPageToken: 'tok2' }) }]);
      const r = await api('GET', '/api/v1/data-products/search');
      assert.equal(r.status, 200);
      assert.equal(mocks.axios.calls.length, 2);
      assert.equal(mocks.axios.calls[0].data.pageToken, undefined);
      assert.equal(mocks.axios.calls[1].data.pageToken, 'tok2');
      assert.deepEqual(r.body.items.map((i) => i.resource.split('/').pop()), ['a', 'b']);
      assert.equal(r.body.truncated, false);
      // id segment that cannot be resolved -> projectId = segment, projectNumber null
      assert.equal(r.body.items[0].projectId, 'pd-ps-pg');
      assert.equal(r.body.items[0].projectNumber, null);
    });

    it('stops after 5 pages and reports truncated', async () => {
      let n = 0;
      axiosRoutes([{ method: 'post', url: SEARCH_URL, reply: () => ({ results: [], nextPageToken: `t${++n}` }) }]);
      const r = await api('GET', '/api/v1/data-products/search');
      assert.equal(r.status, 200);
      assert.equal(mocks.axios.calls.length, 5);
      assert.deepEqual(r.body, { items: [], truncated: true });
    });

    it('does not look up projects already in the identity cache', async () => {
      mockProjects({ a: ['pd-ps-known', '9200011', 'K'] });
      axiosRoutes([
        { method: 'get', url: '/dataProducts', reply: { dataProducts: [] } },
        { method: 'post', url: SEARCH_URL, reply: { results: [
          searchResult('projects/pd-ps-known/locations/us/dataProducts/a'),
          searchResult('projects/9200011/locations/us/dataProducts/b'),
        ] } },
      ]);
      await api('GET', '/api/v1/data-products', { query: { projectId: 'pd-ps-known' } }); // warms identity cache
      mocks.sdkCalls = [];
      const r = await api('GET', '/api/v1/data-products/search');
      assert.equal(r.status, 200);
      assert.equal(getProjectNames().length, 0);
      assert.deepEqual(r.body.items.map((i) => [i.projectId, i.projectNumber]), [['pd-ps-known', '9200011'], ['pd-ps-known', '9200011']]);
    });

    it('returns 500 when GOOGLE_CLOUD_PROJECT_ID is unset', async () => {
      const restore = setEnv({ GOOGLE_CLOUD_PROJECT_ID: undefined });
      try {
        const r = await api('GET', '/api/v1/data-products/search');
        assert.equal(r.status, 500);
        assert.match(r.body.message, /GOOGLE_CLOUD_PROJECT_ID must be set/);
        assert.equal(mocks.axios.calls.length, 0);
      } finally { restore(); }
    });

    for (const tc of ERROR_CASES) {
      it(`maps search errors: ${tc.name}`, async () => {
        axiosRoutes([{ method: 'post', url: SEARCH_URL, reply: tc.err() }]);
        const r = await api('GET', '/api/v1/data-products/search');
        assert.equal(r.status, tc.status);
        assert.match(r.body.error, tc.error);
      });
    }

    it('caches per user, does not cache errors, and ?fresh=1 bypasses the cache', async () => {
      let fail = true;
      axiosRoutes([{ method: 'post', url: SEARCH_URL, reply: () => (fail ? httpError(500, 'boom') : { results: [] }) }]);
      const token = freshToken();
      const r1 = await api('GET', '/api/v1/data-products/search', { token });
      assert.equal(r1.status, 500);
      fail = false;
      const r2 = await api('GET', '/api/v1/data-products/search', { token });
      assert.equal(r2.status, 200);
      assert.equal(mocks.axios.calls.length, 2, 'error was not cached');
      await api('GET', '/api/v1/data-products/search', { token });
      assert.equal(mocks.axios.calls.length, 2, 'success was cached');
      await api('GET', '/api/v1/data-products/search', { token, query: { fresh: '1' } });
      assert.equal(mocks.axios.calls.length, 3);
      await api('GET', '/api/v1/data-products/search', { token, query: { fresh: 'true' } });
      assert.equal(mocks.axios.calls.length, 3, 'only fresh=1 bypasses');
    });

    it('uses the service-account token in IS_SERVICE_ACCOUNT mode', async () => {
      const restore = setEnv({ IS_SERVICE_ACCOUNT: 'true' });
      try {
        axiosRoutes([{ method: 'post', url: SEARCH_URL, reply: { results: [] } }]);
        const r = await api('GET', '/api/v1/data-products/search');
        assert.equal(r.status, 200);
        assert.equal(mocks.axios.calls[0].headers.Authorization, 'Bearer sa-token');
      } finally { restore(); }
    });
  });

  // -------------------------------------------------------------------------
  describe('GET /api/v1/data-product-details', () => {
    it('legacy form: looks up the given entry with view=ALL', async () => {
      axiosRoutes([{ method: 'get', url: ':lookupEntry', reply: { name: 'E', aspects: {} } }]);
      const token = freshToken();
      const r = await api('GET', '/api/v1/data-product-details', { token, query: { project: 'pd-det-p', location: 'us', entry: 'ENTRY/NAME' } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { name: 'E', aspects: {} });
      const call = mocks.axios.calls[0];
      assert.equal(call.url, `${DPX}/projects/pd-det-p/locations/us:lookupEntry`);
      assert.deepEqual(call.params, { entry: 'ENTRY/NAME', view: 'ALL' });
      assert.equal(call.headers.Authorization, `Bearer ${token}`);
    });

    for (const q of [{}, { location: 'us', entry: 'e' }, { project: 'p', entry: 'e' }, { project: 'p', location: 'us' }]) {
      it(`returns 400 when legacy params are incomplete: ${JSON.stringify(q)}`, async () => {
        const r = await api('GET', '/api/v1/data-product-details', { query: q });
        assert.equal(r.status, 400);
        assert.match(r.body.message, /"project", "location" and "entry" query params are required/);
        assert.equal(mocks.axios.calls.length, 0);
      });
    }

    it('returns 400 for a malformed dataProduct', async () => {
      const r = await api('GET', '/api/v1/data-product-details', { query: { dataProduct: 'projects/x/dataProducts/y', project: 'p', location: 'l', entry: 'e' } });
      assert.equal(r.status, 400);
      assert.match(r.body.message, /"dataProduct" must be projects/);
      assert.equal(mocks.axios.calls.length, 0);
    });

    it('dataProduct with a project number builds the entry without an identity lookup (overrides legacy params)', async () => {
      axiosRoutes([{ url: ':lookupEntry', reply: { ok: 1 } }]);
      const r = await api('GET', '/api/v1/data-product-details', { query: { dataProduct: 'projects/9300001/locations/us-central1/dataProducts/dp1', project: 'other', location: 'x', entry: 'y' } });
      assert.equal(r.status, 200);
      assert.equal(getProjectNames().length, 0);
      const call = mocks.axios.calls[0];
      assert.equal(call.url, `${DPX}/projects/9300001/locations/us-central1:lookupEntry`);
      assert.equal(call.params.entry, 'projects/9300001/locations/us-central1/entryGroups/@dataplex/entries/projects/9300001/locations/us-central1/dataProducts/dp1');
    });

    it('dataProduct with a project id resolves its number for the entry name', async () => {
      mockProjects({ a: ['pd-det-id', '9300011', 'D'] });
      axiosRoutes([{ url: ':lookupEntry', reply: { ok: 1 } }]);
      const r = await api('GET', '/api/v1/data-product-details', { query: { dataProduct: 'projects/pd-det-id/locations/eu/dataProducts/dp2' } });
      assert.equal(r.status, 200);
      assert.deepEqual(getProjectNames(), ['projects/pd-det-id']);
      const call = mocks.axios.calls[0];
      assert.equal(call.url, `${DPX}/projects/pd-det-id/locations/eu:lookupEntry`);
      assert.equal(call.params.entry, 'projects/pd-det-id/locations/eu/entryGroups/@dataplex/entries/projects/9300011/locations/eu/dataProducts/dp2');
    });

    it('dataProduct with an unresolvable project id falls back to the id in the entry name', async () => {
      mockProjects({});
      axiosRoutes([{ url: ':lookupEntry', reply: { ok: 1 } }]);
      const r = await api('GET', '/api/v1/data-product-details', { query: { dataProduct: 'projects/pd-det-unres/locations/eu/dataProducts/dp3' } });
      assert.equal(r.status, 200);
      assert.equal(mocks.axios.calls[0].params.entry, 'projects/pd-det-unres/locations/eu/entryGroups/@dataplex/entries/projects/pd-det-unres/locations/eu/dataProducts/dp3');
    });

    it('getProject returning a project without projectId is treated as unresolved', async () => {
      mocks.sdk.ProjectsClient.getProject = async () => [{ name: 'projects/9300021' }];
      axiosRoutes([{ url: ':lookupEntry', reply: { ok: 1 } }]);
      const r = await api('GET', '/api/v1/data-product-details', { query: { dataProduct: 'projects/pd-det-noid/locations/eu/dataProducts/dp4' } });
      assert.equal(r.status, 200);
      assert.match(mocks.axios.calls[0].params.entry, /entries\/projects\/pd-det-noid\//);
    });

    for (const tc of ERROR_CASES) {
      it(`maps lookup errors: ${tc.name}`, async () => {
        axiosRoutes([{ url: ':lookupEntry', reply: tc.err() }]);
        const r = await api('GET', '/api/v1/data-product-details', { query: { project: 'p', location: 'l', entry: 'e' } });
        assert.equal(r.status, tc.status);
        assert.match(r.body.error, tc.error);
      });
    }

    it('uses the service-account token in IS_SERVICE_ACCOUNT mode', async () => {
      const restore = setEnv({ IS_SERVICE_ACCOUNT: 'true' });
      try {
        axiosRoutes([{ url: ':lookupEntry', reply: {} }]);
        const r = await api('GET', '/api/v1/data-product-details', { query: { project: 'p', location: 'l', entry: 'e' } });
        assert.equal(r.status, 200);
        assert.equal(mocks.axios.calls[0].headers.Authorization, 'Bearer sa-token');
      } finally { restore(); }
    });
  });

  // -------------------------------------------------------------------------
  describe('GET /api/v1/data-product-assets', () => {
    it('returns 400 when dataProduct is missing', async () => {
      const r = await api('GET', '/api/v1/data-product-assets');
      assert.equal(r.status, 400);
      assert.match(r.body.message, /A "dataProduct" query param is required/);
    });

    it('returns 400 when dataProduct is malformed', async () => {
      const r = await api('GET', '/api/v1/data-product-assets', { query: { dataProduct: 'projects/p/locations/l/dataProducts/a/extra' } });
      assert.equal(r.status, 400);
      assert.match(r.body.message, /"dataProduct" must be projects/);
      assert.equal(mocks.axios.calls.length, 0);
    });

    it('project id form: lists assets without an identity lookup', async () => {
      axiosRoutes([{ method: 'get', url: '/dataAssets', reply: { dataAssets: [{ name: 'a1' }] } }]);
      const token = freshToken();
      const r = await api('GET', '/api/v1/data-product-assets', { token, query: { dataProduct: 'projects/pd-as-id/locations/us/dataProducts/dp' } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { dataAssets: [{ name: 'a1' }] });
      assert.equal(getProjectNames().length, 0);
      assert.equal(mocks.axios.calls[0].url, `${DPX}/projects/pd-as-id/locations/us/dataProducts/dp/dataAssets`);
      assert.equal(mocks.axios.calls[0].headers.Authorization, `Bearer ${token}`);
    });

    it('project number form: resolves to the project id for the API path', async () => {
      mockProjects({ a: ['pd-as-num', '9400001', 'N'] });
      axiosRoutes([{ url: '/dataAssets', reply: { dataAssets: [] } }]);
      const r = await api('GET', '/api/v1/data-product-assets', { query: { dataProduct: 'projects/9400001/locations/us/dataProducts/dp' } });
      assert.equal(r.status, 200);
      assert.deepEqual(getProjectNames(), ['projects/9400001']);
      assert.equal(mocks.axios.calls[0].url, `${DPX}/projects/pd-as-num/locations/us/dataProducts/dp/dataAssets`);
    });

    it('project number form: falls back to the number when it cannot be resolved', async () => {
      mockProjects({});
      axiosRoutes([{ url: '/dataAssets', reply: { dataAssets: [] } }]);
      const r = await api('GET', '/api/v1/data-product-assets', { query: { dataProduct: 'projects/9400011/locations/us/dataProducts/dp' } });
      assert.equal(r.status, 200);
      assert.equal(mocks.axios.calls[0].url, `${DPX}/projects/9400011/locations/us/dataProducts/dp/dataAssets`);
    });

    it('de-duplicates concurrent identity lookups for the same project and caches the result', async () => {
      mockProjects({ a: ['pd-as-dedupe', '9400021', 'D'] }, { delayMs: 40 });
      axiosRoutes([{ url: '/dataAssets', reply: { dataAssets: [] } }]);
      const q = { dataProduct: 'projects/9400021/locations/us/dataProducts/dp' };
      const [a, b] = await Promise.all([
        api('GET', '/api/v1/data-product-assets', { query: q }),
        api('GET', '/api/v1/data-product-assets', { query: q }),
      ]);
      assert.equal(a.status, 200);
      assert.equal(b.status, 200);
      assert.equal(getProjectNames().length, 1);
      await api('GET', '/api/v1/data-product-assets', { query: q });
      assert.equal(getProjectNames().length, 1, 'identity cached process-wide');
      assert.equal(axiosCallsTo('/projects/pd-as-dedupe/').length, 3);
    });

    for (const tc of ERROR_CASES) {
      it(`maps list errors: ${tc.name}`, async () => {
        axiosRoutes([{ url: '/dataAssets', reply: tc.err() }]);
        const r = await api('GET', '/api/v1/data-product-assets', { query: { dataProduct: 'projects/pd-as-err/locations/us/dataProducts/dp' } });
        assert.equal(r.status, tc.status);
        assert.match(r.body.error, tc.error);
      });
    }

    it('uses the service-account token in IS_SERVICE_ACCOUNT mode', async () => {
      const restore = setEnv({ IS_SERVICE_ACCOUNT: 'true' });
      try {
        axiosRoutes([{ url: '/dataAssets', reply: {} }]);
        const r = await api('GET', '/api/v1/data-product-assets', { query: { dataProduct: 'projects/pd-as-sa/locations/us/dataProducts/dp' } });
        assert.equal(r.status, 200);
        assert.equal(mocks.axios.calls[0].headers.Authorization, 'Bearer sa-token');
      } finally { restore(); }
    });
  });

  // -------------------------------------------------------------------------
  describe('GET /api/v1/data-domains', () => {
    it('searches domains, lists each (project, location) once, merges and tags projectNumber', async () => {
      mockProjects({ a: ['pd-dd-a', '9500001', 'A'] });
      axiosRoutes([
        { method: 'post', url: SEARCH_URL, reply: { results: [
          searchResult('projects/9500001/locations/us-central1/dataDomains/d1', { projectId: 'pd-dd-a', displayName: 'D1 search', parentEntry: 'x/entries/projects/9500001/locations/us-central1/dataDomains/root' }),
          searchResult('projects/9500001/locations/us-central1/dataDomains/d1b', { projectId: 'pd-dd-a' }),
          searchResult('projects/pd-dd-b/locations/eu/dataDomains/d2', { description: 'two' }),
          searchResult('projects/x/locations/y/dataProducts/notadomain'),
        ] } },
        { method: 'get', url: `${DPX}/projects/pd-dd-a/locations/us-central1/dataDomains`, reply: { dataDomains: [
          { name: 'projects/9500001/locations/us-central1/dataDomains/d1', displayName: 'D1 list' },
        ] } },
        { method: 'get', url: `${DPX}/projects/pd-dd-b/locations/eu/dataDomains`, reply: { dataDomains: [
          { name: 'projects/pd-dd-b/locations/eu/dataDomains/d2', displayName: 'D2' },
        ] } },
      ]);
      const token = freshToken();
      const r = await api('GET', '/api/v1/data-domains', { token });
      assert.equal(r.status, 200);
      assert.equal(r.body.truncated, false);
      const byId = Object.fromEntries(r.body.dataDomains.map((d) => [d.name.split('/').pop(), d]));
      assert.deepEqual(Object.keys(byId).sort(), ['d1', 'd1b', 'd2']);
      assert.equal(byId.d1.displayName, 'D1 list');
      assert.equal(byId.d1.isOutOfScope, false);
      assert.equal(byId.d1.projectId, 'pd-dd-a');
      assert.equal(byId.d1.projectNumber, '9500001');
      // Names are canonicalized to the project id (the search used the number).
      assert.equal(byId.d1.name, 'projects/pd-dd-a/locations/us-central1/dataDomains/d1');
      assert.equal(byId.d1.parentDataDomain, 'projects/pd-dd-a/locations/us-central1/dataDomains/root');
      assert.equal(byId.d1.location, 'us-central1');
      assert.equal(byId.d1b.isOutOfScope, true, 'search-only domain flagged out of scope');
      assert.equal(byId.d1b.projectNumber, '9500001');
      assert.equal(byId.d1b.projectId, 'pd-dd-a');
      assert.equal(byId.d2.isOutOfScope, false);
      assert.equal(byId.d2.projectId, 'pd-dd-b');
      assert.equal(byId.d2.description, 'two');
      assert.equal(byId.d2.projectNumber, null, 'id segment not in identity cache');
      // outgoing calls
      const search = axiosCallsTo(SEARCH_URL, 'post');
      assert.equal(search.length, 1);
      assert.deepEqual(search[0].data, { query: '(type=DATA_DOMAIN)', orderBy: 'relevance', pageSize: 1000 });
      assert.equal(search[0].headers.Authorization, `Bearer ${token}`);
      const lists = axiosCallsTo('/dataDomains', 'get');
      assert.equal(lists.length, 2, 'one list per (project, location)');
      lists.forEach((c) => {
        assert.deepEqual(c.params, { pageSize: 100 });
        assert.equal(c.headers.Authorization, `Bearer ${token}`);
      });
    });

    it('keeps equally named domains of different projects apart', async () => {
      mockProjects({ a: ['pd-dd-dev', '9500021', 'Dev'], b: ['pd-dd-prod', '9500022', 'Prod'] });
      axiosRoutes([
        { method: 'post', url: SEARCH_URL, reply: { results: [
          searchResult('projects/9500021/locations/us/dataDomains/finance', { displayName: 'Finance dev' }),
          searchResult('projects/9500022/locations/us/dataDomains/finance', { displayName: 'Finance prod' }),
        ] } },
        { method: 'get', url: `${DPX}/projects/pd-dd-dev/locations/us/dataDomains`, reply: { dataDomains: [
          { name: 'projects/9500021/locations/us/dataDomains/finance', displayName: 'Finance dev' },
        ] } },
        { method: 'get', url: `${DPX}/projects/pd-dd-prod/locations/us/dataDomains`, reply: { dataDomains: [
          { name: 'projects/pd-dd-prod/locations/us/dataDomains/finance', displayName: 'Finance prod' },
        ] } },
      ]);
      const r = await api('GET', '/api/v1/data-domains');
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.dataDomains.map((d) => [d.name, d.displayName, d.isOutOfScope]).sort(), [
        ['projects/pd-dd-dev/locations/us/dataDomains/finance', 'Finance dev', false],
        ['projects/pd-dd-prod/locations/us/dataDomains/finance', 'Finance prod', false],
      ]);
    });

    it('tags projectNumber from the identity cache for id-form domain names', async () => {
      mockProjects({ a: ['pd-dd-known', '9500011', 'K'] });
      axiosRoutes([
        { method: 'get', url: '/locations/-/dataProducts', reply: { dataProducts: [] } },
        { method: 'post', url: SEARCH_URL, reply: { results: [searchResult('projects/pd-dd-known/locations/us/dataDomains/k')] } },
        { method: 'get', url: '/dataDomains', reply: { dataDomains: [{ name: 'projects/pd-dd-known/locations/us/dataDomains/k' }] } },
      ]);
      await api('GET', '/api/v1/data-products', { query: { projectId: 'pd-dd-known' } }); // warm identity cache
      const r = await api('GET', '/api/v1/data-domains');
      assert.equal(r.status, 200);
      assert.equal(r.body.dataDomains[0].projectNumber, '9500011');
    });

    it('scopes the search to configured projects', async () => {
      mocks.config = { projects: ['pd-dd-cfg1', 'pd-dd-cfg2'] };
      axiosRoutes([{ method: 'post', url: SEARCH_URL, reply: {} }]);
      const r = await api('GET', '/api/v1/data-domains');
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { dataDomains: [], truncated: false });
      assert.equal(mocks.axios.calls[0].data.query, '(type=DATA_DOMAIN) (projectid=(pd-dd-cfg1|pd-dd-cfg2))');
      assert.equal(mocks.axios.calls.length, 1, 'no domains -> no list calls');
    });

    it('stops search pagination at 5 pages and reports truncated', async () => {
      let n = 0;
      axiosRoutes([{ method: 'post', url: SEARCH_URL, reply: () => ({ results: [], nextPageToken: `t${++n}` }) }]);
      const r = await api('GET', '/api/v1/data-domains');
      assert.equal(r.status, 200);
      assert.equal(mocks.axios.calls.length, 5);
      assert.equal(mocks.axios.calls[1].data.pageToken, 't1');
      assert.equal(r.body.truncated, true);
    });

    it('follows list pagination up to 10 pages; list truncation IS reported', async () => {
      let n = 0;
      axiosRoutes([
        { method: 'post', url: SEARCH_URL, reply: { results: [searchResult('projects/pd-dd-lp/locations/us/dataDomains/a')] } },
        { method: 'get', url: '/dataDomains', reply: () => ({ dataDomains: [{ name: `projects/pd-dd-lp/locations/us/dataDomains/l${++n}` }], nextPageToken: `p${n}` }) },
      ]);
      const r = await api('GET', '/api/v1/data-domains');
      assert.equal(r.status, 200);
      const lists = axiosCallsTo('/dataDomains', 'get');
      assert.equal(lists.length, 10);
      assert.deepEqual(lists[0].params, { pageSize: 100 });
      assert.deepEqual(lists[1].params, { pageSize: 100, pageToken: 'p1' });
      assert.equal(r.body.dataDomains.length, 11); // a (search-only) + l1..l10
      // Hitting the 10-page list cap is OR'ed into `truncated` (search itself was complete).
      assert.equal(r.body.truncated, true);
    });

    it('list under the page cap and complete search -> truncated false', async () => {
      axiosRoutes([
        { method: 'post', url: SEARCH_URL, reply: { results: [searchResult('projects/pd-dd-lp2/locations/us/dataDomains/a')] } },
        { method: 'get', url: '/dataDomains', reply: (c) => (c.params.pageToken
          ? { dataDomains: [{ name: 'projects/pd-dd-lp2/locations/us/dataDomains/b' }] }
          : { dataDomains: [{ name: 'projects/pd-dd-lp2/locations/us/dataDomains/a' }], nextPageToken: 'n' }) },
      ]);
      const r = await api('GET', '/api/v1/data-domains');
      assert.equal(r.status, 200);
      assert.equal(axiosCallsTo('/dataDomains', 'get').length, 2);
      assert.equal(r.body.truncated, false);
    });

    it('a failing list keeps search results (out of scope) and is NOT cached', async () => {
      axiosRoutes([
        { method: 'post', url: SEARCH_URL, reply: { results: [searchResult('projects/pd-dd-fail/locations/us/dataDomains/f')] } },
        { method: 'get', url: '/dataDomains', reply: httpError(403, 'denied') },
      ]);
      const token = freshToken();
      const r = await api('GET', '/api/v1/data-domains', { token });
      assert.equal(r.status, 200);
      assert.equal(r.body.dataDomains.length, 1);
      assert.equal(r.body.dataDomains[0].isOutOfScope, true);
      await api('GET', '/api/v1/data-domains', { token });
      assert.equal(axiosCallsTo(SEARCH_URL).length, 2, 'partial result was not cached');
    });

    it('caches a full result per user and ?fresh=1 bypasses it', async () => {
      axiosRoutes([
        { method: 'post', url: SEARCH_URL, reply: { results: [searchResult('projects/pd-dd-cache/locations/us/dataDomains/c')] } },
        { method: 'get', url: '/dataDomains', reply: { dataDomains: [] } },
      ]);
      const token = freshToken();
      await api('GET', '/api/v1/data-domains', { token });
      await api('GET', '/api/v1/data-domains', { token });
      assert.equal(axiosCallsTo(SEARCH_URL).length, 1);
      await api('GET', '/api/v1/data-domains', { token, query: { fresh: '1' } });
      assert.equal(axiosCallsTo(SEARCH_URL).length, 2);
    });

    it('returns 500 when GOOGLE_CLOUD_PROJECT_ID is unset', async () => {
      const restore = setEnv({ GOOGLE_CLOUD_PROJECT_ID: undefined });
      try {
        const r = await api('GET', '/api/v1/data-domains');
        assert.equal(r.status, 500);
        assert.match(r.body.message, /GOOGLE_CLOUD_PROJECT_ID must be set/);
      } finally { restore(); }
    });

    for (const tc of DOMAIN_ERROR_CASES) {
      it(`maps search errors: ${tc.name}`, async () => {
        axiosRoutes([{ method: 'post', url: SEARCH_URL, reply: tc.err() }]);
        const r = await api('GET', '/api/v1/data-domains');
        assert.equal(r.status, tc.status);
        assert.match(r.body.error, tc.error);
      });
    }

    it('uses the service-account token in IS_SERVICE_ACCOUNT mode', async () => {
      const restore = setEnv({ IS_SERVICE_ACCOUNT: 'true' });
      try {
        axiosRoutes([
          { method: 'post', url: SEARCH_URL, reply: { results: [searchResult('projects/pd-dd-sa/locations/us/dataDomains/s')] } },
          { method: 'get', url: '/dataDomains', reply: { dataDomains: [] } },
        ]);
        const r = await api('GET', '/api/v1/data-domains');
        assert.equal(r.status, 200);
        assert.equal(mocks.axios.calls.length, 2);
        mocks.axios.calls.forEach((c) => assert.equal(c.headers.Authorization, 'Bearer sa-token'));
      } finally { restore(); }
    });
  });

  // -------------------------------------------------------------------------
  const DOMAIN_ROUTES = ['/api/v1/data-domain-details', '/api/v1/data-domain-bindings', '/api/v1/data-domain-linked-products'];
  describe('dataDomain param validation (details / bindings / linked-products)', () => {
    for (const route of DOMAIN_ROUTES) {
      for (const dataDomain of [
        undefined,
        'projects/p/locations/l/dataProducts/x',
        'projects/p/locations/l/dataDomains/a b',
        'projects/../locations/l/dataDomains/a',
        'projects/p/locations/./dataDomains/a',
        'projects/p/locations/l/dataDomains/a?x=1',
        'projects/p/locations/l/dataDomains/a#frag',
        'projects/p/locations/l/dataDomains/%2e%2e',
      ]) {
        it(`${route} returns 400 for dataDomain=${dataDomain}`, async () => {
          const r = await api('GET', route, { query: { dataDomain } });
          assert.equal(r.status, 400);
          assert.match(r.body.message, /"dataDomain" must be projects\/\{p\}\/locations\/\{l\}\/dataDomains\/\{id\}/);
          assert.equal(mocks.axios.calls.length, 0);
          assert.equal(mocks.sdkCalls.length, 0);
        });
      }
    }
  });

  // -------------------------------------------------------------------------
  describe('GET /api/v1/data-domain-details', () => {
    const route = '/api/v1/data-domain-details';

    it('id form: fetches the domain and its entry (entry uses the resolved number)', async () => {
      mockProjects({ a: ['pd-ddd-id', '9600001', 'X'] });
      axiosRoutes([
        { method: 'get', url: ':lookupEntry', reply: { name: 'entry', aspects: { a: 1 } } },
        { method: 'get', url: `${DPX}/projects/pd-ddd-id/locations/us/dataDomains/dom1`, reply: { name: 'projects/pd-ddd-id/locations/us/dataDomains/dom1', displayName: 'Dom' } },
      ]);
      const token = freshToken();
      const r = await api('GET', route, { token, query: { dataDomain: 'projects/pd-ddd-id/locations/us/dataDomains/dom1' } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, {
        dataDomain: { name: 'projects/pd-ddd-id/locations/us/dataDomains/dom1', displayName: 'Dom', projectId: 'pd-ddd-id', projectNumber: '9600001' },
        entry: { name: 'entry', aspects: { a: 1 } },
      });
      const lookup = axiosCallsTo(':lookupEntry')[0];
      assert.equal(lookup.url, `${DPX}/projects/pd-ddd-id/locations/us:lookupEntry`);
      assert.deepEqual(lookup.params, { entry: 'projects/pd-ddd-id/locations/us/entryGroups/@dataplex/entries/projects/9600001/locations/us/dataDomains/dom1', view: 'ALL' });
      assert.equal(mocks.axios.calls.length, 2);
      mocks.axios.calls.forEach((c) => assert.equal(c.headers.Authorization, `Bearer ${token}`));
      assert.deepEqual(getProjectNames(), ['projects/pd-ddd-id']);
    });

    it('number form: resolves the project id for API paths, keeps the number for the entry', async () => {
      mockProjects({ a: ['pd-ddd-num', '9600011', 'X'] });
      axiosRoutes([
        { url: ':lookupEntry', reply: { e: 1 } },
        { url: '/dataDomains/dom2', reply: { name: 'n' } },
      ]);
      const r = await api('GET', route, { query: { dataDomain: 'projects/9600011/locations/eu/dataDomains/dom2' } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.dataDomain, { name: 'n', projectId: 'pd-ddd-num', projectNumber: '9600011' });
      assert.equal(axiosCallsTo(`${DPX}/projects/pd-ddd-num/locations/eu/dataDomains/dom2`).length, 1);
      assert.equal(axiosCallsTo(':lookupEntry')[0].params.entry, 'projects/pd-ddd-num/locations/eu/entryGroups/@dataplex/entries/projects/9600011/locations/eu/dataDomains/dom2');
    });

    it('number form, unresolvable: uses the number everywhere', async () => {
      mockProjects({});
      axiosRoutes([{ url: ':lookupEntry', reply: {} }, { url: '/dataDomains/', reply: {} }]);
      const r = await api('GET', route, { query: { dataDomain: 'projects/9600021/locations/eu/dataDomains/dom3' } });
      assert.equal(r.status, 200);
      assert.equal(r.body.dataDomain.projectId, '9600021');
      assert.equal(r.body.dataDomain.projectNumber, '9600021');
      assert.equal(axiosCallsTo(`${DPX}/projects/9600021/locations/eu/dataDomains/dom3`).length, 1);
    });

    it('id form, unresolvable: projectNumber falls back to the id', async () => {
      mockProjects({});
      axiosRoutes([{ url: ':lookupEntry', reply: {} }, { url: '/dataDomains/', reply: {} }]);
      const r = await api('GET', route, { query: { dataDomain: 'projects/pd-ddd-unres/locations/eu/dataDomains/dom4' } });
      assert.equal(r.status, 200);
      assert.equal(r.body.dataDomain.projectNumber, 'pd-ddd-unres');
      assert.match(axiosCallsTo(':lookupEntry')[0].params.entry, /entries\/projects\/pd-ddd-unres\/locations\/eu\/dataDomains\/dom4$/);
    });

    it('entry lookup failure is tolerated (entry: null)', async () => {
      mockProjects({});
      axiosRoutes([{ url: ':lookupEntry', reply: httpError(404, 'not indexed') }, { url: '/dataDomains/', reply: { name: 'd' } }]);
      const r = await api('GET', route, { query: { dataDomain: 'projects/pd-ddd-noentry/locations/eu/dataDomains/d' } });
      assert.equal(r.status, 200);
      assert.equal(r.body.entry, null);
      assert.equal(r.body.dataDomain.name, 'd');
    });

    it('entry lookup network failure (no response) is tolerated too', async () => {
      mockProjects({});
      axiosRoutes([{ url: ':lookupEntry', reply: new Error('ECONNRESET') }, { url: '/dataDomains/', reply: { name: 'd' } }]);
      const r = await api('GET', route, { query: { dataDomain: 'projects/pd-ddd-noentry2/locations/eu/dataDomains/d' } });
      assert.equal(r.status, 200);
      assert.equal(r.body.entry, null);
    });

    for (const tc of DOMAIN_ERROR_CASES) {
      it(`maps domain GET errors: ${tc.name}`, async () => {
        mockProjects({});
        axiosRoutes([{ url: ':lookupEntry', reply: {} }, { url: '/dataDomains/', reply: tc.err() }]);
        const r = await api('GET', route, { query: { dataDomain: 'projects/pd-ddd-err/locations/eu/dataDomains/d' } });
        assert.equal(r.status, tc.status);
        assert.match(r.body.error, tc.error);
      });
    }

    it('uses the service-account token and auth in IS_SERVICE_ACCOUNT mode', async () => {
      const restore = setEnv({ IS_SERVICE_ACCOUNT: 'true' });
      try {
        mockProjects({});
        axiosRoutes([{ url: ':lookupEntry', reply: {} }, { url: '/dataDomains/', reply: {} }]);
        const r = await api('GET', route, { query: { dataDomain: 'projects/pd-ddd-sa/locations/eu/dataDomains/d' } });
        assert.equal(r.status, 200);
        mocks.axios.calls.forEach((c) => assert.equal(c.headers.Authorization, 'Bearer sa-token'));
        const inst = mocks.sdkInstances.find((i) => i.client === 'ProjectsClient');
        assert.equal(inst.options.auth.token, undefined);
      } finally { restore(); }
    });
  });

  // -------------------------------------------------------------------------
  describe('GET /api/v1/data-domain-bindings', () => {
    const route = '/api/v1/data-domain-bindings';

    it('lists bindings and splits them into assets and data products', async () => {
      mockProjects({ a: ['pd-ddb-a', '9700001', 'B'] });
      axiosRoutes([{ method: 'get', url: '/bindings', reply: { dataDomainBindings: [
        { name: 'b1', resource: '//dataplex.googleapis.com/projects/9700001/locations/us/dataProducts/p1' },
        { name: 'b2', resource: '//bigquery.googleapis.com/projects/x/datasets/y/tables/z' },
        { name: 'b3' },
      ] } }]);
      const token = freshToken();
      const r = await api('GET', route, { token, query: { dataDomain: 'projects/9700001/locations/us/dataDomains/dd' } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, {
        linkedAssets: [{ name: 'b2', resource: '//bigquery.googleapis.com/projects/x/datasets/y/tables/z' }],
        linkedDataProducts: [{ name: 'b1', resource: '//dataplex.googleapis.com/projects/9700001/locations/us/dataProducts/p1', dataProduct: 'projects/9700001/locations/us/dataProducts/p1' }],
        truncated: false,
      });
      const call = mocks.axios.calls[0];
      assert.equal(call.url, `${DPX}/projects/pd-ddb-a/locations/us/dataDomains/dd/bindings`);
      assert.deepEqual(call.params, { pageSize: 100 });
      assert.equal(call.headers.Authorization, `Bearer ${token}`);
    });

    it('follows pagination and reports truncated after 10 pages', async () => {
      let n = 0;
      axiosRoutes([{ url: '/bindings', reply: () => ({ dataDomainBindings: [{ resource: `r${++n}` }], nextPageToken: `t${n}` }) }]);
      const r = await api('GET', route, { query: { dataDomain: 'projects/pd-ddb-pg/locations/us/dataDomains/dd' } });
      assert.equal(r.status, 200);
      assert.equal(mocks.axios.calls.length, 10);
      assert.deepEqual(mocks.axios.calls[9].params, { pageSize: 100, pageToken: 't9' });
      assert.equal(r.body.linkedAssets.length, 10);
      assert.equal(r.body.truncated, true);
    });

    it('bindings are cached per user and shared with the linked-products route', async () => {
      axiosRoutes([{ url: '/bindings', reply: { dataDomainBindings: [] } }]);
      const token = freshToken();
      const query = { dataDomain: 'projects/pd-ddb-cache/locations/us/dataDomains/dd' };
      await api('GET', route, { token, query });
      await api('GET', '/api/v1/data-domain-linked-products', { token, query });
      assert.equal(axiosCallsTo('/bindings').length, 1);
    });

    it('handles an empty bindings response', async () => {
      axiosRoutes([{ url: '/bindings', reply: {} }]);
      const r = await api('GET', route, { query: { dataDomain: 'projects/pd-ddb-empty/locations/us/dataDomains/dd' } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { linkedAssets: [], linkedDataProducts: [], truncated: false });
    });

    for (const tc of DOMAIN_ERROR_CASES) {
      it(`maps bindings errors: ${tc.name}`, async () => {
        axiosRoutes([{ url: '/bindings', reply: tc.err() }]);
        const r = await api('GET', route, { query: { dataDomain: 'projects/pd-ddb-err/locations/us/dataDomains/dd' } });
        assert.equal(r.status, tc.status);
        assert.match(r.body.error, tc.error);
      });
    }

    it('uses the service-account token in IS_SERVICE_ACCOUNT mode', async () => {
      const restore = setEnv({ IS_SERVICE_ACCOUNT: 'true' });
      try {
        axiosRoutes([{ url: '/bindings', reply: {} }]);
        const r = await api('GET', route, { query: { dataDomain: 'projects/pd-ddb-sa/locations/us/dataDomains/dd' } });
        assert.equal(r.status, 200);
        assert.equal(mocks.axios.calls[0].headers.Authorization, 'Bearer sa-token');
      } finally { restore(); }
    });
  });

  // -------------------------------------------------------------------------
  describe('GET /api/v1/data-domain-linked-products', () => {
    const route = '/api/v1/data-domain-linked-products';
    const binding = (name) => ({ resource: `//dataplex.googleapis.com/${name}` });

    it('fetches each distinct bound product, tags identity, and returns placeholders for failures', async () => {
      // Resolving the domain project (id form) warms the identity cache for 9800000.
      mockProjects({ a: ['pd-ddl-dom', '9800000', 'Dom'] });
      const P = {
        cached: 'projects/9800000/locations/us/dataProducts/cached',
        uncached: 'projects/9800099/locations/us/dataProducts/uncached',
        byId: 'projects/pd-ddl-other/locations/us/dataProducts/byid',
        denied: 'projects/pd-ddl-other/locations/us/dataProducts/denied',
        missing: 'projects/pd-ddl-other/locations/us/dataProducts/missing',
        broken: 'projects/pd-ddl-other/locations/us/dataProducts/broken',
      };
      axiosRoutes([
        { url: '/bindings', reply: { dataDomainBindings: [
          binding(P.cached), binding(P.cached), binding(P.uncached), binding(P.byId),
          binding(P.denied), binding(P.missing), binding(P.broken), { resource: '//bigquery.googleapis.com/x' },
        ] } },
        { url: `${DPX}/${P.denied}`, reply: httpError(403, 'denied') },
        { url: `${DPX}/${P.missing}`, reply: httpError(404, 'gone') },
        { url: `${DPX}/${P.broken}`, reply: new Error('socket') },
        { url: /\/dataProducts\//, reply: (c) => ({ name: c.url.replace(`${DPX}/`, ''), displayName: 'ok' }) },
      ]);
      const token = freshToken();
      const r = await api('GET', route, { token, query: { dataDomain: 'projects/pd-ddl-dom/locations/us/dataDomains/dd' } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, {
        dataProducts: [
          { name: P.cached, displayName: 'ok', projectNumber: '9800000', projectId: 'pd-ddl-dom' },
          { name: P.uncached, displayName: 'ok', projectNumber: '9800099', projectId: null },
          { name: P.byId, displayName: 'ok', projectNumber: null, projectId: 'pd-ddl-other' },
          { name: P.denied, displayName: 'denied', error: 'PERMISSION_DENIED' },
          { name: P.missing, displayName: 'missing', error: 'NOT_FOUND' },
          { name: P.broken, displayName: 'broken', error: 'UNKNOWN' },
        ],
        truncated: false,
      });
      assert.equal(axiosCallsTo(`${DPX}/projects/pd-ddl-dom/locations/us/dataDomains/dd/bindings`).length, 1);
      const productCalls = axiosCallsTo(/\/dataProducts\//);
      assert.equal(productCalls.length, 6, 'duplicate bindings fetched once');
      productCalls.forEach((c) => assert.equal(c.headers.Authorization, `Bearer ${token}`));
    });

    it('returns an empty list (no product fetches) when nothing is bound, and passes truncated through', async () => {
      let n = 0;
      axiosRoutes([{ url: '/bindings', reply: () => ({ dataDomainBindings: [], nextPageToken: `t${++n}` }) }]);
      const r = await api('GET', route, { query: { dataDomain: 'projects/pd-ddl-none/locations/us/dataDomains/dd' } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { dataProducts: [], truncated: true });
      assert.equal(axiosCallsTo(/\/dataProducts\//).length, 0);
    });

    it('fetches more products than the concurrency limit (8) and preserves order', async () => {
      const names = Array.from({ length: 12 }, (_, i) => `projects/pd-ddl-many/locations/us/dataProducts/p${i}`);
      axiosRoutes([
        { url: '/bindings', reply: { dataDomainBindings: names.map(binding) } },
        { url: /\/dataProducts\//, reply: async (c) => { await delay(5); return { name: c.url.replace(`${DPX}/`, '') }; } },
      ]);
      const r = await api('GET', route, { query: { dataDomain: 'projects/pd-ddl-many/locations/us/dataDomains/dd' } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.dataProducts.map((p) => p.name), names);
    });

    for (const tc of DOMAIN_ERROR_CASES) {
      it(`maps bindings errors: ${tc.name}`, async () => {
        axiosRoutes([{ url: '/bindings', reply: tc.err() }]);
        const r = await api('GET', route, { query: { dataDomain: 'projects/pd-ddl-err/locations/us/dataDomains/dd' } });
        assert.equal(r.status, tc.status);
        assert.match(r.body.error, tc.error);
      });
    }

    it('uses the service-account token for bindings and product fetches in IS_SERVICE_ACCOUNT mode', async () => {
      const restore = setEnv({ IS_SERVICE_ACCOUNT: 'true' });
      try {
        axiosRoutes([
          { url: '/bindings', reply: { dataDomainBindings: [binding('projects/pd-ddl-sa/locations/us/dataProducts/p')] } },
          { url: /\/dataProducts\//, reply: {} },
        ]);
        const r = await api('GET', route, { query: { dataDomain: 'projects/pd-ddl-sa/locations/us/dataDomains/dd' } });
        assert.equal(r.status, 200);
        assert.equal(mocks.axios.calls.length, 2);
        mocks.axios.calls.forEach((c) => assert.equal(c.headers.Authorization, 'Bearer sa-token'));
      } finally { restore(); }
    });
  });
});

// ===========================================================================
// catalog_misc
// ===========================================================================
describe('Glossaries, catalog search, sample data, projects, configs, feedback', () => {
  const { createRequire } = require('node:module');
  const backendRequire = createRequire(CONFIG_PATH);

  beforeEach(() => resetMocks());

  // Runs fn in service-account mode.
  const inSaMode = async (fn) => {
    const restore = setEnv({ IS_SERVICE_ACCOUNT: 'true' });
    try { return await fn(); } finally { restore(); }
  };

  // Runs fn in service-account mode with SA token minting failing (to reach outer catch blocks).
  const withSaTokenFailure = async (err, fn) => {
    const { GoogleAuth } = backendRequire('google-auth-library');
    const original = GoogleAuth.prototype.getAccessToken;
    GoogleAuth.prototype.getAccessToken = async () => { throw err; };
    try { return await inSaMode(fn); } finally { GoogleAuth.prototype.getAccessToken = original; }
  };

  const instancesOf = (client) => mocks.sdkInstances.filter((i) => i.client === client);

  // ---------------------------------------------------------------------------
  describe('GET /api/v1/glossary-children', () => {
    const PARENT = 'projects/catalog_misc-gp/locations/global/glossaries/g1';
    const BASE = `https://dataplex.googleapis.com/v1/${PARENT}`;

    it('returns 400 when parent is missing', async () => {
      const r = await api('GET', '/api/v1/glossary-children');
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { message: 'Bad Request: A "parent" query param is required.' });
      assert.equal(mocks.axios.calls.length, 0);
    });

    it('returns categories and terms, following pagination on each leg', async () => {
      const token = freshToken();
      axiosRoutes([
        { method: 'get', url: (u, c) => u === `${BASE}/categories` && !c.params.pageToken, reply: { categories: [{ name: 'c1' }], nextPageToken: 'p2' } },
        { method: 'get', url: (u, c) => u === `${BASE}/categories` && c.params.pageToken === 'p2', reply: { categories: [{ name: 'c2' }] } },
        { method: 'get', url: `${BASE}/terms`, reply: { terms: [{ name: 't1' }] } },
      ]);
      const r = await api('GET', '/api/v1/glossary-children', { query: { parent: PARENT }, token });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { categories: [{ name: 'c1' }, { name: 'c2' }], terms: [{ name: 't1' }] });
      const cats = axiosCallsTo(`${BASE}/categories`, 'get');
      assert.equal(cats.length, 2);
      assert.deepEqual(cats[0].params, { pageSize: 1000 });
      assert.deepEqual(cats[1].params, { pageSize: 1000, pageToken: 'p2' });
      assert.equal(cats[0].headers.Authorization, `Bearer ${token}`);
      assert.equal(cats[0].headers['Content-Type'], 'application/json');
      const terms = axiosCallsTo(`${BASE}/terms`, 'get');
      assert.equal(terms.length, 1);
      assert.deepEqual(terms[0].params, { pageSize: 1000 });
    });

    it('treats missing keys in the response as empty lists', async () => {
      axiosRoutes([{ method: 'get', url: BASE, reply: {} }]);
      const r = await api('GET', '/api/v1/glossary-children', { query: { parent: PARENT } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { categories: [], terms: [] });
    });

    it('returns 403 only when BOTH legs are denied on the first page', async () => {
      axiosRoutes([{ url: BASE, reply: httpError(403, 'denied') }]);
      const r = await api('GET', '/api/v1/glossary-children', { query: { parent: PARENT } });
      assert.equal(r.status, 403);
      assert.deepEqual(r.body, {
        error: 'Permission Denied: You do not have access to this glossary.',
        details: `Listing categories and terms was denied for ${PARENT}.`,
      });
    });

    it('returns 200 when only one leg is denied', async () => {
      axiosRoutes([
        { url: `${BASE}/categories`, reply: httpError(403, 'denied') },
        { url: `${BASE}/terms`, reply: { terms: [{ name: 't1' }] } },
      ]);
      const r = await api('GET', '/api/v1/glossary-children', { query: { parent: PARENT } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { categories: [], terms: [{ name: 't1' }] });
    });

    it('degrades non-403 failures on both legs to empty lists (200)', async () => {
      axiosRoutes([
        { url: `${BASE}/categories`, reply: httpError(500, 'boom') },
        { url: `${BASE}/terms`, reply: httpError(404, 'nope') },
      ]);
      const r = await api('GET', '/api/v1/glossary-children', { query: { parent: PARENT } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { categories: [], terms: [] });
    });

    it('a 403 on a later page keeps already-fetched items and is not "forbidden"', async () => {
      axiosRoutes([
        { url: (u, c) => u === `${BASE}/categories` && !c.params.pageToken, reply: { categories: [{ name: 'c1' }], nextPageToken: 'p2' } },
        { url: (u, c) => u === `${BASE}/categories` && c.params.pageToken === 'p2', reply: httpError(403, 'denied') },
        { url: `${BASE}/terms`, reply: httpError(403, 'denied') },
      ]);
      const r = await api('GET', '/api/v1/glossary-children', { query: { parent: PARENT } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { categories: [{ name: 'c1' }], terms: [] });
    });

    it('uses the service-account token in service-account mode', async () => {
      axiosRoutes([{ url: BASE, reply: {} }]);
      const r = await inSaMode(() => api('GET', '/api/v1/glossary-children', { query: { parent: PARENT } }));
      assert.equal(r.status, 200);
      assert.equal(mocks.axios.calls.length, 2);
      mocks.axios.calls.forEach((c) => assert.equal(c.headers.Authorization, 'Bearer sa-token'));
    });

    it('maps unexpected errors (outer catch) via checkErrorAndSendResponse', async () => {
      const r = await withSaTokenFailure(new Error('PERMISSION_DENIED: no sa'), () =>
        api('GET', '/api/v1/glossary-children', { query: { parent: PARENT } }));
      assert.equal(r.status, 403);
      assert.equal(r.body.details, 'PERMISSION_DENIED: no sa');
      assert.equal(mocks.axios.calls.length, 0);
    });

    it('outer catch falls back to 500 for generic errors', async () => {
      const r = await withSaTokenFailure(new Error('kaboom'), () =>
        api('GET', '/api/v1/glossary-children', { query: { parent: PARENT } }));
      assert.equal(r.status, 500);
      assert.deepEqual(r.body, { error: 'An internal server error occurred.', details: 'kaboom' });
    });
  });

  // ---------------------------------------------------------------------------
  describe('GET /api/v1/lookup-entry-rest', () => {
    const Q = { project: 'catalog_misc-lp', location: 'us', entry: 'projects/x/locations/us/entryGroups/g/entries/e' };
    const URL_ = 'https://dataplex.googleapis.com/v1/projects/catalog_misc-lp/locations/us:lookupEntry';

    for (const missing of ['project', 'location', 'entry']) {
      it(`returns 400 when ${missing} is missing`, async () => {
        const query = { ...Q, [missing]: undefined };
        const r = await api('GET', '/api/v1/lookup-entry-rest', { query });
        assert.equal(r.status, 400);
        assert.deepEqual(r.body, { message: 'Bad Request: "project", "location" and "entry" query params are required.' });
        assert.equal(mocks.axios.calls.length, 0);
      });
    }

    it('proxies to :lookupEntry with view defaulting to ALL', async () => {
      const token = freshToken();
      axiosRoutes([{ method: 'get', url: URL_, reply: { name: 'e', aspects: {} } }]);
      const r = await api('GET', '/api/v1/lookup-entry-rest', { query: Q, token });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { name: 'e', aspects: {} });
      assert.equal(mocks.axios.calls.length, 1);
      const call = mocks.axios.calls[0];
      assert.equal(call.url, URL_);
      assert.deepEqual(call.params, { entry: Q.entry, view: 'ALL' });
      assert.equal(call.headers.Authorization, `Bearer ${token}`);
    });

    it('forwards an explicit view', async () => {
      axiosRoutes([{ url: URL_, reply: { name: 'e' } }]);
      const r = await api('GET', '/api/v1/lookup-entry-rest', { query: { ...Q, view: 'BASIC' } });
      assert.equal(r.status, 200);
      assert.deepEqual(mocks.axios.calls[0].params, { entry: Q.entry, view: 'BASIC' });
    });

    it('uses the service-account token in service-account mode', async () => {
      axiosRoutes([{ url: URL_, reply: {} }]);
      const r = await inSaMode(() => api('GET', '/api/v1/lookup-entry-rest', { query: Q }));
      assert.equal(r.status, 200);
      assert.equal(mocks.axios.calls[0].headers.Authorization, 'Bearer sa-token');
    });

    for (const [status, expectedError] of [
      [403, 'Permission Denied: The service account does not have the necessary permissions to perform this action.'],
      [401, 'Unauthorized: Authentication is required and has failed or has not yet been provided.'],
      [404, 'Resource Not Found: The specified resource could not be found.'],
      [400, 'Bad Request: The request was invalid or cannot be served.'],
      [500, 'An internal server error occurred.'],
    ]) {
      it(`maps upstream ${status} errors`, async () => {
        axiosRoutes([{ url: URL_, reply: httpError(status, `upstream ${status}`) }]);
        const r = await api('GET', '/api/v1/lookup-entry-rest', { query: Q });
        assert.equal(r.status, status);
        assert.deepEqual(r.body, { error: expectedError, details: `upstream ${status}` });
      });
    }

    it('maps non-HTTP errors (no response) using the error itself', async () => {
      axiosRoutes([{ url: URL_, reply: new Error('socket hang up') }]);
      const r = await api('GET', '/api/v1/lookup-entry-rest', { query: Q });
      assert.equal(r.status, 500);
      assert.equal(r.body.details, 'socket hang up');
    });
  });

  // ---------------------------------------------------------------------------
  describe('POST /api/v1/search-entries', () => {
    it('defaults project to GOOGLE_CLOUD_PROJECT_ID and location to global', async () => {
      const token = freshToken();
      axiosRoutes([{ method: 'post', url: ':searchEntries', reply: { results: [{ a: 1 }], nextPageToken: 'n' } }]);
      const r = await api('POST', '/api/v1/search-entries', { body: { query: 'foo', pageSize: 5 }, token });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { results: [{ a: 1 }], nextPageToken: 'n' });
      const call = mocks.axios.calls[0];
      assert.equal(call.method, 'post');
      assert.equal(call.url, 'https://dataplex.googleapis.com/v1/projects/test-project/locations/global:searchEntries');
      assert.deepEqual(call.data, { query: 'foo', pageSize: 5 });
      assert.equal(call.headers.Authorization, `Bearer ${token}`);
      assert.equal(call.headers['Content-Type'], 'application/json');
    });

    it('uses explicit project/location and strips them from the forwarded body', async () => {
      axiosRoutes([{ method: 'post', url: ':searchEntries', reply: {} }]);
      const body = { project: 'catalog_misc-sp', location: 'us-central1', query: 'q', orderBy: 'relevance', pageToken: 't' };
      const r = await api('POST', '/api/v1/search-entries', { body });
      assert.equal(r.status, 200);
      const call = mocks.axios.calls[0];
      assert.equal(call.url, 'https://dataplex.googleapis.com/v1/projects/catalog_misc-sp/locations/us-central1:searchEntries');
      assert.deepEqual(call.data, { query: 'q', orderBy: 'relevance', pageToken: 't' });
    });

    it('returns 400 when query is missing', async () => {
      const r = await api('POST', '/api/v1/search-entries', { body: { pageSize: 3 } });
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { message: 'Bad Request: A "query" field is required.' });
      assert.equal(mocks.axios.calls.length, 0);
    });

    it('returns 400 when there is no body at all', async () => {
      const r = await api('POST', '/api/v1/search-entries');
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { message: 'Bad Request: A "query" field is required.' });
    });

    it('returns 500 when no project is given and GOOGLE_CLOUD_PROJECT_ID is unset', async () => {
      const restore = setEnv({ GOOGLE_CLOUD_PROJECT_ID: undefined });
      try {
        const r = await api('POST', '/api/v1/search-entries', { body: { query: 'q' } });
        assert.equal(r.status, 500);
        assert.deepEqual(r.body, { message: 'Server Configuration Error: GOOGLE_CLOUD_PROJECT_ID must be set in the .env file.' });
        assert.equal(mocks.axios.calls.length, 0);
      } finally { restore(); }
    });

    it('uses the service-account token in service-account mode', async () => {
      axiosRoutes([{ url: ':searchEntries', reply: {} }]);
      const r = await inSaMode(() => api('POST', '/api/v1/search-entries', { body: { query: 'q' } }));
      assert.equal(r.status, 200);
      assert.equal(mocks.axios.calls[0].headers.Authorization, 'Bearer sa-token');
    });

    for (const status of [403, 401, 404, 400, 500]) {
      it(`maps upstream ${status} errors`, async () => {
        axiosRoutes([{ url: ':searchEntries', reply: httpError(status, `s${status}`) }]);
        const r = await api('POST', '/api/v1/search-entries', { body: { query: 'q' } });
        assert.equal(r.status, status);
        assert.equal(r.body.details, `s${status}`);
      });
    }

    it('maps PERMISSION_DENIED in the message to 403 even with a non-403 code', async () => {
      axiosRoutes([{ url: ':searchEntries', reply: httpError(500, 'PERMISSION_DENIED: nope') }]);
      const r = await api('POST', '/api/v1/search-entries', { body: { query: 'q' } });
      assert.equal(r.status, 403);
    });
  });

  // ---------------------------------------------------------------------------
  describe('GET /api/v1/get-sample-data', () => {
    const FQN = 'bigquery:catalog_misc-sdp.ds1.tbl1';

    it('queries a 10-row sample with a user-token BigQuery client', async () => {
      const token = freshToken();
      mocks.utility.querySampleFromBigQuery = async () => ({ rows: [{ a: 1 }], schema: [] });
      const r = await api('GET', '/api/v1/get-sample-data', { query: { fqn: FQN }, token });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { rows: [{ a: 1 }], schema: [] });
      const bq = instancesOf('BigQuery');
      assert.equal(bq.length, 1);
      assert.equal(bq[0].options.projectId, 'catalog_misc-sdp');
      assert.ok(bq[0].options.authClient, 'authClient set in user mode');
      assert.equal(bq[0].options.authClient.credentials.access_token, token);
      const calls = mocks.utilityCalls.filter((c) => c.fn === 'querySampleFromBigQuery');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].args[1], 'catalog_misc-sdp.ds1.tbl1');
      assert.equal(calls[0].args[2], 10);
    });

    it('uses ADC (no authClient) in service-account mode', async () => {
      mocks.utility.querySampleFromBigQuery = async () => [];
      const r = await inSaMode(() => api('GET', '/api/v1/get-sample-data', { query: { fqn: FQN } }));
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, []);
      const bq = instancesOf('BigQuery');
      assert.deepEqual(bq[0].options, { projectId: 'catalog_misc-sdp' });
    });

    it('returns 400 when fqn is missing', async () => {
      const msg = 'An "fqn" query parameter is required.';
      const r = await api('GET', '/api/v1/get-sample-data');
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { error: 'Bad Request: The request was invalid or cannot be served.', message: msg, details: msg });
      assert.equal(mocks.utilityCalls.length, 0);
      assert.equal(instancesOf('BigQuery').length, 0);
    });

    it('returns 400 for a malformed fqn (no ":" / empty project part)', async () => {
      const msg = 'fqn must look like "bigquery:project.dataset.table".';
      for (const fqn of ['no-colon', 'bigquery:', 'bigquery:.ds.t']) {
        const r = await api('GET', '/api/v1/get-sample-data', { query: { fqn } });
        assert.equal(r.status, 400, fqn);
        assert.deepEqual(r.body, { error: 'Bad Request: The request was invalid or cannot be served.', message: msg, details: msg });
      }
      assert.equal(mocks.utilityCalls.length, 0);
      assert.equal(instancesOf('BigQuery').length, 0);
    });

    it('maps a 403 from BigQuery to 403', async () => {
      mocks.utility.querySampleFromBigQuery = async () => { throw grpcError(403, 'Access Denied'); };
      const r = await api('GET', '/api/v1/get-sample-data', { query: { fqn: FQN } });
      assert.equal(r.status, 403);
      assert.equal(r.body.details, 'Access Denied');
    });

    it('maps a FORBIDDEN reason to 403', async () => {
      mocks.utility.querySampleFromBigQuery = async () => { throw Object.assign(new Error('x'), { errors: [{ reason: 'FORBIDDEN' }] }); };
      const r = await api('GET', '/api/v1/get-sample-data', { query: { fqn: FQN } });
      assert.equal(r.status, 403);
    });

    it('maps a 404 from BigQuery to 404', async () => {
      mocks.utility.querySampleFromBigQuery = async () => { throw grpcError(404, 'Not found: Table'); };
      const r = await api('GET', '/api/v1/get-sample-data', { query: { fqn: FQN } });
      assert.equal(r.status, 404);
    });

    it('maps a badRequest reason to 400', async () => {
      mocks.utility.querySampleFromBigQuery = async () => { throw Object.assign(new Error('bad'), { errors: [{ reason: 'badRequest' }] }); };
      const r = await api('GET', '/api/v1/get-sample-data', { query: { fqn: FQN } });
      assert.equal(r.status, 400);
    });

    it('maps other errors to 500', async () => {
      mocks.utility.querySampleFromBigQuery = async () => { throw new Error('backend error'); };
      const r = await api('GET', '/api/v1/get-sample-data', { query: { fqn: FQN } });
      assert.equal(r.status, 500);
      assert.deepEqual(r.body, { error: 'An internal server error occurred.', details: 'backend error' });
    });
  });

  // ---------------------------------------------------------------------------
  describe('GET /api/v1/projects', () => {
    it('returns the first element of searchProjects using the caller token', async () => {
      const token = freshToken();
      const list = [{ projectId: 'catalog_misc-p1', name: 'projects/101' }];
      mocks.sdk.ProjectsClient.searchProjects = async () => [list, null, {}];
      const r = await api('GET', '/api/v1/projects', { token });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, list);
      const calls = sdkCallsTo('ProjectsClient', 'searchProjects');
      assert.equal(calls.length, 1);
      assert.deepEqual(calls[0].args, []);
      const inst = instancesOf('ProjectsClient');
      assert.equal(inst[0].options.auth.constructor.name, 'CustomGoogleAuth');
      assert.equal(inst[0].options.auth.token, token);
    });

    it('uses the service-account auth in service-account mode', async () => {
      mocks.sdk.ProjectsClient.searchProjects = async () => [[]];
      const r = await inSaMode(() => api('GET', '/api/v1/projects'));
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, []);
      const inst = instancesOf('ProjectsClient');
      assert.notEqual(inst[0].options.auth.constructor.name, 'CustomGoogleAuth');
    });

    it('maps PERMISSION_DENIED to 403', async () => {
      mocks.sdk.ProjectsClient.searchProjects = async () => { throw grpcError(7, '7 PERMISSION_DENIED: denied'); };
      const r = await api('GET', '/api/v1/projects');
      assert.equal(r.status, 403);
      assert.equal(r.body.details, '7 PERMISSION_DENIED: denied');
    });

    it('maps UNAUTHENTICATED reason to 401', async () => {
      mocks.sdk.ProjectsClient.searchProjects = async () => { throw Object.assign(new Error('auth'), { errors: [{ reason: 'UNAUTHENTICATED' }] }); };
      const r = await api('GET', '/api/v1/projects');
      assert.equal(r.status, 401);
    });

    it('maps other errors to 500', async () => {
      mocks.sdk.ProjectsClient.searchProjects = async () => { throw grpcError(14, 'UNAVAILABLE'); };
      const r = await api('GET', '/api/v1/projects');
      assert.equal(r.status, 500);
    });
  });

  // ---------------------------------------------------------------------------
  describe('GET /api/v1/tag-templates', () => {
    it('lists tag templates for the configured project/location', async () => {
      const token = freshToken();
      mocks.sdk.DataCatalogClient.listTagTemplates = async () => [[{ name: 'tt1' }], null, {}];
      const r = await api('GET', '/api/v1/tag-templates', { token });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, [{ name: 'tt1' }]);
      const calls = sdkCallsTo('DataCatalogClient', 'listTagTemplates');
      assert.deepEqual(calls[0].args, [{ parent: 'projects/test-project/locations/global' }]);
      assert.equal(instancesOf('DataCatalogClient')[0].options.auth.token, token);
    });

    it('returns 500 when GCP_LOCATION is unset', async () => {
      const restore = setEnv({ GCP_LOCATION: undefined });
      try {
        const r = await api('GET', '/api/v1/tag-templates');
        assert.equal(r.status, 500);
        assert.deepEqual(r.body, { message: 'Server Configuration Error: GOOGLE_CLOUD_PROJECT_ID and GCP_LOCATION must be set in the .env file.' });
        assert.equal(mocks.sdkCalls.length, 0);
      } finally { restore(); }
    });

    it('returns 500 when GOOGLE_CLOUD_PROJECT_ID is unset', async () => {
      const restore = setEnv({ GOOGLE_CLOUD_PROJECT_ID: undefined });
      try {
        const r = await api('GET', '/api/v1/tag-templates');
        assert.equal(r.status, 500);
        assert.match(r.body.message, /Server Configuration Error/);
      } finally { restore(); }
    });

    it('uses the service-account auth in service-account mode', async () => {
      mocks.sdk.DataCatalogClient.listTagTemplates = async () => [[]];
      const r = await inSaMode(() => api('GET', '/api/v1/tag-templates'));
      assert.equal(r.status, 200);
      assert.notEqual(instancesOf('DataCatalogClient')[0].options.auth.constructor.name, 'CustomGoogleAuth');
    });

    it('maps 403 errors', async () => {
      mocks.sdk.DataCatalogClient.listTagTemplates = async () => { throw grpcError(403, 'forbidden'); };
      const r = await api('GET', '/api/v1/tag-templates');
      assert.equal(r.status, 403);
    });

    it('maps other errors to 500', async () => {
      mocks.sdk.DataCatalogClient.listTagTemplates = async () => { throw new Error('oops'); };
      const r = await api('GET', '/api/v1/tag-templates');
      assert.equal(r.status, 500);
      assert.equal(r.body.details, 'oops');
    });
  });

  // ---------------------------------------------------------------------------
  describe('POST /api/v1/get-aspect-detail', () => {
    const NAME = 'projects/catalog_misc-ap/locations/global/aspectTypes/at1';

    it('returns the aspect type', async () => {
      const token = freshToken();
      mocks.sdk.CatalogServiceClient.getAspectType = async () => [{ name: NAME, metadataTemplate: {} }];
      const r = await api('POST', '/api/v1/get-aspect-detail', { body: { name: NAME }, token });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { name: NAME, metadataTemplate: {} });
      assert.deepEqual(sdkCallsTo('CatalogServiceClient', 'getAspectType')[0].args, [{ name: NAME }]);
      assert.equal(instancesOf('CatalogServiceClient')[0].options.auth.token, token);
    });

    it('returns 400 when name is missing', async () => {
      const r = await api('POST', '/api/v1/get-aspect-detail', { body: {} });
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { message: 'Bad Request: A "name" field is required.' });
      assert.equal(mocks.sdkCalls.length, 0);
    });

    it('returns 400 (name required) when there is no request body', async () => {
      const r = await api('POST', '/api/v1/get-aspect-detail');
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { message: 'Bad Request: A "name" field is required.' });
      assert.equal(mocks.sdkCalls.length, 0);
    });

    it('uses the service-account auth in service-account mode', async () => {
      mocks.sdk.CatalogServiceClient.getAspectType = async () => [{ name: NAME }];
      const r = await inSaMode(() => api('POST', '/api/v1/get-aspect-detail', { body: { name: NAME } }));
      assert.equal(r.status, 200);
      assert.notEqual(instancesOf('CatalogServiceClient')[0].options.auth.constructor.name, 'CustomGoogleAuth');
    });

    it('maps 404 code to 404', async () => {
      mocks.sdk.CatalogServiceClient.getAspectType = async () => { throw grpcError(404, 'missing'); };
      const r = await api('POST', '/api/v1/get-aspect-detail', { body: { name: NAME } });
      assert.equal(r.status, 404);
    });

    it('maps a gRPC NOT_FOUND (code 5) to 404', async () => {
      mocks.sdk.CatalogServiceClient.getAspectType = async () => { throw grpcError(5, '5 NOT_FOUND: notFound'); };
      const r = await api('POST', '/api/v1/get-aspect-detail', { body: { name: NAME } });
      assert.equal(r.status, 404);
      assert.equal(r.body.details, '5 NOT_FOUND: notFound');
    });

    it('maps PERMISSION_DENIED to 403', async () => {
      mocks.sdk.CatalogServiceClient.getAspectType = async () => { throw grpcError(7, '7 PERMISSION_DENIED: x'); };
      const r = await api('POST', '/api/v1/get-aspect-detail', { body: { name: NAME } });
      assert.equal(r.status, 403);
    });

    it('maps 400 code to 400', async () => {
      mocks.sdk.CatalogServiceClient.getAspectType = async () => { throw grpcError(400, 'bad name'); };
      const r = await api('POST', '/api/v1/get-aspect-detail', { body: { name: NAME } });
      assert.equal(r.status, 400);
      assert.equal(r.body.details, 'bad name');
    });
  });

  // ---------------------------------------------------------------------------
  describe('GET /api/v1/app-configs', () => {
    const CUR = { projectId: 'test-project', name: 'projects/900001', displayName: 'Test Project', extra: 'x' };

    // getProject dispatcher by name; `byName` values are results or Errors (or fns).
    const projectsMock = ({ searchList = [], byName = {} } = {}) => {
      mocks.sdk.ProjectsClient.searchProjects = async () => [searchList, null, {}];
      mocks.sdk.ProjectsClient.getProject = async ({ name }) => {
        let v = byName[name];
        if (typeof v === 'function') v = v();
        if (v instanceof Error) throw v;
        if (v === undefined) throw grpcError(5, `unexpected getProject ${name}`);
        return [v];
      };
    };

    it('builds the full config payload', async () => {
      const token = freshToken();
      mocks.sdk.CatalogServiceClient.searchEntries = async () => [[
        { dataplexEntry: { name: 'a1', fullyQualifiedName: 'fqn1', entrySource: { s: 1 }, entryType: 'et', aspects: { big: true } }, other: 1 },
        {},
        null,
      ]];
      projectsMock({
        searchList: [
          { projectId: 'test-project', name: 'projects/900001', displayName: 'dup' },
          { projectId: 'catalog_misc-ac2', name: 'projects/900002', displayName: 'P2', labels: {} },
        ],
        byName: {
          'projects/test-project': CUR,
          'projects/catalog_misc-acfg1': { projectId: 'catalog_misc-acfg1', name: 'projects/900011', displayName: 'C1' },
          'projects/catalog_misc-acfg2': { name: 'projects/900012' },
        },
      });
      mocks.config = { projects: ['catalog_misc-acfg1', 'catalog_misc-acfg2'], products: 'BigQuery', assets: 'Table', aspectType: ['at1'] };

      const r = await api('GET', '/api/v1/app-configs', { token });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, {
        aspects: [
          { dataplexEntry: { name: 'a1', fullyQualifiedName: 'fqn1', entrySource: { s: 1 }, entryType: 'et' } },
          { dataplexEntry: {} },
          { dataplexEntry: {} },
        ],
        projects: [
          { projectId: 'test-project', name: 'projects/900001', displayName: 'Test Project' },
          { projectId: 'catalog_misc-ac2', name: 'projects/900002', displayName: 'P2' },
        ],
        projectsRestricted: true,
        configuredProjectIds: ['catalog_misc-acfg1', 'catalog_misc-acfg2'],
        configuredProjects: [
          { projectId: 'catalog_misc-acfg1', projectNumber: '900011' },
          { projectId: 'catalog_misc-acfg2', projectNumber: '900012' },
        ],
        configuredProjectsComplete: true,
        defaultSearchProduct: 'BigQuery',
        defaultSearchAssets: 'Table',
        browseByAspectTypes: ['at1'],
      });

      assert.deepEqual(sdkCallsTo('CatalogServiceClient', 'searchEntries')[0].args, [{
        name: 'projects/test-project/locations/global',
        query: 'type=projects/dataplex-types/locations/global/entryTypes/aspecttype',
        pageSize: 999,
      }]);
      assert.deepEqual(sdkCallsTo('ProjectsClient', 'searchProjects')[0].args, [{ pageSize: 2000 }, { autoPaginate: false }]);
      const gp = sdkCallsTo('ProjectsClient', 'getProject').map((c) => c.args[0].name);
      assert.deepEqual(gp.sort(), ['projects/catalog_misc-acfg1', 'projects/catalog_misc-acfg2', 'projects/test-project']);
      assert.equal(instancesOf('CatalogServiceClient')[0].options.auth.token, token);
      assert.equal(instancesOf('ProjectsClient')[0].options.auth.token, token);
    });

    it('uses defaults when configData is empty', async () => {
      mocks.sdk.CatalogServiceClient.searchEntries = async () => [[]];
      projectsMock({ searchList: [], byName: { 'projects/test-project': CUR } });
      const r = await api('GET', '/api/v1/app-configs');
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, {
        aspects: [],
        projects: [{ projectId: 'test-project', name: 'projects/900001', displayName: 'Test Project' }],
        projectsRestricted: false,
        configuredProjectIds: [],
        configuredProjects: [],
        configuredProjectsComplete: true,
        defaultSearchProduct: 'All',
        defaultSearchAssets: '',
        browseByAspectTypes: [],
      });
      assert.equal(sdkCallsTo('ProjectsClient', 'getProject').length, 1);
    });

    it('handles an empty searchEntries/searchProjects response (undefined first element)', async () => {
      mocks.sdk.CatalogServiceClient.searchEntries = async () => [];
      mocks.sdk.ProjectsClient.searchProjects = async () => [];
      mocks.sdk.ProjectsClient.getProject = async () => [CUR];
      const r = await api('GET', '/api/v1/app-configs');
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.aspects, []);
      assert.equal(r.body.projects.length, 1);
    });

    it('retries a failed configured-project lookup once and succeeds', async () => {
      let attempts = 0;
      mocks.sdk.CatalogServiceClient.searchEntries = async () => [[]];
      projectsMock({
        byName: {
          'projects/test-project': CUR,
          'projects/catalog_misc-aretry': () => (++attempts === 1 ? grpcError(14, 'UNAVAILABLE') : { projectId: 'catalog_misc-aretry', name: 'projects/900021' }),
        },
      });
      mocks.config = { projects: ['catalog_misc-aretry'] };
      const r = await api('GET', '/api/v1/app-configs');
      assert.equal(r.status, 200);
      assert.equal(attempts, 2);
      assert.deepEqual(r.body.configuredProjects, [{ projectId: 'catalog_misc-aretry', projectNumber: '900021' }]);
      assert.equal(r.body.configuredProjectsComplete, true);
    });

    it('flags configuredProjectsComplete=false when a project persistently fails or has no number', async () => {
      let failing = 0;
      mocks.sdk.CatalogServiceClient.searchEntries = async () => [[]];
      projectsMock({
        byName: {
          'projects/test-project': CUR,
          'projects/catalog_misc-aok': { projectId: 'catalog_misc-aok', name: 'projects/900031' },
          'projects/catalog_misc-afail': () => { failing += 1; return grpcError(7, 'PERMISSION_DENIED'); },
          'projects/catalog_misc-anonum': { projectId: 'catalog_misc-anonum' },
        },
      });
      mocks.config = { projects: ['catalog_misc-aok', 'catalog_misc-afail', 'catalog_misc-anonum'] };
      const r = await api('GET', '/api/v1/app-configs');
      assert.equal(r.status, 200);
      assert.equal(failing, 2, 'failed lookup retried exactly once');
      assert.deepEqual(r.body.configuredProjects, [{ projectId: 'catalog_misc-aok', projectNumber: '900031' }]);
      assert.equal(r.body.configuredProjectsComplete, false);
      assert.equal(r.body.projectsRestricted, true);
      assert.deepEqual(r.body.configuredProjectIds, ['catalog_misc-aok', 'catalog_misc-afail', 'catalog_misc-anonum']);
    });

    it('a failure of the initial fan-out returns empty lists but keeps the config', async () => {
      mocks.sdk.CatalogServiceClient.searchEntries = async () => { throw grpcError(7, 'PERMISSION_DENIED'); };
      projectsMock({
        byName: {
          'projects/test-project': CUR,
          'projects/catalog_misc-alost': { projectId: 'catalog_misc-alost', name: 'projects/900041' },
        },
      });
      mocks.config = { projects: ['catalog_misc-alost'], products: 'BigQuery' };
      const r = await api('GET', '/api/v1/app-configs');
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.aspects, []);
      assert.deepEqual(r.body.projects, []);
      assert.equal(r.body.projectsRestricted, true);
      assert.deepEqual(r.body.configuredProjectIds, ['catalog_misc-alost']);
      assert.deepEqual(r.body.configuredProjects, [{ projectId: 'catalog_misc-alost', projectNumber: '900041' }]);
      assert.equal(r.body.configuredProjectsComplete, true);
      assert.equal(r.body.defaultSearchProduct, 'BigQuery');
    });

    it('a searchProjects / getProject failure also keeps the config', async () => {
      mocks.sdk.CatalogServiceClient.searchEntries = async () => [[{ dataplexEntry: { name: 'a' } }]];
      mocks.sdk.ProjectsClient.searchProjects = async () => { throw new Error('boom'); };
      mocks.sdk.ProjectsClient.getProject = async ({ name }) => {
        if (name === 'projects/catalog_misc-akeep') return [{ projectId: 'catalog_misc-akeep', name: 'projects/900042' }];
        throw grpcError(14, 'UNAVAILABLE');
      };
      mocks.config = { projects: ['catalog_misc-akeep'], assets: 'Table' };
      const r = await api('GET', '/api/v1/app-configs');
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.aspects, []);
      assert.deepEqual(r.body.projects, []);
      assert.deepEqual(r.body.configuredProjects, [{ projectId: 'catalog_misc-akeep', projectNumber: '900042' }]);
      assert.equal(r.body.defaultSearchAssets, 'Table');
    });

    it('a config read failure falls back to {} (fan-out results are kept)', async () => {
      mocks.sdk.CatalogServiceClient.searchEntries = async () => [[{ dataplexEntry: { name: 'a' } }]];
      projectsMock({ byName: { 'projects/test-project': CUR } });
      mocks.config = new Error('ENOENT');
      const r = await api('GET', '/api/v1/app-configs');
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.aspects, [{ dataplexEntry: { name: 'a' } }]);
      assert.deepEqual(r.body.projects, [{ projectId: 'test-project', name: 'projects/900001', displayName: 'Test Project' }]);
      assert.equal(r.body.projectsRestricted, false);
      assert.deepEqual(r.body.configuredProjectIds, []);
      assert.equal(r.body.configuredProjectsComplete, true);
      assert.equal(r.body.defaultSearchProduct, 'All');
    });

    it('invalid JSON in the config file falls back to {} (fan-out results are kept)', async () => {
      mocks.sdk.CatalogServiceClient.searchEntries = async () => [[]];
      projectsMock({ byName: { 'projects/test-project': CUR } });
      mocks.config = '{not json';
      const r = await api('GET', '/api/v1/app-configs');
      assert.equal(r.status, 200);
      assert.equal(r.body.projects.length, 1);
      assert.equal(r.body.projectsRestricted, false);
      assert.equal(r.body.defaultSearchProduct, 'All');
    });

    it('treats an empty config file as {}', async () => {
      mocks.sdk.CatalogServiceClient.searchEntries = async () => [[]];
      projectsMock({ byName: { 'projects/test-project': CUR } });
      mocks.config = '';
      const r = await api('GET', '/api/v1/app-configs');
      assert.equal(r.status, 200);
      assert.equal(r.body.projects.length, 1);
      assert.equal(r.body.projectsRestricted, false);
    });

    it('omits the current project when its lookup resolves to nothing (no 500)', async () => {
      mocks.sdk.CatalogServiceClient.searchEntries = async () => [[]];
      mocks.sdk.ProjectsClient.searchProjects = async () => [[{ projectId: 'catalog_misc-aother', name: 'projects/900051', displayName: 'O' }]];
      mocks.sdk.ProjectsClient.getProject = async () => [undefined];
      const r = await api('GET', '/api/v1/app-configs');
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.projects, [{ projectId: 'catalog_misc-aother', name: 'projects/900051', displayName: 'O' }]);
    });

    it('returns 500 when GOOGLE_CLOUD_PROJECT_ID is unset', async () => {
      const restore = setEnv({ GOOGLE_CLOUD_PROJECT_ID: undefined });
      try {
        const r = await api('GET', '/api/v1/app-configs');
        assert.equal(r.status, 500);
        assert.deepEqual(r.body, { message: 'Server Configuration Error: GOOGLE_CLOUD_PROJECT_ID and GCP_LOCATION must be set in the .env file.' });
        assert.equal(mocks.sdkCalls.length, 0);
      } finally { restore(); }
    });

    it('returns 500 when GCP_LOCATION is unset', async () => {
      const restore = setEnv({ GCP_LOCATION: undefined });
      try {
        const r = await api('GET', '/api/v1/app-configs');
        assert.equal(r.status, 500);
        assert.match(r.body.message, /Server Configuration Error/);
      } finally { restore(); }
    });

    it('uses the service-account auth in service-account mode', async () => {
      mocks.sdk.CatalogServiceClient.searchEntries = async () => [[]];
      projectsMock({ byName: { 'projects/test-project': CUR } });
      const r = await inSaMode(() => api('GET', '/api/v1/app-configs'));
      assert.equal(r.status, 200);
      assert.notEqual(instancesOf('CatalogServiceClient')[0].options.auth.constructor.name, 'CustomGoogleAuth');
      assert.notEqual(instancesOf('ProjectsClient')[0].options.auth.constructor.name, 'CustomGoogleAuth');
    });
  });

  // ---------------------------------------------------------------------------
  describe('POST /api/v1/send-feedback', () => {
    const VALID = { message: 'hello', requesterEmail: 'user@example.com', projectId: 'catalog_misc-fp', projectAdmin: ['a@example.com'] };

    const badCases = [
      ['missing requesterEmail', { ...VALID, requesterEmail: undefined }, 'Requester email is required and must be a non-empty string'],
      ['non-string requesterEmail', { ...VALID, requesterEmail: 42 }, 'Requester email is required and must be a non-empty string'],
      ['blank requesterEmail', { ...VALID, requesterEmail: '   ' }, 'Requester email is required and must be a non-empty string'],
      ['missing projectId', { ...VALID, projectId: undefined }, 'Project ID is required and must be a non-empty string'],
      ['non-string projectId', { ...VALID, projectId: 7 }, 'Project ID is required and must be a non-empty string'],
      ['blank projectId', { ...VALID, projectId: ' ' }, 'Project ID is required and must be a non-empty string'],
      ['non-array projectAdmin', { ...VALID, projectAdmin: 'a@example.com' }, 'Emails should array of email strings'],
      ['projectAdmin with non-string', { ...VALID, projectAdmin: ['a@example.com', 1] }, 'Emails should array of email strings'],
      ['invalid email format', { ...VALID, requesterEmail: 'not-an-email' }, 'Invalid email format'],
    ];
    for (const [label, body, error] of badCases) {
      it(`returns 400 for ${label}`, async () => {
        const r = await api('POST', '/api/v1/send-feedback', { body });
        assert.equal(r.status, 400);
        assert.deepEqual(r.body, { success: false, error });
        assert.equal(mocks.emailCalls.length, 0);
      });
    }

    it('sends the feedback email and returns 200', async () => {
      const token = freshToken();
      mocks.email.sendFeedbackEmail = async () => ({ success: true, messageId: 'msg-1' });
      const r = await api('POST', '/api/v1/send-feedback', { body: VALID, token });
      assert.equal(r.status, 200);
      assert.equal(r.body.success, true);
      assert.equal(r.body.message, 'Feedback submitted successfully');
      const { submittedAt, ...data } = r.body.data;
      assert.deepEqual(data, { requesterEmail: 'user@example.com', projectId: 'catalog_misc-fp', projectAdmin: ['a@example.com'], messageId: 'msg-1' });
      assert.ok(!Number.isNaN(Date.parse(submittedAt)));
      assert.equal(mocks.emailCalls.length, 1);
      assert.equal(mocks.emailCalls[0].fn, 'sendFeedbackEmail');
      assert.deepEqual(mocks.emailCalls[0].args, [token, 'hello', 'user@example.com', 'catalog_misc-fp', ['a@example.com']]);
    });

    it('defaults message to "" and projectAdmin to []', async () => {
      mocks.email.sendFeedbackEmail = async () => ({ success: true, messageId: 'm2' });
      const r = await api('POST', '/api/v1/send-feedback', { body: { requesterEmail: 'u@example.com', projectId: 'catalog_misc-fp2' } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.data.projectAdmin, []);
      const args = mocks.emailCalls[0].args;
      assert.equal(args[1], '');
      assert.deepEqual(args[4], []);
    });

    it('returns 500 with details when the email service reports failure', async () => {
      mocks.email.sendFeedbackEmail = async () => ({ success: false, error: 'smtp down' });
      const r = await api('POST', '/api/v1/send-feedback', { body: VALID });
      assert.equal(r.status, 500);
      assert.deepEqual(r.body, { success: false, error: 'Failed to feedback email', details: 'smtp down' });
    });

    it('returns 500 from the catch block when the email service throws', async () => {
      mocks.email.sendFeedbackEmail = async () => { throw new Error('gmail exploded'); };
      const r = await api('POST', '/api/v1/send-feedback', { body: VALID });
      assert.equal(r.status, 500);
      assert.deepEqual(r.body, {
        success: false,
        error: 'Internal server error',
        message: 'Failed to process access request',
        details: 'gmail exploded',
      });
    });

    it('returns 400 (requester email validation) when no body is sent', async () => {
      const r = await api('POST', '/api/v1/send-feedback');
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { success: false, error: 'Requester email is required and must be a non-empty string' });
      assert.equal(mocks.emailCalls.length, 0);
    });
  });

  // ---------------------------------------------------------------------------
  describe('GET /api/v1/get-projects', () => {
    const CUR = { projectId: 'test-project', name: 'projects/910001', displayName: 'Cur', extra: 1 };

    const mockProjects = (searchList, current) => {
      mocks.sdk.ProjectsClient.searchProjects = async () => [searchList, null, {}];
      mocks.sdk.ProjectsClient.getProject = async () => [current];
    };

    it('pins the configured project first, de-duplicates and maps fields', async () => {
      const token = freshToken();
      mockProjects([
        { projectId: 'catalog_misc-gp1', name: 'projects/910002', displayName: 'One', labels: {} },
        { projectId: 'test-project', name: 'projects/910001', displayName: 'Dup' },
      ], CUR);
      const r = await api('GET', '/api/v1/get-projects', { token });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, [
        { projectId: 'test-project', name: 'projects/910001', displayName: 'Cur' },
        { projectId: 'catalog_misc-gp1', name: 'projects/910002', displayName: 'One' },
      ]);
      assert.deepEqual(sdkCallsTo('ProjectsClient', 'searchProjects')[0].args, [{ pageSize: 1000 }]);
      assert.deepEqual(sdkCallsTo('ProjectsClient', 'getProject')[0].args, [{ name: 'projects/test-project' }]);
      assert.equal(instancesOf('ProjectsClient')[0].options.auth.token, token);
    });

    it('omits the current project when getProject resolves to nothing', async () => {
      mockProjects([{ projectId: 'catalog_misc-gp2', name: 'projects/910003', displayName: 'Two' }], undefined);
      const r = await api('GET', '/api/v1/get-projects');
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, [{ projectId: 'catalog_misc-gp2', name: 'projects/910003', displayName: 'Two' }]);
    });

    it('handles an empty searchProjects response', async () => {
      mocks.sdk.ProjectsClient.searchProjects = async () => [];
      mocks.sdk.ProjectsClient.getProject = async () => [CUR];
      const r = await api('GET', '/api/v1/get-projects');
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, [{ projectId: 'test-project', name: 'projects/910001', displayName: 'Cur' }]);
    });

    it('caches per user and ?fresh=1 bypasses the cache', async () => {
      const token = freshToken();
      mockProjects([{ projectId: 'catalog_misc-gpc1', name: 'projects/910010', displayName: 'A' }], undefined);
      const r1 = await api('GET', '/api/v1/get-projects', { token });
      assert.equal(r1.status, 200);
      assert.equal(sdkCallsTo('ProjectsClient', 'searchProjects').length, 1);

      mockProjects([{ projectId: 'catalog_misc-gpc2', name: 'projects/910011', displayName: 'B' }], undefined);
      const r2 = await api('GET', '/api/v1/get-projects', { token });
      assert.deepEqual(r2.body, r1.body, 'served from cache');
      assert.equal(sdkCallsTo('ProjectsClient', 'searchProjects').length, 1);

      const r3 = await api('GET', '/api/v1/get-projects', { token, query: { fresh: '1' } });
      assert.equal(sdkCallsTo('ProjectsClient', 'searchProjects').length, 2);
      assert.deepEqual(r3.body, [{ projectId: 'catalog_misc-gpc2', name: 'projects/910011', displayName: 'B' }]);

      // A different user does not see the first user's cache.
      const r4 = await api('GET', '/api/v1/get-projects');
      assert.equal(r4.status, 200);
      assert.equal(sdkCallsTo('ProjectsClient', 'searchProjects').length, 3);
    });

    it('does not cache failures', async () => {
      const token = freshToken();
      mocks.sdk.ProjectsClient.searchProjects = async () => { throw grpcError(7, '7 PERMISSION_DENIED: no'); };
      mocks.sdk.ProjectsClient.getProject = async () => [CUR];
      const r1 = await api('GET', '/api/v1/get-projects', { token });
      assert.equal(r1.status, 403);
      assert.equal(r1.body.details, '7 PERMISSION_DENIED: no');

      mockProjects([], CUR);
      const r2 = await api('GET', '/api/v1/get-projects', { token });
      assert.equal(r2.status, 200);
      assert.equal(r2.body.length, 1);
    });

    it('surfaces a getProject failure as an error (no partial 200)', async () => {
      mocks.sdk.ProjectsClient.searchProjects = async () => [[{ projectId: 'catalog_misc-gp3', name: 'projects/910004' }]];
      mocks.sdk.ProjectsClient.getProject = async () => { throw new Error('deadline exceeded'); };
      const r = await api('GET', '/api/v1/get-projects');
      assert.equal(r.status, 500);
      assert.deepEqual(r.body, { error: 'An internal server error occurred.', details: 'deadline exceeded' });
    });

    it('maps UNAUTHENTICATED reason to 401', async () => {
      mocks.sdk.ProjectsClient.searchProjects = async () => { throw Object.assign(new Error('x'), { errors: [{ reason: 'UNAUTHENTICATED' }] }); };
      mocks.sdk.ProjectsClient.getProject = async () => [CUR];
      const r = await api('GET', '/api/v1/get-projects');
      assert.equal(r.status, 401);
    });

    it('returns 500 when GCP_LOCATION is unset', async () => {
      const restore = setEnv({ GCP_LOCATION: undefined });
      try {
        const r = await api('GET', '/api/v1/get-projects');
        assert.equal(r.status, 500);
        assert.deepEqual(r.body, { message: 'Server Configuration Error: GOOGLE_CLOUD_PROJECT_ID and GCP_LOCATION must be set in the .env file.' });
        assert.equal(mocks.sdkCalls.length, 0);
      } finally { restore(); }
    });

    it('returns 500 when GOOGLE_CLOUD_PROJECT_ID is unset', async () => {
      const restore = setEnv({ GOOGLE_CLOUD_PROJECT_ID: undefined });
      try {
        const r = await api('GET', '/api/v1/get-projects');
        assert.equal(r.status, 500);
        assert.match(r.body.message, /Server Configuration Error/);
      } finally { restore(); }
    });

    it('uses the service-account auth in service-account mode', async () => {
      mockProjects([], CUR);
      const r = await inSaMode(() => api('GET', '/api/v1/get-projects'));
      assert.equal(r.status, 200);
      assert.notEqual(instancesOf('ProjectsClient')[0].options.auth.constructor.name, 'CustomGoogleAuth');
    });
  });
});

// ===========================================================================
// legacy_lineage
// ===========================================================================
describe('Legacy lineage routes', () => {
  beforeEach(() => resetMocks());

  const PARENT = 'projects/legacy_lineage-proj/locations/us';
  const FQN = 'bigquery:legacy_lineage-proj.ds.center';

  const link = (name, src, tgt) => ({
    name,
    source: { fullyQualifiedName: src },
    target: { fullyQualifiedName: tgt },
  });

  // searchLinks fake: dispatch on direction + fqn. `table` = { 'source:<fqn>': links|Error|fn, 'target:<fqn>': ... }.
  const searchLinksBy = (table) => async (req) => {
    const key = req.source ? `source:${req.source.fullyQualifiedName}` : `target:${req.target.fullyQualifiedName}`;
    if (!(key in table)) return [[], null, {}];
    const v = table[key];
    if (v instanceof Error) throw v;
    return [typeof v === 'function' ? v() : v, null, {}];
  };

  const lineageInstances = () => mocks.sdkInstances.filter((i) => i.client === 'LineageClient');

  // Error-mapping cases shared by checkErrorAndSendResponse.
  const errorCases = [
    { name: 'gRPC PERMISSION_DENIED message -> 403', err: () => grpcError(7, '7 PERMISSION_DENIED: no access'), status: 403 },
    { name: 'code 403 -> 403', err: () => grpcError(403, 'forbidden'), status: 403 },
    { name: 'errors[0].reason FORBIDDEN -> 403', err: () => Object.assign(new Error('nope'), { errors: [{ reason: 'FORBIDDEN' }] }), status: 403 },
    { name: 'code 401 -> 401', err: () => grpcError(401, 'bad creds'), status: 401 },
    { name: 'message "unauthorized" -> 401', err: () => new Error('Request Unauthorized'), status: 401 },
    { name: 'errors[0].reason UNAUTHENTICATED -> 401', err: () => Object.assign(new Error('x'), { errors: [{ reason: 'UNAUTHENTICATED' }] }), status: 401 },
    { name: 'code 404 -> 404', err: () => grpcError(404, 'missing'), status: 404 },
    { name: 'code 400 -> 400', err: () => grpcError(400, 'bad'), status: 400 },
    { name: 'errors[0].reason badRequest -> 400', err: () => Object.assign(new Error('x'), { errors: [{ reason: 'badRequest' }] }), status: 400 },
    { name: 'gRPC NOT_FOUND (code 5, "notFound" message) -> 404', err: () => grpcError(5, '5 NOT_FOUND: notFound'), status: 404 },
    { name: 'gRPC PERMISSION_DENIED (code 7, plain message) -> 403', err: () => grpcError(7, 'denied'), status: 403 },
    { name: 'axios 401 (no unauthorized text) -> 500, not 401', err: () => httpError(401, 'upstream creds'), status: 500 },
    { name: 'generic error -> 500', err: () => new Error('boom'), status: 500 },
  ];

  // -------------------------------------------------------------------------
  describe('POST /api/v1/lineage', () => {
    afterEach(() => { delete globalThis.batchData; });

    it('returns 400 when neither fqn nor parent is given', async () => {
      const r = await api('POST', '/api/v1/lineage', { body: {} });
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { message: 'Bad Request: A "fqn and parent" field is required.' });
      assert.equal(mocks.sdkCalls.length, 0);
    });

    it('happy path: merges batchSearchLinkProcesses results into source/target links', async () => {
      const ls1 = link('links/ls1', FQN, 'bigquery:down1');
      const ls2 = link('links/ls2', FQN, 'bigquery:down2');
      const lt1 = link('links/lt1', 'bigquery:up1', FQN);
      mocks.sdk.LineageClient.searchLinks = searchLinksBy({ [`source:${FQN}`]: [ls1, ls2], [`target:${FQN}`]: [lt1] });
      const batch = [
        { process: 'processes/p1', links: [{ link: 'links/ls1' }, { link: 'links/lt1' }] },
      ];
      mocks.sdk.LineageClient.batchSearchLinkProcesses = async () => [batch, null, {}];

      const token = freshToken();
      const r = await api('POST', '/api/v1/lineage', { token, body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, {
        sourceLinks: [{ ...ls1, process: 'processes/p1' }, { ...ls2, process: '' }],
        targetLinks: [{ ...lt1, process: 'processes/p1' }],
      });

      const searches = sdkCallsTo('LineageClient', 'searchLinks');
      assert.equal(searches.length, 2);
      assert.deepEqual(searches[0].args[0], { parent: PARENT, source: { fullyQualifiedName: FQN } });
      assert.deepEqual(searches[1].args[0], { parent: PARENT, target: { fullyQualifiedName: FQN } });
      const b = sdkCallsTo('LineageClient', 'batchSearchLinkProcesses');
      assert.equal(b.length, 1);
      assert.deepEqual(b[0].args[0], { parent: PARENT, links: ['links/ls1', 'links/ls2', 'links/lt1'], pageSize: 20 });

      // User-token mode: client built with the caller's token.
      const inst = lineageInstances();
      assert.equal(inst.length, 1);
      assert.equal(inst[0].options.auth.token, token);
      assert.equal(inst[0].options.auth.constructor.name, 'CustomGoogleAuth');

      // No implicit `batchData` global is leaked by the route.
      assert.equal(globalThis.batchData, undefined);
      assert.equal(Object.prototype.hasOwnProperty.call(globalThis, 'batchData'), false);
    });

    it('skips batchSearchLinkProcesses when there are no links', async () => {
      mocks.sdk.LineageClient.searchLinks = searchLinksBy({});
      const r = await api('POST', '/api/v1/lineage', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { sourceLinks: [], targetLinks: [] });
      assert.equal(sdkCallsTo('LineageClient', 'batchSearchLinkProcesses').length, 0);
    });

    it('returns raw links (no process field) when batch search finds no processes', async () => {
      const ls1 = link('links/ls1', FQN, 'bigquery:down1');
      mocks.sdk.LineageClient.searchLinks = searchLinksBy({ [`source:${FQN}`]: [ls1] });
      mocks.sdk.LineageClient.batchSearchLinkProcesses = async () => [[], null, {}];
      const r = await api('POST', '/api/v1/lineage', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { sourceLinks: [ls1], targetLinks: [] });
      assert.deepEqual(sdkCallsTo('LineageClient', 'batchSearchLinkProcesses')[0].args[0].links, ['links/ls1']);
    });

    it('returns 400 when only one of fqn / parent is given, or there is no body', async () => {
      for (const body of [{ fqn: FQN }, { parent: PARENT }, undefined]) {
        const r = await api('POST', '/api/v1/lineage', { body });
        assert.equal(r.status, 400);
        assert.deepEqual(r.body, { message: 'Bad Request: A "fqn and parent" field is required.' });
      }
      assert.equal(mocks.sdkCalls.length, 0);
    });

    it('uses the service account auth in IS_SERVICE_ACCOUNT mode', async () => {
      const restore = setEnv({ IS_SERVICE_ACCOUNT: 'true' });
      try {
        mocks.sdk.LineageClient.searchLinks = searchLinksBy({});
        const r = await api('POST', '/api/v1/lineage', { body: { parent: PARENT, fqn: FQN } });
        assert.equal(r.status, 200);
        const auth = lineageInstances()[0].options.auth;
        assert.equal(auth.constructor.name, 'GoogleAuth');
        assert.equal(auth.token, undefined);
      } finally {
        restore();
      }
    });

    it('maps a batchSearchLinkProcesses failure through checkErrorAndSendResponse', async () => {
      mocks.sdk.LineageClient.searchLinks = searchLinksBy({ [`source:${FQN}`]: [link('links/a', FQN, 'x')] });
      mocks.sdk.LineageClient.batchSearchLinkProcesses = async () => { throw new Error('batch exploded'); };
      const r = await api('POST', '/api/v1/lineage', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 500);
      assert.deepEqual(r.body, { error: 'An internal server error occurred.', details: 'batch exploded' });
    });

    describe('error mapping (searchLinks rejects)', () => {
      for (const c of errorCases) {
        it(c.name, async () => {
          const e = c.err();
          mocks.sdk.LineageClient.searchLinks = searchLinksBy({ [`target:${FQN}`]: e });
          const r = await api('POST', '/api/v1/lineage', { body: { parent: PARENT, fqn: FQN } });
          assert.equal(r.status, c.status);
          assert.equal(r.body.details, e.message);
          assert.equal(typeof r.body.error, 'string');
        });
      }
    });
  });

  // -------------------------------------------------------------------------
  describe('POST /api/v1/lineage-downstream', () => {
    it('returns 400 when neither fqn nor parent is given', async () => {
      const r = await api('POST', '/api/v1/lineage-downstream', { body: {} });
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { message: 'Bad Request: A "fqn and parent" field is required.' });
    });

    it('returns 400 when only one of fqn / parent is given', async () => {
      for (const body of [{ fqn: FQN }, { parent: PARENT }, undefined]) {
        const r = await api('POST', '/api/v1/lineage-downstream', { body });
        assert.equal(r.status, 400);
      }
      assert.equal(mocks.sdkCalls.length, 0);
    });

    it('searches source links and returns the full list', async () => {
      const l1 = link('links/d1', FQN, 'bigquery:down1');
      const l2 = link('links/d2', FQN, 'bigquery:down2');
      mocks.sdk.LineageClient.searchLinks = searchLinksBy({ [`source:${FQN}`]: [l1, l2] });
      const token = freshToken();
      const r = await api('POST', '/api/v1/lineage-downstream', { token, body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { sourceLinks: [l1, l2] });
      const calls = sdkCallsTo('LineageClient', 'searchLinks');
      assert.equal(calls.length, 1);
      assert.deepEqual(calls[0].args[0], { parent: PARENT, source: { fullyQualifiedName: FQN } });
      assert.equal(lineageInstances()[0].options.auth.token, token);
    });

    it('returns an empty list when there are no links', async () => {
      mocks.sdk.LineageClient.searchLinks = searchLinksBy({});
      const r = await api('POST', '/api/v1/lineage-downstream', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { sourceLinks: [] });
    });

    it('maps errors (PERMISSION_DENIED -> 403, generic -> 500)', async () => {
      mocks.sdk.LineageClient.searchLinks = async () => { throw grpcError(7, 'PERMISSION_DENIED: x'); };
      let r = await api('POST', '/api/v1/lineage-downstream', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 403);
      mocks.sdk.LineageClient.searchLinks = async () => { throw new Error('kaput'); };
      r = await api('POST', '/api/v1/lineage-downstream', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 500);
      assert.equal(r.body.details, 'kaput');
    });
  });

  // -------------------------------------------------------------------------
  describe('POST /api/v1/lineage-upstream', () => {
    it('returns 400 when neither fqn nor parent is given', async () => {
      const r = await api('POST', '/api/v1/lineage-upstream', { body: {} });
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { message: 'Bad Request: A "fqn and parent" field is required.' });
    });

    it('returns 400 when only one of fqn / parent is given', async () => {
      for (const body of [{ fqn: FQN }, { parent: PARENT }, undefined]) {
        const r = await api('POST', '/api/v1/lineage-upstream', { body });
        assert.equal(r.status, 400);
      }
      assert.equal(mocks.sdkCalls.length, 0);
    });

    it('searches target links and returns the full list', async () => {
      const l1 = link('links/u1', 'bigquery:up1', FQN);
      const l2 = link('links/u2', 'bigquery:up2', FQN);
      mocks.sdk.LineageClient.searchLinks = searchLinksBy({ [`target:${FQN}`]: [l1, l2] });
      const r = await api('POST', '/api/v1/lineage-upstream', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { targetLinks: [l1, l2] });
      const calls = sdkCallsTo('LineageClient', 'searchLinks');
      assert.equal(calls.length, 1);
      assert.deepEqual(calls[0].args[0], { parent: PARENT, target: { fullyQualifiedName: FQN } });
    });

    it('returns an empty list when there are no links', async () => {
      mocks.sdk.LineageClient.searchLinks = searchLinksBy({});
      const r = await api('POST', '/api/v1/lineage-upstream', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { targetLinks: [] });
    });

    it('maps errors (code 401 -> 401, code 404 -> 404)', async () => {
      mocks.sdk.LineageClient.searchLinks = async () => { throw grpcError(401, 'who'); };
      let r = await api('POST', '/api/v1/lineage-upstream', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 401);
      mocks.sdk.LineageClient.searchLinks = async () => { throw grpcError(404, 'gone'); };
      r = await api('POST', '/api/v1/lineage-upstream', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 404);
      assert.equal(r.body.details, 'gone');
    });
  });

  // -------------------------------------------------------------------------
  describe('POST /api/v1/lineage-processes', () => {
    it('returns 400 when parent is missing', async () => {
      const r = await api('POST', '/api/v1/lineage-processes', { body: { fqn: FQN } });
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { message: 'Bad Request: A "parent" field is required.' });
    });

    it('returns 400 when there is no body', async () => {
      const r = await api('POST', '/api/v1/lineage-processes');
      assert.equal(r.status, 400);
      assert.equal(mocks.sdkCalls.length, 0);
    });

    it('lists processes for the parent and returns { processes }', async () => {
      const procs = [{ name: 'processes/p1' }, { name: 'processes/p2' }];
      mocks.sdk.LineageClient.listProcesses = async () => [procs, null, {}];
      const token = freshToken();
      const r = await api('POST', '/api/v1/lineage-processes', { token, body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { processes: procs });
      const calls = sdkCallsTo('LineageClient', 'listProcesses');
      assert.equal(calls.length, 1);
      assert.deepEqual(calls[0].args, [{ parent: PARENT }]);
      assert.equal(lineageInstances()[0].options.auth.token, token);
    });

    it('maps listProcesses errors (403 / 404 / 500)', async () => {
      mocks.sdk.LineageClient.listProcesses = async () => { throw grpcError(7, 'PERMISSION_DENIED: lp'); };
      let r = await api('POST', '/api/v1/lineage-processes', { body: { parent: PARENT } });
      assert.equal(r.status, 403);
      assert.equal(r.body.details, 'PERMISSION_DENIED: lp');
      mocks.sdk.LineageClient.listProcesses = async () => { throw grpcError(5, 'no such location'); };
      r = await api('POST', '/api/v1/lineage-processes', { body: { parent: PARENT } });
      assert.equal(r.status, 404);
      mocks.sdk.LineageClient.listProcesses = async () => { throw new Error('boom'); };
      r = await api('POST', '/api/v1/lineage-processes', { body: { parent: PARENT } });
      assert.deepEqual(r.body, { error: 'An internal server error occurred.', details: 'boom' });
    });
  });

  // -------------------------------------------------------------------------
  describe('POST /api/v1/get-process-and-job-details', () => {
    const PROCESS = 'projects/legacy_lineage-proj/locations/us/processes/proc-1';
    const processDetails = (originName = 'legacy_lineage-jobproj:us', jobAttr = { stringValue: 'bqjob_123' }) => ({
      name: PROCESS,
      displayName: 'proc',
      origin: { sourceType: 'BIGQUERY', name: originName },
      attributes: jobAttr ? { bigquery_job_id: jobAttr } : {},
    });

    it('returns 400 when process is missing', async () => {
      const r = await api('POST', '/api/v1/get-process-and-job-details', { body: {} });
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { message: 'Bad Request: A "process" field is required.' });
      assert.equal(mocks.sdkCalls.length, 0);
    });

    it('happy path: returns process, runs and BigQuery job details', async () => {
      const pd = processDetails();
      const runs = [{ name: `${PROCESS}/runs/r1` }, { name: `${PROCESS}/runs/r2` }];
      const job = { id: 'bqjob_123', metadata: { status: { state: 'DONE' } } };
      const apiResp = { kind: 'bigquery#job' };
      mocks.sdk.LineageClient.getProcess = async () => [pd, null, {}];
      mocks.sdk.LineageClient.listRuns = async () => [runs, null, {}];
      const jobGets = [];
      mocks.sdk.BigQuery.job = (id) => ({ get: async () => { jobGets.push(id); return [job, apiResp]; } });

      const token = freshToken();
      const r = await api('POST', '/api/v1/get-process-and-job-details', { token, body: { process: PROCESS } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { processDetails: pd, processRuns: runs, jobDetails: [job, apiResp] });

      assert.deepEqual(sdkCallsTo('LineageClient', 'getProcess')[0].args[0], { name: PROCESS });
      assert.deepEqual(sdkCallsTo('LineageClient', 'listRuns')[0].args[0], { parent: PROCESS, pageSize: 50 });
      assert.deepEqual(sdkCallsTo('BigQuery', 'job')[0].args, ['bqjob_123']);
      assert.deepEqual(jobGets, ['bqjob_123']);

      const bq = mocks.sdkInstances.filter((i) => i.client === 'BigQuery');
      assert.equal(bq.length, 1);
      assert.equal(bq[0].options.projectId, 'legacy_lineage-jobproj');
      assert.equal(bq[0].options.authClient.token, token);
      assert.equal(lineageInstances()[0].options.auth.token, token);
    });

    it('uses the whole origin name as projectId when it has no ":"', async () => {
      mocks.sdk.LineageClient.getProcess = async () => [processDetails('legacy_lineage-plain'), null, {}];
      mocks.sdk.LineageClient.listRuns = async () => [[], null, {}];
      mocks.sdk.BigQuery.job = () => ({ get: async () => [{ id: 'j' }] });
      const r = await api('POST', '/api/v1/get-process-and-job-details', { body: { process: PROCESS } });
      assert.equal(r.status, 200);
      assert.equal(mocks.sdkInstances.find((i) => i.client === 'BigQuery').options.projectId, 'legacy_lineage-plain');
    });

    it('uses service-account auth for BigQuery and Lineage in IS_SERVICE_ACCOUNT mode', async () => {
      const restore = setEnv({ IS_SERVICE_ACCOUNT: 'true' });
      try {
        mocks.sdk.LineageClient.getProcess = async () => [processDetails(), null, {}];
        mocks.sdk.LineageClient.listRuns = async () => [[], null, {}];
        mocks.sdk.BigQuery.job = () => ({ get: async () => [{ id: 'j' }] });
        const r = await api('POST', '/api/v1/get-process-and-job-details', { body: { process: PROCESS } });
        assert.equal(r.status, 200);
        const bq = mocks.sdkInstances.find((i) => i.client === 'BigQuery');
        assert.equal(bq.options.authClient.constructor.name, 'GoogleAuth');
        assert.equal(lineageInstances()[0].options.auth, bq.options.authClient);
      } finally {
        restore();
      }
    });

    it('returns 500 when the process has no bigquery_job_id attribute', async () => {
      mocks.sdk.LineageClient.getProcess = async () => [processDetails(undefined, null), null, {}];
      mocks.sdk.LineageClient.listRuns = async () => [[], null, {}];
      const r = await api('POST', '/api/v1/get-process-and-job-details', { body: { process: PROCESS } });
      assert.equal(r.status, 500);
      assert.equal(r.body.error, 'An internal server error occurred.');
      assert.match(r.body.details, /stringValue/);
      assert.equal(sdkCallsTo('BigQuery', 'job').length, 0);
    });

    it('returns 500 when the process has no origin', async () => {
      mocks.sdk.LineageClient.getProcess = async () => [{ name: PROCESS }, null, {}];
      mocks.sdk.LineageClient.listRuns = async () => [[], null, {}];
      const r = await api('POST', '/api/v1/get-process-and-job-details', { body: { process: PROCESS } });
      assert.equal(r.status, 500);
    });

    it('maps a getProcess PERMISSION_DENIED to 403', async () => {
      mocks.sdk.LineageClient.getProcess = async () => { throw grpcError(7, 'PERMISSION_DENIED: nope'); };
      mocks.sdk.LineageClient.listRuns = async () => [[], null, {}];
      const r = await api('POST', '/api/v1/get-process-and-job-details', { body: { process: PROCESS } });
      assert.equal(r.status, 403);
      assert.equal(r.body.details, 'PERMISSION_DENIED: nope');
    });

    it('maps a listRuns failure (code 400) to 400', async () => {
      mocks.sdk.LineageClient.getProcess = async () => [processDetails(), null, {}];
      mocks.sdk.LineageClient.listRuns = async () => { throw grpcError(400, 'bad page'); };
      const r = await api('POST', '/api/v1/get-process-and-job-details', { body: { process: PROCESS } });
      assert.equal(r.status, 400);
      assert.equal(r.body.details, 'bad page');
    });

    it('maps a BigQuery job.get() 404 to 404', async () => {
      mocks.sdk.LineageClient.getProcess = async () => [processDetails(), null, {}];
      mocks.sdk.LineageClient.listRuns = async () => [[], null, {}];
      mocks.sdk.BigQuery.job = () => ({ get: async () => { throw grpcError(404, 'Not found: Job bqjob_123'); } });
      const r = await api('POST', '/api/v1/get-process-and-job-details', { body: { process: PROCESS } });
      assert.equal(r.status, 404);
      assert.equal(r.body.details, 'Not found: Job bqjob_123');
    });
  });

  // -------------------------------------------------------------------------
  describe('POST /api/v1/lineage-column-level', () => {
    const T1 = 'bigquery:legacy_lineage-proj.ds.down1';
    const S1 = 'bigquery:legacy_lineage-proj.ds.up1';
    const entryFor = (fqn) => ({ name: `entries/${fqn}`, fullyQualifiedName: fqn, entryType: 'table' });

    // searchEntries/getEntry fakes keyed by fqn. behaviour: 'found' (default) | 'empty' | Error
    const catalogBy = (behaviour = {}) => {
      mocks.sdk.CatalogServiceClient.searchEntries = async (req) => {
        const fqn = req.query.replace('fully_qualified_name=', '');
        const b = behaviour[fqn] ?? 'found';
        if (b instanceof Error) throw b;
        if (b === 'empty') return [[], null, {}];
        return [[{ dataplexEntry: { name: `entries/${fqn}` } }], null, {}];
      };
      mocks.sdk.CatalogServiceClient.getEntry = async (req) => {
        const fqn = req.name.replace('entries/', '');
        return [entryFor(fqn), null, {}];
      };
    };

    it('returns 400 when neither fqn nor parent is given', async () => {
      const r = await api('POST', '/api/v1/lineage-column-level', { body: {} });
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { message: 'Bad Request: A "fqn and parent" field is required.' });
      assert.equal(mocks.sdkCalls.length, 0);
    });

    it('returns 400 when only one of fqn / parent is given, or there is no body', async () => {
      for (const body of [{ fqn: FQN }, { parent: PARENT }, undefined]) {
        const r = await api('POST', '/api/v1/lineage-column-level', { body });
        assert.equal(r.status, 400);
        assert.deepEqual(r.body, { message: 'Bad Request: A "fqn and parent" field is required.' });
      }
      assert.equal(mocks.sdkCalls.length, 0);
    });

    it('happy path: recursive lineage, processes and catalog entries are merged', async () => {
      const ls1 = link('links/cs1', FQN, T1);
      const lt1 = link('links/ct1', S1, FQN);
      mocks.sdk.LineageClient.searchLinks = searchLinksBy({ [`source:${FQN}`]: [ls1], [`target:${FQN}`]: [lt1] });
      mocks.sdk.LineageClient.batchSearchLinkProcesses = async () => [[
        { process: 'processes/p1', links: [{ link: 'links/cs1' }] },
        { process: 'processes/p2', links: [{ link: 'links/ct1' }] },
      ], null, {}];
      catalogBy();

      const token = freshToken();
      const r = await api('POST', '/api/v1/lineage-column-level', { token, body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, {
        sourceLinks: [{ ...ls1, children: [], process: 'processes/p1', targetEntry: entryFor(T1) }],
        targetLinks: [{ ...lt1, children: [], process: 'processes/p2', sourceEntry: entryFor(S1) }],
      });

      const searches = sdkCallsTo('LineageClient', 'searchLinks').map((c) => c.args[0]);
      assert.deepEqual(searches, [
        { parent: PARENT, source: { fullyQualifiedName: FQN } },
        { parent: PARENT, target: { fullyQualifiedName: FQN } },
        { parent: PARENT, source: { fullyQualifiedName: T1 } },
        { parent: PARENT, target: { fullyQualifiedName: S1 } },
      ]);
      assert.deepEqual(sdkCallsTo('LineageClient', 'batchSearchLinkProcesses')[0].args[0],
        { parent: PARENT, links: ['links/cs1', 'links/ct1'], pageSize: 20 });
      const se = sdkCallsTo('CatalogServiceClient', 'searchEntries').map((c) => c.args[0]);
      assert.deepEqual(se, [
        { name: PARENT, query: `fully_qualified_name=${T1}`, pageSize: 1 },
        { name: PARENT, query: `fully_qualified_name=${S1}`, pageSize: 1 },
      ]);
      const ge = sdkCallsTo('CatalogServiceClient', 'getEntry').map((c) => c.args[0]);
      assert.deepEqual(ge, [{ name: `entries/${T1}`, view: 4 }, { name: `entries/${S1}`, view: 4 }]);

      const cat = mocks.sdkInstances.find((i) => i.client === 'CatalogServiceClient');
      assert.equal(cat.options.auth.token, token);
      assert.equal(lineageInstances()[0].options.auth.token, token);
    });

    it('returns empty arrays without batch/catalog calls when there are no links', async () => {
      mocks.sdk.LineageClient.searchLinks = searchLinksBy({});
      const r = await api('POST', '/api/v1/lineage-column-level', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { sourceLinks: [], targetLinks: [] });
      assert.equal(sdkCallsTo('LineageClient', 'batchSearchLinkProcesses').length, 0);
      assert.equal(sdkCallsTo('CatalogServiceClient', 'searchEntries').length, 0);
    });

    it('keeps the raw links (with children) when batch search finds no processes, still attaching entries', async () => {
      const ls1 = link('links/cs1', FQN, T1);
      mocks.sdk.LineageClient.searchLinks = searchLinksBy({ [`source:${FQN}`]: [ls1] });
      mocks.sdk.LineageClient.batchSearchLinkProcesses = async () => [[], null, {}];
      catalogBy();
      const r = await api('POST', '/api/v1/lineage-column-level', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, {
        sourceLinks: [{ ...ls1, children: [], targetEntry: entryFor(T1) }],
        targetLinks: [],
      });
    });

    it('ignores rejected catalog lookups (Promise.allSettled) - partial success', async () => {
      const ls1 = link('links/cs1', FQN, T1);
      const lt1 = link('links/ct1', S1, FQN);
      mocks.sdk.LineageClient.searchLinks = searchLinksBy({ [`source:${FQN}`]: [ls1], [`target:${FQN}`]: [lt1] });
      mocks.sdk.LineageClient.batchSearchLinkProcesses = async () => [[
        { process: 'processes/p1', links: [{ link: 'links/cs1' }, { link: 'links/ct1' }] },
      ], null, {}];
      catalogBy({ [S1]: grpcError(7, 'PERMISSION_DENIED') });
      const r = await api('POST', '/api/v1/lineage-column-level', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.sourceLinks, [{ ...ls1, children: [], process: 'processes/p1', targetEntry: entryFor(T1) }]);
      assert.deepEqual(r.body.targetLinks, [{ ...lt1, children: [], process: 'processes/p1', sourceEntry: null }]);
    });

    it('omits entry fields when every catalog lookup rejects', async () => {
      const ls1 = link('links/cs1', FQN, T1);
      mocks.sdk.LineageClient.searchLinks = searchLinksBy({ [`source:${FQN}`]: [ls1] });
      mocks.sdk.LineageClient.batchSearchLinkProcesses = async () => [[
        { process: 'processes/p1', links: [{ link: 'links/cs1' }] },
      ], null, {}];
      catalogBy({ [T1]: new Error('catalog down') });
      const r = await api('POST', '/api/v1/lineage-column-level', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { sourceLinks: [{ ...ls1, children: [], process: 'processes/p1' }], targetLinks: [] });
    });

    it('keeps links that are missing from the process map (process "") instead of replacing them', async () => {
      const T2 = 'bigquery:legacy_lineage-proj.ds.down2';
      const ls1 = link('links/cs1', FQN, T1);
      const ls2 = link('links/cs2', FQN, T2);
      mocks.sdk.LineageClient.searchLinks = searchLinksBy({ [`source:${FQN}`]: [ls1, ls2] });
      mocks.sdk.LineageClient.batchSearchLinkProcesses = async () => [[
        { process: 'processes/p1', links: [{ link: 'links/cs1' }] },
      ], null, {}];
      catalogBy({ [T1]: new Error('x'), [T2]: new Error('y') });
      const r = await api('POST', '/api/v1/lineage-column-level', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.sourceLinks, [
        { ...ls1, children: [], process: 'processes/p1' },
        { ...ls2, children: [], process: '' },
      ]);
    });

    it('attaches catalog entries to links absent from the process map (no TypeError)', async () => {
      const ls1 = link('links/cs1', FQN, T1);
      mocks.sdk.LineageClient.searchLinks = searchLinksBy({ [`source:${FQN}`]: [ls1] });
      mocks.sdk.LineageClient.batchSearchLinkProcesses = async () => [[
        { process: 'processes/other', links: [{ link: 'links/unrelated' }] },
      ], null, {}];
      catalogBy();
      const r = await api('POST', '/api/v1/lineage-column-level', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { sourceLinks: [{ ...ls1, children: [], process: '', targetEntry: entryFor(T1) }], targetLinks: [] });
    });

    it('skips catalog lookups whose search finds no entry (no getEntry, no TypeError)', async () => {
      const T2 = 'bigquery:legacy_lineage-proj.ds.down2';
      const ls1 = link('links/cs1', FQN, T1);
      const ls2 = link('links/cs2', FQN, T2);
      mocks.sdk.LineageClient.searchLinks = searchLinksBy({ [`source:${FQN}`]: [ls1, ls2] });
      mocks.sdk.LineageClient.batchSearchLinkProcesses = async () => [[
        { process: 'processes/p1', links: [{ link: 'links/cs1' }, { link: 'links/cs2' }] },
      ], null, {}];
      catalogBy({ [T1]: 'empty' });
      const r = await api('POST', '/api/v1/lineage-column-level', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.sourceLinks, [
        { ...ls1, children: [], process: 'processes/p1', targetEntry: null },
        { ...ls2, children: [], process: 'processes/p1', targetEntry: entryFor(T2) },
      ]);
      assert.deepEqual(sdkCallsTo('CatalogServiceClient', 'getEntry').map((c) => c.args[0].name), [`entries/${T2}`]);
    });

    it('omits entry fields when the only catalog search finds nothing', async () => {
      const ls1 = link('links/cs1', FQN, T1);
      mocks.sdk.LineageClient.searchLinks = searchLinksBy({ [`source:${FQN}`]: [ls1] });
      mocks.sdk.LineageClient.batchSearchLinkProcesses = async () => [[
        { process: 'processes/p1', links: [{ link: 'links/cs1' }] },
      ], null, {}];
      catalogBy({ [T1]: 'empty' });
      const r = await api('POST', '/api/v1/lineage-column-level', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { sourceLinks: [{ ...ls1, children: [], process: 'processes/p1' }], targetLinks: [] });
      assert.equal(sdkCallsTo('CatalogServiceClient', 'getEntry').length, 0);
    });

    it('limits catalog lookups to the first 20 FQNs', async () => {
      const many = Array.from({ length: 25 }, (_, i) => link(`links/m${i}`, FQN, `bigquery:legacy_lineage-proj.ds.t${i}`));
      mocks.sdk.LineageClient.searchLinks = searchLinksBy({ [`source:${FQN}`]: many });
      mocks.sdk.LineageClient.batchSearchLinkProcesses = async () => [[], null, {}];
      catalogBy();
      const r = await api('POST', '/api/v1/lineage-column-level', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 200);
      const se = sdkCallsTo('CatalogServiceClient', 'searchEntries');
      assert.equal(se.length, 20);
      assert.equal(se[19].args[0].query, 'fully_qualified_name=bigquery:legacy_lineage-proj.ds.t19');
      // batch still receives all 25 links (no truncation there).
      assert.equal(sdkCallsTo('LineageClient', 'batchSearchLinkProcesses')[0].args[0].links.length, 25);
      assert.equal(r.body.sourceLinks.length, 25);
      assert.equal(r.body.sourceLinks[20].targetEntry, null);
      assert.deepEqual(r.body.sourceLinks[0].targetEntry, entryFor('bigquery:legacy_lineage-proj.ds.t0'));
    });

    it('builds a real downstream tree: grandchildren become children of the first-level link', async () => {
      const G = 'bigquery:legacy_lineage-proj.ds.grand';
      const ls1 = link('links/cs1', FQN, T1);
      const g1 = link('links/g1', T1, G);
      mocks.sdk.LineageClient.searchLinks = searchLinksBy({ [`source:${FQN}`]: [ls1], [`source:${T1}`]: [g1] });
      mocks.sdk.LineageClient.batchSearchLinkProcesses = async () => [[
        { process: 'processes/p1', links: [{ link: 'links/cs1' }] },
        { process: 'processes/pg', links: [{ link: 'links/g1' }] },
      ], null, {}];
      catalogBy();
      const r = await api('POST', '/api/v1/lineage-column-level', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, {
        sourceLinks: [{
          ...ls1,
          // descendants are annotated with their own process; entries only attach to roots
          children: [{ ...g1, children: [], process: 'processes/pg' }],
          process: 'processes/p1',
          targetEntry: entryFor(T1),
        }],
        targetLinks: [],
      });
      const nested = sdkCallsTo('LineageClient', 'searchLinks').slice(2).map((c) => c.args[0]);
      assert.deepEqual(nested, [
        { parent: PARENT, source: { fullyQualifiedName: T1 } },
        { parent: PARENT, source: { fullyQualifiedName: G } },
      ]);
      // getAllLinks / getAllFQNs walk the whole tree.
      assert.deepEqual(sdkCallsTo('LineageClient', 'batchSearchLinkProcesses')[0].args[0].links, ['links/cs1', 'links/g1']);
      assert.deepEqual(sdkCallsTo('CatalogServiceClient', 'searchEntries').map((c) => c.args[0].query),
        [`fully_qualified_name=${T1}`, `fully_qualified_name=${G}`]);
    });

    it('builds a real upstream tree following link.source', async () => {
      const S0 = 'bigquery:legacy_lineage-proj.ds.up0';
      const lt1 = link('links/ct1', S1, FQN);
      const lt0 = link('links/ct0', S0, S1);
      mocks.sdk.LineageClient.searchLinks = searchLinksBy({ [`target:${FQN}`]: [lt1], [`target:${S1}`]: [lt0] });
      mocks.sdk.LineageClient.batchSearchLinkProcesses = async () => [[
        { process: 'processes/p0', links: [{ link: 'links/ct0' }] },
      ], null, {}];
      catalogBy();
      const r = await api('POST', '/api/v1/lineage-column-level', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, {
        sourceLinks: [],
        targetLinks: [{
          ...lt1,
          children: [{ ...lt0, children: [], process: 'processes/p0' }],
          process: '',
          sourceEntry: entryFor(S1),
        }],
      });
      const nested = sdkCallsTo('LineageClient', 'searchLinks').slice(2).map((c) => c.args[0]);
      assert.deepEqual(nested, [
        { parent: PARENT, target: { fullyQualifiedName: S1 } },
        { parent: PARENT, target: { fullyQualifiedName: S0 } },
      ]);
      assert.deepEqual(sdkCallsTo('LineageClient', 'batchSearchLinkProcesses')[0].args[0].links, ['links/ct1', 'links/ct0']);
      assert.deepEqual(sdkCallsTo('CatalogServiceClient', 'searchEntries').map((c) => c.args[0].query),
        [`fully_qualified_name=${S1}`, `fully_qualified_name=${S0}`]);
    });

    it('returns the tree as-is (no process fields anywhere) when batch search finds no processes', async () => {
      const G = 'bigquery:legacy_lineage-proj.ds.grand';
      const ls1 = link('links/cs1', FQN, T1);
      const g1 = link('links/g1', T1, G);
      mocks.sdk.LineageClient.searchLinks = searchLinksBy({ [`source:${FQN}`]: [ls1], [`source:${T1}`]: [g1] });
      mocks.sdk.LineageClient.batchSearchLinkProcesses = async () => [[], null, {}];
      catalogBy({ [T1]: new Error('x'), [G]: new Error('y') });
      const r = await api('POST', '/api/v1/lineage-column-level', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { sourceLinks: [{ ...ls1, children: [{ ...g1, children: [] }] }], targetLinks: [] });
    });

    it('stops at cycles (per-root visited set seeded with the root fqn)', async () => {
      const T2 = 'bigquery:legacy_lineage-proj.ds.down2';
      const ls1 = link('links/cs1', FQN, T1);
      const l12 = link('links/l12', T1, T2);
      const l21 = link('links/l21', T2, T1);
      const lBack = link('links/back', T2, FQN);
      mocks.sdk.LineageClient.searchLinks = searchLinksBy({
        [`source:${FQN}`]: [ls1],
        [`source:${T1}`]: [l12],
        [`source:${T2}`]: [l21, lBack],
      });
      mocks.sdk.LineageClient.batchSearchLinkProcesses = async () => [[], null, {}];
      catalogBy({ [T1]: new Error('x'), [T2]: new Error('y'), [FQN]: new Error('z') });
      const r = await api('POST', '/api/v1/lineage-column-level', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.sourceLinks, [{
        ...ls1,
        children: [{ ...l12, children: [{ ...l21, children: [] }, { ...lBack, children: [] }] }],
      }]);
      const nested = sdkCallsTo('LineageClient', 'searchLinks').slice(2).map((c) => c.args[0].source.fullyQualifiedName);
      assert.deepEqual(nested, [T1, T2]); // T1 and the root fqn are never re-queried
    });

    it('caps the tree at depth 5 (COLUMN_LINEAGE_MAX_DEPTH)', async () => {
      // An endless chain: every fqn X has one downstream link X -> X+"n".
      mocks.sdk.LineageClient.searchLinks = async (req) => {
        if (!req.source) return [[], null, {}];
        const x = req.source.fullyQualifiedName;
        return [[link(`links/${x}`, x, `${x}n`)], null, {}];
      };
      mocks.sdk.LineageClient.batchSearchLinkProcesses = async () => [[], null, {}];
      catalogBy();
      const r = await api('POST', '/api/v1/lineage-column-level', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 200);
      let node = r.body.sourceLinks[0];
      assert.equal(node.target.fullyQualifiedName, `${FQN}n`);
      let levels = 0;
      while (node.children.length) {
        assert.equal(node.children.length, 1);
        node = node.children[0];
        levels += 1;
      }
      assert.equal(levels, 5);
      assert.deepEqual(node.children, []);
      // 2 first-level searches (source + target) + 5 nested source searches (depth 0..4).
      assert.equal(sdkCallsTo('LineageClient', 'searchLinks').length, 7);
      assert.equal(sdkCallsTo('LineageClient', 'batchSearchLinkProcesses')[0].args[0].links.length, 6);
    });

    it('caps catalog lookups at 20 FQNs even when they come from grandchildren', async () => {
      const ls1 = link('links/cs1', FQN, T1);
      const grand = Array.from({ length: 25 }, (_, i) => link(`links/g${i}`, T1, `bigquery:legacy_lineage-proj.ds.g${i}`));
      mocks.sdk.LineageClient.searchLinks = searchLinksBy({ [`source:${FQN}`]: [ls1], [`source:${T1}`]: grand });
      mocks.sdk.LineageClient.batchSearchLinkProcesses = async () => [[], null, {}];
      catalogBy();
      const r = await api('POST', '/api/v1/lineage-column-level', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 200);
      const se = sdkCallsTo('CatalogServiceClient', 'searchEntries').map((c) => c.args[0].query);
      assert.equal(se.length, 20);
      assert.equal(se[0], `fully_qualified_name=${T1}`);
      assert.equal(se[19], 'fully_qualified_name=bigquery:legacy_lineage-proj.ds.g18');
      assert.equal(sdkCallsTo('LineageClient', 'batchSearchLinkProcesses')[0].args[0].links.length, 26);
      assert.equal(r.body.sourceLinks[0].children.length, 25);
    });

    it('maps a nested (recursive) searchLinks failure', async () => {
      mocks.sdk.LineageClient.searchLinks = searchLinksBy({
        [`target:${FQN}`]: [link('links/ct1', S1, FQN)],
        [`target:${S1}`]: grpcError(7, 'PERMISSION_DENIED: nested'),
      });
      const r = await api('POST', '/api/v1/lineage-column-level', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 403);
      assert.equal(r.body.details, 'PERMISSION_DENIED: nested');
    });

    it('maps a top-level searchLinks failure (code 401)', async () => {
      mocks.sdk.LineageClient.searchLinks = searchLinksBy({ [`source:${FQN}`]: grpcError(401, 'expired') });
      const r = await api('POST', '/api/v1/lineage-column-level', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 401);
    });

    it('maps a batchSearchLinkProcesses failure to 500', async () => {
      mocks.sdk.LineageClient.searchLinks = searchLinksBy({ [`source:${FQN}`]: [link('links/cs1', FQN, T1)] });
      mocks.sdk.LineageClient.batchSearchLinkProcesses = async () => { throw new Error('batch down'); };
      const r = await api('POST', '/api/v1/lineage-column-level', { body: { parent: PARENT, fqn: FQN } });
      assert.equal(r.status, 500);
      assert.deepEqual(r.body, { error: 'An internal server error occurred.', details: 'batch down' });
      assert.equal(sdkCallsTo('CatalogServiceClient', 'searchEntries').length, 0);
    });

    it('uses service-account auth for both clients in IS_SERVICE_ACCOUNT mode', async () => {
      const restore = setEnv({ IS_SERVICE_ACCOUNT: 'true' });
      try {
        mocks.sdk.LineageClient.searchLinks = searchLinksBy({});
        const r = await api('POST', '/api/v1/lineage-column-level', { body: { parent: PARENT, fqn: FQN } });
        assert.equal(r.status, 200);
        const cat = mocks.sdkInstances.find((i) => i.client === 'CatalogServiceClient');
        assert.equal(cat.options.auth.constructor.name, 'GoogleAuth');
        assert.equal(lineageInstances()[0].options.auth, cat.options.auth);
      } finally {
        restore();
      }
    });
  });
});

// ===========================================================================
// data_lineage_rest
// ===========================================================================
describe('Data Lineage REST proxy routes', () => {
  const LINEAGE = 'https://datalineage.googleapis.com/v1';
  const BQ = 'https://bigquery.googleapis.com/bigquery/v2';
  const DATAPLEX_SEARCH = 'https://dataplex.googleapis.com/v1/projects/test-project/locations/global:searchEntries';
  const PARENT = 'projects/dlr-proj/locations/us';
  const ROOT = { entities: { entities: [{ fullyQualifiedName: 'bigquery:dlr-proj.ds.t' }] } };

  let restoreEnv;
  beforeEach(() => {
    resetMocks();
    // Default: Looker discovery disabled unless a test turns it on explicitly.
    restoreEnv = setEnv({ DATA_LINEAGE_DISCOVER_LOOKER_LOCATIONS: 'false', DATA_LINEAGE_EXTRA_LOCATIONS: undefined, IS_SERVICE_ACCOUNT: undefined });
  });
  afterEach(() => restoreEnv());

  const lineageCalls = () => axiosCallsTo(LINEAGE);
  const dataplexCalls = () => axiosCallsTo(DATAPLEX_SEARCH);

  // -------------------------------------------------------------------------
  describe('auth', () => {
    it('rejects requests without a token (401) before calling upstream', async () => {
      const r = await api('GET', '/api/v1/data-lineage/process', { token: null, query: { name: `${PARENT}/processes/p1` } });
      assert.equal(r.status, 401);
      assert.equal(mocks.axios.calls.length, 0);
    });
    it('rejects an invalid token', async () => {
      const r = await api('POST', '/api/v1/data-lineage/search-links', { token: 'invalid-token', body: { parent: PARENT, source: { fullyQualifiedName: 'x' } } });
      assert.equal(r.status, 401);
      assert.equal(mocks.axios.calls.length, 0);
    });
  });

  // -------------------------------------------------------------------------
  describe('POST /api/v1/data-lineage/search-lineage', () => {
    const url = '/api/v1/data-lineage/search-lineage';
    const valid = (extra = {}) => ({ parent: PARENT, rootCriteria: ROOT, direction: 'UPSTREAM', ...extra });

    describe('validation', () => {
      for (const [label, body] of [
        ['missing body', undefined],
        ['missing parent', { rootCriteria: ROOT, direction: 'UPSTREAM' }],
        ['malformed parent', { parent: 'projects/p', rootCriteria: ROOT, direction: 'UPSTREAM' }],
        ['parent with extra segments', { parent: 'projects/p/locations/us/processes/x', rootCriteria: ROOT, direction: 'UPSTREAM' }],
      ]) {
        it(`400 for ${label}`, async () => {
          const r = await api('POST', url, { body });
          assert.equal(r.status, 400);
          assert.match(r.body.error, /valid "parent"/);
          assert.equal(mocks.axios.calls.length, 0);
        });
      }
      for (const [label, rootCriteria] of [
        ['missing rootCriteria', undefined],
        ['missing entities', { entities: {} }],
        ['empty entities', { entities: { entities: [] } }],
      ]) {
        it(`400 for ${label}`, async () => {
          const r = await api('POST', url, { body: { parent: PARENT, rootCriteria, direction: 'UPSTREAM' } });
          assert.equal(r.status, 400);
          assert.equal(r.body.error, 'Bad Request: "rootCriteria.entities.entities" is required.');
          assert.equal(mocks.axios.calls.length, 0);
        });
      }
      for (const direction of [undefined, 'BOTH', 'upstream']) {
        it(`400 for direction=${direction}`, async () => {
          const r = await api('POST', url, { body: { parent: PARENT, rootCriteria: ROOT, direction } });
          assert.equal(r.status, 400);
          assert.equal(r.body.error, 'Bad Request: "direction" must be UPSTREAM or DOWNSTREAM.');
          assert.equal(mocks.axios.calls.length, 0);
        });
      }
    });

    it('happy path: flattens streamed JSON array, de-dupes unreachable, sends correct request', async () => {
      axiosRoutes([{ method: 'post', url: `${LINEAGE}/${PARENT}:searchLineageStreaming`, reply: [
        { links: [{ name: 'l1' }, { name: 'l2' }], unreachable: ['asia'] },
        { links: [{ name: 'l3' }], unreachable: ['asia', 'eu'] },
        {},
        null,
      ] }]);
      const token = freshToken();
      const r = await api('POST', url, { token, body: valid({ direction: 'DOWNSTREAM' }) });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, {
        links: [{ name: 'l1' }, { name: 'l2' }, { name: 'l3' }],
        unreachable: ['asia', 'eu'],
        truncated: false,
        searchedLocations: ['us'],
      });
      const calls = lineageCalls();
      assert.equal(calls.length, 1);
      assert.equal(calls[0].method, 'post');
      assert.equal(calls[0].url, `${LINEAGE}/${PARENT}:searchLineageStreaming`);
      assert.deepEqual(calls[0].data, { locations: ['us'], rootCriteria: ROOT, direction: 'DOWNSTREAM' });
      assert.equal(calls[0].headers.Authorization, `Bearer ${token}`);
      assert.equal(calls[0].headers['Content-Type'], 'application/json');
      assert.equal(dataplexCalls().length, 0, 'discovery disabled -> no dataplex search');
    });

    it('accepts a single (non-array) response object', async () => {
      axiosRoutes([{ url: ':searchLineageStreaming', reply: { links: [{ name: 'only' }] } }]);
      const r = await api('POST', url, { body: valid() });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.links, [{ name: 'only' }]);
      assert.deepEqual(r.body.unreachable, []);
      assert.equal(r.body.truncated, false);
    });

    it('forwards non-empty filters and limits; omits empty ones', async () => {
      axiosRoutes([{ url: ':searchLineageStreaming', reply: [] }]);
      await api('POST', url, { body: valid({ filters: { timeInterval: { startTime: 't' } }, limits: { maxDepth: 3 } }) });
      await api('POST', url, { body: valid({ filters: {}, limits: {} }) });
      const [a, b] = lineageCalls();
      assert.deepEqual(a.data.filters, { timeInterval: { startTime: 't' } });
      assert.deepEqual(a.data.limits, { maxDepth: 3 });
      assert.equal('filters' in b.data, false);
      assert.equal('limits' in b.data, false);
    });

    it('truncated=true when links reach limits.maxResults', async () => {
      axiosRoutes([{ url: ':searchLineageStreaming', reply: [{ links: [{}, {}] }] }]);
      const r = await api('POST', url, { body: valid({ limits: { maxResults: 2 } }) });
      assert.equal(r.body.truncated, true);
      const r2 = await api('POST', url, { body: valid({ limits: { maxResults: 3 } }) });
      assert.equal(r2.body.truncated, false);
    });

    it('truncated=true at the default 1000 maxResults', async () => {
      const many = Array.from({ length: 1000 }, (_, i) => ({ name: `l${i}` }));
      axiosRoutes([{ url: ':searchLineageStreaming', reply: [{ links: many.slice(0, 600) }, { links: many.slice(600) }] }]);
      const r = await api('POST', url, { body: valid() });
      assert.equal(r.body.links.length, 1000);
      assert.equal(r.body.truncated, true);
    });

    it('resolves locations: parent, requested, DATA_LINEAGE_EXTRA_LOCATIONS, then multi-regions (deduped, normalised)', async () => {
      const restore = setEnv({ DATA_LINEAGE_EXTRA_LOCATIONS: ' Europe-West1 , ,us,bad_loc!' });
      try {
        axiosRoutes([{ url: ':searchLineageStreaming', reply: [] }]);
        const r = await api('POST', url, { body: valid({
          parent: 'projects/dlr-proj/locations/us-central1',
          locations: ['US-EAST1', 'us-central1', 'not valid'],
        }) });
        assert.equal(r.status, 200);
        const expected = ['us-central1', 'us-east1', 'europe-west1', 'us', 'eu'];
        assert.deepEqual(r.body.searchedLocations, expected);
        assert.deepEqual(lineageCalls()[0].data.locations, expected);
        assert.equal(lineageCalls()[0].url, `${LINEAGE}/projects/dlr-proj/locations/us-central1:searchLineageStreaming`);
      } finally { restore(); }
    });

    it('ignores non-array "locations" and caps the list at 20', async () => {
      axiosRoutes([{ url: ':searchLineageStreaming', reply: [] }]);
      const r1 = await api('POST', url, { body: valid({ locations: 'us-east1' }) });
      assert.deepEqual(r1.body.searchedLocations, ['us']);
      const locs = Array.from({ length: 30 }, (_, i) => `asia-r${i}`);
      const r2 = await api('POST', url, { body: valid({ locations: locs }) });
      assert.equal(r2.body.searchedLocations.length, 20);
      assert.equal(r2.body.searchedLocations[0], 'us');
      assert.deepEqual(r2.body.searchedLocations.slice(1), locs.slice(0, 19));
    });

    it('service-account mode uses the minted token', async () => {
      const restore = setEnv({ IS_SERVICE_ACCOUNT: 'true' });
      try {
        axiosRoutes([{ url: ':searchLineageStreaming', reply: [] }]);
        const r = await api('POST', url, { body: valid() });
        assert.equal(r.status, 200);
        assert.equal(lineageCalls()[0].headers.Authorization, 'Bearer sa-token');
      } finally { restore(); }
    });

    describe('upstream errors (sendGoogleRestError)', () => {
      for (const status of [400, 401, 403, 404, 429, 503]) {
        it(`propagates HTTP ${status} with google status and message`, async () => {
          axiosRoutes([{ url: ':searchLineageStreaming', reply: httpError(status, `boom ${status}`, { status: 'SOME_STATUS' }) }]);
          const r = await api('POST', url, { body: valid() });
          assert.equal(r.status, status);
          assert.deepEqual(r.body, {
            error: 'An error occurred while searching data lineage.',
            status: 'SOME_STATUS',
            details: `boom ${status}`,
          });
        });
      }
      it('reads the google error from an array-shaped (streaming) error body', async () => {
        const err = new Error('Request failed');
        err.response = { status: 403, data: [{ error: { code: 403, message: 'stream denied', status: 'PERMISSION_DENIED' } }] };
        axiosRoutes([{ url: ':searchLineageStreaming', reply: err }]);
        const r = await api('POST', url, { body: valid() });
        assert.equal(r.status, 403);
        assert.deepEqual(r.body, { error: 'An error occurred while searching data lineage.', status: 'PERMISSION_DENIED', details: 'stream denied' });
      });
      it('500 with error.message for non-HTTP errors (no status field)', async () => {
        axiosRoutes([{ url: ':searchLineageStreaming', reply: new Error('socket hang up') }]);
        const r = await api('POST', url, { body: valid() });
        assert.equal(r.status, 500);
        assert.deepEqual(r.body, { error: 'An error occurred while searching data lineage.', details: 'socket hang up' });
      });
      it('falls back to error.message when response has no google error body', async () => {
        const err = new Error('Bad gateway');
        err.response = { status: 502, data: '<html>' };
        axiosRoutes([{ url: ':searchLineageStreaming', reply: err }]);
        const r = await api('POST', url, { body: valid() });
        assert.equal(r.status, 502);
        assert.deepEqual(r.body, { error: 'An error occurred while searching data lineage.', details: 'Bad gateway' });
      });
    });

    describe('Looker location discovery', () => {
      let restoreDiscover;
      beforeEach(() => { restoreDiscover = setEnv({ DATA_LINEAGE_DISCOVER_LOOKER_LOCATIONS: undefined }); });
      afterEach(() => restoreDiscover());

      const entry = (name) => ({ dataplexEntry: { name } });

      it('adds discovered Looker locations (ignoring global/invalid) and their multi-regions', async () => {
        axiosRoutes([
          { method: 'post', url: DATAPLEX_SEARCH, reply: { results: [
            entry('projects/lk/locations/us-central1/entryGroups/@looker/entries/a'),
            entry('projects/lk/locations/europe-west4/entryGroups/@looker/entries/b'),
            entry('projects/lk/locations/global/entryGroups/@looker/entries/c'),
            entry('projects/lk/locations/US-CENTRAL1/entryGroups/@looker/entries/d'),
            entry(undefined),
            {},
          ] } },
          { url: ':searchLineageStreaming', reply: [] },
        ]);
        const token = freshToken();
        const r = await api('POST', url, { token, body: valid() });
        assert.equal(r.status, 200);
        assert.deepEqual(r.body.searchedLocations, ['us', 'us-central1', 'europe-west4', 'eu']);
        const dp = dataplexCalls();
        assert.equal(dp.length, 1);
        assert.deepEqual(dp[0].data, { query: 'system=looker', pageSize: 500 });
        assert.equal(dp[0].headers.Authorization, `Bearer ${token}`);
      });

      it('scopes the query to configured projects (deduped/trimmed)', async () => {
        mocks.config = { projects: ['dlr-a', ' dlr-b ', 'dlr-a', ''] };
        axiosRoutes([
          { url: DATAPLEX_SEARCH, reply: { results: [] } },
          { url: ':searchLineageStreaming', reply: [] },
        ]);
        const r = await api('POST', url, { body: valid() });
        assert.equal(r.status, 200);
        assert.equal(dataplexCalls()[0].data.query, 'system=looker (projectid=(dlr-a|dlr-b))');
      });

      it('unreadable config falls back to an unscoped query', async () => {
        mocks.config = new Error('ENOENT');
        axiosRoutes([
          { url: DATAPLEX_SEARCH, reply: { results: [] } },
          { url: ':searchLineageStreaming', reply: [] },
        ]);
        const r = await api('POST', url, { body: valid() });
        assert.equal(r.status, 200);
        assert.equal(dataplexCalls()[0].data.query, 'system=looker');
      });

      it('paginates up to 3 pages', async () => {
        let n = 0;
        axiosRoutes([
          { url: DATAPLEX_SEARCH, reply: () => {
            n += 1;
            return { results: [entry(`projects/lk/locations/asia-r${n}/entryGroups/@looker/entries/x`)], nextPageToken: `pt${n}` };
          } },
          { url: ':searchLineageStreaming', reply: [] },
        ]);
        const r = await api('POST', url, { body: valid() });
        assert.equal(r.status, 200);
        const dp = dataplexCalls();
        assert.equal(dp.length, 3);
        assert.equal('pageToken' in dp[0].data, false);
        assert.equal(dp[1].data.pageToken, 'pt1');
        assert.equal(dp[2].data.pageToken, 'pt2');
        assert.deepEqual(r.body.searchedLocations, ['us', 'asia-r1', 'asia-r2', 'asia-r3']);
      });

      it('stops paginating when there is no nextPageToken', async () => {
        axiosRoutes([
          { url: DATAPLEX_SEARCH, reply: (c) => (c.data.pageToken
            ? { results: [entry('projects/lk/locations/asia-east1/e/x')] }
            : { results: [], nextPageToken: 'p2' }) },
          { url: ':searchLineageStreaming', reply: [] },
        ]);
        const r = await api('POST', url, { body: valid() });
        assert.equal(dataplexCalls().length, 2);
        assert.deepEqual(r.body.searchedLocations, ['us', 'asia-east1']);
      });

      it('caches discovery per user (second call with same token skips dataplex)', async () => {
        axiosRoutes([
          { url: DATAPLEX_SEARCH, reply: { results: [entry('projects/lk/locations/us-west1/e/x')] } },
          { url: ':searchLineageStreaming', reply: [] },
        ]);
        const token = freshToken();
        const r1 = await api('POST', url, { token, body: valid() });
        const r2 = await api('POST', url, { token, body: valid() });
        assert.deepEqual(r1.body.searchedLocations, ['us', 'us-west1']);
        assert.deepEqual(r2.body.searchedLocations, ['us', 'us-west1']);
        assert.equal(dataplexCalls().length, 1);
        // A different user is not served from that cache.
        await api('POST', url, { body: valid() });
        assert.equal(dataplexCalls().length, 2);
      });

      it('?fresh=1 bypasses the discovery cache', async () => {
        axiosRoutes([
          { url: DATAPLEX_SEARCH, reply: { results: [] } },
          { url: ':searchLineageStreaming', reply: [] },
        ]);
        const token = freshToken();
        await api('POST', url, { token, body: valid() });
        await api('POST', url, { token, body: valid(), query: { fresh: '1' } });
        assert.equal(dataplexCalls().length, 2);
      });

      it('discovery failure is ignored (not cached) and the search still succeeds', async () => {
        let fail = true;
        axiosRoutes([
          { url: DATAPLEX_SEARCH, reply: () => (fail ? httpError(403, 'no dataplex') : { results: [entry('projects/lk/locations/us-east4/e/x')] }) },
          { url: ':searchLineageStreaming', reply: [{ links: [{ name: 'l' }] }] },
        ]);
        const token = freshToken();
        const r = await api('POST', url, { token, body: valid() });
        assert.equal(r.status, 200);
        assert.deepEqual(r.body.searchedLocations, ['us']);
        assert.deepEqual(r.body.links, [{ name: 'l' }]);
        fail = false;
        const r2 = await api('POST', url, { token, body: valid() });
        assert.deepEqual(r2.body.searchedLocations, ['us', 'us-east4']);
      });

      it('skipped when GOOGLE_CLOUD_PROJECT_ID is unset', async () => {
        const restore = setEnv({ GOOGLE_CLOUD_PROJECT_ID: undefined });
        try {
          axiosRoutes([{ url: ':searchLineageStreaming', reply: [] }]);
          const r = await api('POST', url, { body: valid() });
          assert.equal(r.status, 200);
          assert.equal(axiosCallsTo('dataplex.googleapis.com').length, 0);
        } finally { restore(); }
      });

      it('DATA_LINEAGE_DISCOVER_LOOKER_LOCATIONS=false disables it', async () => {
        const restore = setEnv({ DATA_LINEAGE_DISCOVER_LOOKER_LOCATIONS: 'false' });
        try {
          axiosRoutes([{ url: ':searchLineageStreaming', reply: [] }]);
          await api('POST', url, { body: valid() });
          assert.equal(axiosCallsTo('dataplex.googleapis.com').length, 0);
        } finally { restore(); }
      });

      it('service-account mode uses the minted token for discovery', async () => {
        const restore = setEnv({ IS_SERVICE_ACCOUNT: 'true' });
        try {
          mocks.config = { projects: ['dlr-sa-proj'] };
          axiosRoutes([
            { url: DATAPLEX_SEARCH, reply: { results: [] } },
            { url: ':searchLineageStreaming', reply: [] },
          ]);
          await api('POST', url, { body: valid() });
          assert.equal(dataplexCalls()[0].headers.Authorization, 'Bearer sa-token');
        } finally { restore(); }
      });
    });
  });

  // -------------------------------------------------------------------------
  describe('POST /api/v1/data-lineage/search-links', () => {
    const url = '/api/v1/data-lineage/search-links';
    const src = { fullyQualifiedName: 'bigquery:dlr.ds.src' };
    const tgt = { fullyQualifiedName: 'bigquery:dlr.ds.tgt' };

    it('400 for missing/invalid parent', async () => {
      for (const body of [undefined, { source: src }, { parent: 'projects/x/locations', source: src }]) {
        const r = await api('POST', url, { body });
        assert.equal(r.status, 400);
        assert.equal(r.body.error, 'Bad Request: a valid "parent" is required.');
      }
      assert.equal(mocks.axios.calls.length, 0);
    });

    it('400 when neither source nor target fqn is given', async () => {
      for (const extra of [{}, { source: {} }, { target: { name: 'x' } }]) {
        const r = await api('POST', url, { body: { parent: PARENT, ...extra } });
        assert.equal(r.status, 400);
        assert.equal(r.body.error, 'Bad Request: "source" or "target" entity reference is required.');
      }
      assert.equal(mocks.axios.calls.length, 0);
    });

    it('happy path with source: single page', async () => {
      axiosRoutes([{ method: 'post', url: `${LINEAGE}/${PARENT}:searchLinks`, reply: { links: [{ name: 'a' }] } }]);
      const token = freshToken();
      const r = await api('POST', url, { token, body: { parent: PARENT, source: src } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { links: [{ name: 'a' }], truncated: false });
      const c = lineageCalls();
      assert.equal(c.length, 1);
      assert.deepEqual(c[0].data, { pageSize: 100, source: src });
      assert.equal(c[0].headers.Authorization, `Bearer ${token}`);
    });

    it('uses target when source has no fqn; source wins when both are given', async () => {
      axiosRoutes([{ url: ':searchLinks', reply: {} }]);
      const r = await api('POST', url, { body: { parent: PARENT, target: tgt } });
      assert.deepEqual(r.body, { links: [], truncated: false });
      await api('POST', url, { body: { parent: PARENT, source: src, target: tgt } });
      const [a, b] = lineageCalls();
      assert.deepEqual(a.data, { pageSize: 100, target: tgt });
      assert.deepEqual(b.data, { pageSize: 100, source: src });
    });

    it('caps pageSize at 100 and defaults invalid/zero to 100', async () => {
      axiosRoutes([{ url: ':searchLinks', reply: {} }]);
      for (const pageSize of [500, 'abc', 0, 20]) {
        await api('POST', url, { body: { parent: PARENT, source: src, pageSize } });
      }
      assert.deepEqual(lineageCalls().map((c) => c.data.pageSize), [100, 100, 100, 20]);
    });

    it('clamps a non-positive pageSize to the default and floors decimals', async () => {
      axiosRoutes([{ url: ':searchLinks', reply: {} }]);
      for (const pageSize of [-5, -0.5, 7.9, 0.5, 100.7, '12']) {
        await api('POST', url, { body: { parent: PARENT, source: src, pageSize } });
      }
      assert.deepEqual(lineageCalls().map((c) => c.data.pageSize), [100, 100, 7, 100, 100, 12]);
    });

    it('drains pagination and forwards pageToken', async () => {
      axiosRoutes([{ url: ':searchLinks', reply: (c) => {
        if (!c.data.pageToken) return { links: [{ name: '1' }], nextPageToken: 'p2' };
        if (c.data.pageToken === 'p2') return { links: [{ name: '2' }], nextPageToken: 'p3' };
        return { links: [{ name: '3' }] };
      } }]);
      const r = await api('POST', url, { body: { parent: PARENT, source: src } });
      assert.deepEqual(r.body, { links: [{ name: '1' }, { name: '2' }, { name: '3' }], truncated: false });
      assert.deepEqual(lineageCalls().map((c) => c.data.pageToken), [undefined, 'p2', 'p3']);
    });

    it('stops at maxPages and reports truncated', async () => {
      axiosRoutes([{ url: ':searchLinks', reply: { links: [{}], nextPageToken: 'more' } }]);
      const r = await api('POST', url, { body: { parent: PARENT, source: src, maxPages: 2 } });
      assert.equal(r.body.links.length, 2);
      assert.equal(r.body.truncated, true);
      assert.equal(lineageCalls().length, 2);
    });

    it('defaults maxPages to 10 (also for 0/invalid) and caps it at 50', async () => {
      axiosRoutes([{ url: ':searchLinks', reply: { links: [], nextPageToken: 'more' } }]);
      await api('POST', url, { body: { parent: PARENT, source: src } });
      assert.equal(lineageCalls().length, 10);
      mocks.axios.calls = [];
      await api('POST', url, { body: { parent: PARENT, source: src, maxPages: 0 } });
      assert.equal(lineageCalls().length, 10);
      mocks.axios.calls = [];
      const r = await api('POST', url, { body: { parent: PARENT, source: src, maxPages: 1000 } });
      assert.equal(lineageCalls().length, 50);
      assert.equal(r.body.truncated, true);
    });

    it('maps upstream errors (mid-pagination failure)', async () => {
      axiosRoutes([{ url: ':searchLinks', reply: (c) => (c.data.pageToken ? httpError(404, 'gone', { status: 'NOT_FOUND' }) : { links: [{}], nextPageToken: 'x' }) }]);
      const r = await api('POST', url, { body: { parent: PARENT, source: src } });
      assert.equal(r.status, 404);
      assert.deepEqual(r.body, { error: 'An error occurred while searching lineage links.', status: 'NOT_FOUND', details: 'gone' });
    });

    it('service-account mode uses the minted token', async () => {
      const restore = setEnv({ IS_SERVICE_ACCOUNT: 'true' });
      try {
        axiosRoutes([{ url: ':searchLinks', reply: {} }]);
        await api('POST', url, { body: { parent: PARENT, source: src } });
        assert.equal(lineageCalls()[0].headers.Authorization, 'Bearer sa-token');
      } finally { restore(); }
    });
  });

  // -------------------------------------------------------------------------
  describe('POST /api/v1/data-lineage/link-processes', () => {
    const url = '/api/v1/data-lineage/link-processes';
    const mkLinks = (n) => Array.from({ length: n }, (_, i) => `${PARENT}/links/l${i}`);

    it('400 for missing/invalid parent', async () => {
      for (const body of [undefined, { links: ['x'] }, { parent: 'bad', links: ['x'] }]) {
        const r = await api('POST', url, { body });
        assert.equal(r.status, 400);
        assert.equal(r.body.error, 'Bad Request: a valid "parent" is required.');
      }
      assert.equal(mocks.axios.calls.length, 0);
    });

    it('returns empty processLinks without calling upstream for missing/empty/non-array links', async () => {
      for (const links of [undefined, [], 'x']) {
        const r = await api('POST', url, { body: { parent: PARENT, links } });
        assert.equal(r.status, 200);
        assert.deepEqual(r.body, { processLinks: [] });
      }
      assert.equal(mocks.axios.calls.length, 0);
    });

    it('happy path: single chunk', async () => {
      axiosRoutes([{ method: 'post', url: `${LINEAGE}/${PARENT}:batchSearchLinkProcesses`, reply: { processLinks: [{ process: 'p1' }] } }]);
      const token = freshToken();
      const links = mkLinks(3);
      const r = await api('POST', url, { token, body: { parent: PARENT, links } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { processLinks: [{ process: 'p1' }] });
      const c = lineageCalls();
      assert.equal(c.length, 1);
      assert.deepEqual(c[0].data, { links, pageSize: 100 });
      assert.equal(c[0].headers.Authorization, `Bearer ${token}`);
    });

    it('chunks links by 100', async () => {
      axiosRoutes([{ url: ':batchSearchLinkProcesses', reply: (c) => ({ processLinks: [{ first: c.data.links[0], n: c.data.links.length }] }) }]);
      const links = mkLinks(250);
      const r = await api('POST', url, { body: { parent: PARENT, links } });
      assert.equal(r.status, 200);
      const c = lineageCalls();
      assert.equal(c.length, 3);
      assert.deepEqual(c.map((x) => x.data.links.length), [100, 100, 50]);
      assert.deepEqual(c[1].data.links, links.slice(100, 200));
      assert.deepEqual(r.body.processLinks, [
        { first: links[0], n: 100 }, { first: links[100], n: 100 }, { first: links[200], n: 50 },
      ]);
    });

    it('paginates within a chunk', async () => {
      axiosRoutes([{ url: ':batchSearchLinkProcesses', reply: (c) => (c.data.pageToken
        ? { processLinks: [{ p: 2 }] }
        : { processLinks: [{ p: 1 }], nextPageToken: 'n1' }) }]);
      const r = await api('POST', url, { body: { parent: PARENT, links: mkLinks(2) } });
      assert.deepEqual(r.body.processLinks, [{ p: 1 }, { p: 2 }]);
      const c = lineageCalls();
      assert.equal(c.length, 2);
      assert.equal(c[1].data.pageToken, 'n1');
      assert.deepEqual(c[1].data.links, c[0].data.links);
    });

    it('stops each chunk after 10 pages (silently, no truncated flag)', async () => {
      axiosRoutes([{ url: ':batchSearchLinkProcesses', reply: { processLinks: [{}], nextPageToken: 'more' } }]);
      const r = await api('POST', url, { body: { parent: PARENT, links: mkLinks(101) } });
      assert.equal(r.status, 200);
      assert.equal(lineageCalls().length, 20);
      assert.equal(r.body.processLinks.length, 20);
      assert.deepEqual(Object.keys(r.body), ['processLinks']);
    });

    it('maps upstream errors (failure in second chunk)', async () => {
      let n = 0;
      axiosRoutes([{ url: ':batchSearchLinkProcesses', reply: () => { n += 1; return n === 2 ? httpError(403, 'denied', { status: 'PERMISSION_DENIED' }) : { processLinks: [{}] }; } }]);
      const r = await api('POST', url, { body: { parent: PARENT, links: mkLinks(150) } });
      assert.equal(r.status, 403);
      assert.deepEqual(r.body, { error: 'An error occurred while fetching lineage processes.', status: 'PERMISSION_DENIED', details: 'denied' });
    });
  });

  // -------------------------------------------------------------------------
  describe('GET /api/v1/data-lineage/process', () => {
    const url = '/api/v1/data-lineage/process';
    const NAME = `${PARENT}/processes/proc-1`;

    it('400 for missing/invalid/non-process names', async () => {
      for (const name of [undefined, 'processes/x', `${PARENT}/runs/r1`, `${PARENT}/processes/a b`, PARENT]) {
        const r = await api('GET', url, { query: { name } });
        assert.equal(r.status, 400, String(name));
        assert.equal(r.body.error, 'Bad Request: a valid process "name" is required.');
      }
      assert.equal(mocks.axios.calls.length, 0);
    });

    it('happy path: returns upstream body verbatim', async () => {
      axiosRoutes([{ method: 'get', url: `${LINEAGE}/${NAME}`, reply: { name: NAME, displayName: 'P', attributes: { a: 1 } } }]);
      const token = freshToken();
      const r = await api('GET', url, { token, query: { name: NAME } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { name: NAME, displayName: 'P', attributes: { a: 1 } });
      const c = lineageCalls();
      assert.equal(c.length, 1);
      assert.equal(c[0].method, 'get');
      assert.equal(c[0].url, `${LINEAGE}/${NAME}`);
      assert.equal(c[0].data, undefined);
      assert.equal(c[0].params, undefined);
      assert.equal(c[0].headers.Authorization, `Bearer ${token}`);
    });

    it('rejects "." / ".." path segments with 400', async () => {
      for (const name of [`${PARENT}/processes/..`, `${PARENT}/processes/.`, `projects/p/locations/../processes/x`]) {
        const r = await api('GET', url, { query: { name } });
        assert.equal(r.status, 400, name);
        assert.equal(r.body.error, 'Bad Request: a valid process "name" is required.');
      }
      assert.equal(mocks.axios.calls.length, 0);
    });

    it('accepts ids that merely contain dots', async () => {
      axiosRoutes([{ url: LINEAGE, reply: {} }]);
      const r = await api('GET', url, { query: { name: `${PARENT}/processes/a..b` } });
      assert.equal(r.status, 200);
      assert.equal(lineageCalls()[0].url, `${LINEAGE}/${PARENT}/processes/a..b`);
    });

    it('maps upstream errors', async () => {
      axiosRoutes([{ url: LINEAGE, reply: httpError(404, 'Process not found', { status: 'NOT_FOUND' }) }]);
      const r = await api('GET', url, { query: { name: NAME } });
      assert.equal(r.status, 404);
      assert.deepEqual(r.body, { error: 'An error occurred while fetching the lineage process.', status: 'NOT_FOUND', details: 'Process not found' });
    });

    it('service-account mode uses the minted token', async () => {
      const restore = setEnv({ IS_SERVICE_ACCOUNT: 'true' });
      try {
        axiosRoutes([{ url: LINEAGE, reply: {} }]);
        await api('GET', url, { query: { name: NAME } });
        assert.equal(lineageCalls()[0].headers.Authorization, 'Bearer sa-token');
      } finally { restore(); }
    });
  });

  // -------------------------------------------------------------------------
  describe('GET /api/v1/data-lineage/runs', () => {
    const url = '/api/v1/data-lineage/runs';
    const PROC = `${PARENT}/processes/proc-1`;

    it('400 for missing/invalid process', async () => {
      for (const process of [undefined, 'x', `${PARENT}/runs/r`, `${PARENT}/processes/`]) {
        const r = await api('GET', url, { query: { process } });
        assert.equal(r.status, 400, String(process));
        assert.equal(r.body.error, 'Bad Request: a valid "process" is required.');
      }
      assert.equal(mocks.axios.calls.length, 0);
    });

    it('happy path with defaults', async () => {
      axiosRoutes([{ method: 'get', url: `${LINEAGE}/${PROC}/runs`, reply: { runs: [{ name: 'r1' }], nextPageToken: 'n' } }]);
      const token = freshToken();
      const r = await api('GET', url, { token, query: { process: PROC } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { runs: [{ name: 'r1' }], nextPageToken: 'n' });
      const c = lineageCalls();
      assert.equal(c[0].url, `${LINEAGE}/${PROC}/runs`);
      assert.deepEqual(c[0].params, { pageSize: 25 });
      assert.equal(c[0].headers.Authorization, `Bearer ${token}`);
    });

    it('forwards pageToken, clamps pageSize to 100, defaults invalid to 25', async () => {
      axiosRoutes([{ url: '/runs', reply: {} }]);
      const r = await api('GET', url, { query: { process: PROC, pageToken: 'tok', pageSize: 1000 } });
      assert.deepEqual(r.body, { runs: [] });
      await api('GET', url, { query: { process: PROC, pageSize: 'abc' } });
      await api('GET', url, { query: { process: PROC, pageSize: 10 } });
      const c = lineageCalls();
      assert.deepEqual(c[0].params, { pageSize: 100, pageToken: 'tok' });
      assert.deepEqual(c[1].params, { pageSize: 25 });
      assert.deepEqual(c[2].params, { pageSize: 10 });
    });

    it('clamps non-positive pageSize to the default (25) and floors decimals', async () => {
      axiosRoutes([{ url: '/runs', reply: {} }]);
      for (const pageSize of [-3, 0, 4.7]) {
        await api('GET', url, { query: { process: PROC, pageSize } });
      }
      assert.deepEqual(lineageCalls().map((c) => c.params.pageSize), [25, 25, 4]);
    });

    it('rejects "." / ".." path segments with 400', async () => {
      for (const process of [`${PARENT}/processes/..`, `${PARENT}/processes/.`]) {
        const r = await api('GET', url, { query: { process } });
        assert.equal(r.status, 400, process);
        assert.equal(r.body.error, 'Bad Request: a valid "process" is required.');
      }
      assert.equal(mocks.axios.calls.length, 0);
    });

    it('maps upstream errors', async () => {
      axiosRoutes([{ url: '/runs', reply: httpError(403, 'denied', { status: 'PERMISSION_DENIED' }) }]);
      const r = await api('GET', url, { query: { process: PROC } });
      assert.equal(r.status, 403);
      assert.deepEqual(r.body, { error: 'An error occurred while fetching lineage runs.', status: 'PERMISSION_DENIED', details: 'denied' });
    });

    it('500 for non-HTTP errors', async () => {
      axiosRoutes([{ url: '/runs', reply: new Error('ECONNRESET') }]);
      const r = await api('GET', url, { query: { process: PROC } });
      assert.equal(r.status, 500);
      assert.deepEqual(r.body, { error: 'An error occurred while fetching lineage runs.', details: 'ECONNRESET' });
    });
  });

  // -------------------------------------------------------------------------
  describe('GET /api/v1/data-lineage/lineage-events', () => {
    const url = '/api/v1/data-lineage/lineage-events';
    const RUN = `${PARENT}/processes/proc-1/runs/run-1`;

    it('400 for missing/invalid run', async () => {
      for (const run of [undefined, 'x', `${PARENT}/processes/p`, `${RUN}/x`]) {
        const r = await api('GET', url, { query: { run } });
        assert.equal(r.status, 400, String(run));
        assert.equal(r.body.error, 'Bad Request: a valid "run" is required.');
      }
      assert.equal(mocks.axios.calls.length, 0);
    });

    it('happy path with defaults', async () => {
      axiosRoutes([{ method: 'get', url: `${LINEAGE}/${RUN}/lineageEvents`, reply: { lineageEvents: [{ name: 'e1' }] } }]);
      const token = freshToken();
      const r = await api('GET', url, { token, query: { run: RUN } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { lineageEvents: [{ name: 'e1' }] });
      const c = lineageCalls();
      assert.equal(c[0].url, `${LINEAGE}/${RUN}/lineageEvents`);
      assert.deepEqual(c[0].params, { pageSize: 50 });
      assert.equal(c[0].headers.Authorization, `Bearer ${token}`);
    });

    it('forwards pageToken, clamps pageSize to 100, defaults invalid to 50', async () => {
      axiosRoutes([{ url: '/lineageEvents', reply: { nextPageToken: 'nx' } }]);
      const r = await api('GET', url, { query: { run: RUN, pageToken: 'tok', pageSize: 500 } });
      assert.deepEqual(r.body, { lineageEvents: [], nextPageToken: 'nx' });
      await api('GET', url, { query: { run: RUN, pageSize: 'zzz' } });
      await api('GET', url, { query: { run: RUN, pageSize: 7 } });
      const c = lineageCalls();
      assert.deepEqual(c[0].params, { pageSize: 100, pageToken: 'tok' });
      assert.deepEqual(c[1].params, { pageSize: 50 });
      assert.deepEqual(c[2].params, { pageSize: 7 });
    });

    it('clamps non-positive pageSize to the default (50) and floors decimals', async () => {
      axiosRoutes([{ url: '/lineageEvents', reply: {} }]);
      for (const pageSize of [-1, 0, 2.5]) {
        await api('GET', url, { query: { run: RUN, pageSize } });
      }
      assert.deepEqual(lineageCalls().map((c) => c.params.pageSize), [50, 50, 2]);
    });

    it('rejects "." / ".." path segments with 400', async () => {
      for (const run of [`${PARENT}/processes/../runs/r`, `${PARENT}/processes/p/runs/..`, `${PARENT}/processes/./runs/r`]) {
        const r = await api('GET', url, { query: { run } });
        assert.equal(r.status, 400, run);
        assert.equal(r.body.error, 'Bad Request: a valid "run" is required.');
      }
      assert.equal(mocks.axios.calls.length, 0);
    });

    it('maps upstream errors', async () => {
      axiosRoutes([{ url: '/lineageEvents', reply: httpError(400, 'bad run', { status: 'INVALID_ARGUMENT' }) }]);
      const r = await api('GET', url, { query: { run: RUN } });
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { error: 'An error occurred while fetching lineage events.', status: 'INVALID_ARGUMENT', details: 'bad run' });
    });
  });

  // -------------------------------------------------------------------------
  describe('GET /api/v1/data-lineage/bigquery-job', () => {
    const url = '/api/v1/data-lineage/bigquery-job';

    it('400 for missing/unsafe projectId, jobId or location', async () => {
      for (const query of [
        {},
        { projectId: 'dlr-p' },
        { jobId: 'job1' },
        { projectId: 'dlr/p', jobId: 'job1' },
        { projectId: 'dlr-p', jobId: 'job 1' },
        { projectId: 'dlr-p', jobId: 'job1', location: 'us/x' },
      ]) {
        const r = await api('GET', url, { query });
        assert.equal(r.status, 400, JSON.stringify(query));
        assert.equal(r.body.error, 'Bad Request: valid "projectId" and "jobId" are required.');
      }
      assert.equal(mocks.axios.calls.length, 0);
    });

    it('happy path: trims job into summary and passes location param', async () => {
      const job = {
        id: 'dlr-p:US.job1',
        jobReference: { jobId: 'job1', projectId: 'dlr-p', location: 'US' },
        user_email: 'u@x.com',
        status: { state: 'DONE', errorResult: { reason: 'r' } },
        configuration: { query: { query: 'SELECT 1', destinationTable: { tableId: 't' } } },
        statistics: {
          creationTime: '1', startTime: '2', endTime: '3', totalBytesProcessed: '100', totalSlotMs: '50', finalExecutionDurationMs: '9',
          query: { statementType: 'SELECT', referencedTables: [{ tableId: 'r' }], cacheHit: false, totalBytesProcessed: '999', totalSlotMs: '999' },
        },
        extra: 'dropped',
      };
      axiosRoutes([{ method: 'get', url: `${BQ}/projects/dlr-p/jobs/job1`, reply: job }]);
      const token = freshToken();
      const r = await api('GET', url, { token, query: { projectId: 'dlr-p', jobId: 'job1', location: 'US' } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, {
        id: 'dlr-p:US.job1', jobId: 'job1', projectId: 'dlr-p', location: 'US', userEmail: 'u@x.com',
        state: 'DONE', errorResult: { reason: 'r' }, query: 'SELECT 1', statementType: 'SELECT',
        destinationTable: { tableId: 't' }, referencedTables: [{ tableId: 'r' }],
        creationTime: '1', startTime: '2', endTime: '3', totalBytesProcessed: '100', totalSlotMs: '50',
        cacheHit: false, finalExecutionDurationMs: '9',
      });
      const c = axiosCallsTo(BQ);
      assert.equal(c.length, 1);
      assert.deepEqual(c[0].params, { location: 'US' });
      assert.equal(c[0].headers.Authorization, `Bearer ${token}`);
    });

    it('no location -> no params; URL-encodes domain-scoped project ids; falls back to query stats', async () => {
      axiosRoutes([{ url: BQ, reply: { statistics: { query: { totalBytesProcessed: '7', totalSlotMs: '8', cacheHit: true } } } }]);
      const r = await api('GET', url, { query: { projectId: 'example.com:dlr-p', jobId: 'bquxjob_1.a-b' } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { referencedTables: [], totalBytesProcessed: '7', totalSlotMs: '8', cacheHit: true });
      const c = axiosCallsTo(BQ)[0];
      assert.equal(c.url, `${BQ}/projects/example.com%3Adlr-p/jobs/bquxjob_1.a-b`);
      assert.equal(c.params, undefined);
    });

    it('handles an empty upstream job body', async () => {
      axiosRoutes([{ url: BQ, reply: { data: null } }]);
      const r = await api('GET', url, { query: { projectId: 'dlr-p', jobId: 'j' } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { referencedTables: [] });
    });

    it('maps upstream errors', async () => {
      axiosRoutes([{ url: BQ, reply: httpError(404, 'Not found: Job dlr-p:j', { status: 'notFound' }) }]);
      const r = await api('GET', url, { query: { projectId: 'dlr-p', jobId: 'j' } });
      assert.equal(r.status, 404);
      assert.deepEqual(r.body, { error: 'An error occurred while fetching the BigQuery job.', status: 'notFound', details: 'Not found: Job dlr-p:j' });
    });

    it('service-account mode uses the minted token', async () => {
      const restore = setEnv({ IS_SERVICE_ACCOUNT: 'true' });
      try {
        axiosRoutes([{ url: BQ, reply: {} }]);
        await api('GET', url, { query: { projectId: 'dlr-p', jobId: 'j' } });
        assert.equal(axiosCallsTo(BQ)[0].headers.Authorization, 'Bearer sa-token');
      } finally { restore(); }
    });
  });
});

// ===========================================================================
// scans_access
// ===========================================================================
describe('Data scans, dataset entries, access requests', () => {
  beforeEach(() => resetMocks());

  // The auth object handed to SDK clients: CustomGoogleAuth (user mode) carries `.token`.
  const lastAuth = (client) => {
    const inst = mocks.sdkInstances.filter((i) => i.client === client).pop();
    return inst && inst.options && inst.options.auth;
  };

  const withEnv = async (vars, fn) => {
    const restore = setEnv(vars);
    try { return await fn(); } finally { restore(); }
  };

  // Shared error-mapping assertions for SDK-backed routes.
  const errorCases = [
    { name: '403 for code 403', err: () => Object.assign(new Error('nope'), { code: 403 }), status: 403, prefix: 'Permission Denied' },
    { name: '403 for PERMISSION_DENIED message', err: () => grpcError(7, '7 PERMISSION_DENIED: denied'), status: 403, prefix: 'Permission Denied' },
    { name: '401 for unauthorized message', err: () => grpcError(16, 'Unauthorized caller'), status: 401, prefix: 'Unauthorized' },
    { name: '404 for code 404', err: () => Object.assign(new Error('gone'), { code: 404 }), status: 404, prefix: 'Resource Not Found' },
    { name: '404 for gRPC NOT_FOUND (code 5)', err: () => grpcError(5, '5 NOT_FOUND: gone'), status: 404, prefix: 'Resource Not Found' },
    { name: '400 for code 400', err: () => Object.assign(new Error('bad'), { code: 400 }), status: 400, prefix: 'Bad Request' },
    { name: '500 otherwise', err: () => grpcError(13, 'boom'), status: 500, prefix: 'An internal server error occurred.' },
  ];

  // -------------------------------------------------------------------------
  describe('GET /api/v1/data-scans', () => {
    it('lists scans for the given project with locations/- and user auth', async () => {
      const scans = [{ name: 'projects/scans_access-p1/locations/us/dataScans/s1' }];
      mocks.sdk.DataScanServiceClient.listDataScans = async () => [scans, null, {}];
      const token = freshToken();
      const r = await api('GET', '/api/v1/data-scans', { token, query: { project: 'scans_access-p1' } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, scans);
      const calls = sdkCallsTo('DataScanServiceClient', 'listDataScans');
      assert.equal(calls.length, 1);
      assert.deepEqual(calls[0].args[0], { parent: 'projects/scans_access-p1/locations/-' });
      assert.equal(lastAuth('DataScanServiceClient').token, token);
    });

    for (const project of [undefined, '', 'undefined']) {
      it(`falls back to GOOGLE_CLOUD_PROJECT_ID when project=${JSON.stringify(project)}`, async () => {
        mocks.sdk.DataScanServiceClient.listDataScans = async () => [[]];
        const r = await api('GET', '/api/v1/data-scans', { query: { project } });
        assert.equal(r.status, 200);
        assert.deepEqual(r.body, []);
        assert.deepEqual(sdkCallsTo('DataScanServiceClient', 'listDataScans')[0].args[0], { parent: 'projects/test-project/locations/-' });
      });
    }

    it('returns 500 config error when GCP_LOCATION is unset', async () => {
      await withEnv({ GCP_LOCATION: undefined }, async () => {
        const r = await api('GET', '/api/v1/data-scans', { query: { project: 'scans_access-p2' } });
        assert.equal(r.status, 500);
        assert.match(r.body.message, /Server Configuration Error/);
      });
      assert.equal(sdkCallsTo('DataScanServiceClient', 'listDataScans').length, 0);
    });

    it('returns 500 config error when no project and GOOGLE_CLOUD_PROJECT_ID unset', async () => {
      await withEnv({ GOOGLE_CLOUD_PROJECT_ID: undefined }, async () => {
        const r = await api('GET', '/api/v1/data-scans');
        assert.equal(r.status, 500);
        assert.match(r.body.message, /GOOGLE_CLOUD_PROJECT_ID and GCP_LOCATION/);
      });
    });

    it('uses the service-account auth in service-account mode', async () => {
      mocks.sdk.DataScanServiceClient.listDataScans = async () => [[]];
      await withEnv({ IS_SERVICE_ACCOUNT: 'true' }, async () => {
        const r = await api('GET', '/api/v1/data-scans');
        assert.equal(r.status, 200);
      });
      const auth = lastAuth('DataScanServiceClient');
      assert.equal(auth.token, undefined);
      assert.equal(await auth.getAccessToken(), 'sa-token');
    });

    it('requires authentication', async () => {
      const r = await api('GET', '/api/v1/data-scans', { token: null });
      assert.equal(r.status, 401);
      assert.equal(mocks.sdkCalls.length, 0);
    });

    for (const c of errorCases) {
      it(`maps SDK error: ${c.name}`, async () => {
        mocks.sdk.DataScanServiceClient.listDataScans = async () => { throw c.err(); };
        const r = await api('GET', '/api/v1/data-scans');
        assert.equal(r.status, c.status);
        assert.ok(r.body.error.startsWith(c.prefix), r.body.error);
        assert.equal(typeof r.body.details, 'string');
      });
    }
  });

  // -------------------------------------------------------------------------
  describe('GET /api/v1/data-quality-scan-jobs/:scanId', () => {
    it('lists jobs for the scan under the configured project/location', async () => {
      const jobs = [{ name: 'j1' }, { name: 'j2' }];
      mocks.sdk.DataScanServiceClient.listDataScanJobs = async () => [jobs];
      const token = freshToken();
      const r = await api('GET', '/api/v1/data-quality-scan-jobs/scans_access-scan1', { token });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, jobs);
      assert.deepEqual(sdkCallsTo('DataScanServiceClient', 'listDataScanJobs')[0].args[0], {
        parent: 'projects/test-project/locations/global/dataScans/scans_access-scan1',
      });
      assert.equal(lastAuth('DataScanServiceClient').token, token);
    });

    it('returns 500 config error when GOOGLE_CLOUD_PROJECT_ID is unset', async () => {
      await withEnv({ GOOGLE_CLOUD_PROJECT_ID: undefined }, async () => {
        const r = await api('GET', '/api/v1/data-quality-scan-jobs/s1');
        assert.equal(r.status, 500);
        assert.match(r.body.message, /Server Configuration Error/);
      });
      assert.equal(mocks.sdkCalls.length, 0);
    });

    it('returns 500 config error when GCP_LOCATION is unset', async () => {
      await withEnv({ GCP_LOCATION: undefined }, async () => {
        const r = await api('GET', '/api/v1/data-quality-scan-jobs/s1');
        assert.equal(r.status, 500);
        assert.match(r.body.message, /Server Configuration Error/);
      });
    });

    for (const c of errorCases) {
      it(`maps SDK error: ${c.name}`, async () => {
        mocks.sdk.DataScanServiceClient.listDataScanJobs = async () => { throw c.err(); };
        const r = await api('GET', '/api/v1/data-quality-scan-jobs/s1');
        assert.equal(r.status, c.status);
        assert.ok(r.body.error.startsWith(c.prefix), r.body.error);
      });
    }
  });

  // -------------------------------------------------------------------------
  describe('GET /api/v1/get-data-scan-jobs', () => {
    const parent = 'projects/scans_access-p3/locations/us/dataScans/s1';

    it('returns 400 when parent is missing', async () => {
      const r = await api('GET', '/api/v1/get-data-scan-jobs');
      assert.equal(r.status, 400);
      assert.match(r.body.message, /Bad Request/);
      assert.equal(mocks.sdkCalls.length, 0);
    });

    it('lists jobs and enriches each one with full details via REST (user token)', async () => {
      mocks.sdk.DataScanServiceClient.listDataScanJobs = async () => [[{ name: `${parent}/jobs/a` }, { name: `${parent}/jobs/b` }]];
      axiosRoutes([{ method: 'get', url: /\/jobs\/[ab]\?view=FULL$/, reply: (cfg) => ({ detail: cfg.url.includes('/jobs/a') ? 'A' : 'B' }) }]);
      const token = freshToken();
      const r = await api('GET', '/api/v1/get-data-scan-jobs', { token, query: { parent } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, [
        { name: `${parent}/jobs/a`, full_details: { detail: 'A' } },
        { name: `${parent}/jobs/b`, full_details: { detail: 'B' } },
      ]);
      assert.deepEqual(sdkCallsTo('DataScanServiceClient', 'listDataScanJobs')[0].args[0], { parent });
      const calls = axiosCallsTo('dataplex.googleapis.com', 'get');
      assert.equal(calls.length, 2);
      assert.equal(calls[0].url, `https://dataplex.googleapis.com/v1/${parent}/jobs/a?view=FULL`);
      assert.equal(calls[0].headers.Authorization, `Bearer ${token}`);
      assert.equal(calls[0].headers['Content-Type'], 'application/json');
    });

    it('returns an empty list without REST calls when there are no jobs', async () => {
      mocks.sdk.DataScanServiceClient.listDataScanJobs = async () => [[]];
      const r = await api('GET', '/api/v1/get-data-scan-jobs', { query: { parent } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, []);
      assert.equal(mocks.axios.calls.length, 0);
    });

    it('uses the service-account token for REST calls in service-account mode', async () => {
      mocks.sdk.DataScanServiceClient.listDataScanJobs = async () => [[{ name: `${parent}/jobs/a` }]];
      axiosRoutes([{ url: 'jobs/a', reply: {} }]);
      await withEnv({ IS_SERVICE_ACCOUNT: 'true' }, async () => {
        const r = await api('GET', '/api/v1/get-data-scan-jobs', { query: { parent } });
        assert.equal(r.status, 200);
      });
      assert.equal(mocks.axios.calls[0].headers.Authorization, 'Bearer sa-token');
    });

    it('returns 500 config error when GCP_LOCATION is unset', async () => {
      await withEnv({ GCP_LOCATION: undefined }, async () => {
        const r = await api('GET', '/api/v1/get-data-scan-jobs', { query: { parent } });
        assert.equal(r.status, 500);
        assert.match(r.body.message, /Server Configuration Error/);
      });
    });

    it('returns 500 config error when GOOGLE_CLOUD_PROJECT_ID is unset', async () => {
      await withEnv({ GOOGLE_CLOUD_PROJECT_ID: undefined }, async () => {
        const r = await api('GET', '/api/v1/get-data-scan-jobs', { query: { parent } });
        assert.equal(r.status, 500);
        assert.match(r.body.message, /Server Configuration Error/);
      });
    });

    it('maps a failing REST detail call: axios 403 (response.status) -> 403', async () => {
      mocks.sdk.DataScanServiceClient.listDataScanJobs = async () => [[{ name: `${parent}/jobs/a` }]];
      axiosRoutes([{ url: 'jobs/a', reply: httpError(403, 'denied') }]);
      const r = await api('GET', '/api/v1/get-data-scan-jobs', { query: { parent } });
      assert.equal(r.status, 403);
      assert.equal(r.body.details, 'denied');
    });

    it('maps a failing REST detail call: axios 401 stays 500 (frontend logs out on 401)', async () => {
      mocks.sdk.DataScanServiceClient.listDataScanJobs = async () => [[{ name: `${parent}/jobs/a` }]];
      axiosRoutes([{ url: 'jobs/a', reply: httpError(401, 'sa creds') }]);
      const r = await api('GET', '/api/v1/get-data-scan-jobs', { query: { parent } });
      assert.equal(r.status, 500);
      assert.equal(r.body.details, 'sa creds');
    });

    it('maps a failing REST detail call with PERMISSION_DENIED message to 403', async () => {
      mocks.sdk.DataScanServiceClient.listDataScanJobs = async () => [[{ name: `${parent}/jobs/a` }]];
      axiosRoutes([{ url: 'jobs/a', reply: httpError(403, 'PERMISSION_DENIED on job') }]);
      const r = await api('GET', '/api/v1/get-data-scan-jobs', { query: { parent } });
      assert.equal(r.status, 403);
    });

    it('maps a 404 SDK error', async () => {
      mocks.sdk.DataScanServiceClient.listDataScanJobs = async () => { throw Object.assign(new Error('gone'), { code: 404 }); };
      const r = await api('GET', '/api/v1/get-data-scan-jobs', { query: { parent } });
      assert.equal(r.status, 404);
      assert.equal(mocks.axios.calls.length, 0);
    });
  });

  // -------------------------------------------------------------------------
  describe('POST /api/v1/entry-data-quality', () => {
    const resource = '//bigquery.googleapis.com/projects/scans_access-p4/datasets/d/tables/t';
    const parent = 'projects/scans_access-p4/locations/us';

    it('returns 400 when name is missing', async () => {
      const r = await api('POST', '/api/v1/entry-data-quality', { body: { parent } });
      assert.equal(r.status, 400);
      assert.match(r.body.message, /Bad Request/);
      assert.equal(mocks.sdkCalls.length, 0);
    });

    it('filters DATA_QUALITY scans for the resource and fetches their jobs', async () => {
      const scans = [
        { name: `${parent}/dataScans/dq1`, type: 'DATA_QUALITY', data: { resource } },
        { name: `${parent}/dataScans/prof`, type: 'DATA_PROFILE', data: { resource } },
        { name: `${parent}/dataScans/other`, type: 'DATA_QUALITY', data: { resource: 'other' } },
        { name: `${parent}/dataScans/dq2`, type: 'DATA_QUALITY', data: { resource } },
      ];
      mocks.sdk.DataScanServiceClient.listDataScans = async () => [scans];
      mocks.sdk.DataScanServiceClient.listDataScanJobs = async ({ parent: p }) => [[{ name: `${p}/jobs/1` }]];
      const token = freshToken();
      const r = await api('POST', '/api/v1/entry-data-quality', { token, body: { name: resource, parent, resourceName: 'x' } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.scans, scans);
      assert.deepEqual(r.body.matchingScan, [scans[0], scans[3]]);
      assert.deepEqual(r.body.jobs, [
        { scanId: `${parent}/dataScans/dq1`, jobs: [{ name: `${parent}/dataScans/dq1/jobs/1` }] },
        { scanId: `${parent}/dataScans/dq2`, jobs: [{ name: `${parent}/dataScans/dq2/jobs/1` }] },
      ]);
      assert.deepEqual(sdkCallsTo('DataScanServiceClient', 'listDataScans')[0].args[0], { parent });
      assert.deepEqual(sdkCallsTo('DataScanServiceClient', 'listDataScanJobs').map((c) => c.args[0]), [
        { parent: `${parent}/dataScans/dq1` }, { parent: `${parent}/dataScans/dq2` },
      ]);
      assert.equal(lastAuth('DataScanServiceClient').token, token);
    });

    it('returns empty matches without fetching jobs when nothing matches', async () => {
      mocks.sdk.DataScanServiceClient.listDataScans = async () => [[{ name: 's', type: 'DATA_PROFILE', data: { resource } }]];
      const r = await api('POST', '/api/v1/entry-data-quality', { body: { name: resource, parent } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.matchingScan, []);
      assert.deepEqual(r.body.jobs, []);
      assert.equal(sdkCallsTo('DataScanServiceClient', 'listDataScanJobs').length, 0);
    });

    it('passes an undefined parent through when parent is omitted', async () => {
      mocks.sdk.DataScanServiceClient.listDataScans = async () => [[]];
      const r = await api('POST', '/api/v1/entry-data-quality', { body: { name: resource } });
      assert.equal(r.status, 200);
      assert.deepEqual(sdkCallsTo('DataScanServiceClient', 'listDataScans')[0].args[0], { parent: undefined });
    });

    it('skips scans without a data field (no crash)', async () => {
      const ok = { name: `${parent}/dataScans/dq1`, type: 'DATA_QUALITY', data: { resource } };
      const scans = [{ name: 's', type: 'DATA_QUALITY' }, { name: 's2', type: 'DATA_QUALITY', data: null }, ok];
      mocks.sdk.DataScanServiceClient.listDataScans = async () => [scans];
      mocks.sdk.DataScanServiceClient.listDataScanJobs = async () => [[]];
      const r = await api('POST', '/api/v1/entry-data-quality', { body: { name: resource, parent } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.matchingScan, [ok]);
      assert.deepEqual(r.body.jobs, [{ scanId: ok.name, jobs: [] }]);
    });

    it('maps a failing listDataScans (403)', async () => {
      mocks.sdk.DataScanServiceClient.listDataScans = async () => { throw grpcError(7, 'PERMISSION_DENIED: x'); };
      const r = await api('POST', '/api/v1/entry-data-quality', { body: { name: resource, parent } });
      assert.equal(r.status, 403);
    });

    it('maps a failing listDataScanJobs (404)', async () => {
      mocks.sdk.DataScanServiceClient.listDataScans = async () => [[{ name: 'dq', type: 'DATA_QUALITY', data: { resource } }]];
      mocks.sdk.DataScanServiceClient.listDataScanJobs = async () => { throw Object.assign(new Error('gone'), { code: 404 }); };
      const r = await api('POST', '/api/v1/entry-data-quality', { body: { name: resource, parent } });
      assert.equal(r.status, 404);
      assert.equal(r.body.details, 'gone');
    });
  });

  // -------------------------------------------------------------------------
  describe('GET /api/v1/get-data-scan', () => {
    const name = 'projects/scans_access-p5/locations/us/dataScans/s1';

    it('returns 400 when name is missing', async () => {
      const r = await api('GET', '/api/v1/get-data-scan');
      assert.equal(r.status, 400);
      assert.match(r.body.message, /"name" field is required/);
    });

    it('returns the FULL scan and FULL details of every job', async () => {
      mocks.sdk.DataScanServiceClient.getDataScan = async () => [{ name, type: 'DATA_QUALITY' }];
      mocks.sdk.DataScanServiceClient.listDataScanJobs = async () => [[{ name: `${name}/jobs/1` }, { name: `${name}/jobs/2` }]];
      mocks.sdk.DataScanServiceClient.getDataScanJob = async ({ name: n }) => [{ name: n, full: true }];
      const token = freshToken();
      const r = await api('GET', '/api/v1/get-data-scan', { token, query: { name } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, {
        scan: { name, type: 'DATA_QUALITY' },
        jobs: [{ name: `${name}/jobs/1`, full: true }, { name: `${name}/jobs/2`, full: true }],
      });
      assert.deepEqual(sdkCallsTo('DataScanServiceClient', 'getDataScan')[0].args[0], { name, view: 'FULL' });
      assert.deepEqual(sdkCallsTo('DataScanServiceClient', 'listDataScanJobs')[0].args[0], { parent: name });
      assert.deepEqual(sdkCallsTo('DataScanServiceClient', 'getDataScanJob').map((c) => c.args[0]), [
        { name: `${name}/jobs/1`, view: 'FULL' }, { name: `${name}/jobs/2`, view: 'FULL' },
      ]);
      assert.equal(lastAuth('DataScanServiceClient').token, token);
    });

    it('returns empty jobs when the scan has none', async () => {
      mocks.sdk.DataScanServiceClient.getDataScan = async () => [{ name }];
      mocks.sdk.DataScanServiceClient.listDataScanJobs = async () => [[]];
      const r = await api('GET', '/api/v1/get-data-scan', { query: { name } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { scan: { name }, jobs: [] });
      assert.equal(sdkCallsTo('DataScanServiceClient', 'getDataScanJob').length, 0);
    });

    it('maps getDataScan failure (404)', async () => {
      mocks.sdk.DataScanServiceClient.getDataScan = async () => { throw Object.assign(new Error('nf'), { code: 404 }); };
      mocks.sdk.DataScanServiceClient.listDataScanJobs = async () => [[]];
      const r = await api('GET', '/api/v1/get-data-scan', { query: { name } });
      assert.equal(r.status, 404);
    });

    it('maps getDataScanJob failure (403)', async () => {
      mocks.sdk.DataScanServiceClient.getDataScan = async () => [{ name }];
      mocks.sdk.DataScanServiceClient.listDataScanJobs = async () => [[{ name: 'j' }]];
      mocks.sdk.DataScanServiceClient.getDataScanJob = async () => { throw Object.assign(new Error('x'), { code: 403 }); };
      const r = await api('GET', '/api/v1/get-data-scan', { query: { name } });
      assert.equal(r.status, 403);
    });

    it('maps listDataScanJobs failure (500)', async () => {
      mocks.sdk.DataScanServiceClient.getDataScan = async () => [{ name }];
      mocks.sdk.DataScanServiceClient.listDataScanJobs = async () => { throw grpcError(13, 'internal'); };
      const r = await api('GET', '/api/v1/get-data-scan', { query: { name } });
      assert.equal(r.status, 500);
      assert.equal(r.body.details, 'internal');
    });
  });

  // -------------------------------------------------------------------------
  describe('POST /api/v1/get-jobs-scan', () => {
    const SCAN = 'projects/scans_access-p7/locations/us/dataScans/s1';

    it('returns 400 when name/jobs is missing or not a string (or no body)', async () => {
      for (const body of [{}, { name: 42 }, { jobs: ['j1'] }, { name: '' }, undefined]) {
        const r = await api('POST', '/api/v1/get-jobs-scan', { body });
        assert.equal(r.status, 400, JSON.stringify(body));
        assert.deepEqual(r.body, { message: 'Bad Request: A "name" field is required.' });
      }
      assert.equal(mocks.sdkCalls.length, 0);
    });

    it('fetches the FULL scan and its jobs by `name`', async () => {
      mocks.sdk.DataScanServiceClient.getDataScan = async () => [{ name: SCAN, type: 'DATA_QUALITY' }];
      mocks.sdk.DataScanServiceClient.listDataScanJobs = async () => [[{ name: `${SCAN}/jobs/1` }]];
      const token = freshToken();
      const r = await api('POST', '/api/v1/get-jobs-scan', { token, body: { name: SCAN } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { scan: { name: SCAN, type: 'DATA_QUALITY' }, jobs: [{ name: `${SCAN}/jobs/1` }] });
      assert.deepEqual(sdkCallsTo('DataScanServiceClient', 'getDataScan')[0].args[0], { name: SCAN, view: 'FULL' });
      assert.deepEqual(sdkCallsTo('DataScanServiceClient', 'listDataScanJobs')[0].args[0], { parent: SCAN });
      assert.equal(lastAuth('DataScanServiceClient').token, token);
    });

    it('accepts the legacy `jobs` field; `name` wins when both are given', async () => {
      mocks.sdk.DataScanServiceClient.getDataScan = async ({ name }) => [{ name }];
      mocks.sdk.DataScanServiceClient.listDataScanJobs = async () => [[]];
      let r = await api('POST', '/api/v1/get-jobs-scan', { body: { jobs: SCAN } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { scan: { name: SCAN }, jobs: [] });
      r = await api('POST', '/api/v1/get-jobs-scan', { body: { name: SCAN, jobs: 'projects/x/locations/us/dataScans/other' } });
      assert.equal(r.status, 200);
      assert.deepEqual(sdkCallsTo('DataScanServiceClient', 'getDataScan').map((c) => c.args[0].name), [SCAN, SCAN]);
    });

    for (const c of errorCases) {
      it(`maps SDK error: ${c.name}`, async () => {
        mocks.sdk.DataScanServiceClient.getDataScan = async () => { throw c.err(); };
        mocks.sdk.DataScanServiceClient.listDataScanJobs = async () => [[]];
        const r = await api('POST', '/api/v1/get-jobs-scan', { body: { name: SCAN } });
        assert.equal(r.status, c.status);
        assert.ok(r.body.error.startsWith(c.prefix), r.body.error);
      });
    }
  });

  // -------------------------------------------------------------------------
  describe('POST /api/batch-data-quality-scan-jobs', () => {
    it('returns 400 when scanIds is missing', async () => {
      const r = await api('POST', '/api/batch-data-quality-scan-jobs', { body: {} });
      assert.equal(r.status, 400);
      assert.match(r.body.message, /scanIds/);
    });

    it('returns 400 when scanIds is not an array', async () => {
      const r = await api('POST', '/api/batch-data-quality-scan-jobs', { body: { scanIds: 'abc' } });
      assert.equal(r.status, 400);
    });

    it('returns [] for an empty array without SDK calls', async () => {
      const r = await api('POST', '/api/batch-data-quality-scan-jobs', { body: { scanIds: [] } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, []);
      assert.equal(mocks.sdkCalls.length, 0);
    });

    it('lists jobs per scan id under the env project/location', async () => {
      mocks.sdk.DataScanServiceClient.listDataScanJobs = async ({ parent }) => [[{ name: `${parent}/jobs/1` }]];
      const token = freshToken();
      const r = await api('POST', '/api/batch-data-quality-scan-jobs', { token, body: { scanIds: ['s1', 's2'] } });
      assert.equal(r.status, 200);
      const base = 'projects/test-project/locations/global/dataScans';
      assert.deepEqual(r.body, [
        { scanId: 's1', jobs: [{ name: `${base}/s1/jobs/1` }] },
        { scanId: 's2', jobs: [{ name: `${base}/s2/jobs/1` }] },
      ]);
      assert.deepEqual(sdkCallsTo('DataScanServiceClient', 'listDataScanJobs').map((c) => c.args[0]), [
        { parent: `${base}/s1` }, { parent: `${base}/s2` },
      ]);
      assert.equal(lastAuth('DataScanServiceClient').token, token);
    });

    it('body projectId/location override the env', async () => {
      mocks.sdk.DataScanServiceClient.listDataScanJobs = async () => [[]];
      const r = await api('POST', '/api/batch-data-quality-scan-jobs', { body: { scanIds: ['s1'], projectId: 'scans_access-bp', location: 'eu' } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, [{ scanId: 's1', jobs: [] }]);
      assert.deepEqual(sdkCallsTo('DataScanServiceClient', 'listDataScanJobs')[0].args[0], { parent: 'projects/scans_access-bp/locations/eu/dataScans/s1' });
    });

    it('500 config error when neither body nor env provide project/location', async () => {
      for (const vars of [{ GOOGLE_CLOUD_PROJECT_ID: undefined }, { GCP_LOCATION: undefined }]) {
        await withEnv(vars, async () => {
          const r = await api('POST', '/api/batch-data-quality-scan-jobs', { body: { scanIds: ['s1'] } });
          assert.equal(r.status, 500);
          assert.match(r.body.message, /^Server Configuration Error: /);
        });
      }
      assert.equal(mocks.sdkCalls.length, 0);
    });

    it('maps listDataScanJobs failures', async () => {
      mocks.sdk.DataScanServiceClient.listDataScanJobs = async ({ parent }) => {
        if (parent.endsWith('/bad')) throw grpcError(7, 'PERMISSION_DENIED: scan');
        return [[]];
      };
      const r = await api('POST', '/api/batch-data-quality-scan-jobs', { body: { scanIds: ['ok', 'bad'] } });
      assert.equal(r.status, 403);
      assert.equal(r.body.details, 'PERMISSION_DENIED: scan');
    });

    it('requires authentication', async () => {
      const r = await api('POST', '/api/batch-data-quality-scan-jobs', { token: null, body: { scanIds: [] } });
      assert.equal(r.status, 401);
    });
  });

  // -------------------------------------------------------------------------
  describe('POST /api/v1/get-dataset-entries', () => {
    const parent = 'projects/scans_access-p6/locations/us/entryGroups/g1';

    it('returns 400 when parent is missing', async () => {
      const r = await api('POST', '/api/v1/get-dataset-entries', { body: {} });
      assert.equal(r.status, 400);
      assert.match(r.body.message, /"parent" field is required/);
    });

    it('lists the entries of the parent, forwarding the filter', async () => {
      const entries = [{ name: `${parent}/entries/e1` }, { name: `${parent}/entries/e2` }];
      mocks.sdk.CatalogServiceClient.listEntries = async () => [entries, null, {}];
      const token = freshToken();
      const r = await api('POST', '/api/v1/get-dataset-entries', { token, body: { parent, filter: 'x=y' } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, entries);
      const calls = sdkCallsTo('CatalogServiceClient', 'listEntries');
      assert.equal(calls.length, 1);
      assert.deepEqual(calls[0].args[0], { parent, filter: 'x=y' });
      assert.equal(sdkCallsTo('CatalogServiceClient', 'getEntryGroup').length, 0);
      assert.equal(lastAuth('CatalogServiceClient').token, token);
    });

    it('works without a filter (no filter key sent)', async () => {
      mocks.sdk.CatalogServiceClient.listEntries = async () => [[]];
      const r = await api('POST', '/api/v1/get-dataset-entries', { body: { parent } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, []);
      assert.deepEqual(sdkCallsTo('CatalogServiceClient', 'listEntries')[0].args[0], { parent });
    });

    for (const c of errorCases) {
      it(`maps SDK error: ${c.name}`, async () => {
        mocks.sdk.CatalogServiceClient.listEntries = async () => { throw c.err(); };
        const r = await api('POST', '/api/v1/get-dataset-entries', { body: { parent } });
        assert.equal(r.status, c.status);
        assert.ok(r.body.error.startsWith(c.prefix), r.body.error);
      });
    }
  });

  // -------------------------------------------------------------------------
  describe('POST /api/v1/access-request', () => {
    const base = () => ({
      assetName: 'projects/scans_access-p7/datasets/d/tables/t',
      message: 'please',
      requesterEmail: 'alice@example.com',
      projectId: 'scans_access-p7',
      projectAdmin: ['admin@example.com'],
    });

    describe('validation', () => {
      const cases = [
        ['missing assetName', { assetName: undefined }, /Asset name is required/],
        ['non-string assetName', { assetName: 5 }, /Asset name is required/],
        ['blank assetName', { assetName: '   ' }, /Asset name is required/],
        ['missing requesterEmail', { requesterEmail: undefined }, /Requester email is required/],
        ['non-string requesterEmail', { requesterEmail: 1 }, /Requester email is required/],
        ['blank requesterEmail', { requesterEmail: ' ' }, /Requester email is required/],
        ['missing projectId', { projectId: undefined }, /Project ID is required/],
        ['non-string projectId', { projectId: 7 }, /Project ID is required/],
        ['blank projectId', { projectId: '  ' }, /Project ID is required/],
        ['projectAdmin not an array', { projectAdmin: 'admin@example.com' }, /Project admin must be an array/],
        ['projectAdmin with non-strings', { projectAdmin: ['a@b.co', 3] }, /Project admin must be an array/],
        ['invalid email format', { requesterEmail: 'not-an-email' }, /Invalid email format/],
      ];
      for (const [label, patch, re] of cases) {
        it(`400 for ${label}`, async () => {
          const r = await api('POST', '/api/v1/access-request', { body: { ...base(), ...patch } });
          assert.equal(r.status, 400);
          assert.equal(r.body.success, false);
          assert.match(r.body.error, re);
          assert.equal(mocks.emailCalls.length, 0);
        });
      }
    });

    describe('email branch', () => {
      it('sends the email with all arguments and returns 200', async () => {
        mocks.email.sendAccessRequestEmail = async () => ({ success: true, messageId: 'm-1' });
        const token = freshToken();
        const r = await api('POST', '/api/v1/access-request', { token, body: { ...base(), accessGroup: { accessGroupId: 'g' } } });
        assert.equal(r.status, 200);
        assert.equal(r.body.success, true);
        assert.equal(r.body.message, 'Access request submitted successfully');
        const { submittedAt, ...data } = r.body.data;
        assert.deepEqual(data, {
          assetName: base().assetName, requesterEmail: 'alice@example.com', projectId: 'scans_access-p7',
          projectAdmin: ['admin@example.com'], messageId: 'm-1',
        });
        assert.ok(!Number.isNaN(Date.parse(submittedAt)));
        const calls = mocks.emailCalls.filter((c) => c.fn === 'sendAccessRequestEmail');
        assert.equal(calls.length, 1);
        assert.deepEqual(calls[0].args, [token, base().assetName, 'please', 'alice@example.com', 'scans_access-p7', ['admin@example.com'], false, { accessGroupId: 'g' }]);
      });

      it('defaults message, projectAdmin, isDataProductRequest and accessGroup', async () => {
        mocks.email.sendAccessRequestEmail = async () => ({ success: true, messageId: 'm-2' });
        const { message, projectAdmin, ...body } = base();
        const token = freshToken();
        const r = await api('POST', '/api/v1/access-request', { token, body });
        assert.equal(r.status, 200);
        assert.deepEqual(r.body.data.projectAdmin, []);
        assert.deepEqual(mocks.emailCalls[0].args, [token, body.assetName, '', body.requesterEmail, body.projectId, [], false, null]);
      });

      it('returns 500 with details when the email service reports failure', async () => {
        mocks.email.sendAccessRequestEmail = async () => ({ success: false, error: 'smtp down' });
        const r = await api('POST', '/api/v1/access-request', { body: base() });
        assert.equal(r.status, 500);
        assert.deepEqual(r.body, { success: false, error: 'Failed to send access request email', details: 'smtp down' });
      });

      it('returns 500 from the catch block when the email service throws', async () => {
        mocks.email.sendAccessRequestEmail = async () => { throw new Error('kaboom'); };
        const r = await api('POST', '/api/v1/access-request', { body: base() });
        assert.equal(r.status, 500);
        assert.deepEqual(r.body, {
          success: false, error: 'Internal server error', message: 'Failed to process access request', details: 'kaboom',
        });
      });

      it('requires authentication', async () => {
        const r = await api('POST', '/api/v1/access-request', { token: null, body: base() });
        assert.equal(r.status, 401);
        assert.equal(mocks.emailCalls.length, 0);
      });
    });

    describe('dataplex data product branch', () => {
      const dp = () => ({
        ...base(),
        isDataProductRequest: true,
        projectNumber: '123456',
        locationId: 'us-central1',
        dataProductId: 'scans_access-dp',
        accessGroup: { accessGroupId: 'readers' },
      });

      const missing = [
        ['projectNumber', { projectNumber: undefined }],
        ['locationId', { locationId: '' }],
        ['dataProductId', { dataProductId: undefined }],
        ['accessGroup', { accessGroup: undefined }],
        ['accessGroup.accessGroupId', { accessGroup: {} }],
      ];
      for (const [label, patch] of missing) {
        it(`400 when ${label} is missing`, async () => {
          const r = await api('POST', '/api/v1/access-request', { body: { ...dp(), ...patch } });
          assert.equal(r.status, 400);
          assert.equal(r.body.success, false);
          assert.match(r.body.error, /Missing required Dataplex parameters/);
          assert.equal(mocks.emailCalls.length, 0);
        });
      }

      it('creates the dataplex access request and returns 200', async () => {
        mocks.email.sendDataplexAccessRequest = async () => ({ success: true, data: { name: 'op' } });
        const token = freshToken();
        const r = await api('POST', '/api/v1/access-request', { token, body: dp() });
        assert.equal(r.status, 200);
        assert.equal(r.body.success, true);
        assert.equal(r.body.message, 'Dataplex access request submitted successfully');
        const { submittedAt, ...data } = r.body.data;
        assert.deepEqual(data, { assetName: base().assetName, requesterEmail: 'alice@example.com', projectId: 'scans_access-p7' });
        assert.ok(submittedAt);
        assert.equal(mocks.emailCalls.length, 1);
        assert.equal(mocks.emailCalls[0].fn, 'sendDataplexAccessRequest');
        assert.deepEqual(mocks.emailCalls[0].args, [token, '123456', 'us-central1', 'scans_access-dp', 'readers', 'alice@example.com', 'please']);
      });

      it('defaults message to empty string', async () => {
        mocks.email.sendDataplexAccessRequest = async () => ({ success: true, data: {} });
        const { message, ...body } = dp();
        const r = await api('POST', '/api/v1/access-request', { body });
        assert.equal(r.status, 200);
        assert.equal(mocks.emailCalls[0].args[6], '');
      });

      it('returns 500 with details when the dataplex request fails', async () => {
        mocks.email.sendDataplexAccessRequest = async () => ({ success: false, error: { code: 403 } });
        const r = await api('POST', '/api/v1/access-request', { body: dp() });
        assert.equal(r.status, 500);
        assert.deepEqual(r.body, { success: false, error: 'Failed to create Dataplex access request', details: { code: 403 } });
      });

      it('returns 500 from the catch block when the dataplex call throws', async () => {
        mocks.email.sendDataplexAccessRequest = async () => { throw new Error('net'); };
        const r = await api('POST', '/api/v1/access-request', { body: dp() });
        assert.equal(r.status, 500);
        assert.equal(r.body.error, 'Internal server error');
        assert.equal(r.body.details, 'net');
      });

      it('still validates the common fields first', async () => {
        const r = await api('POST', '/api/v1/access-request', { body: { ...dp(), requesterEmail: 'bad' } });
        assert.equal(r.status, 400);
        assert.equal(r.body.error, 'Invalid email format');
        assert.equal(mocks.emailCalls.length, 0);
      });
    });
  });
});
