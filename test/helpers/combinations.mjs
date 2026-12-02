// Enumerates the deployment combinations exercised by the test suite for the
// versions that expose the proxy/search selectors: ACS 26.1, 26.2 and 26.3.
//
// Only combinations the generator actually accepts are produced:
//   - 26.1 search backends: alfresco (stock Solr 6), jeci (Solr 9 fork)
//   - 26.2 and 26.3 search backends: opensearch (default), jeci
//   - proxy: nginx or traefik (all versions)
//   - opensearch is incompatible with MariaDB (generator throws), so that
//     pairing is skipped on purpose.
//   - OpenSearch Dashboards is only offered for 26.2+ with opensearch, so it is
//     varied only within that slice.
//
// The axes below are deliberately a curated cross-section rather than a full
// cartesian explosion of every prompt: each axis value is guaranteed to appear
// in several combinations, which is enough to shake out template/syntax errors
// without producing hundreds of near-identical projects.

const VERSION_SEARCH = {
  '26.1': ['alfresco', 'jeci'],
  '26.2': ['opensearch', 'jeci'],
  '26.3': ['opensearch', 'jeci']
};

const PROXIES = ['nginx', 'traefik'];
const HTTPS = [false, true];
const DATABASES = ['postgres', 'mariadb'];
const ACTIVEMQ = [false, true];
const WINDOWS = [false, true];
const SOLR_HTTP_MODES = ['secret', 'https'];

function label(o) {
  return [
    `acs${o.acsVersion}`,
    o.searchType,
    o.proxyType,
    o.https ? 'https' : 'http',
    o.mariadb ? 'mariadb' : 'postgres',
    o.activemq ? 'amq' : 'noamq',
    o.windows ? 'winvol' : 'bindvol',
    ...(o.searchType === 'opensearch' ? [] : [o.solrHttpMode]),
    ...(o.opensearchDashboards ? ['dashboards'] : [])
  ].join('-');
}

export function buildCombinations() {
  const combos = [];
  for (const [acsVersion, searchTypes] of Object.entries(VERSION_SEARCH)) {
    for (const searchType of searchTypes) {
      for (const proxyType of PROXIES) {
        for (const https of HTTPS) {
          for (const mariadb of DATABASES.map(d => d === 'mariadb')) {
            for (const activemq of ACTIVEMQ) {
              for (const windows of WINDOWS) {
                // OpenSearch backend requires PostgreSQL - the generator
                // rejects it with MariaDB, so don't emit that pairing.
                if (searchType === 'opensearch' && mariadb) continue;

                // OpenSearch Dashboards is an opensearch-only add-on, so the
                // axis collapses to [false] for every other backend.
                const dashboardsValues =
                  searchType === 'opensearch' ? [false, true] : [false];

                const solrHttpModes =
                  searchType === 'opensearch' ? ['secret'] : SOLR_HTTP_MODES;

                for (const opensearchDashboards of dashboardsValues) {
                  for (const solrHttpMode of solrHttpModes) {
                    const overrides = {
                      acsVersion,
                      searchType,
                      proxyType,
                      https,
                      port: https ? '443' : '80',
                      mariadb,
                      activemq,
                      windows,
                      // ACS 26.1+ ActiveMQ broker requires credentials.
                      activeMqCredentials: activemq,
                      opensearchDashboards,
                      solrHttpMode
                    };
                    combos.push({ label: label(overrides), overrides });
                  }
                }
              }
            }
          }
        }
      }
    }
  }
  return combos;
}
