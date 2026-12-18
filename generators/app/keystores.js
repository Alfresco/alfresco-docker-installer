// Keystores and truststores of a project, made with a new CA and random passwords:
//   - the mTLS stores of the Repository, Solr and (Jeci) the trackers, plus a browser certificate,
//   - the metadata encryption keystore of the Repository, with one AES-256 key.
// All stores are PKCS12. The passwords are kept in keystores/passwords.properties, so that a new
// run of the generator on the same project keeps the stores and their passwords.

import crypto from 'node:crypto';
import { createCa, issueCertificate } from './pki.js';
import { pkcs12 } from './pkcs12.js';

export const PASSWORDS_FILE = 'keystores/passwords.properties';
export const METADATA_KEYSTORE = 'keystores/metadata/keystore';

// Letters and digits only: the passwords go into YAML, shell command lines and Java options.
export function randomPassword(length = 24) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.randomBytes(length * 2);
  let out = '';
  for (const b of bytes) {
    // 248 is the largest multiple of 62 below 256: no modulo bias.
    if (b < 248) {
      out += alphabet[b % alphabet.length];
    }
    if (out.length === length) {
      return out;
    }
  }
  return out + randomPassword(length - out.length);
}

export function parseProperties(text) {
  const props = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^\s*([^#=\s][^=]*?)\s*=\s*(.*?)\s*$/);
    if (m) {
      props[m[1]] = m[2];
    }
  }
  return props;
}

export function formatProperties(props) {
  return '# Passwords of the stores in this folder, made by the Alfresco Docker Installer.\n' +
    '# Keep this file: a new run of the generator reuses the stores only when it finds their passwords here.\n' +
    Object.entries(props).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
}

// Files of each mTLS layout, relative to the project folder.
export const MTLS_FILES = {
  alfresco: [
    'keystores/alfresco/ssl.keystore',
    'keystores/alfresco/ssl.truststore',
    'keystores/solr/ssl-repo-client.keystore',
    'keystores/solr/ssl-repo-client.truststore',
    'keystores/client/browser.p12'
  ],
  jeci: [
    'keystores/alfresco/ssl.keystore',
    'keystores/alfresco/ssl.truststore',
    'keystores/solr/solr.p12',
    'keystores/solr/truststore.p12',
    'keystores/trackers/trackers.p12',
    'keystores/trackers/truststore.p12',
    'keystores/client/browser.p12'
  ]
};

function caName(serverName) {
  return `Alfresco Docker Installer CA ${serverName || 'localhost'} ${crypto.randomBytes(4).toString('hex')}`;
}

// Stores for Alfresco Search Services: the file names and aliases that the compose templates use.
function searchServicesStores({ serverName, keystorePassword, truststorePassword, browserPassword }) {
  const ca = createCa({ commonName: caName(serverName) });
  const names = (...dns) => [...new Set(dns.filter(Boolean))];
  const repo = issueCertificate(ca, { commonName: 'Alfresco Repository', dns: names('alfresco', 'localhost', serverName) });
  const client = issueCertificate(ca, { commonName: 'Alfresco Repository Client', dns: names('solr6', 'localhost') });
  const browser = issueCertificate(ca, { commonName: 'Alfresco Browser Client', usage: 'client' });
  return {
    'keystores/alfresco/ssl.keystore': pkcs12({
      password: keystorePassword,
      keys: [{ alias: 'ssl.repo', key: repo.key, chain: [repo.cert, ca.cert] }],
      trusted: [{ alias: 'ssl.alfresco.ca', cert: ca.cert }]
    }),
    'keystores/alfresco/ssl.truststore': pkcs12({
      password: truststorePassword,
      trusted: [{ alias: 'alfresco.ca', cert: ca.cert }, { alias: 'ssl.repo.client', cert: client.cert }]
    }),
    'keystores/solr/ssl-repo-client.keystore': pkcs12({
      password: keystorePassword,
      keys: [{ alias: 'ssl.repo.client', key: client.key, chain: [client.cert, ca.cert] }],
      trusted: [{ alias: 'alfresco.ca', cert: ca.cert }]
    }),
    'keystores/solr/ssl-repo-client.truststore': pkcs12({
      password: truststorePassword,
      trusted: [
        { alias: 'ssl.alfresco.ca', cert: ca.cert },
        { alias: 'ssl.repo', cert: repo.cert },
        { alias: 'ssl.repo.client', cert: client.cert }
      ]
    }),
    'keystores/client/browser.p12': pkcs12({
      password: browserPassword,
      legacy: true,
      keys: [{ alias: 'browser', key: browser.key, chain: [browser.cert, ca.cert] }]
    })
  };
}

// Stores for the Jeci fork. The trackers verify host names, so the certificates carry the
// compose service names as subject alternative names.
function jeciStores({ serverName, keystorePassword, truststorePassword, browserPassword }) {
  const ca = createCa({ commonName: caName(serverName) });
  const truststore = () => pkcs12({ password: truststorePassword, trusted: [{ alias: 'jeci-ca', cert: ca.cert }] });
  const entry = (alias, dns) => {
    const { cert, key } = issueCertificate(ca, { commonName: alias, dns });
    return pkcs12({ password: keystorePassword, keys: [{ alias, key, chain: [cert, ca.cert] }] });
  };
  const browser = issueCertificate(ca, { commonName: 'browser', usage: 'client' });
  return {
    'keystores/alfresco/ssl.keystore': entry('alfresco', ['alfresco', 'localhost']),
    'keystores/alfresco/ssl.truststore': truststore(),
    'keystores/solr/solr.p12': entry('solr6', ['solr6', 'solr', 'localhost']),
    'keystores/solr/truststore.p12': truststore(),
    'keystores/trackers/trackers.p12': entry('trackers', ['trackers', 'localhost']),
    'keystores/trackers/truststore.p12': truststore(),
    'keystores/client/browser.p12': pkcs12({
      password: browserPassword,
      legacy: true,
      keys: [{ alias: 'browser', key: browser.key, chain: [browser.cert, ca.cert] }]
    })
  };
}

// mtlsStores returns { files: { path: Buffer }, passwords } for searchType alfresco or jeci.
export function mtlsStores({ searchType, serverName }) {
  const passwords = {
    keystorePassword: randomPassword(),
    truststorePassword: randomPassword(),
    browserPassword: randomPassword()
  };
  const make = searchType === 'jeci' ? jeciStores : searchServicesStores;
  return { files: make({ serverName, ...passwords }), passwords };
}

// metadataKeystore returns the metadata encryption keystore of the Repository: PKCS12 with one
// AES-256 key, alias "metadata", protected by password (store and key).
export function metadataKeystore(password) {
  return pkcs12({ password, secrets: [{ alias: 'metadata', value: crypto.randomBytes(32) }] });
}
