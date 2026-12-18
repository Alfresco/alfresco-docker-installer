// Minimal DER encoding (ITU-T X.690) for the certificates and keystores that the generator makes
// with Node crypto. Node can make keys and signatures, but it cannot write X.509 certificates or
// PKCS #12 files.

import net from 'node:net';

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

export function tlv(tag, ...parts) {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
}

export const sequence = (...parts) => tlv(0x30, ...parts);
export const set = (...parts) => tlv(0x31, ...parts);
export const octets = (buf) => tlv(0x04, buf);
export const bits = (buf, unused = 0) => tlv(0x03, Buffer.from([unused]), buf);
export const utf8 = (text) => tlv(0x0c, Buffer.from(text, 'utf8'));
// BMPString: UTF-16 big endian, used for the friendlyName of PKCS #12 entries.
export const bmp = (text) => tlv(0x1e, Buffer.from(text, 'utf16le').swap16());
// Context-specific constructed tag [n], used as EXPLICIT wrapper.
export const explicit = (n, ...parts) => tlv(0xa0 | n, ...parts);
export const NULL = Buffer.from([0x05, 0x00]);
export const TRUE = tlv(0x01, Buffer.from([0xff]));

export function oid(dotted) {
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

export function positiveInteger(buf) {
  let b = buf;
  while (b.length > 1 && b[0] === 0 && (b[1] & 0x80) === 0) {
    b = b.subarray(1);
  }
  if (b[0] & 0x80) {
    b = Buffer.concat([Buffer.from([0]), b]);
  }
  return tlv(0x02, b);
}

export function integer(n) {
  const bytes = [];
  for (let rest = n; rest > 0; rest = Math.floor(rest / 256)) {
    bytes.unshift(rest % 256);
  }
  return positiveInteger(Buffer.from(bytes.length ? bytes : [0]));
}

export function time(date) {
  const two = (n) => String(n).padStart(2, '0');
  const year = date.getUTCFullYear();
  const rest = two(date.getUTCMonth() + 1) + two(date.getUTCDate()) + two(date.getUTCHours()) +
    two(date.getUTCMinutes()) + two(date.getUTCSeconds()) + 'Z';
  // UTCTime until 2049, GeneralizedTime from 2050 (RFC 5280, 4.1.2.5).
  return year < 2050 ? tlv(0x17, Buffer.from(String(year).slice(2) + rest)) : tlv(0x18, Buffer.from(String(year) + rest));
}

export function extension(id, critical, value) {
  return critical ? sequence(oid(id), TRUE, octets(value)) : sequence(oid(id), octets(value));
}

export function ipBytes(ip) {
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

// subjectAltName value with DNS names and IP addresses.
export function altNames(dns, ips) {
  return sequence(
    ...dns.map((d) => tlv(0x82, Buffer.from(d, 'ascii'))),
    ...ips.map((ip) => tlv(0x87, ipBytes(ip)))
  );
}

export function pem(label, der) {
  const base64 = der.toString('base64').match(/.{1,64}/g).join('\n');
  return `-----BEGIN ${label}-----\n${base64}\n-----END ${label}-----\n`;
}
