const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const { createRequestTrace } = require('../src/requestTrace');

async function withApp(configure, run) {
  const lines = [];
  const logger = {
    info: (message) => lines.push(['info', message]),
    warn: (message) => lines.push(['warning', message]),
    error: (message) => lines.push(['error', message]),
  };
  const app = express();
  app.use(createRequestTrace({ logger, maxBodyChars: 40, mock: true }));
  app.use(express.raw({ type: () => true }));
  configure(app);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    await run(`http://127.0.0.1:${server.address().port}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
    return lines;
  } finally {
    server.close();
  }
}

const json = (body, headers = {}) => ({ method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });

test('info line with caller IDs, body, status, size, time and a JSON preview', async () => {
  const lines = await withApp((app) => {
    app.post('/getcases', (req, res) => res.json([{ caseid: '1735' }, { caseid: '1594' }]));
  }, async (base) => {
    await fetch(`${base}/getcases`, json('{"caseID":1735}', { 'x-correlation-id': 'run-7', 'x-job-id': '12' }));
  });
  assert.equal(lines.length, 1);
  assert.equal(lines[0][0], 'info');
  assert.match(lines[0][1], /^#1 \[mock\] \[run=run-7 job=12\] POST \/getcases body=\{"caseID":1735\} -> 200 application\/json \d+ B \d+ ms response=\[\{"caseid":"1735"\}/);
});

test('level follows status: 4xx warning, 5xx error; binary shows size only; /docs not traced; bad IDs dropped', async () => {
  const lines = await withApp((app) => {
    app.post('/filesretrieve', (req, res) => res.type('application/octet-stream').end(Buffer.alloc(2048)));
    app.post('/missing', (req, res) => res.status(404).json({ message: 'File ID 1 not found' }));
    app.post('/broken', (req, res) => res.status(502).type('text/plain').send('fetch failed'));
    app.get('/docs/', (req, res) => res.send('docs'));
  }, async (base) => {
    await fetch(`${base}/filesretrieve`, json(JSON.stringify({ fileID: 173502, note: 'x'.repeat(100) }), { 'x-job-id': 'bad id INJECTED <x>' }));
    await fetch(`${base}/missing`, json('{"fileID":1}'));
    await fetch(`${base}/broken`, json('{}'));
    await fetch(`${base}/docs/`);
  });
  assert.deepEqual(lines.map(([level]) => level), ['info', 'warning', 'error']);
  assert.match(lines[0][1], /-> 200 application\/octet-stream 2\.0 KB \d+ ms$/);
  assert.match(lines[0][1], /… \(\d+ chars\)/);
  assert.doesNotMatch(lines[0][1], /INJECTED|job=/);
  assert.match(lines[1][1], /-> 404 .*File ID 1 not found/);
  assert.match(lines[2][1], /-> 502 text\/plain .*fetch failed/);
});
