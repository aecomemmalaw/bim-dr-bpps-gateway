// Gateway log: info < warning < error. Each line goes to the console and to logs/gateway-YYYY-MM-DD.log
// (local date), so a gateway started at boot without a console still leaves a record. Lines below the
// configured level are dropped; files older than retentionDays are removed at startup.
// A log file problem is reported once on the console and never stops the gateway.
const fs = require('fs');
const path = require('path');

const LEVELS = ['info', 'warning', 'error'];
const FILE_PATTERN = /^gateway-\d{4}-\d{2}-\d{2}\.log$/;
const DAY_MS = 24 * 3600 * 1000;

function localDate(date) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** @returns {{ level: string, retentionDays: number }} */
function loadLogSettings(logConfig = {}, env = process.env) {
  const level = String(env.GATEWAY_LOG_LEVEL || logConfig.level || 'info').trim().toLowerCase();
  if (!LEVELS.includes(level)) throw new Error(`log level must be one of ${LEVELS.join(', ')}`);
  const retentionDays = logConfig.retentionDays == null ? 30 : Number(logConfig.retentionDays);
  if (!Number.isInteger(retentionDays) || retentionDays < 1) throw new Error('config.json log.retentionDays must be a whole number of days, 1 or more');
  return { level, retentionDays };
}

function removeOldFiles(dir, retentionDays, now) {
  const cutoff = now.getTime() - retentionDays * DAY_MS;
  for (const name of fs.readdirSync(dir)) {
    if (!FILE_PATTERN.test(name)) continue;
    const file = path.join(dir, name);
    if (fs.statSync(file).mtimeMs < cutoff) fs.unlinkSync(file);
  }
}

/**
 * @param {{ dir: string, level: string, retentionDays: number, now?: () => Date,
 *           out?: (line: string) => void, err?: (line: string) => void }} options
 * @returns {{ info: (message: string) => void, warn: (message: string) => void, error: (message: string) => void }}
 */
function createLogger({ dir, level, retentionDays, now = () => new Date(), out = console.log, err = console.error }) {
  const minimum = LEVELS.indexOf(level);
  let fileBroken = false;
  const reportFileProblem = (problem) => {
    if (fileBroken) return;
    fileBroken = true;
    err(`${now().toISOString()} ERROR   log file unavailable in ${dir}: ${problem.message}`);
  };
  try {
    fs.mkdirSync(dir, { recursive: true });
    removeOldFiles(dir, retentionDays, now());
  } catch (problem) {
    reportFileProblem(problem);
  }
  const write = (lineLevel, message) => {
    if (LEVELS.indexOf(lineLevel) < minimum) return;
    const time = now();
    const line = `${time.toISOString()} ${lineLevel.toUpperCase().padEnd(7)} ${message}`;
    (lineLevel === 'error' ? err : out)(line);
    if (fileBroken) return;
    try {
      fs.appendFileSync(path.join(dir, `gateway-${localDate(time)}.log`), `${line}\n`);
    } catch (problem) {
      reportFileProblem(problem);
    }
  };
  return {
    info: (message) => write('info', message),
    warn: (message) => write('warning', message),
    error: (message) => write('error', message),
  };
}

const MAX_STACK_CHARS = 4000;
const SECRET = /\b(password|pwd|secret|token|api_hc|authorization)(\s*[=:]\s*)("[^"]*"|'[^']*'|[^;\s,"']+)/gi;

/**
 * Stack of an error and its causes, including AggregateError members (e.g. each address tried by
 * ECONNREFUSED), with secrets masked and the length capped. Multi-line, for error lines only.
 */
function errorStack(error) {
  const parts = [];
  const seen = new Set();
  const visit = (item, label) => {
    if (item == null || seen.has(item) || parts.length >= 6) return;
    if (typeof item !== 'object') {
      parts.push(`${label}${String(item)}`);
      return;
    }
    seen.add(item);
    parts.push(`${label}${item.stack || `${item.name || 'Error'}: ${item.message}`}${item.code ? ` [${item.code}]` : ''}`);
    if (Array.isArray(item.errors)) item.errors.forEach((member) => visit(member, 'Member: '));
    visit(item.cause, 'Caused by: ');
  };
  visit(error, '');
  const text = parts.join('\n').replace(SECRET, '$1$2***');
  return text.length > MAX_STACK_CHARS ? `${text.slice(0, MAX_STACK_CHARS)}… (cut)` : text;
}

module.exports = { LEVELS, createLogger, errorStack, loadLogSettings };
