function escapeNativeQuotes(value) {
  return String(value).replace(/(\\*)"/g, '$1$1\\"');
}

function powershellSingleQuote(value) {
  return `'${escapeNativeQuotes(value).replace(/'/g, "''")}'`;
}

const COMPRESSED_RESPONSE_HEADERS = new Set(['accept-encoding']);

function buildCurlCommand({ method, url, headers, body }) {
  const verb = method.toUpperCase();
  const parts = ['curl.exe', '-X', verb, powershellSingleQuote(url)];
  for (const [name, value] of Object.entries(headers)) {
    if (COMPRESSED_RESPONSE_HEADERS.has(name.toLowerCase())) {
      continue;
    }
    parts.push('-H', powershellSingleQuote(`${name}: ${value}`));
  }
  if (body != null && body !== '' && verb !== 'GET' && verb !== 'HEAD') {
    parts.push('--data-raw', powershellSingleQuote(body));
  }
  return parts.join(' ');
}

module.exports = { buildCurlCommand };
