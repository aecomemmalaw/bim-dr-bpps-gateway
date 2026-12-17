const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createLogger, loadLogSettings } = require('../src/logger');

test('levels below the minimum are dropped; lines go to the console and the daily file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gateway-log-'));
  try {
    const out = [];
    const err = [];
    const now = () => new Date(2026, 10, 15, 9, 30);
    const logger = createLogger({ dir, level: 'warning', retentionDays: 30, now, out: (line) => out.push(line), err: (line) => err.push(line) });
    logger.info('dropped');
    logger.warn('404 for fileID 1');
    logger.error('port 41223 is already in use');
    assert.equal(out.length, 1);
    assert.match(out[0], /WARNING 404 for fileID 1$/);
    assert.match(err[0], /ERROR {3}port 41223 is already in use$/);
    const file = fs.readFileSync(path.join(dir, 'gateway-2026-11-15.log'), 'utf8').trim().split('\n');
    assert.equal(file.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('old daily files are removed at startup; other files are kept', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gateway-log-'));
  try {
    const old = path.join(dir, 'gateway-2020-01-01.log');
    fs.writeFileSync(old, 'old\n');
    fs.utimesSync(old, new Date('2020-01-01'), new Date('2020-01-01'));
    fs.writeFileSync(path.join(dir, 'traffic.log'), 'keep\n');
    createLogger({ dir, level: 'info', retentionDays: 30, out: () => {}, err: () => {} });
    assert.deepEqual(fs.readdirSync(dir), ['traffic.log']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('settings: config level, GATEWAY_LOG_LEVEL override, validation', () => {
  assert.deepEqual(loadLogSettings(undefined, {}), { level: 'info', retentionDays: 30 });
  assert.equal(loadLogSettings({ level: 'error' }, {}).level, 'error');
  assert.equal(loadLogSettings({ level: 'error' }, { GATEWAY_LOG_LEVEL: 'Warning' }).level, 'warning');
  assert.throws(() => loadLogSettings({ level: 'debug' }, {}), /log level/);
  assert.throws(() => loadLogSettings({ retentionDays: 0 }, {}), /retentionDays/);
});

test('errorStack: causes and AggregateError members, secrets masked, length capped', () => {
  const { errorStack } = require('../src/logger');
  const refused = Object.assign(new AggregateError([new Error('connect ECONNREFUSED ::1:443'), new Error('connect ECONNREFUSED 127.0.0.1:443')]), { code: 'ECONNREFUSED' });
  const text = errorStack(new TypeError('fetch failed Password=hunter2; api_hc: abc123', { cause: refused }));
  assert.match(text, /^TypeError: fetch failed Password=\*\*\*; api_hc: \*\*\*/);
  assert.match(text, /Caused by: AggregateError/);
  assert.match(text, /Member: Error: connect ECONNREFUSED 127\.0\.0\.1:443/);
  assert.doesNotMatch(text, /hunter2|abc123/);
  assert.ok(errorStack(new Error('x'.repeat(10000))).length < 4100);
  assert.equal(errorStack('plain text'), 'plain text');
});
