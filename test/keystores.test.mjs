import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import helpers from 'yeoman-test';

import { DEFAULT_ANSWERS, GENERATOR_PATH, runGenerator } from './helpers/run-generator.mjs';
import { MTLS_FILES, parseProperties, randomPassword } from '../generators/app/keystores.js';

// Every project gets its own keystores: a new CA with ECDSA P-384 keys for the mTLS stores
// (solrHttpMode https), an AES-256 metadata keystore, and random passwords in
// keystores/passwords.properties. Existing stores with a passwords file are kept.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATES = path.resolve(__dirname, '../generators/app/templates');

let keytool = null;
try {
  execFileSync('keytool', ['-help'], { stdio: 'ignore' });
  keytool = 'keytool';
} catch {
  keytool = null;
}
const needsKeytool = keytool ? {} : { skip: 'keytool is not installed' };

function list(file, password) {
  return execFileSync(keytool, ['-list', '-v', '-keystore', file, '-storepass', password], { encoding: 'utf8' });
}

function exportCert(file, password, alias) {
  return execFileSync(keytool, ['-exportcert', '-rfc', '-keystore', file, '-storepass', password, '-alias', alias], { encoding: 'utf8' });
}

function read(cwd) {
  const passwords = parseProperties(fs.readFileSync(path.join(cwd, 'keystores/passwords.properties'), 'utf8'));
  const compose = fs.readFileSync(path.join(cwd, 'docker-compose.yml'), 'utf8');
  const files = {};
  for (const file of fs.readdirSync(path.join(cwd, 'keystores'), { recursive: true })) {
    const full = path.join(cwd, 'keystores', file);
    if (fs.statSync(full).isFile()) {
      files[path.join('keystores', file)] = fs.readFileSync(full);
    }
  }
  return { passwords, compose, files };
}

// The OID of pbeWithSHAAnd3-KeyTripleDES-CBC, the only key protection the macOS Keychain imports.
const TRIPLE_DES_OID = Buffer.from('060a2a864886f70d010c0103', 'hex');

const SEARCH_SERVICES = { acsVersion: '26.1', searchType: 'alfresco', solrHttpMode: 'https' };
const JECI = { acsVersion: '26.3', searchType: 'jeci', solrHttpMode: 'https' };

describe('mTLS keystores of a new project', () => {
  test('Search Services: every store, PKCS12 in the compose file, no fixed password', async () => {
    const { cwd } = await runGenerator(SEARCH_SERVICES);
    const { passwords, compose, files } = read(cwd);
    for (const file of MTLS_FILES.alfresco) {
      assert.ok(files[file], file);
    }
    assert.equal(passwords['mtls.layout'], 'alfresco');
    for (const key of ['keystore.password', 'truststore.password', 'browser.password', 'metadata.password']) {
      assert.match(passwords[key], /^[A-Za-z0-9]{24}$/, key);
    }
    assert.match(compose, new RegExp(`SOLR_SSL_KEY_STORE_PASSWORD: "${passwords['keystore.password']}"`));
    assert.match(compose, new RegExp(`-Dssl-truststore\\.password=${passwords['truststore.password']}`));
    assert.match(compose, /SOLR_SSL_KEY_STORE_TYPE: "PKCS12"/);
    assert.match(compose, /-Dencryption\.ssl\.keystore\.type=PKCS12/);
    assert.doesNotMatch(compose, /JCEKS/);
    assert.doesNotMatch(compose, /=keystore\b|=truststore\b|"keystore"|"truststore"/);
    assert.doesNotMatch(compose, /KEYSTORE_PASS|TRUSTSTORE_PASS/);
    assert.ok(files['keystores/client/browser.p12'].includes(TRIPLE_DES_OID), 'browser.p12 must use 3DES');
  });

  test('Search Services: aliases, P-384 keys and SHA-384 signatures', needsKeytool, async () => {
    const { cwd } = await runGenerator(SEARCH_SERVICES);
    const { passwords } = read(cwd);
    const ks = passwords['keystore.password'];
    const ts = passwords['truststore.password'];
    const repo = list(path.join(cwd, 'keystores/alfresco/ssl.keystore'), ks);
    assert.match(repo, /Keystore type: PKCS12/);
    assert.match(repo, /Alias name: ssl\.repo\nCreation date: .*\nEntry type: PrivateKeyEntry\nCertificate chain length: 2/);
    assert.match(repo, /Alias name: ssl\.alfresco\.ca\n.*\nEntry type: trustedCertEntry/);
    assert.match(repo, /384-bit EC \(secp384r1\) key/);
    assert.match(repo, /Signature algorithm name: SHA384withECDSA/);
    assert.match(repo, /DNSName: alfresco/);
    assert.match(list(path.join(cwd, 'keystores/alfresco/ssl.truststore'), ts), /Alias name: ssl\.repo\.client/);
    assert.match(list(path.join(cwd, 'keystores/solr/ssl-repo-client.keystore'), ks), /Alias name: ssl\.repo\.client\n.*\nEntry type: PrivateKeyEntry/);
    const solrTrust = list(path.join(cwd, 'keystores/solr/ssl-repo-client.truststore'), ts);
    for (const alias of ['ssl.alfresco.ca', 'ssl.repo', 'ssl.repo.client']) {
      assert.match(solrTrust, new RegExp(`Alias name: ${alias.replace(/\./g, '\\.')}\\n`));
    }
    assert.match(list(path.join(cwd, 'keystores/client/browser.p12'), passwords['browser.password']), /Alias name: browser/);
  });

  test('Jeci: stores with the service names as subject alternative names', needsKeytool, async () => {
    const { cwd } = await runGenerator(JECI);
    const { passwords, compose, files } = read(cwd);
    for (const file of MTLS_FILES.jeci) {
      assert.ok(files[file], file);
    }
    const ks = passwords['keystore.password'];
    assert.match(list(path.join(cwd, 'keystores/solr/solr.p12'), ks), /DNSName: solr\n/);
    assert.match(list(path.join(cwd, 'keystores/trackers/trackers.p12'), ks), /DNSName: trackers\n/);
    assert.match(list(path.join(cwd, 'keystores/trackers/truststore.p12'), passwords['truststore.password']), /Alias name: jeci-ca/);
    assert.match(compose, new RegExp(`ALFRESCO_TRACKER_SOLR_SSL_KEY_STORE_PASSWORD: "${ks}"`));
    assert.doesNotMatch(compose, /changeit/);
  });

  test('two projects get different CAs, keys and passwords', needsKeytool, async () => {
    // yeoman-test removes the folder of a run when the next run starts, so read it first.
    const ca = async () => {
      const { cwd } = await runGenerator(SEARCH_SERVICES);
      const { passwords } = read(cwd);
      return {
        passwords,
        ca: exportCert(path.join(cwd, 'keystores/alfresco/ssl.keystore'), passwords['keystore.password'], 'ssl.alfresco.ca'),
        repo: exportCert(path.join(cwd, 'keystores/alfresco/ssl.keystore'), passwords['keystore.password'], 'ssl.repo')
      };
    };
    const first = await ca();
    const second = await ca();
    assert.notEqual(first.ca, second.ca);
    assert.notEqual(first.repo, second.repo);
    assert.notEqual(first.passwords['keystore.password'], second.passwords['keystore.password']);
  });

  test('shared secret: no mTLS store', async () => {
    const { cwd } = await runGenerator({ acsVersion: '26.1', searchType: 'alfresco', solrHttpMode: 'secret' });
    const { passwords, files } = read(cwd);
    assert.deepEqual(Object.keys(files).sort(), ['keystores/metadata/keystore', 'keystores/passwords.properties']);
    assert.deepEqual(Object.keys(passwords), ['metadata.password']);
  });
});

describe('Metadata encryption keystore', () => {
  test('a new project gets its own AES-256 keystore', async () => {
    const { cwd } = await runGenerator({});
    const { passwords, compose } = read(cwd);
    const pass = passwords['metadata.password'];
    assert.match(compose, /-Dencryption\.keystore\.type=PKCS12/);
    assert.match(compose, /-Dencryption\.keyAlgorithm=AES/);
    assert.match(compose, /-Dencryption\.cipherAlgorithm=AES\/CBC\/PKCS5Padding/);
    assert.match(compose, /-Dencryption\.keystore\.location=\/usr\/local\/tomcat\/metadata-keystore\/keystore/);
    assert.match(compose, new RegExp(`-Dmetadata-keystore\\.password=${pass}`));
    assert.match(compose, new RegExp(`-Dmetadata-keystore\\.metadata\\.password=${pass}`));
    assert.match(compose, /- \.\/keystores\/metadata:\/usr\/local\/tomcat\/metadata-keystore/);
    assert.doesNotMatch(compose, /DESede|mp6yc0UD9e|oKIWzVdEdA/);
  });

  test('the keystore holds one secret key, alias metadata', needsKeytool, async () => {
    const { cwd } = await runGenerator({});
    const { passwords } = read(cwd);
    const out = list(path.join(cwd, 'keystores/metadata/keystore'), passwords['metadata.password']);
    assert.match(out, /Your keystore contains 1 entry/);
    assert.match(out, /Alias name: metadata\n.*\nEntry type: SecretKeyEntry/);
  });

  test('ACS 6.x gets no metadata keystore', async () => {
    const { cwd } = await runGenerator({ acsVersion: '6.2', searchType: 'alfresco', solrHttpMode: 'http' });
    assert.equal(fs.existsSync(path.join(cwd, 'keystores')), false);
  });
});

describe('Existing projects', () => {
  // Runs the generator on a folder that already holds the given files.
  function regenerate(files, answers) {
    return helpers
      .create(GENERATOR_PATH)
      .inTmpDir((dir) => {
        for (const [file, content] of Object.entries(files)) {
          fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
          fs.writeFileSync(path.join(dir, file), content);
        }
      })
      .withAnswers({ ...DEFAULT_ANSWERS, ...answers })
      .withOptions({ 'skip-install': true, skipInstallMessage: true, force: true })
      .run();
  }

  test('stores with a passwords file are kept, with the same passwords', async () => {
    const before = read((await runGenerator(SEARCH_SERVICES)).cwd);
    const old = { ...before.files, 'docker-compose.yml': before.compose };
    const after = read((await regenerate(old, SEARCH_SERVICES)).cwd);
    assert.deepEqual(after.passwords, before.passwords);
    for (const [file, content] of Object.entries(before.files)) {
      assert.ok(after.files[file].equals(content), file);
    }
    assert.match(after.compose, new RegExp(`-Dmetadata-keystore\\.password=${before.passwords['metadata.password']}`));
  });

  test('stores without a passwords file are replaced', async () => {
    const old = Object.fromEntries(MTLS_FILES.alfresco.map((f) => [f, 'old store']));
    const after = read((await regenerate(old, SEARCH_SERVICES)).cwd);
    for (const file of MTLS_FILES.alfresco) {
      assert.notEqual(after.files[file].toString(), 'old store', file);
    }
    assert.ok(after.passwords['keystore.password']);
  });

  test('a new search type gets new stores', async () => {
    const before = read((await runGenerator({ ...SEARCH_SERVICES, acsVersion: '26.1' })).cwd);
    const old = { ...before.files, 'docker-compose.yml': before.compose };
    const after = read((await regenerate(old, { ...JECI, acsVersion: '26.1' })).cwd);
    assert.equal(after.passwords['mtls.layout'], 'jeci');
    assert.notEqual(after.passwords['keystore.password'], before.passwords['keystore.password']);
    assert.equal(after.passwords['metadata.password'], before.passwords['metadata.password']);
  });

  test('a project without its own metadata keystore keeps the key of the image', async () => {
    const r = await regenerate({ 'docker-compose.yml': 'services: {}\n' }, {});
    const compose = fs.readFileSync(path.join(r.cwd, 'docker-compose.yml'), 'utf8');
    assert.match(compose, /-Dencryption\.keyAlgorithm=DESede/);
    assert.match(compose, /-Dencryption\.keystore\.location=\/usr\/local\/tomcat\/shared\/classes\/alfresco\/extension\/keystore\/keystore/);
    assert.doesNotMatch(compose, /metadata-keystore\/keystore|\.\/keystores\/metadata/);
    assert.equal(fs.existsSync(path.join(r.cwd, 'keystores/metadata/keystore')), false);
  });
});

describe('Package content', () => {
  test('no static store is left in the templates', () => {
    const stores = fs.readdirSync(TEMPLATES, { recursive: true })
      .filter((f) => /\.(p12|keystore|truststore|jks|jceks)$|(^|\/)keystores?(\/|$)/.test(f));
    assert.deepEqual(stores, []);
  });

  test('random passwords use letters and digits only', () => {
    const passwords = new Set(Array.from({ length: 50 }, () => randomPassword()));
    assert.equal(passwords.size, 50);
    for (const p of passwords) {
      assert.match(p, /^[A-Za-z0-9]{24}$/);
    }
  });
});
