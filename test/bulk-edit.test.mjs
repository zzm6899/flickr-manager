import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../bulk-edit.js';

const { planRename, planDescriptions, suggestPattern, buildEdits, parseTagInput } = globalThis.FlickrBulk;
const photos = ['ZMO-010', 'ZMO-002', 'ZMO-001', 'ZMO-100'].map((title, i) => ({
  id: String(i + 1), title, taken: `2026-11-0${4 - i} 10:00:00`, uploaded: i, description: i === 0 ? 'Old' : '',
}));
const titles = plan => plan.rows.map(row => row.to);

test('suggests a pattern from numbered titles', () => {
  assert.deepEqual(suggestPattern(['ZMO-001', 'ZMO-002']), { pattern: 'ZMO-{n}', digits: 3 });
  assert.deepEqual(suggestPattern(['IMG_0001', 'IMG_12345']), { pattern: 'IMG_{n}', digits: 5 });
  assert.equal(suggestPattern(['Sunset', 'Sunrise']).pattern, 'Sun_{n}');
});

test('renumbers in natural title order: ZMO-001 → zmo_001', () => {
  const plan = planRename(photos, { mode: 'pattern', pattern: 'zmo_{n}', start: 1, digits: 3, order: 'title' });
  assert.deepEqual(titles(plan), ['zmo_001', 'zmo_002', 'zmo_003', 'zmo_004']);
  assert.deepEqual(plan.rows.map(row => row.from), ['ZMO-001', 'ZMO-002', 'ZMO-010', 'ZMO-100']);
  assert.equal(plan.changed, 4);
  assert.deepEqual(plan.warnings, []);
});

test('can keep each photo’s existing number', () => {
  const plan = planRename(photos, { mode: 'pattern', pattern: 'zmo_{n}', digits: 3, numbering: 'keep', order: 'title' });
  assert.deepEqual(titles(plan), ['zmo_001', 'zmo_002', 'zmo_010', 'zmo_100']);
});

test('keeps numbers longer than the digit count', () => {
  const plan = planRename([{ id: '1', title: 'A-12345' }], { mode: 'pattern', pattern: 'b{n}', digits: 3, numbering: 'keep' });
  assert.deepEqual(titles(plan), ['b12345']);
});

test('find and replace plus lowercase gives the same result', () => {
  const plan = planRename(photos, { mode: 'replace', find: '-', replace: '_', caseMode: 'lower', order: 'title' });
  assert.deepEqual(titles(plan), ['zmo_001', 'zmo_002', 'zmo_010', 'zmo_100']);
});

test('literal find does not treat $ or . as special', () => {
  const plan = planRename([{ id: '1', title: 'a.b' }], { mode: 'replace', find: '.', replace: '$&$1' });
  assert.deepEqual(titles(plan), ['a$&$1b']);
});

test('regular expressions are supported and bad ones explain themselves', () => {
  const plan = planRename([{ id: '1', title: 'IMG_4402.JPG' }], { mode: 'replace', find: '\\.(jpe?g)$', replace: '', regex: true });
  assert.deepEqual(titles(plan), ['IMG_4402']);
  assert.throws(() => planRename(photos, { mode: 'replace', find: '(', regex: true }), /not valid/);
});

test('orders by date taken and fills {date}', () => {
  const plan = planRename(photos, { mode: 'pattern', pattern: '{date}_{n}', digits: 2, order: 'taken' });
  assert.deepEqual(titles(plan), ['2026-11-01_01', '2026-11-02_02', '2026-11-03_03', '2026-11-04_04']);
});

test('warns when every photo would get the same title', () => {
  const plan = planRename(photos, { mode: 'pattern', pattern: 'same', order: 'title' });
  assert.match(plan.warnings.join(' '), /same title\. Add \{n\}/);
});

test('flags titles it cannot build instead of sending them', () => {
  const plan = planRename([{ id: '1', title: 'No number' }], { mode: 'pattern', pattern: 'x{n}', numbering: 'keep' });
  assert.equal(plan.rows[0].error, 'No number in the current title.');
  assert.equal(plan.changed, 0);
  const empty = planRename([{ id: '1', title: 'abc' }], { mode: 'replace', find: 'abc', replace: '' });
  assert.equal(empty.rows[0].error, 'The new title would be empty.');
});

test('description modes', () => {
  const two = photos.slice(0, 2);
  const plan = mode => planDescriptions(two, { mode, text: 'SMASH! 2026 · {title}', separator: 'blank' });
  assert.deepEqual(plan('append').rows.map(row => row.to), ['Old\n\nSMASH! 2026 · ZMO-010', 'SMASH! 2026 · ZMO-002']);
  assert.deepEqual(plan('prepend').rows.map(row => row.to), ['SMASH! 2026 · ZMO-010\n\nOld', 'SMASH! 2026 · ZMO-002']);
  assert.deepEqual(plan('replace').rows.map(row => row.to), ['SMASH! 2026 · ZMO-010', 'SMASH! 2026 · ZMO-002']);
  assert.deepEqual(planDescriptions(two, { mode: 'clear' }).rows.map(row => row.changed), [true, false]);
  const swap = planDescriptions(two, { mode: 'findReplace', find: 'old', replace: 'New' });
  assert.deepEqual(swap.rows.map(row => row.to), ['New', '']);
});

test('builds one edit per photo and skips unchanged rows', () => {
  const rename = planRename(photos.slice(0, 2), { mode: 'pattern', pattern: 'ZMO-{n}', digits: 3, order: 'title', start: 2 });
  const edits = buildEdits({ titles: rename.rows });
  assert.deepEqual(edits, [{ id: '1', title: 'ZMO-003' }]);
  assert.deepEqual(parseTagInput('a, b\nc\n\na'), ['a', 'b', 'c']);
});

test('spots tags that are one letter apart but not different numbers', () => {
  const { oneEditApart, similarTagGroups } = globalThis.FlickrBulk;
  assert.equal(oneEditApart('redsea', 'readsea'), true);
  assert.equal(oneEditApart('sealife', 'sealifes'), true);
  assert.equal(oneEditApart('beach', 'beech'), true);
  assert.equal(oneEditApart('smash2025', 'smash2026'), false);
  assert.equal(oneEditApart('cat', 'dogs'), false);
  const groups = similarTagGroups([
    { clean: 'redsea', count: 5 }, { clean: 'readsea', count: 1 }, { clean: 'redseas', count: 2 },
    { clean: 'smash2025', count: 3 }, { clean: 'smash2026', count: 3 }, { clean: 'sky', count: 9 }, { clean: 'skye', count: 1 },
  ]);
  assert.deepEqual(groups.map(group => group.map(tag => tag.clean)), [['redsea', 'redseas', 'readsea']]);
});

test('needs-attention checks', () => {
  const { attention } = globalThis.FlickrBulk;
  assert.equal(attention.camera({ title: 'IMG_4402.jpg' }), true);
  assert.equal(attention.camera({ title: 'DSC01234' }), true);
  assert.equal(attention.camera({ title: '20261104_101500' }), true);
  assert.equal(attention.camera({ title: 'ZMO-001' }), false);
  assert.equal(attention.camera({ title: 'Sunset at Bondi' }), false);
  assert.equal(attention.untitled({ title: 'Untitled photo', rawTitle: '' }), true);
  assert.equal(attention.noDescription({ description: '  ' }), true);
  assert.equal(attention.noDescription({}), false, 'unknown is not flagged');
  assert.equal(attention.noTags({ tags: [] }), true);
});
