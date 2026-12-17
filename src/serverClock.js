const AUTO = 'auto';
const CALIBRATE_TIMEOUT_MS = 10000;
// The Date header is truncated to whole seconds, so the server's real time is up to 1s later.
const DATE_HEADER_MIDPOINT_MS = 500;

function skewFromResponse(response) {
  const serverMs = Date.parse(response.headers.get('date') || '');
  if (Number.isNaN(serverMs)) {
    return null;
  }
  return Math.round((serverMs + DATE_HEADER_MIDPOINT_MS - Date.now()) / 1000);
}

function createServerClock(configuredOffset) {
  const isAuto = configuredOffset === AUTO;
  let offset = isAuto ? 0 : configuredOffset;

  function syncFromResponse(response) {
    const skew = skewFromResponse(response);
    if (skew != null && isAuto) {
      offset = skew;
    }
    return skew;
  }

  async function calibrate(url) {
    if (!isAuto) {
      return null;
    }
    const response = await fetch(url, {
      method: 'HEAD',
      signal: AbortSignal.timeout(CALIBRATE_TIMEOUT_MS),
    });
    return syncFromResponse(response);
  }

  return {
    isAuto,
    offsetSeconds: () => offset,
    syncFromResponse,
    calibrate,
  };
}

module.exports = {
  AUTO,
  createServerClock,
};
