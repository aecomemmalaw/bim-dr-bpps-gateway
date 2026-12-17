// Request trace: one log line per call to the gateway, in proxy and mock mode. Level follows the status:
// info below 400, warning for 4xx, error for 5xx and for calls the caller abandoned. Shows the caller's run and
// job IDs (x-correlation-id, x-job-id), the request body and the start of a text response. Signing headers
// (API_ID, API_TIME, API_HC) are never written.
const SKIP = /^\/docs(\/|$)/;
const ID_PATTERN = /^[\w.:-]{1,128}$/;

function truncate(text, max) {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}… (${flat.length} chars)` : flat;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function requestBody(req, max) {
  if (Buffer.isBuffer(req.body)) return req.body.length === 0 ? '' : truncate(req.body.toString('utf8'), max);
  if (req.body && typeof req.body === 'object' && Object.keys(req.body).length > 0) return truncate(JSON.stringify(req.body), max);
  return '';
}

function isText(contentType) {
  return /json|text|xml/i.test(contentType || '');
}

/** Caller IDs, only when they look like IDs, so a header cannot inject text into the log. */
function callerIds(req) {
  const parts = [];
  for (const [header, label] of [['x-correlation-id', 'run'], ['x-job-id', 'job']]) {
    const value = req.get(header);
    if (value && ID_PATTERN.test(value)) parts.push(`${label}=${value}`);
  }
  return parts.length > 0 ? ` [${parts.join(' ')}]` : '';
}

/** Counts response bytes and keeps the first `max` bytes of the response for the trace line. */
function captureResponse(res, max) {
  const captured = { bytes: 0, preview: [], previewBytes: 0 };
  const keep = (chunk, encoding) => {
    if (chunk == null || typeof chunk === 'function') return;
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf8');
    captured.bytes += buffer.length;
    if (captured.previewBytes < max) {
      captured.preview.push(buffer.subarray(0, max - captured.previewBytes));
      captured.previewBytes += Math.min(buffer.length, max - captured.previewBytes);
    }
  };
  const write = res.write.bind(res);
  const end = res.end.bind(res);
  res.write = (chunk, encoding, callback) => {
    keep(chunk, encoding);
    return write(chunk, encoding, callback);
  };
  res.end = (chunk, encoding, callback) => {
    keep(chunk, encoding);
    return end(chunk, encoding, callback);
  };
  return captured;
}

/**
 * @param {{ logger: { info: Function, warn: Function, error: Function }, maxBodyChars?: number, mock: boolean }} options
 * @returns {(req: object, res: object, next: Function) => void} Express middleware
 */
function createRequestTrace({ logger, maxBodyChars = 500, mock }) {
  let sequence = 0;
  return (req, res, next) => {
    if (SKIP.test(req.path)) {
      next();
      return;
    }
    const id = ++sequence;
    const started = process.hrtime.bigint();
    const captured = captureResponse(res, maxBodyChars);
    let done = false;
    const finish = (abandoned) => {
      if (done) return;
      done = true;
      const ms = Number((process.hrtime.bigint() - started) / 1000000n);
      const contentType = String(res.getHeader('content-type') || '').split(';')[0];
      const body = requestBody(req, maxBodyChars);
      const preview = isText(contentType) && captured.preview.length > 0
        ? ` response=${truncate(Buffer.concat(captured.preview).toString('utf8'), maxBodyChars)}${captured.bytes > captured.previewBytes ? `… (${captured.bytes} bytes)` : ''}`
        : '';
      const outcome = abandoned ? `${res.statusCode} client closed before the response finished` : res.statusCode;
      const line = `#${id}${mock ? ' [mock]' : ''}${callerIds(req)} ${req.method} ${req.originalUrl}${body ? ` body=${body}` : ''}` +
        ` -> ${outcome} ${contentType || '-'} ${formatBytes(captured.bytes)} ${ms} ms${preview}`;
      if (abandoned || res.statusCode >= 500) logger.error(line);
      else if (res.statusCode >= 400) logger.warn(line);
      else logger.info(line);
    };
    res.on('finish', () => finish(false));
    res.on('close', () => finish(!res.writableFinished));
    next();
  };
}

module.exports = { createRequestTrace };
