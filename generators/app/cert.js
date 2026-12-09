// Self-signed certificate of the HTTPS Web Proxy, made for each project with Node crypto.
// Node can make keys and signatures but not X.509 certificates, so the certificate is
// encoded here in DER, with only the fields a TLS server certificate needs.

import crypto from 'node:crypto';
import net from 'node:net';

// Values of the certKeyType option: ECDSA P-384 (default) or RSA 3072 for clients that need RSA.
export const CERT_KEY_TYPES = ['p384', 'rsa3072'];

// 825 days is the longest validity that macOS and iOS accept for a TLS certificate.
const VALIDITY_DAYS = 825;

// SHA-256 of the localhost.cer that older versions of the generator copied into every project.
// All those projects share its private key, so a project that still has it gets a new pair.
export const SHARED_CERT_SHA256 = 'b5df2d4e20a5e7f5004eed2315c55c001494d59299a3a60537d82f23e45837ed';

function length(n) {
  if (n < 0x80) {
    return Buffer.from([n]);
  }
  const bytes = [];
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag, ...parts) {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
}

const sequence = (...parts) => tlv(0x30, ...parts);
const set = (...parts) => tlv(0x31, ...parts);
const octets = (buf) => tlv(0x04, buf);
const bits = (buf, unused = 0) => tlv(0x03, Buffer.from([unused]), buf);
const utf8 = (text) => tlv(0x0c, Buffer.from(text, 'utf8'));
const NULL = Buffer.from([0x05, 0x00]);
const TRUE = tlv(0x01, Buffer.from([0xff]));

function oid(dotted) {
  const arcs = dotted.split('.').map(Number);
  const out = [40 * arcs[0] + arcs[1]];
  for (const arc of arcs.slice(2)) {
    const group = [arc & 0x7f];
    for (let rest = arc >> 7; rest > 0; rest >>= 7) {
      group.unshift((rest & 0x7f) | 0x80);
    }
    out.push(...group);
  }
  return tlv(0x06, Buffer.from(out));
}

function positiveInteger(buf) {
  let b = buf;
  while (b.length > 1 && b[0] === 0 && (b[1] & 0x80) === 0) {
    b = b.subarray(1);
  }
  if (b[0] & 0x80) {
    b = Buffer.concat([Buffer.from([0]), b]);
  }
  return tlv(0x02, b);
}

function time(date) {
  const two = (n) => String(n).padStart(2, '0');
  const year = date.getUTCFullYear();
  const rest = two(date.getUTCMonth() + 1) + two(date.getUTCDate()) + two(date.getUTCHours()) +
    two(date.getUTCMinutes()) + two(date.getUTCSeconds()) + 'Z';
  // UTCTime until 2049, GeneralizedTime from 2050 (RFC 5280, 4.1.2.5).
  return year < 2050 ? tlv(0x17, Buffer.from(String(year).slice(2) + rest)) : tlv(0x18, Buffer.from(String(year) + rest));
}

function name(commonName) {
  return sequence(
    set(sequence(oid('2.5.4.10'), utf8('Alfresco Docker Installer self-signed'))),
    set(sequence(oid('2.5.4.3'), utf8(commonName)))
  );
}

function extension(id, critical, value) {
  return critical ? sequence(oid(id), TRUE, octets(value)) : sequence(oid(id), octets(value));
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

function ipBytes(ip) {
  if (net.isIPv4(ip)) {
    return Buffer.from(ip.split('.').map(Number));
  }
  const groups = ip.includes('::') ? expandIPv6(ip) : ip.split(':');
  return Buffer.from(groups.flatMap((g) => {
    const v = parseInt(g, 16);
    return [v >> 8, v & 0xff];
  }));
}

function expandIPv6(address) {
  const [head, tail] = address.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  return [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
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
  const altNames = sequence(
    ...dns.map((d) => tlv(0x82, Buffer.from(d, 'ascii'))),
    ...ips.map((ip) => tlv(0x87, ipBytes(ip)))
  );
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

  const base64 = der.toString('base64').match(/.{1,64}/g).join('\n');
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${base64}\n-----END CERTIFICATE-----\n`,
    key: privateKey.export({ type: 'pkcs8', format: 'pem' })
  };
}

// isSharedCertificate reports whether a certificate file is the pair that older versions of
// the generator copied into every project.
export function isSharedCertificate(content) {
  const lf = String(content).replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(lf).digest('hex') === SHARED_CERT_SHA256;
}
