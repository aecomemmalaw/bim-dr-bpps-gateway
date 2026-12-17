function normalizePath(value) {
  return String(value).trim().replace(/^\/+|\/+$/g, '');
}

// requireSecrets: false in mock mode, where nothing is signed or forwarded.
function loadApis(apis, env, { requireSecrets = true } = {}) {
  if (apis == null || typeof apis !== 'object' || Array.isArray(apis) || Object.keys(apis).length === 0) {
    throw new Error('config.json apis must map each endpoint path to { apiId, secretEnv }');
  }

  const registry = new Map();
  const missingSecrets = [];
  for (const [rawPath, entry] of Object.entries(apis)) {
    const apiPath = normalizePath(rawPath);
    const apiId = entry && typeof entry.apiId === 'string' ? entry.apiId.trim() : '';
    const secretEnv = entry && typeof entry.secretEnv === 'string' ? entry.secretEnv.trim() : '';
    if (apiPath === '' || apiId === '' || secretEnv === '') {
      throw new Error(`config.json apis.${rawPath} must set a path, apiId and secretEnv`);
    }
    const secret = env[secretEnv];
    if (typeof secret !== 'string' || secret === '') {
      if (requireSecrets) {
        missingSecrets.push(secretEnv);
        continue;
      }
    }
    registry.set(apiPath, { path: apiPath, apiId, secret: secret || '' });
  }

  if (missingSecrets.length > 0) {
    throw new Error(`Set these environment variables: ${[...new Set(missingSecrets)].join(', ')}`);
  }
  return registry;
}

function findApi(registry, requestPath) {
  const pathname = new URL(requestPath, 'http://gateway').pathname;
  return registry.get(normalizePath(pathname)) || null;
}

module.exports = {
  findApi,
  loadApis,
};
