// Checks everything the gateway relies on: config.json, environment variables, the logs folder, the port,
// the BPPS target (DNS, TLS, HTTP) and, in mock mode, data/mock. Run: npm run check:connectivity
const dns = require('dns').promises;
const fs = require('fs');
const net = require('net');
const path = require('path');
const { loadLogSettings } = require('./logger');
const { loadMockData } = require('./mockBpps');

const TARGET_TIMEOUT_MS = 10000;
const MAX_CLOCK_SKEW_SECONDS = 60;
const ENV_OVERRIDES = ['GATEWAY_MOCK', 'GATEWAY_LOG_LEVEL', 'GATEWAY_TRACE', 'NODE_EXTRA_CA_CERTS', 'HTTPS_PROXY', 'HTTP_PROXY'];

const result = (name, status, detail) => ({ name, status, detail });

function isMockMode(config, env, argv = []) {
  return argv.includes('--mock') || env.GATEWAY_MOCK === 'true' || (config.mock != null && config.mock.enabled === true);
}

/** Same rules as src/server.js; returns the problems found, or an empty list. */
function configProblems(config) {
  const problems = [];
  const port = Number(config.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) problems.push('port must be an integer from 1 to 65535');
  const offset = config.timeOffsetSeconds;
  if (offset != null && offset !== 'auto' && !Number.isInteger(offset)) problems.push('timeOffsetSeconds must be "auto" or an integer');
  const timeout = config.requestTimeoutMs == null ? 0 : Number(config.requestTimeoutMs);
  if (!Number.isInteger(timeout) || timeout < 0) problems.push('requestTimeoutMs must be an integer, 0 or more');
  try {
    const url = new URL(String(config.targetDomain || '').trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') problems.push('targetDomain must use http or https');
  } catch {
    problems.push('targetDomain must be an absolute URL');
  }
  if (config.apis == null || typeof config.apis !== 'object' || Object.keys(config.apis).length === 0) {
    problems.push('apis must map each endpoint path to { apiId, secretEnv }');
  } else {
    for (const [name, entry] of Object.entries(config.apis)) {
      if (!entry || !String(entry.apiId || '').trim() || !String(entry.secretEnv || '').trim()) problems.push(`apis.${name} must set apiId and secretEnv`);
    }
  }
  try {
    loadLogSettings(config.log, {});
  } catch (err) {
    problems.push(err.message);
  }
  return problems;
}

function checkConfig(config) {
  const problems = configProblems(config);
  return result('config.json', problems.length ? 'fail' : 'ok', problems.length ? problems.join('; ') : `port ${config.port}, target ${config.targetDomain}`);
}

/** One result per secret variable named in apis, plus the optional overrides that are set. Values are never shown. */
function checkEnvironment(config, env, mock) {
  const secretVars = [...new Set(Object.values(config.apis || {}).map((entry) => String((entry && entry.secretEnv) || '').trim()).filter(Boolean))];
  const results = secretVars.map((name) => {
    if (env[name]) return result(`env ${name}`, 'ok', `set (${env[name].length} characters)`);
    return result(`env ${name}`, mock ? 'warn' : 'fail', mock ? 'not set; not needed in mock mode' : 'not set; the gateway will not start');
  });
  const overrides = ENV_OVERRIDES.filter((name) => env[name]).map((name) => `${name}=${name.startsWith('HTTP') ? '(set)' : env[name]}`);
  results.push(result('env overrides', 'ok', overrides.length ? overrides.join(', ') : 'none set'));
  return results;
}

function checkWritableDir(name, dir) {
  const probe = path.join(dir, `.check-${process.pid}.tmp`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return result(name, 'ok', `${dir} is writable`);
  } catch (err) {
    return result(name, 'fail', `${dir}: ${err.code || err.message}`);
  }
}

function checkPort(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', (err) => resolve(err.code === 'EADDRINUSE'
      ? result(`port ${port}`, 'warn', 'in use: a gateway is already running here, or another program has the port')
      : result(`port ${port}`, 'fail', err.code || err.message)));
    server.listen(port, () => server.close(() => resolve(result(`port ${port}`, 'ok', 'free'))));
  });
}

function errorDetail(err) {
  const cause = err && err.cause;
  const code = (cause && cause.code) || (err && err.code) || (err && err.name);
  const message = (cause && cause.message) || (err && err.message) || String(err);
  return code && !message.includes(code) ? `${code}: ${message}` : message;
}

async function checkDns(hostname) {
  if (net.isIP(hostname)) return result(`dns ${hostname}`, 'ok', 'IP address, no lookup needed');
  try {
    const addresses = await dns.lookup(hostname, { all: true });
    return result(`dns ${hostname}`, 'ok', addresses.map((entry) => entry.address).join(', '));
  } catch (err) {
    return result(`dns ${hostname}`, 'fail', errorDetail(err));
  }
}

/** Any HTTP answer proves the network, proxy and TLS path; the status itself does not matter here. */
async function checkTarget(targetDomain, { timeOffsetSeconds, timeoutMs = TARGET_TIMEOUT_MS } = {}) {
  const origin = new URL(targetDomain).origin;
  const started = Date.now();
  let response;
  try {
    response = await fetch(origin, { method: 'HEAD', signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    return [result(`reach ${origin}`, 'fail', errorDetail(err))];
  }
  const results = [result(`reach ${origin}`, 'ok', `HTTP ${response.status} in ${Date.now() - started} ms`)];
  const serverMs = Date.parse(response.headers.get('date') || '');
  if (Number.isNaN(serverMs)) {
    results.push(result('server clock', 'warn', 'no Date header; the gateway will sign with this machine\'s clock'));
  } else {
    const skew = Math.round((serverMs - Date.now()) / 1000);
    const drift = Math.abs(skew) > MAX_CLOCK_SKEW_SECONDS && timeOffsetSeconds !== 'auto' && timeOffsetSeconds != null;
    results.push(result('server clock', drift ? 'warn' : 'ok', `BPPS is ${skew}s from this machine${drift ? '; set timeOffsetSeconds to "auto"' : ''}`));
  }
  return results;
}

function checkMockData(dataDir) {
  let data;
  try {
    data = loadMockData(dataDir);
  } catch (err) {
    return [result('mock data', 'fail', `${err.message}; run npm run mock:prepare`)];
  }
  const missing = [...data.files.entries()].filter(([, file]) => !fs.existsSync(file)).map(([id, file]) => `${id} ${path.relative(dataDir, file)}`);
  return [result('mock data', missing.length ? 'fail' : 'ok', missing.length
    ? `${missing.length} file(s) missing, run npm run mock:prepare: ${missing.join('; ')}`
    : `${data.cases.length} cases, ${data.files.size} files`)];
}

function checkTar(tarPath) {
  return fs.existsSync(tarPath)
    ? result('tar for mock:prepare', 'ok', tarPath)
    : result('tar for mock:prepare', 'warn', `${tarPath} not found; npm run mock:prepare cannot unpack ZIPs`);
}

async function runChecks({ config, env, argv = [], rootDir, tarPath }) {
  const results = [checkConfig(config)];
  if (results[0].status === 'fail') return results;
  const mock = isMockMode(config, env, argv);
  results.push(result('mode', 'ok', mock ? 'mock (answers from data/mock)' : `proxy to ${config.targetDomain}`));
  results.push(...checkEnvironment(config, env, mock));
  results.push(checkWritableDir('logs folder', path.join(rootDir, 'logs')));
  results.push(await checkPort(Number(config.port)));
  if (mock) {
    results.push(...checkMockData(path.join(rootDir, 'data')));
    if (tarPath) results.push(checkTar(tarPath));
    return results;
  }
  const dnsResult = await checkDns(new URL(config.targetDomain).hostname);
  results.push(dnsResult);
  if (dnsResult.status !== 'fail') results.push(...await checkTarget(config.targetDomain, { timeOffsetSeconds: config.timeOffsetSeconds }));
  return results;
}

module.exports = {
  checkConfig,
  checkEnvironment,
  checkMockData,
  checkPort,
  checkTarget,
  checkWritableDir,
  isMockMode,
  runChecks,
};
