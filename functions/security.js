'use strict';

const crypto = require('node:crypto');
const net = require('node:net');

function normalizeIp(value) {
  if (typeof value !== 'string') return null;
  let ip = value.trim();
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  if (/^::ffff:/i.test(ip)) ip = ip.slice(7);
  const version = net.isIP(ip);
  if (!version) return null;
  if (version === 6) {
    return new URL(`http://[${ip}]/`).hostname.slice(1, -1).toLowerCase();
  }
  return ip;
}

function hashIp(value) {
  const normalized = normalizeIp(value);
  if (!normalized) throw new TypeError('A valid IP address is required.');
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

module.exports = { hashIp, normalizeIp };
