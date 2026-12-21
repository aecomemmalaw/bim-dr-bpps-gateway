// Packs the app, scripts, config and mock data into dist/<name>-<version>-deploy.zip. Run: npm run pack
// scripts/ and data/mock/samples are needed on the server: npm run mock:prepare unpacks the zipped IFCs
// and rebuilds the mock cases from the samples cache.
// With --full (npm run zip) it also packs the raw sample ZIP, into dist/<name>-<version>.zip.
// With --client (npm run pack:client) data/ holds only client_sample_data, into dist/<name>-<version>-client.zip:
// npm run mock:prepare then builds just the client cases. Unpacked .ifc files are left out; mock:prepare
// extracts them again from their ZIPs.
// Uses Windows' own tar.exe (bsdtar) because Git Bash's GNU tar ignores -a and writes a plain tar named .zip.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const TAR = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\Windows', 'System32', 'tar.exe') : 'bsdtar';
const FULL = process.argv.includes('--full');
const CLIENT = !FULL && process.argv.includes('--client');
const APP = ['src', 'scripts', 'config.json', 'package.json', 'package-lock.json', 'README.md'];
const INCLUDE = [...APP, CLIENT ? 'data/client_sample_data' : 'data'];
const EXCLUDE = FULL ? [] : CLIENT ? ['*.ifc'] : ['data/20261002_Sample Data.zip'];
const SUFFIX = FULL ? '' : CLIENT ? '-client' : '-deploy';

const { version, name } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const target = path.join('dist', `${name}-${version}${SUFFIX}.zip`);
fs.mkdirSync(path.join(ROOT, 'dist'), { recursive: true });
fs.rmSync(path.join(ROOT, target), { force: true });

const run = (args) => spawnSync(TAR, args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const created = run(['-a', '-c', '-f', target, ...EXCLUDE.map((item) => `--exclude=${item}`), ...INCLUDE]);
if (created.error || created.status !== 0) throw created.error || new Error(`tar failed with status ${created.status}`);

const header = Buffer.alloc(4);
const fd = fs.openSync(path.join(ROOT, target), 'r');
fs.readSync(fd, header, 0, 4, 0);
fs.closeSync(fd);
if (header.toString('latin1', 0, 2) !== 'PK') throw new Error(`${target} is not a ZIP file`);
process.stdout.write(`${target} (${(fs.statSync(path.join(ROOT, target)).size / 1048576).toFixed(0)} MB)\n`);
