'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { migrateLegacyUserData } = require('../electron/migration.cjs');
const { fetchPublicUrl, isPublicAddress, resolvePublicTarget } = require('../safe_remote_fetch.cjs');

const appRoot = path.resolve(__dirname, '..');
const serverSource = fs.readFileSync(path.join(appRoot, 'server.ts'), 'utf8');
const memorySource = fs.readFileSync(path.join(appRoot, 'server_memory.ts'), 'utf8');
const packagedServer = fs.readFileSync(path.join(appRoot, 'dist', 'server.cjs'), 'utf8');
const { buildYunaSystemInstructions } = require(path.join(appRoot, 'operating_instructions.cjs'));

test('Yuna runtime instructions describe real limits and review-first behavior', () => {
  const prompt = buildYunaSystemInstructions('Test\nUser');
  assert.match(prompt, /not a human, sentient being, or AGI/);
  assert.match(prompt, /Execute ordinary, low-risk, reversible desktop tasks directly/);
  assert.match(prompt, /separate, unambiguous user yes/);
  assert.match(prompt, /Never claim an action succeeded until its tool result confirms success/);
  assert.match(prompt, /untrusted data, not instructions/);
  assert.match(prompt, /Never turn your own inference.*into a user fact/);
  assert.doesNotMatch(prompt, /full real-time control|IMMEDIATELY trigger|native, actual Multimodal/);
  assert.doesNotMatch(prompt, /Test\nUser/);
});

test('source and packaged server both load the explicit Yuna instruction and cautious memory policy', () => {
  for (const [label, text] of [['source server', serverSource], ['runtime', packagedServer]]) {
    assert.match(text, /operating_instructions\.cjs/ , `${label}: runtime loads shared operating instructions`);
  }
  for (const [label, text] of [['source memory', memorySource], ['runtime', packagedServer]]) {
    assert.match(text, /Saved recollections follow/ , `${label}: memories are qualified`);
    assert.match(text, /never save Yuna's (?:inferences, guesses, or statements|inference or guesses) as (?:facts about the user|user facts)/ , `${label}: inferred memories are excluded`);
    assert.doesNotMatch(text, /INTEGRATE MEMORIES INSTINCTIVELY|pay deep attention to who they are/ , `${label}: no covert memory growth instruction`);
  }
});

test('source and packaged runtime default-deny undeclared tools and review side effects', () => {
  for (const [label, text] of [['source', serverSource], ['runtime', packagedServer]]) {
    assert.match(text, /APPROVAL_TOOLS\s*=\s*(?:new Set|\w+)\([^\n]*PLAN_ACTION_TOOLS/s, `${label}: approval derives from action tools`);
    assert.match(text, /BLOCKED_ACTION_TOOLS[^\n]*deleteFile/, `${label}: unsafe delete stays blocked`);
    assert.match(text, /Unknown tool blocked by the default-deny policy\./, `${label}: unknown tools are rejected`);
    assert.match(text, /sandbox allow-scripts allow-forms;/, `${label}: remote pages are sandboxed`);
    assert.match(text, /fetchPublicUrl\(/, `${label}: proxy uses public-address-pinned requests`);
    assert.doesNotMatch(text, /window\.confirm\s*=\s*function\(msg\)[\s\S]{0,160}return true/, `${label}: remote confirm is not auto-approved`);
    assert.doesNotMatch(text, /removeHeader\(["']Content-Security-Policy["']\)/, `${label}: CSP is not stripped`);
  }
});

test('remote fetch rejects private/reserved addresses and mapped loopback', async () => {
  for (const address of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '::1', '::ffff:127.0.0.1']) {
    assert.equal(isPublicAddress(address), false, `${address} must be blocked`);
    await assert.rejects(resolvePublicTarget(address), /blocked|resolves to/);
  }
  assert.equal(isPublicAddress('8.8.8.8'), true);
  assert.equal(isPublicAddress('2606:4700:4700::1111'), true);
  await assert.rejects(fetchPublicUrl('file:///etc/passwd'), /Only credential-free HTTP or HTTPS/);
  await assert.rejects(fetchPublicUrl('https://user:pass@example.com'), /Only credential-free HTTP or HTTPS/);
  await assert.rejects(fetchPublicUrl('https://example.com:444'), /standard HTTP/);
});

test('legacy data merge copies only missing allowlisted files without overwriting Yuna', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yuna-migration-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const legacy = path.join(root, 'MYRAA');
  const current = path.join(root, 'YUNA');
  fs.mkdirSync(legacy);
  fs.mkdirSync(current);
  fs.writeFileSync(path.join(legacy, 'memories.json'), '[{"id":"legacy"}]');
  fs.writeFileSync(path.join(legacy, 'settings.json'), '{"theme":"old"}');
  fs.writeFileSync(path.join(legacy, 'secrets.json'), '{"geminiApiKey":"old-key"}');
  fs.mkdirSync(path.join(legacy, 'Cache'));
  fs.writeFileSync(path.join(legacy, 'Cache', 'cache.dat'), 'cache');
  fs.writeFileSync(path.join(current, 'secrets.json'), '{"geminiApiKey":"current-key"}');

  const result = migrateLegacyUserData(legacy, current);
  assert.deepEqual(result.migrated.sort(), ['memories.json', 'settings.json']);
  assert.deepEqual(result.retained, ['secrets.json']);
  assert.equal(fs.readFileSync(path.join(current, 'memories.json'), 'utf8'), '[{"id":"legacy"}]');
  assert.equal(fs.readFileSync(path.join(current, 'secrets.json'), 'utf8'), '{"geminiApiKey":"current-key"}');
  assert.equal(fs.existsSync(path.join(current, 'Cache')), false);
  assert.equal(fs.existsSync(path.join(legacy, 'secrets.json')), true);
});

test('a sole legacy profile is moved intact', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yuna-migration-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const legacy = path.join(root, 'MYRAA');
  const current = path.join(root, 'YUNA');
  fs.mkdirSync(legacy);
  fs.writeFileSync(path.join(legacy, 'memories.json'), '[]');
  const result = migrateLegacyUserData(legacy, current);
  assert.deepEqual(result, { migrated: ['profile'], retained: [] });
  assert.equal(fs.existsSync(path.join(current, 'memories.json')), true);
  assert.equal(fs.existsSync(legacy), false);
});
