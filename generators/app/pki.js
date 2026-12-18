// A private CA for the mTLS connections between the Repository and Solr, made for each project.
// Keys are ECDSA P-384 and certificates are signed with SHA-384, the defaults of
// Alfresco SSL Generator (https://github.com/Alfresco/alfresco-ssl-generator).

import crypto from 'node:crypto';
import { altNames, bits, extension, oid, positiveInteger, sequence, set, time, tlv, utf8 } from './der.js';

export const CA_VALIDITY_DAYS = 1825;
export const CERT_VALIDITY_DAYS = 730;

const ECDSA_WITH_SHA384 = sequence(oid('1.2.840.10045.4.3.3'));
const DAY = 24 * 60 * 60 * 1000;

const EXTENDED_KEY_USAGES = {
  server: ['1.3.6.1.5.5.7.3.1'],
  client: ['1.3.6.1.5.5.7.3.2'],
  both: ['1.3.6.1.5.5.7.3.1', '1.3.6.1.5.5.7.3.2']
};

function distinguishedName(commonName) {
  return sequence(
    set(sequence(oid('2.5.4.10'), utf8('Alfresco Docker Installer'))),
    set(sequence(oid('2.5.4.3'), utf8(commonName)))
  );
}

function newKey() {
  return crypto.generateKeyPairSync('ec', { namedCurve: 'P-384' });
}

function keyIdentifier(publicKey) {
  return crypto.createHash('sha1').update(publicKey.export({ type: 'spki', format: 'der' })).digest();
}

function sign({ subject, issuer, publicKey, signingKey, days, extensions, now }) {
  const serial = crypto.randomBytes(16);
  serial[0] &= 0x7f;
  const notBefore = new Date(now.getTime() - 60 * 60 * 1000);
  const notAfter = new Date(now.getTime() + days * DAY);
  const tbs = sequence(
    tlv(0xa0, positiveInteger(Buffer.from([2]))), // version 3
    positiveInteger(serial),
    ECDSA_WITH_SHA384,
    issuer,
    sequence(time(notBefore), time(notAfter)),
    subject,
    publicKey.export({ type: 'spki', format: 'der' }),
    tlv(0xa3, sequence(...extensions))
  );
  const signature = crypto.sign('sha384', tbs, { key: signingKey, dsaEncoding: 'der' });
  return sequence(tbs, ECDSA_WITH_SHA384, bits(signature));
}

// createCa returns a new self-signed CA: { cert (DER), key, name, keyId }.
export function createCa({ commonName, now = new Date() }) {
  const { publicKey, privateKey } = newKey();
  const name = distinguishedName(commonName);
  const keyId = keyIdentifier(publicKey);
  const cert = sign({
    subject: name,
    issuer: name,
    publicKey,
    signingKey: privateKey,
    days: CA_VALIDITY_DAYS,
    now,
    extensions: [
      extension('2.5.29.19', true, sequence(tlv(0x01, Buffer.from([0xff])))), // basicConstraints: CA
      extension('2.5.29.15', true, bits(Buffer.from([0x06]), 1)), // keyUsage: keyCertSign, cRLSign
      extension('2.5.29.14', false, tlv(0x04, keyId)) // subjectKeyIdentifier
    ]
  });
  return { cert, key: privateKey, name, keyId };
}

// issueCertificate returns a new key and a certificate signed by the CA: { cert (DER), key }.
// usage: server, client or both (extendedKeyUsage). dns: subjectAltName DNS names.
export function issueCertificate(ca, { commonName, usage = 'both', dns = [], now = new Date() }) {
  const { publicKey, privateKey } = newKey();
  const extensions = [
    extension('2.5.29.19', true, sequence()), // basicConstraints: not a CA
    extension('2.5.29.15', true, bits(Buffer.from([0x80]), 7)), // keyUsage: digitalSignature
    extension('2.5.29.37', false, sequence(...EXTENDED_KEY_USAGES[usage].map(oid))),
    extension('2.5.29.14', false, tlv(0x04, keyIdentifier(publicKey))),
    extension('2.5.29.35', false, sequence(tlv(0x80, ca.keyId))) // authorityKeyIdentifier
  ];
  if (dns.length) {
    extensions.push(extension('2.5.29.17', false, altNames(dns, [])));
  }
  const cert = sign({
    subject: distinguishedName(commonName),
    issuer: ca.name,
    publicKey,
    signingKey: ca.key,
    days: CERT_VALIDITY_DAYS,
    now,
    extensions
  });
  return { cert, key: privateKey };
}
