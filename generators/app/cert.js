// Self-signed certificate of the HTTPS Web Proxy, made for each project with Node crypto.
// Node can make keys and signatures but not X.509 certificates, so the certificate is
// encoded in DER (der.js), with only the fields a TLS server certificate needs.

import crypto from 'node:crypto';
import net from 'node:net';
import { NULL, altNames as encodeAltNames, bits, extension, oid, pem, positiveInteger, sequence, set, time, tlv, utf8 } from './der.js';

// Values of the certKeyType option: ECDSA P-384 (default) or RSA 3072 for clients that need RSA.
export const CERT_KEY_TYPES = ['p384', 'rsa3072'];

// 825 days is the longest validity that macOS and iOS accept for a TLS certificate.
const VALIDITY_DAYS = 825;

// SHA-256 of the localhost.cer that older versions of the generator copied into every project.
// All those projects share its private key, so a project that still has it gets a new pair.
export const SHARED_CERT_SHA256 = 'b5df2d4e20a5e7f5004eed2315c55c001494d59299a3a60537d82f23e45837ed';

function name(commonName) {
  return sequence(
    set(sequence(oid('2.5.4.10'), utf8('Alfresco Docker Installer self-signed'))),
    set(sequence(oid('2.5.4.3'), utf8(commonName)))
  );
}

// The DNS names and IP addresses the certificate covers: the server name, localhost and loopback.
export function certificateNames(serverName) {
  const dns = [];
  const ips = [];
  for (const host of [serverName, 'localhost', '127.0.0.1', '::1']) {
    if (!host) {
      continue;
    }
    const list = net.isIP(host) ? ips : dns;
    if (!list.includes(host)) {
      list.push(host);
    }
  }
  return { dns, ips };
}

// selfSignedCertificate returns a new self-signed TLS server certificate and its private key,
// both PEM encoded. p384: ECDSA P-384 signed with SHA-384. rsa3072: RSA 3072 signed with SHA-384.
export function selfSignedCertificate({ serverName = 'localhost', keyType = 'p384', now = new Date() } = {}) {
  if (!CERT_KEY_TYPES.includes(keyType)) {
    throw new Error('certKeyType must be one of: ' + CERT_KEY_TYPES.join(', ') + '.');
  }
  const rsa = keyType === 'rsa3072';
  const { publicKey, privateKey } = rsa
    ? crypto.generateKeyPairSync('rsa', { modulusLength: 3072 })
    : crypto.generateKeyPairSync('ec', { namedCurve: 'P-384' });
  const signatureAlgorithm = rsa
    ? sequence(oid('1.2.840.113549.1.1.12'), NULL) // sha384WithRSAEncryption
    : sequence(oid('1.2.840.10045.4.3.3')); // ecdsa-with-SHA384

  const { dns, ips } = certificateNames(serverName);
  const altNames = encodeAltNames(dns, ips);
  // keyUsage: digitalSignature, plus keyEncipherment for RSA.
  const keyUsage = rsa ? bits(Buffer.from([0xa0]), 5) : bits(Buffer.from([0x80]), 7);
  const extensions = sequence(
    extension('2.5.29.19', true, sequence()), // basicConstraints: not a CA
    extension('2.5.29.15', true, keyUsage),
    extension('2.5.29.37', false, sequence(oid('1.3.6.1.5.5.7.3.1'))), // extKeyUsage: serverAuth
    extension('2.5.29.17', false, altNames) // subjectAltName
  );

  const serial = crypto.randomBytes(16);
  serial[0] &= 0x7f;
  const notBefore = new Date(now.getTime() - 60 * 60 * 1000);
  const notAfter = new Date(now.getTime() + VALIDITY_DAYS * 24 * 60 * 60 * 1000);
  const subject = name(serverName || 'localhost');
  const tbs = sequence(
    tlv(0xa0, positiveInteger(Buffer.from([2]))), // version 3
    positiveInteger(serial),
    signatureAlgorithm,
    subject,
    sequence(time(notBefore), time(notAfter)),
    subject,
    publicKey.export({ type: 'spki', format: 'der' }),
    tlv(0xa3, extensions)
  );
  const signature = rsa
    ? crypto.sign('sha384', tbs, privateKey)
    : crypto.sign('sha384', tbs, { key: privateKey, dsaEncoding: 'der' });
  const der = sequence(tbs, signatureAlgorithm, bits(signature));

  return {
    cert: pem('CERTIFICATE', der),
    key: privateKey.export({ type: 'pkcs8', format: 'pem' })
  };
}

// isSharedCertificate reports whether a certificate file is the pair that older versions of
// the generator copied into every project.
export function isSharedCertificate(content) {
  const lf = String(content).replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(lf).digest('hex') === SHARED_CERT_SHA256;
}
