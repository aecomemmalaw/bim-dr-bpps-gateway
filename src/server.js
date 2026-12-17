const fs = require('fs');
const path = require('path');
const express = require('express');
const swaggerUi = require('swagger-ui-express');
const { registerHashCode } = require('./authenticator');
const { findApi, loadApis } = require('./apiRegistry');
const { buildCurlCommand } = require('./curlCommand');
const { buildOpenApiSpec } = require('./openapi');
const { AUTO, createServerClock } = require('./serverClock');
const { createMockHandler } = require('./mockBpps');
const { createRequestTrace } = require('./requestTrace');
const { createLogger, errorStack, loadLogSettings } = require('./logger');
const config = require('../config.json');

// Log first, so a bad setting or a port already in use at startup is written to the log file too.
const LOG_DIR = path.join(__dirname, '..', 'logs');
const logger = createLogger({ dir: LOG_DIR, ...loadLogSettings(config.log) });
process.on('uncaughtException', (err) => {
  logger.error(`gateway stopped: ${exceptionStack(err) || err}`);
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  logger.error(`unhandled promise rejection: ${exceptionStack(reason) || reason}`);
});

const PORT = Number(config.port);
const TIME_OFFSET = config.timeOffsetSeconds == null ? AUTO : config.timeOffsetSeconds;
const REQUEST_TIMEOUT_MS = config.requestTimeoutMs == null ? 120000 : Number(config.requestTimeoutMs);
const configuredTarget = typeof config.targetDomain === 'string' ? config.targetDomain.trim() : '';
const TARGET_DOMAIN = configuredTarget === '' ? '' : (configuredTarget.endsWith('/') ? configuredTarget : `${configuredTarget}/`);

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  throw new Error('config.json port must be an integer from 1 to 65535');
}
if (TIME_OFFSET !== AUTO && !Number.isInteger(TIME_OFFSET)) {
  throw new Error('config.json timeOffsetSeconds must be "auto" or an integer number of seconds');
}
if (!Number.isInteger(REQUEST_TIMEOUT_MS) || REQUEST_TIMEOUT_MS < 0) {
  throw new Error('config.json requestTimeoutMs must be an integer number of milliseconds, or 0 for no limit');
}
if (TARGET_DOMAIN === '') {
  throw new Error('config.json must set a non-empty targetDomain');
}

let targetOrigin;
try {
  targetOrigin = new URL(TARGET_DOMAIN);
} catch {
  throw new Error('config.json targetDomain must be an absolute URL');
}
if (targetOrigin.protocol !== 'http:' && targetOrigin.protocol !== 'https:') {
  throw new Error('config.json targetDomain must use http or https');
}

// Mock mode serves data/mock instead of forwarding to BPPS (see README "Mock mode").
const MOCK = process.env.GATEWAY_MOCK === 'true' || (config.mock != null && config.mock.enabled === true);
const apis = loadApis(config.apis, process.env, { requireSecrets: !MOCK });
const serverClock = createServerClock(TIME_OFFSET);

function buildTargetUrl(originalUrl) {
  const relativePath = originalUrl.startsWith('/') ? originalUrl.slice(1) : originalUrl;
  return new URL(relativePath, TARGET_DOMAIN);
}

function signHeaders(headers, api) {
  headers.API_ID = api.apiId;
  registerHashCode(headers, api.apiId, api.secret, serverClock.offsetSeconds());
}

function sendUnknownApi(res) {
  res.status(404).type('text/plain').send(`Unknown endpoint. Configured: ${[...apis.keys()].join(', ')}`);
}

const trafficLogPath = path.join(__dirname, '..', 'logs', 'traffic.log');

// Stack with causes and AggregateError members, secrets masked (see src/logger.js).
function exceptionStack(err) {
  return errorStack(err);
}

function appendTrafficLog(line) {
  fs.mkdirSync(path.dirname(trafficLogPath), { recursive: true });
  fs.appendFileSync(trafficLogPath, `${line}\n`);
}

// The signed curl command goes to traffic.log only; the request trace line covers the console.
function logCurl(curl) {
  try {
    appendTrafficLog(curl);
  } catch (logErr) {
    logger.error(`traffic.log: ${logErr.message}`);
  }
}

function logTraffic(targetUrl, body, result) {
  const entry = {
    time: new Date().toISOString(),
    target: targetUrl ? targetUrl.href : '',
    body: Buffer.isBuffer(body) ? body.toString('utf8') : '',
    status: result.status,
    result: result.body,
    elapsedMs: result.elapsedMs,
  };
  if (result.clockSkewSeconds != null) {
    entry.serverClockSkewSeconds = result.clockSkewSeconds;
    entry.timeOffsetSecondsUsed = result.timeOffsetSecondsUsed;
  }
  if (result.stack) {
    entry.stack = result.stack;
  }
  appendTrafficLog(JSON.stringify(entry));
}

const PASSTHROUGH_RESPONSE_HEADERS = ['content-type', 'content-disposition'];

function sendUpstream(res, status, responseBody, upstreamHeaders) {
  res.status(status);
  for (const name of PASSTHROUGH_RESPONSE_HEADERS) {
    const value = upstreamHeaders.get(name);
    if (value) {
      res.set(name, value);
    }
  }
  res.end(responseBody);
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

// Binary bodies (e.g. application/octet-stream files) are summarised instead of
// being written to the log as mangled UTF-8. Text mislabelled as octet-stream is still logged.
function bodyForLog(buffer, contentType) {
  try {
    const text = utf8Decoder.decode(buffer);
    if (!text.includes('\u0000')) {
      return text;
    }
  } catch {
    // not valid UTF-8, treat as binary
  }
  return `[binary ${buffer.length} bytes, ${contentType || 'no content-type'}]`;
}

const app = express();

// Trace: one log line per request (see src/requestTrace.js). Off with "trace": { "enabled": false } or GATEWAY_TRACE=false.
const traceConfig = config.trace || {};
const TRACE = process.env.GATEWAY_TRACE !== 'false' && traceConfig.enabled !== false;
if (TRACE) {
  app.use(createRequestTrace({
    logger,
    maxBodyChars: Number.isInteger(traceConfig.maxBodyChars) ? traceConfig.maxBodyChars : 500,
    mock: MOCK,
  }));
}
app.use('/docs', swaggerUi.serve, swaggerUi.setup(buildOpenApiSpec(PORT, MOCK ? 'MOCK data/mock/' : TARGET_DOMAIN, apis), {
  customSiteTitle: 'Authen Gateway',
}));

const CURL_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']);
const DEFAULT_CONTENT_TYPE = 'application/json';

app.post('/curl', express.json({ limit: '10mb' }), (req, res) => {
  const payload = req.body && typeof req.body === 'object' ? req.body : {};
  const method = typeof payload.method === 'string' && payload.method.trim() !== ''
    ? payload.method.trim().toUpperCase()
    : 'POST';
  if (!CURL_METHODS.has(method)) {
    res.status(400).type('text/plain').send('method must be GET, POST, PUT, PATCH, DELETE, or HEAD');
    return;
  }

  const requestPath = typeof payload.path === 'string' ? payload.path.trim() : '';
  if (requestPath === '') {
    res.status(400).type('text/plain').send('path is required');
    return;
  }

  const originalUrl = requestPath.startsWith('/') ? requestPath : `/${requestPath}`;
  const api = findApi(apis, originalUrl);
  if (api == null) {
    sendUnknownApi(res);
    return;
  }

  const contentType = typeof payload.contentType === 'string' ? payload.contentType.trim() : '';
  const body = payload.body == null
    ? ''
    : (typeof payload.body === 'string' ? payload.body : JSON.stringify(payload.body));
  const targetUrl = buildTargetUrl(originalUrl);
  const headers = {};
  if (contentType !== '' || body !== '') {
    headers['Content-Type'] = contentType === '' ? DEFAULT_CONTENT_TYPE : contentType;
  }
  signHeaders(headers, api);
  res.json({
    curl: buildCurlCommand({
      method,
      url: targetUrl.href,
      headers,
      body,
    }),
  });
});

app.use(express.raw({ type: () => true, limit: '10mb' }));

const HOP_BY_HOP = new Set([
  'host',
  'connection',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'upgrade',
  'te',
  'trailer',
  'content-length',
  'api_id',
  'api_hc',
  'api_time',
  // Caller run and job IDs are for this gateway's log only; they are not sent on to BPPS.
  'x-correlation-id',
  'x-job-id',
]);

function forwardHeaders(incoming) {
  const headers = {};
  for (const [name, value] of Object.entries(incoming)) {
    if (HOP_BY_HOP.has(name)) {
      continue;
    }
    if (Array.isArray(value)) {
      headers[name] = value.join(', ');
    } else if (value != null && value !== '') {
      headers[name] = value;
    }
  }
  return headers;
}

if (MOCK) {
  app.use(createMockHandler({
    dataDir: path.join(__dirname, '..', 'data'),
    apiPaths: new Set(apis.keys()),
    onUnexpectedError: (err, route) => logger.error(`mock /${route} failed: ${exceptionStack(err)}`),
    log: (entry) => {
      try {
        appendTrafficLog(JSON.stringify({ time: new Date().toISOString(), mock: true, ...entry }));
      } catch (logErr) {
        logger.error(`traffic.log: ${logErr.message}`);
      }
    },
  }));
}

app.use(async (req, res) => {
  let targetUrl;
  let body;
  let started;
  try {
    const api = findApi(apis, req.originalUrl);
    if (api == null) {
      sendUnknownApi(res);
      return;
    }

    targetUrl = buildTargetUrl(req.originalUrl);
    const headers = forwardHeaders(req.headers);
    const timeOffsetSecondsUsed = serverClock.offsetSeconds();
    signHeaders(headers, api);

    const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
    body = Buffer.isBuffer(req.body) && req.body.length > 0 ? req.body : undefined;
    if (hasBody && body && headers['content-type'] == null) {
      headers['content-type'] = DEFAULT_CONTENT_TYPE;
    }
    logCurl(buildCurlCommand({
      method: req.method,
      url: targetUrl.href,
      headers,
      body: body ? body.toString('utf8') : '',
    }));
    started = Date.now();

    const response = await fetch(targetUrl, {
      method: req.method,
      headers,
      body: hasBody ? body : undefined,
      signal: REQUEST_TIMEOUT_MS > 0 ? AbortSignal.timeout(REQUEST_TIMEOUT_MS) : undefined,
    });
    const clockSkewSeconds = serverClock.syncFromResponse(response);
    const responseBody = Buffer.from(await response.arrayBuffer());
    sendUpstream(res, response.status, responseBody, response.headers);
    try {
      logTraffic(targetUrl, body, {
        status: response.status,
        body: bodyForLog(responseBody, response.headers.get('content-type')),
        elapsedMs: Date.now() - started,
        clockSkewSeconds,
        timeOffsetSecondsUsed,
      });
    } catch (logErr) {
      logger.error(`traffic.log: ${logErr.message}`);
    }
  } catch (err) {
    logTraffic(targetUrl, body, {
      status: 502,
      body: err && err.message ? err.message : String(err),
      stack: exceptionStack(err),
      elapsedMs: started == null ? undefined : Date.now() - started,
    });
    // The request line logs the 502; this line says why, with the stack of the network error.
    logger.error(`${req.method} ${targetUrl ? targetUrl.href : req.originalUrl} failed: ${exceptionStack(err)}`);
    if (!res.headersSent) {
      res.status(502).type('text/plain').send(err && err.message ? err.message : String(err));
    }
  }
});

async function calibrateServerClock() {
  try {
    const skew = await serverClock.calibrate(targetOrigin.origin);
    if (serverClock.isAuto) {
      logger.info(skew == null
        ? 'server clock: no Date header, using this machine\'s clock'
        : `server clock: this machine is ${-skew}s ahead of ${targetOrigin.host}; offset ${skew}s applied`);
    }
  } catch (err) {
    logger.warn(`server clock: calibration failed; it will sync from the first response. ${exceptionStack(err)}`);
  }
}

const server = app.listen(PORT, () => {
  if (MOCK) {
    logger.info(`MOCK mode on http://localhost:${PORT}: responses come from data/mock, nothing is forwarded to ${TARGET_DOMAIN}`);
  } else {
    logger.info(`proxy listening on http://localhost:${PORT} -> ${TARGET_DOMAIN}`);
  }
  logger.info(`endpoints: ${[...apis.values()].map((api) => `/${api.path} (${api.apiId})`).join(', ')}`);
  if (!MOCK) {
    calibrateServerClock();
  }
});
server.on('error', (err) => {
  logger.error(err.code === 'EADDRINUSE'
    ? `port ${PORT} is already in use: another gateway is running, or change "port" in config.json`
    : `gateway could not start: ${exceptionStack(err) || err}`);
  process.exit(1);
});
