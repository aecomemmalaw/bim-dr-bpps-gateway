const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  checkConfig, checkEnvironment, checkMockData, checkPort, checkTarget, checkWritableDir, isMockMode, runChecks,
} = require('../src/connectivityCheck');

const baseConfig = {
  targetDomain: 'https://bpps.example/api/',
  port: 41223,
  apis: { getcases: { apiId: 'API-1', secretEnv: 'SECRET_A' }, filesretrieve: { apiId: 'API-3', secretEnv: 'SECRET_A' } },
};

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'gw-check-'));
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

test('a valid config passes and a broken one lists every problem', () => {
  assert.equal(checkConfig(baseConfig).status, 'ok');
  const broken = checkConfig({ ...baseConfig, port: 0, targetDomain: 'ftp://x', apis: { getcases: { apiId: '' } } });
  assert.equal(broken.status, 'fail');
  assert.match(broken.detail, /port/);
  assert.match(broken.detail, /http or https/);
  assert.match(broken.detail, /apis\.getcases/);
});

test('mock mode comes from --mock, GATEWAY_MOCK or config', () => {
  assert.equal(isMockMode(baseConfig, {}, []), false);
  assert.equal(isMockMode(baseConfig, {}, ['--mock']), true);
  assert.equal(isMockMode(baseConfig, { GATEWAY_MOCK: 'true' }), true);
  assert.equal(isMockMode({ ...baseConfig, mock: { enabled: true } }, {}), true);
});

test('a missing secret fails in proxy mode, warns in mock mode, and values are never shown', () => {
  const [missing] = checkEnvironment(baseConfig, {}, false);
  assert.deepEqual([missing.name, missing.status], ['env SECRET_A', 'fail']);
  assert.equal(checkEnvironment(baseConfig, {}, true)[0].status, 'warn');
  const set = checkEnvironment(baseConfig, { SECRET_A: 'top-secret', HTTPS_PROXY: 'http://user:pw@proxy' }, false);
  assert.equal(set.length, 2, 'a secret shared by two APIs is checked once');
  assert.equal(set[0].status, 'ok');
  assert.doesNotMatch(JSON.stringify(set), /top-secret|user:pw/);
});

test('the logs folder must be writable', () => {
  const dir = path.join(tempDir(), 'logs');
  assert.equal(checkWritableDir('logs', dir).status, 'ok');
  const file = path.join(tempDir(), 'not-a-folder');
  fs.writeFileSync(file, '');
  assert.equal(checkWritableDir('logs', file).status, 'fail');
});

test('a port in use is a warning, a free port is ok', async () => {
  const server = net.createServer();
  const port = await new Promise((resolve) => server.listen(0, () => resolve(server.address().port)));
  try {
    assert.equal((await checkPort(port)).status, 'warn');
  } finally {
    server.close();
  }
  assert.equal((await checkPort(port)).status, 'ok');
});

test('the target is reached and its clock compared', async () => {
  const server = http.createServer((req, res) => res.writeHead(404, { Date: new Date(Date.now() + 120000).toUTCString() }).end());
  const port = await listen(server);
  try {
    const [reach, clock] = await checkTarget(`http://127.0.0.1:${port}/api/`, { timeOffsetSeconds: 0 });
    assert.equal(reach.status, 'ok');
    assert.match(reach.detail, /HTTP 404/);
    assert.equal(clock.status, 'warn', 'a fixed offset with 2 minutes of drift is a warning');
    const [, autoClock] = await checkTarget(`http://127.0.0.1:${port}/`, { timeOffsetSeconds: 'auto' });
    assert.equal(autoClock.status, 'ok');
  } finally {
    server.close();
  }
});

test('an unreachable target fails with the network error code', async () => {
  const server = net.createServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  const [reach] = await checkTarget(`http://127.0.0.1:${port}/`, { timeoutMs: 3000 });
  assert.equal(reach.status, 'fail');
  assert.match(reach.detail, /ECONNREFUSED/);
});

test('mock data fails when a mapped file is missing', () => {
  const dataDir = tempDir();
  fs.mkdirSync(path.join(dataDir, 'mock'));
  fs.writeFileSync(path.join(dataDir, 'mock', 'cases.json'), '[{"caseid":"1"}]');
  fs.writeFileSync(path.join(dataDir, 'mock', 'files.json'), '{"_comment":"x","101":"a.ifc"}');
  const [missing] = checkMockData(dataDir);
  assert.equal(missing.status, 'fail');
  assert.match(missing.detail, /101 a\.ifc/);
  fs.writeFileSync(path.join(dataDir, 'a.ifc'), '');
  assert.equal(checkMockData(dataDir)[0].status, 'ok');
  assert.match(checkMockData(path.join(dataDir, 'nothing'))[0].detail, /mock:prepare/);
});

test('runChecks stops after a config failure and skips the network in mock mode', async () => {
  const broken = await runChecks({ config: { ...baseConfig, port: 'x' }, env: {}, rootDir: tempDir() });
  assert.deepEqual(broken.map((entry) => entry.status), ['fail']);
  const rootDir = tempDir();
  const results = await runChecks({ config: { ...baseConfig, port: 41001 }, env: {}, argv: ['--mock'], rootDir });
  const names = results.map((entry) => entry.name);
  assert.ok(names.includes('mock data'));
  assert.ok(!names.some((name) => name.startsWith('dns') || name.startsWith('reach')));
});
