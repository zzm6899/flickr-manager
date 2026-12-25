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
  const plan = mode => planDescriptions(two, { mode, text: 'Expo 2026 · {title}', separator: 'blank' });
  assert.deepEqual(plan('append').rows.map(row => row.to), ['Old\n\nExpo 2026 · ZMO-010', 'Expo 2026 · ZMO-002']);
  assert.deepEqual(plan('prepend').rows.map(row => row.to), ['Expo 2026 · ZMO-010\n\nOld', 'Expo 2026 · ZMO-002']);
  assert.deepEqual(plan('replace').rows.map(row => row.to), ['Expo 2026 · ZMO-010', 'Expo 2026 · ZMO-002']);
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
  assert.equal(oneEditApart('expo2025', 'expo2026'), false);
  assert.equal(oneEditApart('cat', 'dogs'), false);
  const groups = similarTagGroups([
    { clean: 'redsea', count: 5 }, { clean: 'readsea', count: 1 }, { clean: 'redseas', count: 2 },
    { clean: 'expo2025', count: 3 }, { clean: 'expo2026', count: 3 }, { clean: 'sky', count: 9 }, { clean: 'skye', count: 1 },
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

test('shifts dates taken for a wrong camera clock, across month ends', () => {
  const { planDates, buildEdits } = globalThis.FlickrBulk;
  const shots = [
    { id: '1', title: 'a', taken: '2026-10-31 23:30:00' },
    { id: '2', title: 'b', taken: '2026-04-05 02:30:00' },
    { id: '3', title: 'c', taken: '2026-11-01 08:00:00', takenUnknown: true },
  ];
  const later = planDates(shots, { mode: 'shift', direction: 1, hours: 1 });
  assert.deepEqual(later.rows.map(row => row.to), ['2026-11-01 00:30:00', '2026-04-05 03:30:00', '']);
  assert.equal(later.rows[2].error, 'No date taken to move.');
  const earlier = planDates(shots.slice(0, 1), { mode: 'shift', direction: -1, days: 1, minutes: 45 });
  assert.equal(earlier.rows[0].to, '2026-10-30 22:45:00');
  assert.deepEqual(buildEdits({ dates: later.rows }), [{ id: '1', taken: '2026-11-01 00:30:00' }, { id: '2', taken: '2026-04-05 03:30:00' }]);
  assert.match(planDates(shots, { mode: 'shift' }).warnings[0], /how far/);
});

test('sets one date for all, optionally keeping each time of day', () => {
  const { planDates } = globalThis.FlickrBulk;
  const shots = [{ id: '1', title: 'a', taken: '2026-10-31 23:30:15' }, { id: '2', title: 'b', taken: '' }];
  const plan = planDates(shots, { mode: 'set', when: '2026-11-04T10:05' });
  assert.deepEqual(plan.rows.map(row => row.to), ['2026-11-04 10:05:00', '2026-11-04 10:05:00']);
  const keep = planDates(shots, { mode: 'set', when: '2026-11-04T10:05', keepTime: true });
  assert.equal(keep.rows[0].to, '2026-11-04 23:30:15');
  const future = planDates(shots, { mode: 'set', when: '2999-01-01T00:00' }, Date.UTC(2026, 11, 4));
  assert.equal(future.rows[0].error, 'That’s in the future.');
  assert.equal(future.changed, 0);
});

test('flags suspicious dates and duplicate uploads', () => {
  const { dateProblem, duplicateIds, attention } = globalThis.FlickrBulk;
  const now = Date.UTC(2026, 11, 4);
  assert.equal(dateProblem({ taken: '1970-01-01 00:00:12' }, now), 'Camera clock reset (1970)');
  assert.equal(dateProblem({ taken: '2027-06-01 10:00:00' }, now), 'Date is in the future');
  assert.equal(dateProblem({ taken: '2026-11-20 10:00:00', uploaded: Date.UTC(2026, 10, 1) / 1000 }, now), 'Taken after it was uploaded');
  assert.equal(dateProblem({ taken: '2026-11-01 10:00:00', takenUnknown: true }, now), 'No date taken');
  assert.equal(dateProblem({ taken: '2026-11-01 10:00:00', uploaded: Date.UTC(2026, 10, 2) / 1000 }, now), '');
  // A missing date is its own check, separate from dates that look wrong.
  assert.equal(attention.noDate({ taken: '' }), true);
  assert.equal(attention.dateIssue({ taken: '' }), false);
  assert.equal(attention.noDate({ taken: '1970-01-01 00:00:12' }), false);
  assert.equal(attention.dateIssue({ taken: '1970-01-01 00:00:12' }), true);
  const ids = duplicateIds([
    { id: '1', title: 'Sunset', taken: '2026-11-01 18:00:00' }, { id: '2', title: 'sunset ', taken: '2026-11-01 18:00:00' },
    { id: '3', title: 'Sunset', taken: '2026-11-02 18:00:00' }, { id: '4', title: '', taken: '2026-11-01 18:00:00' },
    { id: '5', title: '', taken: '2026-11-01 18:00:00' },
  ]);
  assert.deepEqual([...ids], ['1', '2']);
});

test('search understands words, phrases, fields, exclusions, dates and number ranges', () => {
  const { parseSearch, matchesSearch } = globalThis.FlickrBulk;
  const library = [
    { id: '1', title: 'ZMO-001', description: 'Opening night on the main stage', tags: ['expo', 'cosplay'], taken: '2026-11-04 10:00:00' },
    { id: '2', title: 'ZMO-010', description: 'Blurry crowd shot', tags: ['expo'], taken: '2026-11-05 12:00:00' },
    { id: '3', title: 'zmo_050', description: '', tags: ['sealife'], taken: '2026-10-01 09:00:00' },
    { id: '4', title: 'Sunset at Bondi', description: 'Golden hour', tags: [], taken: '2025-12-31 19:00:00' },
    { id: '5', title: 'Lunch 10:30', description: '', tags: [], taken: '2026-11-04 10:30:00', takenUnknown: true },
  ];
  const find = query => library.filter(photo => matchesSearch(photo, parseSearch(query))).map(photo => photo.id);
  assert.deepEqual(find(''), ['1', '2', '3', '4', '5']);
  assert.deepEqual(find('zmo'), ['1', '2', '3']);
  assert.deepEqual(find('"opening night"'), ['1']);
  assert.deepEqual(find('expo -blurry'), ['1']);
  assert.deepEqual(find('tag:cosplay'), ['1']);
  assert.deepEqual(find('tag:"Sea Life"'), ['3'], 'tag search uses Flickr’s clean form');
  assert.deepEqual(find('sea'), ['3'], 'plain words match tags too');
  assert.deepEqual(find('desc:golden'), ['4']);
  assert.deepEqual(find('title:bondi'), ['4']);
  assert.deepEqual(find('taken:2026-11'), ['1', '2'], 'an unknown date taken never matches');
  assert.deepEqual(find('after:2026-11-05'), ['2']);
  assert.deepEqual(find('before:2026'), ['4']);
  assert.deepEqual(find('zmo-001..zmo-010'), ['1', '2']);
  assert.deepEqual(find('ZMO-005..050'), ['2', '3'], 'range ignores - vs _ and case');
  assert.deepEqual(find('-zmo-001..zmo-010'), ['3', '4', '5']);
  assert.deepEqual(find('10:30'), ['5'], 'unknown prefixes are plain words');
});

test('finds dates in camera and phone filenames', () => {
  const { dateFromName } = globalThis.FlickrBulk;
  const cases = {
    'IMG_20231104_103000.jpg': '2023-11-04 10:30:00', 'PXL_20231104_103000123.jpg': '2023-11-04 10:30:00',
    '2023-11-04 10.30.00.jpg': '2023-11-04 10:30:00', 'Screenshot 2023-11-04 at 10.30.00': '2023-11-04 10:30:00',
    'IMG-20231104-WA0001.jpg': '2023-11-04 00:00:00', '20231104_103000': '2023-11-04 10:30:00',
    'DSC_1234.JPG': '', 'ZMO-001': '', '20231332': '', 'IMG_2023110': '', 'Photo 2019-02-30': '', 'Order 120231104': '',
  };
  for (const [name, expected] of Object.entries(cases)) assert.equal(dateFromName(name), expected, name);
});

test('dates can come from the title or the upload time', () => {
  const { planDates } = globalThis.FlickrBulk;
  const photos = [
    { id: '1', title: 'IMG_20231104_103000.jpg', taken: '2026-11-20 10:00:00', takenUnknown: true, uploaded: 1795600000 },
    { id: '2', title: 'Sunset', taken: '2026-11-20 10:00:00', takenUnknown: true, uploaded: 1795600000 },
  ];
  const named = planDates(photos, { mode: 'filename' }, Date.UTC(2026, 11, 4));
  assert.deepEqual(named.rows.map(row => [row.to, row.error, row.changed]), [['2023-11-04 10:30:00', '', true], ['', 'No date in the title', false]]);
  const uploaded = planDates(photos, { mode: 'uploaded' }, Date.UTC(2026, 11, 4));
  const local = new Date(1795600000 * 1000);
  const expected = `${local.getFullYear()}-${String(local.getMonth() + 1).padStart(2, '0')}-${String(local.getDate()).padStart(2, '0')} ` +
    `${String(local.getHours()).padStart(2, '0')}:${String(local.getMinutes()).padStart(2, '0')}:${String(local.getSeconds()).padStart(2, '0')}`;
  assert.deepEqual(uploaded.rows.map(row => [row.to, row.changed]), [[expected, true], [expected, true]]);
  // Neither mode uses the date picker, so neither asks for a date.
  assert.ok(!named.warnings.includes('Choose a date and time.'));
  assert.ok(!uploaded.warnings.includes('Choose a date and time.'));
  assert.ok(planDates(photos, { mode: 'set' }).warnings.includes('Choose a date and time.'));
});


test('keeps the frame number when titles have copy or edit endings', () => {
  const { planRename, suggestPattern, matchesSearch, parseSearch } = globalThis.FlickrBulk;
  const titles = ['ZMO001', 'ZMO002 (2)', 'ZMO003-2', 'ZMO004_HDR', 'ZMO005.jpg', 'ZMO006-Edit-2.jpg', 'ZMO007-Enhanced-NR', 'ZMO-09'];
  const photos = titles.map((title, index) => ({ id: String(index), title }));
  const plan = planRename(photos, { pattern: 'zmo_{n}', numbering: 'keep', digits: 3, order: 'shown' });
  assert.deepEqual(plan.rows.map(row => row.to), ['zmo_001', 'zmo_002', 'zmo_003', 'zmo_004', 'zmo_005', 'zmo_006', 'zmo_007', 'zmo_009']);
  assert.deepEqual(plan.warnings, []);
  assert.deepEqual(suggestPattern(['ZMO001-Edit', 'ZMO002 (2)', 'ZMO003']), { pattern: 'ZMO{n}', digits: 3 });
  // An edit and its original land on the same name, and the preview says so.
  const pair = planRename([{ id: 'a', title: 'ZMO001' }, { id: 'b', title: 'ZMO001-Edit' }], { pattern: 'zmo_{n}', numbering: 'keep', digits: 3 });
  assert.match(pair.warnings[0], /share a title/);
  // Range searches read the same number, so ZMO003-2 is inside zmo001..zmo005 and not mistaken for 2.
  assert.ok(matchesSearch({ title: 'ZMO003-2', tags: [] }, parseSearch('zmo001..zmo005')));
  assert.ok(!matchesSearch({ title: 'ZMO010-2', tags: [] }, parseSearch('zmo001..zmo005')));
});

test('adds text to the start and end, keeping the file ending last', () => {
  const { planRename } = globalThis.FlickrBulk;
  const photos = [
    { id: '1', title: 'BLP047.jpg', taken: '2026-11-20 10:00:00' },
    { id: '2', title: 'EVENT26_BKA001_d1.jpg', taken: '2026-11-20 11:00:00' },
    { id: '3', title: 'Sunset', taken: '2026-11-21 18:00:00' },
  ];
  const plan = planRename(photos, { mode: 'affix', prefix: 'EVENT26_', suffix: '_d1', keepExtension: true, order: 'shown' });
  assert.deepEqual(plan.rows.map(row => [row.to, row.changed]), [['EVENT26_BLP047_d1.jpg', true], ['EVENT26_BKA001_d1.jpg', false], ['EVENT26_Sunset_d1', true]]);
  const dated = planRename(photos.slice(0, 1), { mode: 'affix', prefix: '{date} ', keepExtension: false });
  assert.equal(dated.rows[0].to, '2026-11-20 BLP047.jpg');
  assert.deepEqual(planRename(photos, { mode: 'affix', prefix: '', suffix: '' }).warnings, ['Enter text to add to the start or the end.']);
});

test('{name} drops the file ending and {date} needs a real date', () => {
  const { planRename, suggestPattern } = globalThis.FlickrBulk;
  const photos = [
    { id: '1', title: 'IMG_4402.jpg', taken: '2026-11-20 10:00:00' },
    { id: '2', title: 'Mystery.jpg', taken: '2026-11-25 09:00:00', takenUnknown: true },
  ];
  const plan = planRename(photos, { pattern: '{date}_{name}_edited', order: 'shown' });
  assert.deepEqual(plan.rows.map(row => row.error || row.to), ['2026-11-20_IMG_4402_edited', 'No date taken to fill in {date} or {time}.']);
  assert.deepEqual(suggestPattern(['BLP047.jpg', 'BKA001.jpg']), { pattern: 'photo_{n}', digits: 3 });
});

test('finds photos that share a name, whatever the case or file ending', () => {
  const { sameNameIds, planRename } = globalThis.FlickrBulk;
  const photos = [{ id: '1', title: 'BKA001.jpg' }, { id: '2', title: 'bka001' }, { id: '3', title: 'BKA002.jpg' }, { id: '4', title: '' }, { id: '5', rawTitle: '', title: 'Untitled photo' }];
  assert.deepEqual([...sameNameIds(photos)].sort(), ['1', '2']);
  const plan = planRename([{ id: 'a', title: 'x' }, { id: 'b', title: 'y' }], { mode: 'replace', find: '^.*$', replace: 'BKA001', regex: true });
  assert.match(plan.warnings.join(' '), /share a title/);
});

test('searches by how titles start, end, their file ending and naming style', () => {
  const { parseSearch, matchesSearch, titleStyles, fileEndings } = globalThis.FlickrBulk;
  const photos = ['ZMO_001.jpg', 'ZMO_150', 'ZMO001', 'ZMO002.jpeg', 'BLP_047.jpg', 'BLP_046.jpg', 'Sunset', 'IMG_4402.JPG']
    .map((title, index) => ({ id: String(index), title, tags: [] }));
  const find = query => photos.filter(photo => matchesSearch(photo, parseSearch(query))).map(photo => photo.title);
  assert.deepEqual(find('like:ZMO_001'), ['ZMO_001.jpg', 'ZMO_150']);
  assert.deepEqual(find('like:zmo001'), ['ZMO001', 'ZMO002.jpeg']);
  assert.deepEqual(find('like:ZMO_001 OR like:ZMO001'), ['ZMO_001.jpg', 'ZMO_150', 'ZMO001', 'ZMO002.jpeg']);
  assert.deepEqual(find('starts:blp_'), ['BLP_047.jpg', 'BLP_046.jpg']);
  assert.deepEqual(find('ends:.jpeg'), ['ZMO002.jpeg']);
  assert.deepEqual(find('ends:_150'), ['ZMO_150']);
  assert.deepEqual(find('ext:jpg'), ['ZMO_001.jpg', 'BLP_047.jpg', 'BLP_046.jpg', 'IMG_4402.JPG']);
  assert.deepEqual(find('ext:none'), ['ZMO_150', 'ZMO001', 'Sunset']);
  assert.deepEqual(find('starts:zmo -ext:jpg'), ['ZMO_150', 'ZMO001', 'ZMO002.jpeg']);
  // OR inside quotes is part of the phrase, not a split.
  const songs = [{ id: 'a', title: 'rock OR roll', tags: [] }, { id: 'b', title: 'rock', tags: [] }, { id: 'c', title: 'roll', tags: [] }];
  const pick = query => songs.filter(photo => matchesSearch(photo, parseSearch(query))).map(photo => photo.id);
  assert.deepEqual(pick('"rock OR roll"'), ['a']);
  assert.deepEqual(pick('title:"rock OR roll"'), ['a']);
  assert.deepEqual(pick('"rock OR roll" OR title:roll'), ['a', 'c']);
  assert.deepEqual(pick('rock OR roll'), ['a', 'b', 'c']);
  assert.deepEqual(titleStyles(photos).map(style => [style.label, style.count]), [['BLP_###', 2], ['ZMO_###', 2], ['ZMO###', 2]]);
  assert.deepEqual(fileEndings(photos), [{ ending: 'jpg', count: 4 }, { ending: '', count: 3 }, { ending: 'jpeg', count: 1 }]);
});

test('find and replace says how many titles the find text is in', () => {
  const { planRename } = globalThis.FlickrBulk;
  const photos = [{ id: '1', title: 'JBU157.jpg' }, { id: '2', title: 'ZMO_001' }, { id: '3', title: 'zmo_002' }];
  assert.equal(planRename(photos, { mode: 'replace', find: 'ZMO', replace: 'X' }).found, 2);
  assert.equal(planRename(photos, { mode: 'replace', find: 'ZMO', replace: 'X', matchCase: true }).found, 1);
  assert.equal(planRename(photos, { mode: 'replace', find: '^jbu\\d+', replace: 'X', regex: true }).found, 1);
  assert.equal(planRename(photos, { mode: 'replace', find: 'ABC', replace: 'X' }).found, 0);
  assert.equal(planRename(photos, { pattern: 'p_{n}' }).found, null);
});

test('every find and replace example gives the result it shows', () => {
  const { findExamples, planRename } = globalThis.FlickrBulk;
  assert.ok(findExamples.length >= 6);
  for (const example of findExamples) {
    const plan = planRename([{ id: '1', title: example.from }], { mode: 'replace', find: example.find, replace: example.replace, regex: Boolean(example.regex) });
    assert.equal(plan.rows[0].to, example.to, example.label);
  }
});

test('{time}, numbering that starts again each day, and Title Case', () => {
  const { planRename } = globalThis.FlickrBulk;
  const photos = [
    { id: '1', title: 'a', taken: '2026-11-20 09:15:00' },
    { id: '2', title: 'b', taken: '2026-11-20 10:30:05' },
    { id: '3', title: 'c', taken: '2026-11-21 08:00:00' },
    { id: '4', title: 'd', taken: '2026-11-21 08:05:00' },
    { id: '5', title: 'e', taken: '2026-11-22 12:00:00' },
  ];
  const daily = planRename(photos, { pattern: '{date}_{n}', digits: 3, order: 'taken', restart: 'day' });
  assert.deepEqual(daily.rows.map(row => row.to), ['2026-11-20_001', '2026-11-20_002', '2026-11-21_001', '2026-11-21_002', '2026-11-22_001']);
  assert.deepEqual(daily.warnings, []);
  const timed = planRename(photos.slice(0, 2), { pattern: 'shoot_{date}_{time}', order: 'taken' });
  assert.deepEqual(timed.rows.map(row => row.to), ['shoot_2026-11-20_09-15-00', 'shoot_2026-11-20_10-30-05']);
  const titled = planRename([{ id: '1', title: 'day one_main stage-crew (b).JPG' }, { id: '2', title: 'IMG_4402.jpg' }], { mode: 'replace', find: '', caseMode: 'title' });
  assert.deepEqual(titled.rows.map(row => row.to), ['Day One_Main Stage-Crew (B).jpg', 'Img_4402.jpg']);
});

const Bulk = globalThis.FlickrBulk;
test('reads coordinates from text and map links', () => {
  const sydney = { lat: -33.8599, lon: 151.211 };
  for (const text of ['-33.8599, 151.2110', '(-33.8599, 151.2110)', '-33.8599 151.211', 'https://www.google.com/maps/@-33.8599,151.211,17z',
    'https://www.google.com/maps/place/X/@-33.1,151.0,17z/data=!3m1!4b1!4m6!3m5!1s0x0!8m2!3d-33.8599!4d151.211',
    'https://maps.google.com/?q=-33.8599,151.211', 'https://www.openstreetmap.org/#map=16/-33.8599/151.211']) assert.deepEqual(Bulk.parsePlace(text), sydney, text);
  for (const text of ['', 'Sydney', '200, 10', '-33.8', 'https://maps.app.goo.gl/abc123', '1, 2, 3']) assert.equal(Bulk.parsePlace(text), null, text);
});

test('has: and license: searches', () => {
  const one = { id: '1', title: 'a', description: '', tags: [], located: true, faves: 2, license: '4', licenceName: 'Attribution License' };
  const two = { id: '2', title: 'b', description: 'x', tags: ['t'], located: false, faves: 0, license: '0', licenceName: 'All Rights Reserved' };
  const find = text => [one, two].filter(photo => Bulk.matchesSearch(photo, Bulk.parseSearch(text))).map(photo => photo.id).join('');
  assert.deepEqual(['has:location', '-has:location', 'has:faves', 'has:tags', 'license:4', 'licence:reserved', 'has:nonsense'].map(find), ['1', '2', '1', '2', '1', '2', '']);
});
