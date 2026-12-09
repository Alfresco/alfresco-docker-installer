import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { runGenerator } from './helpers/run-generator.mjs';

// The tlsKeyExchange option sets the TLS key exchange groups of the proxy when
// HTTPS is on: hybrid (post-quantum X25519MLKEM768 first, classical fallback),
// pq-only or classical.

function read(runResult, file) {
  return fs.readFileSync(path.join(runResult.cwd, file), 'utf8');
}

function exists(runResult, file) {
  return fs.existsSync(path.join(runResult.cwd, file));
}

describe('TLS key exchange with nginx', () => {
  test('hybrid keeps the OpenSSL default groups', async () => {
    const r = await runGenerator({ https: true, port: '443', tlsKeyExchange: 'hybrid' });
    const conf = read(r, 'config/nginx.conf');
    assert.doesNotMatch(conf, /ssl_ecdh_curve/);
    assert.match(conf, /ssl_protocols\s+TLSv1\.2 TLSv1\.3;/);
  });

  test('pq-only allows only hybrid groups and TLS 1.3', async () => {
    const r = await runGenerator({ https: true, port: '443', tlsKeyExchange: 'pq-only' });
    const conf = read(r, 'config/nginx.conf');
    assert.match(conf, /ssl_ecdh_curve\s+X25519MLKEM768:SecP384r1MLKEM1024;/);
    assert.match(conf, /ssl_protocols\s+TLSv1\.3;/);
  });

  test('classical has no post-quantum group and no 256-bit curve', async () => {
    const r = await runGenerator({ https: true, port: '443', tlsKeyExchange: 'classical' });
    const conf = read(r, 'config/nginx.conf');
    assert.match(conf, /ssl_ecdh_curve\s+secp384r1:secp521r1;/);
    assert.doesNotMatch(conf, /X25519|prime256v1/);
    assert.doesNotMatch(conf, /MLKEM/);
  });

  test('plain HTTP has no TLS settings', async () => {
    const r = await runGenerator({ https: false, tlsKeyExchange: 'pq-only' });
    const conf = read(r, 'config/nginx.conf');
    assert.doesNotMatch(conf, /ssl_/);
  });
});

describe('TLS key exchange with Traefik', () => {
  for (const acsVersion of ['26.1', '26.2', '26.3']) {
    test(`ACS ${acsVersion}: the file provider loads the certificate and the TLS options`, async () => {
      const r = await runGenerator({ acsVersion, proxyType: 'traefik', https: true, port: '443', tlsKeyExchange: 'pq-only' });
      const yml = read(r, 'docker-compose.yml');
      assert.match(yml, /--providers\.file\.filename=\/etc\/traefik\/tls\.yml/);
      assert.match(yml, /\.\/config\/traefik-tls\.yml:\/etc\/traefik\/tls\.yml:ro/);
      const tls = read(r, 'config/traefik-tls.yml');
      assert.match(tls, /certFile: \/certs\/localhost\.cer/);
      assert.match(tls, /minVersion: VersionTLS13/);
      assert.match(tls, /curvePreferences:\n\s+- X25519MLKEM768\n/);
    });
  }

  test('hybrid keeps the Traefik default groups', async () => {
    const r = await runGenerator({ acsVersion: '26.3', proxyType: 'traefik', https: true, port: '443', tlsKeyExchange: 'hybrid' });
    const tls = read(r, 'config/traefik-tls.yml');
    assert.doesNotMatch(tls, /^\s+curvePreferences:/m);
    assert.match(tls, /minVersion: VersionTLS12/);
  });

  test('classical lists only P-384 and P-521', async () => {
    const r = await runGenerator({ acsVersion: '26.3', proxyType: 'traefik', https: true, port: '443', tlsKeyExchange: 'classical' });
    const tls = read(r, 'config/traefik-tls.yml');
    assert.match(tls, /curvePreferences:\n\s+- CurveP384\n\s+- CurveP521\n/);
    assert.doesNotMatch(tls, /X25519|CurveP256/);
  });

  test('plain HTTP writes no Traefik TLS file', async () => {
    const r = await runGenerator({ acsVersion: '26.3', proxyType: 'traefik', https: false });
    assert.equal(exists(r, 'config/traefik-tls.yml'), false);
    assert.doesNotMatch(read(r, 'docker-compose.yml'), /providers\.file/);
  });
});

describe('tlsKeyExchange validation', () => {
  test('rejects an unknown value', async () => {
    await assert.rejects(
      runGenerator({ https: true, port: '443', tlsKeyExchange: 'quantum' }),
      /tlsKeyExchange must be one of: hybrid, pq-only, classical/
    );
  });
});
