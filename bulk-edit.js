// Pure helpers for bulk renaming and bulk description edits.
// Loaded in the browser before app.js and imported by the tests in Node.
(function (root) {
  'use strict';

  const collator = new Intl.Collator(undefined, {numeric: true, sensitivity: 'base'});
  const titleLimit = 255;
  const descriptionLimit = 10000;

  const naturalCompare = (a, b) => collator.compare(String(a ?? ''), String(b ?? ''));

  // "ZMO-001" -> {stem:'ZMO-', number:'001', tail:''}. Uses the last run of digits.
  function lastNumber(title) {
    const match = /^(.*?)(\d+)(\D*)$/.exec(String(title ?? ''));
    return match ? {stem: match[1], number: match[2], tail: match[3]} : null;
  }

  function commonPrefix(values) {
    if (!values.length) return '';
    let prefix = values[0];
    for (const value of values.slice(1)) {
      let i = 0;
      while (i < prefix.length && i < value.length && prefix[i] === value[i]) i++;
      prefix = prefix.slice(0, i);
      if (!prefix) break;
    }
    return prefix;
  }

  // Suggests a starting pattern from the selected titles, e.g. ZMO-001, ZMO-002 -> "ZMO-{n}", 3 digits.
  function suggestPattern(titles) {
    const parts = titles.map(lastNumber);
    const numbered = parts.filter(Boolean);
    const digits = Math.max(3, ...numbered.map(part => part.number.length));
    if (numbered.length && numbered.length === parts.length) {
      const stem = commonPrefix(numbered.map(part => part.stem));
      return {pattern: stem + '{n}', digits: Math.min(digits, 8)};
    }
    const stem = commonPrefix(titles.map(String)).replace(/[\s_-]*\d*$/, '');
    return {pattern: stem ? stem + '_{n}' : 'photo_{n}', digits: 3};
  }

  function sortPhotos(photos, order) {
    const list = photos.slice();
    const byTitle = (a, b) => naturalCompare(a.title, b.title);
    if (order === 'title') list.sort(byTitle);
    if (order === 'taken') list.sort((a, b) => Number(!a.taken) - Number(!b.taken) || naturalCompare(a.taken, b.taken) || byTitle(a, b));
    if (order === 'uploaded') list.sort((a, b) => (a.uploaded || 0) - (b.uploaded || 0) || byTitle(a, b));
    return list;
  }

  const takenDate = photo => /^\d{4}-\d{2}-\d{2}/.exec(photo.taken || '')?.[0] || '';
  const pad = (value, digits) => String(value).padStart(Math.max(1, Math.min(Number(digits) || 1, 10)), '0');

  function fillTokens(template, values) {
    return String(template ?? '').replace(/\{(n|title|date)\}/gi, (whole, name) => {
      const value = values[name.toLowerCase()];
      return value == null ? whole : value;
    });
  }

  function applyCase(value, mode) {
    if (mode === 'lower') return value.toLocaleLowerCase();
    if (mode === 'upper') return value.toLocaleUpperCase();
    return value;
  }

  // Builds a search function for find-and-replace; throws a readable error for a bad pattern.
  function replacer({find, replace = '', matchCase = false, regex = false}) {
    if (!find) return value => value;
    let expression;
    try {
      expression = new RegExp(regex ? find : find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), matchCase ? 'g' : 'gi');
    } catch (error) {
      throw Error('That regular expression is not valid. ' + error.message);
    }
    return value => value.replace(expression, regex ? replace : () => replace);
  }

  const hasNumberToken = template => /\{n\}/i.test(template || '');

  // Returns one row per photo with the proposed title, plus warnings for the whole batch.
  function planRename(photos, spec) {
    const mode = spec.mode === 'replace' ? 'replace' : 'pattern';
    const ordered = sortPhotos(photos, spec.order);
    const start = Number.isFinite(Number(spec.start)) ? Math.trunc(Number(spec.start)) : 1;
    const digits = Number(spec.digits) || 1;
    const warnings = [];
    let swap;
    if (mode === 'replace') swap = replacer(spec);
    if (mode === 'pattern' && !String(spec.pattern || '').trim()) warnings.push('Enter a name pattern.');
    if (mode === 'replace' && !spec.find && (spec.caseMode || 'keep') === 'keep') warnings.push('Enter text to find, or choose a case change.');
    const rows = ordered.map((photo, index) => {
      const from = String(photo.title ?? '');
      let to, error = '';
      if (mode === 'pattern') {
        let number = pad(start + index, digits);
        if (spec.numbering === 'keep') {
          const existing = lastNumber(from);
          if (existing) number = existing.number.length >= digits ? existing.number : pad(Number(existing.number), digits);
          else { number = ''; error = 'No number in the current title.'; }
        }
        to = fillTokens(spec.pattern, {n: number, title: from, date: takenDate(photo)});
      } else {
        to = swap(from);
      }
      to = applyCase(to, spec.caseMode).trim();
      if (!error && !to) error = 'The new title would be empty.';
      if (!error && to.length > titleLimit) error = 'The new title is longer than ' + titleLimit + ' characters.';
      return {id: photo.id, position: index + 1, from, to: error ? from : to, changed: !error && to !== from, error};
    });
    const names = new Map();
    for (const row of rows) names.set(row.to, (names.get(row.to) || 0) + 1);
    const duplicates = rows.filter(row => row.changed && names.get(row.to) > 1).length;
    if (duplicates) {
      warnings.push(mode === 'pattern' && !hasNumberToken(spec.pattern) ?
        duplicates + ' photos would get the same title. Add {n} to number them.' :
        duplicates + ' photos would share a title with another selected photo.');
    }
    return {rows, warnings, changed: rows.filter(row => row.changed).length, errors: rows.filter(row => row.error).length};
  }

  const separators = {newline: '\n', blank: '\n\n', space: ' ', none: ''};

  function planDescriptions(photos, spec) {
    const mode = spec.mode || 'keep';
    const warnings = [];
    let swap;
    if (mode === 'findReplace') {
      swap = replacer(spec);
      if (!spec.find) warnings.push('Enter text to find.');
    }
    if (['replace', 'append', 'prepend'].includes(mode) && !String(spec.text || '').trim() && mode !== 'replace') {
      warnings.push('Enter the text to add.');
    }
    const separator = separators[spec.separator] ?? '\n';
    const rows = photos.map((photo, index) => {
      const from = String(photo.description ?? '').replace(/\r\n?/g, '\n');
      const text = fillTokens(String(spec.text ?? '').replace(/\r\n?/g, '\n'), {
        n: String(index + 1), title: String(photo.title ?? ''), date: takenDate(photo),
      });
      let to = from;
      if (mode === 'replace') to = text;
      if (mode === 'clear') to = '';
      if (mode === 'append' && text.trim()) to = from.trim() ? from.replace(/\s+$/, '') + separator + text : text;
      if (mode === 'prepend' && text.trim()) to = from.trim() ? text + separator + from.replace(/^\s+/, '') : text;
      if (mode === 'findReplace') to = swap(from);
      const error = to.length > descriptionLimit ? 'The description is longer than ' + descriptionLimit.toLocaleString() + ' characters.' : '';
      return {id: photo.id, position: index + 1, title: String(photo.title ?? ''), from, to: error ? from : to, changed: !error && to !== from, error};
    });
    return {rows, warnings, changed: rows.filter(row => row.changed).length, errors: rows.filter(row => row.error).length};
  }

  // Accepts tags on separate lines or separated by commas.
  function parseTagInput(value) {
    return [...new Set(String(value ?? '').split(/[\r\n,]+/).map(tag => tag.trim()).filter(Boolean))];
  }

  // Merges planned title, description and tag changes into the request shape the server expects.
  function buildEdits({titles = [], descriptions = [], addTags = []} = {}) {
    const edits = new Map();
    const entry = id => edits.get(id) || edits.set(id, {id}).get(id);
    for (const row of titles) if (row.changed) entry(row.id).title = row.to;
    for (const row of descriptions) if (row.changed) entry(row.id).description = row.to;
    if (addTags.length) for (const row of descriptions.length ? descriptions : titles) if (!row.error) entry(row.id).addTags = addTags;
    return [...edits.values()];
  }

  // True when two clean tags differ by one added, removed or changed letter (redsea / readsea),
  // but never when their numbers differ (smash2025 / smash2026 are different events).
  function oneEditApart(a, b) {
    if (a === b || Math.abs(a.length - b.length) > 1) return false;
    if (a.replace(/\D/g, '') !== b.replace(/\D/g, '')) return false;
    if (a.length > b.length) [a, b] = [b, a];
    let i = 0, j = 0, edits = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { i++; j++; continue; }
      if (++edits > 1) return false;
      if (a.length === b.length) i++;
      j++;
    }
    return edits + (b.length - j) + (a.length - i) <= 1;
  }

  // Groups tags that are probably the same word spelt differently. Each group lists its tags once.
  function similarTagGroups(tags) {
    const usable = tags.filter(tag => tag.clean.length >= 4);
    const byLength = new Map();
    for (const tag of usable) byLength.set(tag.clean.length, [...(byLength.get(tag.clean.length) || []), tag]);
    const parent = new Map(usable.map(tag => [tag.clean, tag.clean]));
    const find = key => parent.get(key) === key ? key : find(parent.get(key));
    for (const tag of usable) {
      for (const other of [...(byLength.get(tag.clean.length) || []), ...(byLength.get(tag.clean.length + 1) || [])]) {
        if (other !== tag && oneEditApart(tag.clean, other.clean)) parent.set(find(other.clean), find(tag.clean));
      }
    }
    const groups = new Map();
    for (const tag of usable) groups.set(find(tag.clean), [...(groups.get(find(tag.clean)) || []), tag]);
    return [...groups.values()].filter(group => group.length > 1)
      .map(group => group.sort((a, b) => (b.count || 0) - (a.count || 0) || naturalCompare(a.clean, b.clean)));
  }

  const cameraName = /^(?:img|dsc[fn]?|_dsc|_mg|mvimg|pxl|dji|gopr|g[hx]\d\d|p\d{3}|dcim|image|photo|screenshot)[-_ ]?\d{2,}|^\d{8}[-_ ]\d{6}|\.(?:jpe?g|png|heic|heif|dng|cr[23]|nef|arw|raf|orf|rw2|tiff?)$/i;

  // Library health checks used by the "Needs attention" filter.
  const attention = {
    untitled: photo => !String(photo.rawTitle ?? photo.title ?? '').trim(),
    camera: photo => cameraName.test(String(photo.rawTitle ?? photo.title ?? '').trim()),
    noDescription: photo => photo.description !== undefined && !String(photo.description).trim(),
    noTags: photo => Array.isArray(photo.tags) && photo.tags.length === 0,
  };

  root.FlickrBulk = {
    naturalCompare, lastNumber, suggestPattern, sortPhotos, fillTokens, planRename, planDescriptions,
    parseTagInput, buildEdits, titleLimit, descriptionLimit, oneEditApart, similarTagGroups, attention,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
