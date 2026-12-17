// Builds the mock BPPS data (data/mock/cases.json and data/mock/files.json) from every sample under data/.
//
// A sample is a folder, loose or inside a ZIP, laid out like "20261002_Sample Data.zip":
//   <any>/bpps.gbdr.interface.prototype.<lot>.json         case details (one getcases record)
//   <any>/BPPS/<BD ref folder>/<stage>/<sub folder>/<files>  attachments
// For each sample the script adds an "attachment" list to the record: one entry per IFC file, one
// "<name>.zip" project boundary built from each folder of loose shapefile parts (.shp, .shx, .dbf, ...),
// and any other file as is. File IDs are <caseid> followed by two digits (173501, 173502, ...).
// Client samples in data/client_sample_data/<lot>/ are merged in too: a folder holding bpps.gbdr.<lot>.json
// (the record as BPPS sends it, trailing commas tolerated) plus the files its attachment list names. The
// record is served exactly as written (own fileIDs and all), and they replace a ZIP sample with the same caseid.
// Hand-made cases in data/mock/cases.extra.json are merged in.
//
// ZIP samples are extracted once to data/mock/samples/<zip name>/ (existing files are kept; delete that
// folder to extract again); folders already in that cache are used even when their ZIP is gone.
// Large IFC files are kept in Git as "<name>.zip" holding just "<name>.ifc" (GitHub refuses files over
// 100MB). Each such ZIP is extracted next to itself when the IFC is missing, and is never an attachment.
// data/mock/files is rebuilt on every run. Run: npm run mock:prepare
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const DATA = path.join(__dirname, '..', 'data');
const MOCK = path.join(DATA, 'mock');
const SAMPLES_CACHE = path.join(MOCK, 'samples');
const BUILT = path.join(MOCK, 'files');
const EXTRA = path.join(MOCK, 'cases.extra.json');
const PROTOTYPE = /^bpps\.gbdr\.interface\.prototype\..+\.json$/i;
const SHAPE_PARTS = new Set(['.shp', '.shx', '.dbf', '.prj', '.cpg', '.sbn', '.sbx', '.xml']);
const MAX_SQL_INT = 2147483647;
const CLIENT_DIR = path.join(DATA, 'client_sample_data');
const CLIENT_RECORD = /^bpps\.gbdr\.(?!interface\.prototype\.).+\.json$/i;
const SKIP_DIRS = new Set(['mock', 'node_modules', 'client_sample_data']);

// Windows tar (bsdtar) reads and writes ZIP; Git's GNU tar does not.
const TAR = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'bsdtar';

function tar(args, cwd) {
  const result = spawnSync(TAR, args, { cwd, encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`tar ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
}

function walk(dir, visit, skip = new Set()) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!skip.has(entry.name)) walk(full, visit, skip);
    } else if (entry.isFile()) {
      visit(full);
    }
  }
}

function dataRelative(file) {
  return path.relative(DATA, file).split(path.sep).join('/');
}

/** Entry names of a ZIP, or null when tar cannot read it. */
function zipEntries(zip) {
  const listing = spawnSync(TAR, ['-t', '-f', zip], { encoding: 'utf8' });
  return listing.status === 0 ? listing.stdout.split(/\r?\n/).filter(Boolean) : null;
}

/** The IFC name when a ZIP holds exactly one IFC at its root (a packed IFC), else null. */
function packedIfcName(entries) {
  if (!entries || entries.length !== 1) return null;
  const [name] = entries;
  if (/[\\/]/.test(name) || name.startsWith('.')) return null;
  return path.extname(name).toLowerCase() === '.ifc' ? name : null;
}

/** Extracts ZIP samples under data/ and returns all prototype JSON files, cached samples included. */
function findSamples() {
  const prototypes = [];
  const zips = [];
  walk(DATA, (file) => {
    if (PROTOTYPE.test(path.basename(file))) prototypes.push(file);
    else if (path.extname(file).toLowerCase() === '.zip') zips.push(file);
  }, SKIP_DIRS);
  for (const zip of zips) {
    const entries = zipEntries(zip);
    if (packedIfcName(entries)) continue;
    if (!entries || !entries.some((name) => PROTOTYPE.test(path.posix.basename(name)))) {
      process.stdout.write(`skipped ${dataRelative(zip)}: no ${'bpps.gbdr.interface.prototype.*.json'} inside\n`);
      continue;
    }
    const target = path.join(SAMPLES_CACHE, path.basename(zip, path.extname(zip)));
    fs.mkdirSync(target, { recursive: true });
    tar(['-x', '-k', '-f', zip], target);
  }
  if (fs.existsSync(SAMPLES_CACHE)) {
    walk(SAMPLES_CACHE, (file) => {
      if (PROTOTYPE.test(path.basename(file))) prototypes.push(file);
    });
  }
  return prototypes;
}

/** Extracts each packed IFC ZIP under data/ next to itself when its IFC is missing; returns those ZIPs. */
function unpackIfcZips() {
  const packed = new Set();
  walk(DATA, (zip) => {
    if (path.extname(zip).toLowerCase() !== '.zip') return;
    const name = packedIfcName(zipEntries(zip));
    if (!name) return;
    packed.add(zip);
    const ifc = path.join(path.dirname(zip), name);
    if (fs.existsSync(ifc)) return;
    tar(['-x', '-k', '-f', zip], path.dirname(zip));
    if (!fs.existsSync(ifc)) throw new Error(`${dataRelative(zip)}: extracting ${name} failed`);
    process.stdout.write(`unpacked ${dataRelative(ifc)}\n`);
  }, new Set(['node_modules']));
  return packed;
}

function listAttachmentSources(sampleDir, packed) {
  const bpps = path.join(sampleDir, 'BPPS');
  if (!fs.existsSync(bpps)) throw new Error(`${dataRelative(sampleDir)} has no BPPS folder`);
  const byFolder = new Map();
  walk(bpps, (file) => {
    const folder = path.dirname(file);
    if (!packed.has(file)) byFolder.set(folder, [...(byFolder.get(folder) || []), file]);
  });
  const ifc = [];
  const boundaries = [];
  const other = [];
  for (const [folder, files] of [...byFolder.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const isShapePart = (file) => SHAPE_PARTS.has(path.extname(file).toLowerCase());
    const hasShapefile = files.some((file) => path.extname(file).toLowerCase() === '.shp');
    if (hasShapefile) boundaries.push({ folder, parts: files.filter(isShapePart) });
    for (const file of [...files].sort()) {
      if (path.extname(file).toLowerCase() === '.ifc') ifc.push(file);
      else if (!(hasShapefile && isShapePart(file))) other.push(file);
    }
  }
  return { ifc, boundaries, other };
}

function buildBoundaryZip(caseId, boundary) {
  const shp = boundary.parts.find((file) => path.extname(file).toLowerCase() === '.shp');
  const name = `${path.basename(shp, path.extname(shp))}.zip`;
  const target = path.join(BUILT, String(caseId), name);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.rmSync(target, { force: true });
  tar(['-a', '-c', '-f', target, ...boundary.parts.map((file) => path.basename(file))], boundary.folder);
  return { name, file: target };
}

function attachmentType(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.ifc') return 'IFC';
  if (ext === '.zip') return 'Project Boundary';
  return ext.slice(1).toUpperCase() || 'OTHER';
}

/** One getcases record with its attachment list, and the fileID -> file map for /filesretrieve. */
function buildSampleCase(prototypeFile, packed) {
  const record = JSON.parse(fs.readFileSync(prototypeFile, 'utf8'));
  const caseId = Number(record.caseid);
  if (!Number.isInteger(caseId) || caseId < 1 || caseId * 100 + 99 > MAX_SQL_INT)
    throw new Error(`${dataRelative(prototypeFile)}: caseid must be a whole number up to ${Math.floor(MAX_SQL_INT / 100)}`);
  const sources = listAttachmentSources(path.dirname(prototypeFile), packed);
  const entries = [
    ...sources.ifc.map((file) => ({ name: path.basename(file), file })),
    ...sources.boundaries.map((boundary) => buildBoundaryZip(caseId, boundary)),
    ...sources.other.map((file) => ({ name: path.basename(file), file })),
  ];
  if (entries.length > 99) throw new Error(`${dataRelative(prototypeFile)}: more than 99 attachments`);
  const files = {};
  const attachment = entries.map((entry, index) => {
    const fileID = caseId * 100 + index + 1;
    files[fileID] = dataRelative(entry.file);
    return { fileID, filename: entry.name, type: attachmentType(entry.name) };
  });
  return { record: { ...record, attachment }, files, source: dataRelative(prototypeFile) };
}

/** JSON.parse that also accepts the trailing commas found in the client's sample files. */
function parseLenientJson(text, label) {
  try {
    return JSON.parse(text.replace(/,(\s*[}\]])/g, '$1'));
  } catch (err) {
    throw new Error(`${label}: ${err.message}`);
  }
}

/** Case records from data/client_sample_data/<lot>/bpps.gbdr.*.json; files are served from their own folder. */
function buildClientCases() {
  if (!fs.existsSync(CLIENT_DIR)) return [];
  const cases = [];
  for (const entry of fs.readdirSync(CLIENT_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const folder = path.join(CLIENT_DIR, entry.name);
    for (const name of fs.readdirSync(folder).filter((file) => CLIENT_RECORD.test(file))) {
      const recordFile = path.join(folder, name);
      const record = parseLenientJson(fs.readFileSync(recordFile, 'utf8'), dataRelative(recordFile));
      const files = {};
      (record.attachment || []).forEach((item) => {
        const fileID = Number(item.fileID);
        const file = path.join(folder, item.filename);
        if (!Number.isInteger(fileID) || fileID < 1) throw new Error(`${dataRelative(recordFile)}: bad fileID ${item.fileID}`);
        if (!fs.existsSync(file)) throw new Error(`${dataRelative(recordFile)}: ${item.filename} is not in ${dataRelative(folder)}`);
        files[fileID] = dataRelative(file);
      });
      cases.push({ record, files, source: dataRelative(recordFile) });
    }
  }
  return cases;
}

function readExtra() {
  if (!fs.existsSync(EXTRA)) return { records: [], files: {} };
  const extra = JSON.parse(fs.readFileSync(EXTRA, 'utf8'));
  return { records: extra.cases || [], files: extra.files || {} };
}

function merge(samples, extra) {
  const cases = [];
  const files = {};
  const caseSource = new Map();
  const add = (record, recordFiles, source) => {
    const key = String(record.caseid);
    if (caseSource.has(key)) throw new Error(`caseid ${key} appears in both ${caseSource.get(key)} and ${source}`);
    caseSource.set(key, source);
    cases.push(record);
    for (const [fileId, file] of Object.entries(recordFiles)) {
      if (files[fileId]) throw new Error(`fileID ${fileId} is used twice (${source})`);
      files[fileId] = file;
    }
  };
  for (const sample of samples) add(sample.record, sample.files, sample.source);
  const extraIds = new Set(extra.records.flatMap((record) => (record.attachment || []).map((item) => String(item.fileID))));
  for (const record of extra.records) {
    const own = Object.fromEntries(Object.entries(extra.files).filter(([id]) =>
      (record.attachment || []).some((item) => String(item.fileID) === id)));
    add(record, own, 'cases.extra.json');
  }
  for (const id of Object.keys(extra.files)) {
    if (!extraIds.has(id)) throw new Error(`cases.extra.json files has fileID ${id} that no case lists`);
  }
  return { cases, files };
}

function checkFiles(cases, files) {
  for (const record of cases) {
    for (const item of record.attachment || []) {
      if (!item.filename) continue; // exception fixture: BPPS sent no filename, so there is no file to serve
      const file = files[item.fileID];
      if (!file) throw new Error(`case ${record.caseid}: fileID ${item.fileID} has no file`);
      if (!fs.existsSync(path.join(DATA, file))) throw new Error(`case ${record.caseid}: ${file} does not exist`);
    }
  }
}

function main() {
  fs.rmSync(BUILT, { recursive: true, force: true });
  fs.mkdirSync(BUILT, { recursive: true });
  const prototypes = findSamples();
  const packed = unpackIfcZips();
  const clientCases = buildClientCases();
  const clientIds = new Set(clientCases.map((sample) => String(sample.record.caseid)));
  const zipSamples = prototypes.map((file) => buildSampleCase(file, packed)).filter((sample) => !clientIds.has(String(sample.record.caseid)));
  const samples = [...clientCases, ...zipSamples];
  const { cases, files } = merge(samples, readExtra());
  checkFiles(cases, files);
  cases.sort((a, b) => Number(a.caseid) - Number(b.caseid));
  fs.writeFileSync(path.join(MOCK, 'cases.json'), `${JSON.stringify(cases, null, 2)}\n`);
  fs.writeFileSync(path.join(MOCK, 'files.json'), `${JSON.stringify({
    _comment: 'Generated by npm run mock:prepare: fileID -> file under data/. Edit cases.extra.json instead.',
    ...files,
  }, null, 2)}\n`);
  for (const record of cases) {
    const names = (record.attachment || []).map((item) => `${item.fileID} ${item.filename}`).join('; ');
    process.stdout.write(`case ${record.caseid} ${record.deptrefno} ${record.replydate}: ${names}\n`);
  }
  process.stdout.write(`${cases.length} cases (${samples.length} from samples)\n`);
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    process.stderr.write(`mock:prepare failed: ${err.message}
`);
    process.exitCode = 1;
  }
}

module.exports = { packedIfcName };
