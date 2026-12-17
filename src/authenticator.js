const crypto = require('crypto');

function generateHashcode(singleStr) {
  return crypto.createHash('sha256').update(singleStr, 'utf8').digest('hex');
}

function registerHashCode(headers, apiID, secret, timeOffsetSeconds = 0) {
  const unixTime = (Math.floor(Date.now() / 1000) + timeOffsetSeconds).toString();
  const singleStr = apiID + secret + unixTime;
  headers.API_HC = generateHashcode(singleStr);
  headers.API_TIME = unixTime;
}

function headerValue(headers, name) {
  const value = headers[name];
  if (value == null || value === '') {
    return null;
  }
  return Array.isArray(value) ? value[0] : value;
}

function validateHashCode(headers, apiID, secret) {
  const apihc = headerValue(headers, 'api_hc');
  if (apihc == null) {
    throw new Error('Invalid hash code');
  }

  const apiTime = headerValue(headers, 'api_time');
  if (apiTime == null) {
    throw new Error('Invalid timestamp');
  }

  const unixTime = Math.floor(Date.now() / 1000);
  const singleStr = apiID + secret + apiTime;
  if (apihc !== generateHashcode(singleStr)) {
    throw new Error('Invalid hash code');
  }

  const parsedTime = Number(apiTime);
  if (!Number.isFinite(parsedTime)) {
    throw new Error('Invalid timestamp');
  }

  if ((unixTime - parsedTime) > 30) {
    throw new Error('Invalid timestamp');
  }
}

module.exports = {
  registerHashCode,
  validateHashCode,
};
