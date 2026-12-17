const assert = require('node:assert/strict');
const test = require('node:test');
const { packedIfcName } = require('../scripts/prepare-mock');

test('a ZIP holding one root IFC is a packed IFC', () => {
  assert.equal(packedIfcName(['General Building Plan_KIL11290.ifc']), 'General Building Plan_KIL11290.ifc');
  assert.equal(packedIfcName(['model.IFC']), 'model.IFC');
});

test('other ZIPs are not packed IFCs', () => {
  assert.equal(packedIfcName(null), null);
  assert.equal(packedIfcName([]), null);
  assert.equal(packedIfcName(['a.ifc', 'b.ifc']), null);
  assert.equal(packedIfcName(['2D Project Boundary.shp']), null);
  assert.equal(packedIfcName(['folder/model.ifc']), null);
  assert.equal(packedIfcName(['..\model.ifc']), null);
  assert.equal(packedIfcName(['.ifc']), null);
});
