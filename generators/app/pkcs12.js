// PKCS #12 keystores (RFC 7292) written with Node crypto, in the layout that Java reads:
// private key entries with their certificate chain, trusted certificate entries and secret keys.
//
// Default protection, as in Java 21: keys with PBES2 (PBKDF2 with HMAC-SHA256, AES-256-CBC),
// a HMAC-SHA256 integrity MAC, 10000 iterations. Certificates are not encrypted: they are public.
// "legacy" protection (3DES and a SHA-1 MAC) is only for the browser certificate, because the
// macOS Keychain does not import the newer format.

import crypto from 'node:crypto';
import { NULL, bmp, explicit, integer, octets, oid, sequence, set, tlv } from './der.js';

const ITERATIONS = 10000;
const LEGACY_ITERATIONS = 2048;

const OID = {
  data: '1.2.840.113549.1.7.1',
  encryptedData: '1.2.840.113549.1.7.6',
  shroudedKeyBag: '1.2.840.113549.1.12.10.1.2',
  certBag: '1.2.840.113549.1.12.10.1.3',
  secretBag: '1.2.840.113549.1.12.10.1.5',
  x509Certificate: '1.2.840.113549.1.9.22.1',
  friendlyName: '1.2.840.113549.1.9.20',
  localKeyId: '1.2.840.113549.1.9.21',
  // Java marks trusted certificate entries with this attribute (value: anyExtendedKeyUsage).
  javaTrustedKeyUsage: '2.16.840.1.113894.746875.1.1',
  anyExtendedKeyUsage: '2.5.29.37.0',
  pbes2: '1.2.840.113549.1.5.13',
  pbkdf2: '1.2.840.113549.1.5.12',
  hmacWithSHA256: '1.2.840.113549.2.9',
  aes256Cbc: '2.16.840.1.101.3.4.1.42',
  pbeWithSHAAnd3KeyTripleDESCBC: '1.2.840.113549.1.12.1.3',
  sha1: '1.3.14.3.2.26',
  sha256: '2.16.840.1.101.3.4.2.1',
  // Java encodes secret keys as PKCS #8 with the OID of their algorithm.
  aes: '2.16.840.1.101.3.4.1'
};

const algorithm = (id, params) => (params ? sequence(oid(id), params) : sequence(oid(id)));
const attribute = (id, value) => sequence(oid(id), set(value));
const dataContentInfo = (content) => sequence(oid(OID.data), explicit(0, octets(content)));

// PKCS #12 key derivation (RFC 7292, appendix B.2). id: 1 key, 2 IV, 3 MAC key.
function pkcs12Kdf(hash, password, salt, iterations, id, size) {
  const v = 64;
  const pass = Buffer.concat([Buffer.from(password, 'utf16le').swap16(), Buffer.alloc(2)]);
  const fill = (buf) => {
    const out = Buffer.alloc(v * Math.ceil(buf.length / v));
    for (let i = 0; i < out.length; i++) {
      out[i] = buf[i % buf.length];
    }
    return out;
  };
  const D = Buffer.alloc(v, id);
  const I = Buffer.concat([fill(salt), fill(pass)]);
  const result = [];
  let produced = 0;
  while (produced < size) {
    let A = crypto.createHash(hash).update(D).update(I).digest();
    for (let i = 1; i < iterations; i++) {
      A = crypto.createHash(hash).update(A).digest();
    }
    result.push(A);
    produced += A.length;
    const B = fill(A).subarray(0, v);
    for (let j = 0; j < I.length; j += v) {
      let carry = 1;
      for (let k = v - 1; k >= 0; k--) {
        const sum = I[j + k] + B[k] + carry;
        I[j + k] = sum & 0xff;
        carry = sum >> 8;
      }
    }
  }
  return Buffer.concat(result).subarray(0, size);
}

// Encrypts with PBES2 or, for legacy files, pbeWithSHAAnd3-KeyTripleDES-CBC.
// Returns { algorithmId, encrypted }.
function encrypt(plain, password, legacy) {
  const salt = crypto.randomBytes(legacy ? 8 : 16);
  if (legacy) {
    const key = pkcs12Kdf('sha1', password, salt, LEGACY_ITERATIONS, 1, 24);
    const iv = pkcs12Kdf('sha1', password, salt, LEGACY_ITERATIONS, 2, 8);
    const cipher = crypto.createCipheriv('des-ede3-cbc', key, iv);
    return {
      algorithmId: algorithm(OID.pbeWithSHAAnd3KeyTripleDESCBC, sequence(octets(salt), integer(LEGACY_ITERATIONS))),
      encrypted: Buffer.concat([cipher.update(plain), cipher.final()])
    };
  }
  const iv = crypto.randomBytes(16);
  const key = crypto.pbkdf2Sync(Buffer.from(password, 'utf8'), salt, ITERATIONS, 32, 'sha256');
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  const params = sequence(
    algorithm(OID.pbkdf2, sequence(octets(salt), integer(ITERATIONS), algorithm(OID.hmacWithSHA256, NULL))),
    algorithm(OID.aes256Cbc, octets(iv))
  );
  return {
    algorithmId: algorithm(OID.pbes2, params),
    encrypted: Buffer.concat([cipher.update(plain), cipher.final()])
  };
}

function encryptedPrivateKeyInfo(pkcs8, password, legacy) {
  const { algorithmId, encrypted } = encrypt(pkcs8, password, legacy);
  return sequence(algorithmId, octets(encrypted));
}

function safeBag(bagId, value, attributes) {
  return attributes.length ? sequence(oid(bagId), explicit(0, value), set(...attributes)) : sequence(oid(bagId), explicit(0, value));
}

function certBag(cert, attributes) {
  return safeBag(OID.certBag, sequence(oid(OID.x509Certificate), explicit(0, octets(cert))), attributes);
}

function names(alias, keyId) {
  const out = [attribute(OID.friendlyName, bmp(alias))];
  if (keyId) {
    out.push(attribute(OID.localKeyId, octets(keyId)));
  }
  return out;
}

// pkcs12 returns the DER bytes of a PKCS #12 keystore protected by password.
//   keys:    [{ alias, key (KeyObject), chain: [certificate DER, issuer DER, ...] }]
//   trusted: [{ alias, cert (DER) }]
//   secrets: [{ alias, value (raw AES key bytes) }]
export function pkcs12({ password, keys = [], trusted = [], secrets = [], legacy = false }) {
  const keyBags = [];
  const certBags = [];
  const written = new Set();
  for (const { alias, cert } of trusted) {
    certBags.push(certBag(cert, [...names(alias), attribute(OID.javaTrustedKeyUsage, oid(OID.anyExtendedKeyUsage))]));
    written.add(cert.toString('hex'));
  }
  keys.forEach(({ alias, key, chain }, index) => {
    const keyId = crypto.createHash('sha1').update(chain[0]).digest();
    const pkcs8 = key.export({ type: 'pkcs8', format: 'der' });
    keyBags.push(safeBag(OID.shroudedKeyBag, encryptedPrivateKeyInfo(pkcs8, password, legacy), names(alias, keyId)));
    certBags.push(certBag(chain[0], names(alias, keyId)));
    for (const issuer of chain.slice(1)) {
      if (!written.has(issuer.toString('hex'))) {
        certBags.push(certBag(issuer, []));
        written.add(issuer.toString('hex'));
      }
    }
  });
  for (const { alias, value } of secrets) {
    const keyId = crypto.createHash('sha1').update(alias).update(value).digest();
    const pkcs8 = sequence(integer(0), algorithm(OID.aes, NULL), octets(value));
    const secretBag = sequence(oid(OID.shroudedKeyBag), explicit(0, octets(encryptedPrivateKeyInfo(pkcs8, password, false))));
    keyBags.push(safeBag(OID.secretBag, secretBag, names(alias, keyId)));
  }

  const contents = [];
  if (keyBags.length) {
    contents.push(dataContentInfo(sequence(...keyBags)));
  }
  if (certBags.length) {
    const certSafe = sequence(...certBags);
    if (legacy) {
      const { algorithmId, encrypted } = encrypt(certSafe, password, true);
      const encryptedData = sequence(integer(0), sequence(oid(OID.data), algorithmId, tlv(0x80, encrypted)));
      contents.push(sequence(oid(OID.encryptedData), explicit(0, encryptedData)));
    } else {
      contents.push(dataContentInfo(certSafe));
    }
  }
  const authSafe = sequence(...contents);

  const hash = legacy ? 'sha1' : 'sha256';
  const macSalt = crypto.randomBytes(legacy ? 8 : 16);
  const iterations = legacy ? LEGACY_ITERATIONS : ITERATIONS;
  const macKey = pkcs12Kdf(hash, password, macSalt, iterations, 3, legacy ? 20 : 32);
  const mac = crypto.createHmac(hash, macKey).update(authSafe).digest();
  const macData = sequence(
    sequence(algorithm(legacy ? OID.sha1 : OID.sha256, NULL), octets(mac)),
    octets(macSalt),
    integer(iterations)
  );
  return sequence(integer(3), dataContentInfo(authSafe), macData);
}
