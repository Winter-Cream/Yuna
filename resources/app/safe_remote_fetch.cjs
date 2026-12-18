'use strict';

const dns = require('node:dns').promises;
const net = require('node:net');
const http = require('node:http');
const https = require('node:https');
const ipaddr = require('ipaddr.js');

const MAX_RESPONSE_BYTES = 12 * 1024 * 1024;
const MAX_REDIRECTS = 4;
const REQUEST_TIMEOUT_MS = 15_000;

function isPublicAddress(address) {
  try {
    return ipaddr.process(address).range() === 'unicast';
  } catch {
    return false;
  }
}

async function resolvePublicTarget(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    throw new Error('Local and private network destinations are blocked.');
  }

  const family = net.isIP(host);
  const addresses = family
    ? [{ address: host, family }]
    : await dns.lookup(host, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) {
    throw new Error('The destination resolves to a local, private, or reserved network address.');
  }
  return addresses[0];
}

function makeResponse(statusCode, headers, body) {
  return {
    ok: statusCode >= 200 && statusCode < 300,
    status: statusCode,
    statusText: require('node:http').STATUS_CODES[statusCode] || '',
    headers: { get: (name) => headers[String(name).toLowerCase()] || null },
    text: async () => body.toString('utf8'),
    arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
  };
}

async function fetchPublicUrl(input, options = {}, redirectCount = 0) {
  const target = new URL(input);
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
    throw new Error('Only credential-free HTTP or HTTPS URLs are allowed.');
  }
  const expectedPort = target.protocol === 'https:' ? '443' : '80';
  if (target.port && target.port !== expectedPort) {
    throw new Error('Only standard HTTP (80) and HTTPS (443) ports are allowed.');
  }
  const pinnedAddress = await resolvePublicTarget(target.hostname);
  const transport = target.protocol === 'https:' ? https : http;

  const response = await new Promise((resolve, reject) => {
    const request = transport.request(target, {
      method: 'GET',
      headers: options.headers || {},
      timeout: REQUEST_TIMEOUT_MS,
      lookup: (_hostname, lookupOptions, callback) => {
        if (lookupOptions?.all) callback(null, [pinnedAddress]);
        else callback(null, pinnedAddress.address, pinnedAddress.family);
      },
    }, (incoming) => {
      const chunks = [];
      let total = 0;
      incoming.on('data', (chunk) => {
        total += chunk.length;
        if (total > MAX_RESPONSE_BYTES) {
          incoming.destroy(new Error('Remote response exceeded the 12 MB limit.'));
          return;
        }
        chunks.push(chunk);
      });
      incoming.on('error', reject);
      incoming.on('end', () => resolve({
        statusCode: incoming.statusCode || 0,
        headers: incoming.headers,
        body: Buffer.concat(chunks),
      }));
    });
    request.on('timeout', () => request.destroy(new Error('Remote request timed out.')));
    request.on('error', reject);
    request.end();
  });

  const location = response.headers.location;
  if (response.statusCode >= 300 && response.statusCode < 400 && location) {
    if (redirectCount >= MAX_REDIRECTS) throw new Error('Remote site exceeded the redirect limit.');
    return fetchPublicUrl(new URL(location, target).href, options, redirectCount + 1);
  }
  return makeResponse(response.statusCode, response.headers, response.body);
}

module.exports = { fetchPublicUrl, isPublicAddress, resolvePublicTarget };
