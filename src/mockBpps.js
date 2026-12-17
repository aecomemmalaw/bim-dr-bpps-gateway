// Mock BPPS responses for local development (config.json "mock": { "enabled": true } or GATEWAY_MOCK=true).
// Serves the configured API paths from data/mock instead of forwarding them:
//   getcases      -> data/mock/cases.json, filtered by caseID and/or the reply-date window (Hong Kong dates)
//   filesretrieve -> the file mapped to fileID in data/mock/files.json, as application/octet-stream
//   updatecases   -> accepted and logged; nothing is stored
const fs = require('fs');
const path = require('path');

const HK_OFFSET_MS = 8 * 3600 * 1000;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

class MockError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** @returns {{ cases: object[], files: Map<number, string> }} */
function loadMockData(dataDir) {
  const cases = readJson(path.join(dataDir, 'mock', 'cases.json'));
  if (!Array.isArray(cases)) throw new Error('data/mock/cases.json must be an array of getcases records');
  const files = new Map();
  for (const [key, relativePath] of Object.entries(readJson(path.join(dataDir, 'mock', 'files.json')))) {
    if (key.startsWith('_')) continue;
    const resolved = path.resolve(dataDir, relativePath);
    const child = path.relative(dataDir, resolved);
    if (child.startsWith('..') || path.isAbsolute(child)) throw new Error(`data/mock/files.json ${key} must stay under data/`);
    files.set(Number(key), resolved);
  }
  return { cases, files };
}

/** Hong Kong calendar date (YYYY-MM-DD) of "2026-04-07" or an ISO timestamp such as 2026-04-07T00:00:00+08:00. */
function hongKongDate(value, field) {
  if (typeof value !== 'string' || value.trim() === '') throw new MockError(400, `${field} is required`);
  const text = value.trim();
  if (DATE_ONLY.test(text)) return text;
  const time = Date.parse(text);
  if (Number.isNaN(time)) throw new MockError(400, `${field} must be a date (YYYY-MM-DD) or an ISO 8601 timestamp`);
  return new Date(time + HK_OFFSET_MS).toISOString().slice(0, 10);
}

/** replydate is DD/MM/YYYY in the BPPS response. */
function replyDateIso(record) {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(record.replydate || ''));
  return match ? `${match[3]}-${match[2]}-${match[1]}` : null;
}

function parseBody(req) {
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) return {};
  try {
    const value = JSON.parse(req.body.toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // reported below
  }
  throw new MockError(400, 'Request body must be a JSON object');
}

function selectCases(cases, body) {
  const caseId = body.caseID ?? body['case-id']; // "case-id" is accepted as an alias of caseID
  const hasCase = caseId != null && caseId !== '';
  const hasWindow = body.startCaseReplyDate != null || body.endCaseReplyDate != null;
  if (!hasCase && !hasWindow) throw new MockError(400, 'Supply caseID, or startCaseReplyDate and endCaseReplyDate');
  let selected = cases;
  if (hasCase) selected = selected.filter((record) => String(record.caseid) === String(caseId));
  if (hasWindow) {
    const start = hongKongDate(body.startCaseReplyDate, 'startCaseReplyDate');
    const end = hongKongDate(body.endCaseReplyDate, 'endCaseReplyDate');
    if (start > end) throw new MockError(400, 'startCaseReplyDate must not be after endCaseReplyDate');
    selected = selected.filter((record) => {
      const reply = replyDateIso(record);
      return reply !== null && reply >= start && reply <= end;
    });
  }
  return selected;
}

function contentDisposition(filename) {
  const ascii = filename.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

function attachmentName(cases, fileId) {
  for (const record of cases) {
    const match = (record.attachment || []).find((item) => Number(item.fileID) === fileId);
    if (match) return match.filename;
  }
  return null;
}

function sendFile(res, cases, files, body, log) {
  const fileId = Number(body.fileID);
  if (!Number.isInteger(fileId) || fileId < 1) throw new MockError(400, 'fileID must be a positive integer');
  const filePath = files.get(fileId);
  const filename = attachmentName(cases, fileId);
  if (!filePath || !filename) throw new MockError(404, `File ID ${fileId} not found${filename === '' || filename === null ? ' (attachment has no filename)' : ''}`);
  let size;
  try {
    size = fs.statSync(filePath).size;
  } catch {
    throw new MockError(500, `Mock file for ${fileId} is missing (${path.basename(filePath)}); run npm run mock:prepare`);
  }
  res.status(200).set({
    'content-type': 'application/octet-stream',
    'content-length': String(size),
    'content-disposition': contentDisposition(filename),
  });
  const stream = fs.createReadStream(filePath);
  stream.on('error', (err) => res.destroy(err));
  stream.pipe(res);
  log({ status: 200, result: `[mock file ${filename}, ${size} bytes]` });
}

/**
 * Express handler for the mock. `log(entry)` receives { status, result } for the traffic log.
 * @param {{ dataDir: string, apiPaths: Set<string>, log: (entry: object) => void,
 *           onUnexpectedError?: (err: Error, route: string) => void }} options
 */
function createMockHandler({ dataDir, apiPaths, log, onUnexpectedError = () => {} }) {
  const { cases, files } = loadMockData(dataDir);
  return (req, res) => {
    const route = new URL(req.originalUrl, 'http://gateway').pathname.replace(/^\/+|\/+$/g, '');
    const requestLog = (entry) => log({ route, body: Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '', ...entry });
    try {
      if (!apiPaths.has(route)) throw new MockError(404, `Unknown endpoint. Configured: ${[...apiPaths].join(', ')}`);
      if (req.method !== 'POST') throw new MockError(405, 'Use POST');
      const body = parseBody(req);
      if (route === 'getcases') {
        const selected = selectCases(cases, body);
        res.status(200).json(selected);
        requestLog({ status: 200, result: `[mock ${selected.length} cases: ${selected.map((record) => record.caseid).join(', ')}]` });
        return;
      }
      if (route === 'filesretrieve') {
        sendFile(res, cases, files, body, requestLog);
        return;
      }
      const result = { status: '200', message: 'Mock: update accepted (not stored)' };
      res.status(200).json(result);
      requestLog({ status: 200, result: JSON.stringify(result) });
    } catch (err) {
      const status = err instanceof MockError ? err.status : 500;
      const message = err && err.message ? err.message : String(err);
      res.status(status).json({ status: String(status), message });
      // Expected refusals (400/404/405, missing mock file) stay one line; anything else gets its stack.
      const unexpected = !(err instanceof MockError);
      if (unexpected) onUnexpectedError(err, route);
      requestLog({ status, result: message, ...(unexpected && err && err.stack ? { stack: err.stack } : {}) });
    }
  };
}

module.exports = { createMockHandler, hongKongDate, loadMockData, selectCases };
