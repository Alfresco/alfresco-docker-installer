import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import helpers from 'yeoman-test';

import { DEFAULT_ANSWERS, GENERATOR_PATH, runGenerator } from './helpers/run-generator.mjs';
import { isSharedCertificate, selfSignedCertificate } from '../generators/app/cert.js';

// With HTTPS, every project gets its own self-signed certificate for the Web Proxy:
// ECDSA P-384 by default, RSA 3072 with certKeyType rsa3072. A project that already has
// its own certificate keeps it; the pair that older versions shared is replaced.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SHARED_CERT = fs.readFileSync(path.join(__dirname, 'fixtures/shared-localhost.cer'), 'utf8');

function pair(cwd) {
  const cert = fs.readFileSync(path.join(cwd, 'config/cert/localhost.cer'), 'utf8');
  const key = fs.readFileSync(path.join(cwd, 'config/cert/localhost.key'), 'utf8');
  return { cert, key, x509: new crypto.X509Certificate(cert) };
}

function checkSelfSigned(x509, key) {
  assert.ok(x509.checkPrivateKey(crypto.createPrivateKey(key)), 'the key does not match the certificate');
  assert.ok(x509.verify(x509.publicKey), 'the certificate is not signed by its own key');
  assert.equal(x509.ca, false);
}

describe('HTTPS certificate of the Web Proxy', () => {
  test('nginx: a new ECDSA P-384 certificate for the server name', async () => {
    const r = await runGenerator({ https: true, port: '443', serverName: 'alfresco.example.com' });
    const { cert, key, x509 } = pair(r.cwd);
    checkSelfSigned(x509, key);
    assert.equal(x509.publicKey.asymmetricKeyType, 'ec');
    assert.equal(x509.publicKey.asymmetricKeyDetails.namedCurve, 'secp384r1');
    assert.match(x509.subjectAltName, /DNS:alfresco\.example\.com/);
    assert.match(x509.subjectAltName, /DNS:localhost/);
    assert.match(x509.subjectAltName, /IP Address:127\.0\.0\.1/);
    assert.equal(isSharedCertificate(cert), false);
    assert.match(fs.readFileSync(path.join(r.cwd, 'docker-compose.yml'), 'utf8'), /config\/cert\/localhost\.cer/);
  });

  test('each project gets its own key', async () => {
    // yeoman-test removes the folder of a run when the next run starts, so read it first.
    const first = pair((await runGenerator({ https: true, port: '443' })).cwd).key;
    const second = pair((await runGenerator({ https: true, port: '443' })).cwd).key;
    assert.notEqual(first, second);
  });

  test('certKeyType rsa3072 makes an RSA 3072 certificate', async () => {
    const r = await runGenerator({ https: true, port: '443', certKeyType: 'rsa3072' });
    const { key, x509 } = pair(r.cwd);
    checkSelfSigned(x509, key);
    assert.equal(x509.publicKey.asymmetricKeyType, 'rsa');
    assert.equal(x509.publicKey.asymmetricKeyDetails.modulusLength, 3072);
  });

  test('Traefik: the certificate is written for its file provider', async () => {
    const r = await runGenerator({ acsVersion: '26.3', proxyType: 'traefik', https: true, port: '443' });
    const { key, x509 } = pair(r.cwd);
    checkSelfSigned(x509, key);
    assert.equal(x509.publicKey.asymmetricKeyDetails.namedCurve, 'secp384r1');
  });

  test('plain HTTP writes no certificate', async () => {
    const r = await runGenerator({ https: false });
    assert.equal(fs.existsSync(path.join(r.cwd, 'config/cert')), false);
  });

  test('an IP address as server name goes into the IP addresses', () => {
    const { cert } = selfSignedCertificate({ serverName: '192.168.1.10' });
    assert.match(new crypto.X509Certificate(cert).subjectAltName, /IP Address:192\.168\.1\.10/);
  });
});

describe('Existing certificates', () => {
  async function regenerate(certPem, keyPem) {
    return helpers
      .create(GENERATOR_PATH)
      .inTmpDir((dir) => {
        fs.mkdirSync(path.join(dir, 'config/cert'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'config/cert/localhost.cer'), certPem);
        fs.writeFileSync(path.join(dir, 'config/cert/localhost.key'), keyPem);
      })
      .withAnswers({ ...DEFAULT_ANSWERS, https: true, port: '443' })
      .withOptions({ 'skip-install': true, skipInstallMessage: true, force: true })
      .run();
  }

  test('your own certificate is kept', async () => {
    const own = selfSignedCertificate({ serverName: 'own.example.com' });
    const r = await regenerate(own.cert, own.key);
    const { cert, key } = pair(r.cwd);
    assert.equal(cert, own.cert);
    assert.equal(key, own.key);
  });

  test('the pair that older versions shared is replaced', async () => {
    assert.equal(isSharedCertificate(SHARED_CERT), true);
    assert.equal(isSharedCertificate(SHARED_CERT.replace(/\n/g, '\r\n')), true);
    const r = await regenerate(SHARED_CERT, 'old key');
    const { cert, key, x509 } = pair(r.cwd);
    assert.equal(isSharedCertificate(cert), false);
    checkSelfSigned(x509, key);
  });

  test('an unknown certKeyType is refused', () => {
    assert.throws(() => selfSignedCertificate({ keyType: 'rsa2048' }), /certKeyType must be one of: p384, rsa3072/);
  });
});
