// Prints one line per dependency of the gateway and exits 1 when any check fails.
// Run: npm run check:connectivity   (add -- --mock to check mock mode)
const fs = require('fs');
const path = require('path');
const { runChecks } = require('../src/connectivityCheck');

const ROOT = path.join(__dirname, '..');
const TAR = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/bsdtar';
const LABEL = { ok: 'OK  ', warn: 'WARN', fail: 'FAIL' };

async function main() {
  let config;
  try {
    config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  } catch (err) {
    process.stdout.write(`FAIL  config.json: ${err.message}\n`);
    return 1;
  }
  const results = await runChecks({ config, env: process.env, argv: process.argv.slice(2), rootDir: ROOT, tarPath: TAR });
  const width = Math.max(...results.map((entry) => entry.name.length));
  for (const entry of results) process.stdout.write(`${LABEL[entry.status]}  ${entry.name.padEnd(width)}  ${entry.detail}\n`);
  const failed = results.filter((entry) => entry.status === 'fail').length;
  const warned = results.filter((entry) => entry.status === 'warn').length;
  process.stdout.write(`\n${failed ? `${failed} failed` : 'all required checks passed'}${warned ? `, ${warned} warning(s)` : ''}\n`);
  return failed ? 1 : 0;
}

main().then((code) => { process.exitCode = code; }, (err) => {
  process.stderr.write(`check:connectivity crashed: ${err.stack || err}\n`);
  process.exitCode = 1;
});
