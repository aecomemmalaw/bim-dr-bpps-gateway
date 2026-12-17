const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { hongKongDate, loadMockData, selectCases } = require('../src/mockBpps');

const dataDir = path.join(__dirname, '..', 'data');

test('reply-date window uses Hong Kong dates, inclusive at both ends', () => {
  assert.equal(hongKongDate('2026-06-17', 'start'), '2026-06-17');
  assert.equal(hongKongDate('2026-06-16T16:00:00Z', 'start'), '2026-06-17');
  assert.equal(hongKongDate('2026-06-17T00:00:00+08:00', 'start'), '2026-06-17');
  assert.throws(() => hongKongDate('17/06/2026', 'start'), /date/);
});

test('getcases selects by window and by caseID', () => {
  const { cases } = loadMockData(dataDir);
  const ids = (body) => selectCases(cases, body).map((record) => record.caseid).sort();
  assert.deepEqual(ids({ startCaseReplyDate: '2026-06-17', endCaseReplyDate: '2026-07-14' }), ['1594', '1735']);
  assert.deepEqual(ids({ startCaseReplyDate: '2026-06-18', endCaseReplyDate: '2026-07-13' }), []);
  assert.deepEqual(ids({ caseID: 1803 }), ['1803']);
  assert.deepEqual(ids({ 'case-id': 1735 }), ['1735']);
  assert.deepEqual(ids({ caseID: '1802', startCaseReplyDate: '2026-01-01', endCaseReplyDate: '2026-12-31' }), ['1802']);
  assert.throws(() => selectCases(cases, {}), /Supply caseID/);
  assert.throws(() => selectCases(cases, { startCaseReplyDate: '2026-08-01', endCaseReplyDate: '2026-07-01' }), /not be after/);
});

test('every attachment has a mock file mapped under data/', () => {
  const { cases, files } = loadMockData(dataDir);
  for (const record of cases) {
    // Exception cases: attachment can be null, and an entry can have no filename (nothing to serve).
    for (const attachment of (record.attachment ?? []).filter((item) => item.filename)) assert.ok(files.has(Number(attachment.fileID)), `fileID ${attachment.fileID}`);
  }
});
