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

  // Endings that editors and phones add after the frame number: a file extension, a copy number like
  // " (2)" or "-2", and edit labels like "-Edit" or "_HDR". They're skipped when finding a photo's number.
  const fileEnding = /\.(?:jpe?g|png|heic|heif|tiff?|dng|raw|cr[23]|nef|arw|webp|gif)$/i;
  const editEnding = /(?:\s*\(\d+\)|(?<=\d)-\d{1,2}|[ _-](?:edit|copy|hdr|pano|enhanced|final)(?:[ _-][a-z0-9]+)*)+$/i;
  const frameNumber = title => lastNumber(String(title ?? '').replace(fileEnding, '').replace(editEnding, ''));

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
    const parts = titles.map(frameNumber);
    const numbered = parts.filter(Boolean);
    const digits = Math.max(3, ...numbered.map(part => part.number.length));
    if (numbered.length && numbered.length === parts.length) {
      // Only a prefix every title shares in full: BLP and BKA have "B" in common, which isn't a name.
      const bare = stem => stem.replace(/[\s_-]+$/, '');
      const shared = commonPrefix(numbered.map(part => part.stem));
      const stem = shared && numbered.every(part => bare(part.stem) === bare(shared)) ? shared : 'photo_';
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

  const takenDate = photo => photo.takenUnknown ? '' : /^\d{4}-\d{2}-\d{2}/.exec(photo.taken || '')?.[0] || '';
  // {time} is the time taken as 10-30-00, since colons don't suit file names.
  const takenTime = photo => photo.takenUnknown ? '' : (/\d{2}:\d{2}:\d{2}/.exec(photo.taken || '')?.[0] || '').replace(/:/g, '-');
  const nameOnly = title => String(title ?? '').replace(fileEnding, '');
  // Titles that count as the same name: case, spaces at the ends and the file extension don't matter.
  const nameKey = title => nameOnly(String(title ?? '').trim()).toLowerCase();
  const pad = (value, digits) => String(value).padStart(Math.max(1, Math.min(Number(digits) || 1, 10)), '0');

  function fillTokens(template, values) {
    return String(template ?? '').replace(/\{(n|title|name|date|time)\}/gi, (whole, name) => {
      const value = values[name.toLowerCase()];
      return value == null ? whole : value;
    });
  }

  // Title Case starts each word with a capital: after a space, _, - or (. A dot isn't a word break, so .jpg stays .jpg.
  function applyCase(value, mode) {
    if (mode === 'lower') return value.toLocaleLowerCase();
    if (mode === 'upper') return value.toLocaleUpperCase();
    if (mode === 'title') return value.toLocaleLowerCase().replace(/(^|[\s_\-(])(\p{L})/gu, (whole, gap, letter) => gap + letter.toLocaleUpperCase());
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
  // Three ways to rename: a numbered pattern, find and replace, or text added to the start and end.
  function planRename(photos, spec) {
    const mode = ['replace', 'affix'].includes(spec.mode) ? spec.mode : 'pattern';
    const ordered = sortPhotos(photos, spec.order);
    const start = Number.isFinite(Number(spec.start)) && spec.start !== '' && spec.start != null ? Math.trunc(Number(spec.start)) : 1;
    const digits = Number(spec.digits) || (mode === 'affix' ? 3 : 1);
    const warnings = [];
    let swap;
    if (mode === 'replace') swap = replacer(spec);
    if (mode === 'pattern' && !String(spec.pattern || '').trim()) warnings.push('Enter a name pattern.');
    if (mode === 'replace' && !spec.find && (spec.caseMode || 'keep') === 'keep') warnings.push('Enter text to find, or choose a case change.');
    if (mode === 'affix' && !spec.prefix && !spec.suffix && (spec.caseMode || 'keep') === 'keep') warnings.push('Enter text to add to the start or the end.');
    const templates = mode === 'pattern' ? [spec.pattern] : mode === 'affix' ? [spec.prefix, spec.suffix] : [];
    const usesDate = templates.some(text => /\{(date|time)\}/i.test(String(text ?? '')));
    // Numbering can start again each day, for shoots over several days. Photos with no date count as one day.
    const perDay = spec.restart === 'day', dayCounts = new Map();
    const rows = ordered.map((photo, index) => {
      const from = String(photo.title ?? '');
      const day = takenDate(photo);
      const place = perDay ? dayCounts.get(day) || 0 : index;
      if (perDay) dayCounts.set(day, place + 1);
      const values = {n: pad(start + place, digits), title: from, name: nameOnly(from), date: day, time: takenTime(photo)};
      let to, error = '';
      if (usesDate && !values.date) error = 'No date taken to fill in {date} or {time}.';
      if (mode === 'pattern') {
        if (spec.numbering === 'keep') {
          const existing = frameNumber(from);
          if (existing) values.n = existing.number.length >= digits ? existing.number : pad(Number(existing.number), digits);
          else if (!error) { values.n = ''; error = 'No number in the current title.'; }
        }
        to = fillTokens(spec.pattern, values);
      } else if (mode === 'affix') {
        // The extension stays at the very end, and text that's already there isn't added twice.
        const extension = spec.keepExtension === false ? '' : fileEnding.exec(from)?.[0] || '';
        let base = extension ? from.slice(0, -extension.length) : from;
        const prefix = fillTokens(spec.prefix, values), suffix = fillTokens(spec.suffix, values);
        if (prefix && !base.toLowerCase().startsWith(prefix.toLowerCase())) base = prefix + base;
        if (suffix && !base.toLowerCase().endsWith(suffix.toLowerCase())) base += suffix;
        to = base + extension;
      } else {
        to = swap(from);
      }
      to = applyCase(to, spec.caseMode).trim();
      if (!error && !to) error = 'The new title would be empty.';
      if (!error && to.length > titleLimit) error = 'The new title is longer than ' + titleLimit + ' characters.';
      return {id: photo.id, position: index + 1, from, to: error ? from : to, changed: !error && to !== from, error};
    });
    const names = new Map();
    for (const row of rows) names.set(nameKey(row.to), (names.get(nameKey(row.to)) || 0) + 1);
    const duplicates = rows.filter(row => row.changed && names.get(nameKey(row.to)) > 1).length;
    if (duplicates) {
      warnings.push(mode === 'pattern' && !hasNumberToken(spec.pattern) ?
        duplicates + ' photos would get the same title. Add {n} to number them.' :
        duplicates + ' photos would share a title with another selected photo.');
    }
    // How many titles the Find text turns up in, so it can be checked before replacing anything.
    let found = null;
    if (mode === 'replace' && spec.find) {
      const expression = new RegExp(spec.regex ? spec.find : spec.find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), spec.matchCase ? '' : 'i');
      found = rows.filter(row => expression.test(row.from)).length;
    }
    return {rows, warnings, found, changed: rows.filter(row => row.changed).length, errors: rows.filter(row => row.error).length};
  }

  // Photos whose titles are the same name, ignoring case and the file extension: two cameras
  // that both made BKA001.jpg, or a photo uploaded twice.
  function sameNameIds(photos) {
    const groups = new Map();
    for (const photo of photos) {
      const key = nameKey(photo.rawTitle ?? photo.title);
      if (key) groups.set(key, [...(groups.get(key) || []), photo.id]);
    }
    return new Set([...groups.values()].filter(ids => ids.length > 1).flat());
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
      const raw = String(spec.text ?? '').replace(/\r\n?/g, '\n');
      const text = spec.literal ? raw : fillTokens(raw, {n: String(index + 1), title: String(photo.title ?? ''), date: takenDate(photo)});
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
  function buildEdits({titles = [], descriptions = [], dates = [], addTags = []} = {}) {
    const edits = new Map();
    const entry = id => edits.get(id) || edits.set(id, {id}).get(id);
    for (const row of titles) if (row.changed) entry(row.id).title = row.to;
    for (const row of dates) if (row.changed) entry(row.id).taken = row.to;
    for (const row of descriptions) if (row.changed) entry(row.id).description = row.to;
    if (addTags.length) for (const row of descriptions.length ? descriptions : titles) if (!row.error) entry(row.id).addTags = addTags;
    return [...edits.values()];
  }

  // True when two clean tags differ by one added, removed or changed letter (redsea / readsea),
  // but never when their numbers differ (expo2025 / expo2026 are different events).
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

  // Dates taken are camera wall-clock times ("2026-11-04 10:30:00") with no time zone, so all the
  // arithmetic happens in UTC to stay clear of daylight saving jumps on this computer.
  function parseTaken(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(value ?? '').trim());
    if (!match) return null;
    const [year, month, day, hour, minute, second] = match.slice(1).map(value => Number(value ?? 0));
    const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || hour > 23 || minute > 59 || second > 59) return null;
    return date;
  }

  const two = value => String(value).padStart(2, '0');
  const formatTaken = date => `${date.getUTCFullYear()}-${two(date.getUTCMonth() + 1)}-${two(date.getUTCDate())} ` +
    `${two(date.getUTCHours())}:${two(date.getUTCMinutes())}:${two(date.getUTCSeconds())}`;

  function takenProblem(date, now) {
    if (date.getUTCFullYear() < 1826) return 'That’s before photography existed.';
    if (date.getTime() > now + 86400000) return 'That’s in the future.';
    return '';
  }

  // Shifts every date by the same amount (a wrong camera clock) or sets one date for all.
  // A date in a camera or phone filename: IMG_20231104_103000, PXL_20231104_103000123,
  // 2023-11-04 10.30.00, "Screenshot 2023-11-04 at 10.30.00", IMG-20231104-WA0001 (date only).
  const compactName = /(?<!\d)(19[89]\d|20\d\d)(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:[ _T-]?([01]\d|2[0-3])([0-5]\d)([0-5]\d)\d{0,3}(?!\d)|(?!\d))/;
  const spacedName = /(?<!\d)(19[89]\d|20\d\d)[-_.](0[1-9]|1[0-2])[-_.](0[1-9]|[12]\d|3[01])(?:(?:[ _T-]|\s+at\s+)([01]\d|2[0-3])[.:_-]([0-5]\d)(?:[.:_-]([0-5]\d))?)?(?!\d)/i;
  function dateFromName(name) {
    const text = String(name ?? '');
    const match = spacedName.exec(text) || compactName.exec(text);
    if (!match) return '';
    const [, year, month, day, hour = '00', minute = '00', second = '00'] = match;
    const value = `${year}-${month}-${day} ${hour}:${minute}:${second ?? '00'}`;
    return parseTaken(value) ? value : '';
  }

  // The upload time, as wall-clock time on this computer (dates taken have no time zone).
  function uploadedAsTaken(uploaded) {
    const date = new Date(uploaded * 1000);
    return new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds()));
  }

  function planDates(photos, spec, now = Date.now()) {
    const warnings = [];
    const fromName = spec.mode === 'filename', fromUpload = spec.mode === 'uploaded';
    const shift = !['set', 'filename', 'uploaded'].includes(spec.mode);
    const sign = Number(spec.direction) < 0 ? -1 : 1;
    const minutes = sign * ((Number(spec.days) || 0) * 1440 + (Number(spec.hours) || 0) * 60 + (Number(spec.minutes) || 0));
    // Only "Set one date" uses the date picker. The title and upload modes find a date for each photo.
    const target = spec.mode === 'set' ? parseTaken(spec.when) : null;
    if (shift && !minutes) warnings.push('Enter how far to move the dates.');
    if (spec.mode === 'set' && !target) warnings.push('Choose a date and time.');
    const rows = photos.map((photo, index) => {
      const from = photo.takenUnknown ? '' : String(photo.taken ?? '');
      const current = parseTaken(from);
      let next = null, error = '';
      if (fromName) {
        const found = dateFromName(photo.rawTitle ?? photo.title);
        if (found) next = parseTaken(found);
        else error = 'No date in the title';
      } else if (fromUpload) {
        if (photo.uploaded) next = uploadedAsTaken(photo.uploaded);
        else error = 'No upload date';
      } else if (shift) {
        if (!current) error = 'No date taken to move.';
        else next = new Date(current.getTime() + minutes * 60000);
      } else if (target) {
        next = new Date(target);
        if (spec.keepTime && current) next.setUTCHours(current.getUTCHours(), current.getUTCMinutes(), current.getUTCSeconds());
      }
      if (next && !error) error = takenProblem(next, now);
      const to = next && !error ? formatTaken(next) : from;
      return {id: photo.id, position: index + 1, title: String(photo.title ?? ''), from, to, changed: !error && Boolean(next) && to !== from, error};
    });
    return {rows, warnings, changed: rows.filter(row => row.changed).length, errors: rows.filter(row => row.error).length};
  }

  // Why a photo's date taken looks wrong, or '' when it looks fine.
  function dateProblem(photo, now = Date.now()) {
    const date = photo.takenUnknown ? null : parseTaken(photo.taken);
    if (!date) return 'No date taken';
    if (photo.taken.startsWith('1970-01-01')) return 'Camera clock reset (1970)';
    if (date.getUTCFullYear() < 1900) return 'Before 1900';
    if (date.getTime() > now + 86400000) return 'Date is in the future';
    if (photo.uploaded && date.getTime() > photo.uploaded * 1000 + 86400000) return 'Taken after it was uploaded';
    return '';
  }

  // Photos sharing a title and an exact date taken are almost always the same shot uploaded twice.
  function duplicateIds(photos) {
    const groups = new Map();
    for (const photo of photos) {
      const title = String(photo.rawTitle ?? photo.title ?? '').trim().toLowerCase();
      if (!title || photo.takenUnknown || !photo.taken) continue;
      const key = title + '\n' + photo.taken;
      groups.set(key, [...(groups.get(key) || []), photo.id]);
    }
    return new Set([...groups.values()].filter(ids => ids.length > 1).flat());
  }
  // "No date taken" is its own check: Flickr knows the photo has no date (often an export that
  // dropped the camera data), which is different from a date that looks wrong.
  attention.noDate = photo => dateProblem(photo) === 'No date taken';
  attention.dateIssue = photo => !['', 'No date taken'].includes(dateProblem(photo));

  // Search syntax:
  //   sunset bondi        every word must appear in the title, description or tags
  //   "opening night"     an exact phrase
  //   -blurry             leave out photos containing a word (works with any form below)
  //   title: desc: tag:   look in one place only, e.g. tag:cosplay or title:"day one"
  //   taken:2026-11       taken in that year, month or day; before: and after: work too
  //   zmo-010..zmo-050    numbered titles in a range (zmo-010..050 works as well)
  //   starts:ZMO_ ends:_d1  titles that start or end with this (ends: looks past .jpg too)
  //   ext:jpeg  ext:none  the title's file ending, or titles without one
  //   like:ZMO_001        titles in the same style, with any numbers: ZMO_002, ZMO_150, but not ZMO001
  //   a OR b              photos that match either side
  const searchFields = {title: 'title', desc: 'description', description: 'description', tag: 'tag', tags: 'tag', taken: 'taken', before: 'before', after: 'after',
    starts: 'starts', ends: 'ends', ext: 'ext', like: 'like', has: 'has', license: 'licence', licence: 'licence'};
  const stemKey = value => String(value).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const tagKey = value => String(value).toLowerCase().replace(/[^\p{L}\p{N}:=]/gu, '');

  // Splits a search at each OR that's outside quotes, so "rock OR roll" stays one phrase.
  function orSides(query) {
    const sides = [''];
    for (const part of String(query ?? '').match(/"[^"]*"?|\s+OR\s+|[^"\s]+|\s+/g) || []) {
      if (/^\s+OR\s+$/.test(part)) sides.push('');
      else sides[sides.length - 1] += part;
    }
    return sides.filter(side => side.trim());
  }

  function parseSearch(query) {
    const sides = orSides(query);
    if (sides.length > 1) return [{kind: 'or', negate: false, groups: sides.map(parseSearch)}];
    const terms = [];
    const pattern = /(-?)(?:([a-z]+):)?(?:"([^"]*)"?|(\S+))/gi;
    for (const match of String(query ?? '').matchAll(pattern)) {
      const negate = match[1] === '-';
      let field = match[2] ? searchFields[match[2].toLowerCase()] : '';
      let value = match[3] ?? match[4] ?? '';
      if (match[2] && !field) value = match[2] + ':' + value; // "10:30" or "http:" is just a word
      if (!value && !field) continue;
      const range = !field && /^(.*?)(\d+)\.\.(.*?)(\d+)$/.exec(value);
      if (range && (!range[3] || stemKey(range[3]) === stemKey(range[1]))) {
        const [low, high] = [Number(range[2]), Number(range[4])].sort((a, b) => a - b);
        terms.push({kind: 'range', negate, stem: stemKey(range[1]), low, high});
        continue;
      }
      if (!value) continue;
      terms.push({kind: field || 'any', negate, value: value.toLowerCase()});
    }
    return terms;
  }

  //   has:location  has:faves  has:comments  has:views  has:description  has:tags  has:date
  //   license:0  license:"attribution"   by licence number or part of its name
  const hasDetail = {
    location: photo => Boolean(photo.located), faves: photo => photo.faves > 0, comments: photo => photo.comments > 0,
    views: photo => photo.views > 0, description: photo => Boolean(String(photo.description ?? '').trim()),
    tags: photo => (photo.tags || []).length > 0, date: photo => Boolean(photo.taken) && !photo.takenUnknown,
  };

  // Reads a latitude and longitude from "-33.87, 151.21", a Google Maps link or an OpenStreetMap link.
  function parsePlace(text) {
    const value = String(text ?? '').trim();
    const number = '(-?\\d{1,3}(?:\\.\\d+)?)';
    const match = new RegExp('!3d' + number + '!4d' + number).exec(value) || new RegExp('@' + number + ',' + number).exec(value) ||
      new RegExp('[?&](?:q|query|ll)=' + number + '(?:,|%2C)\\s*' + number, 'i').exec(value) ||
      new RegExp('#map=\\d+/' + number + '/' + number).exec(value) || new RegExp('^\\(?' + number + '\\s*[,\\s]\\s*' + number + '\\)?$').exec(value);
    if (!match) return null;
    const lat = Number(match[1]), lon = Number(match[2]);
    return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? {lat, lon} : null;
  }

  function matchesTerm(photo, term) {
    const title = String(photo.rawTitle ?? photo.title ?? '').toLowerCase();
    const description = String(photo.description ?? '').toLowerCase();
    const tags = photo.tags || [];
    const taken = photo.takenUnknown ? '' : String(photo.taken ?? '');
    switch (term.kind) {
      case 'range': {
        const part = frameNumber(title);
        return Boolean(part) && stemKey(part.stem) === term.stem && Number(part.number) >= term.low && Number(part.number) <= term.high;
      }
      case 'or': return term.groups.some(group => matchesSearch(photo, group));
      case 'title': return title.includes(term.value);
      case 'starts': return title.startsWith(term.value);
      case 'ends': return title.endsWith(term.value) || nameOnly(title).endsWith(term.value);
      case 'ext': return fileExtension(title) === (term.value === 'none' ? '' : term.value.replace(/^\./, ''));
      case 'like': return titleStyle(title) === titleStyle(term.value);
      case 'has': return hasDetail[term.value]?.(photo) ?? false;
      case 'licence': return photo.license !== undefined && (photo.license === term.value || String(photo.licenceName ?? '').toLowerCase().includes(term.value));
      case 'description': return description.includes(term.value);
      case 'tag': return tags.includes(tagKey(term.value));
      case 'taken': return Boolean(taken) && taken.startsWith(term.value);
      case 'before': return Boolean(taken) && taken < term.value;
      case 'after': return Boolean(taken) && taken >= term.value;
      default: {
        const key = tagKey(term.value);
        return title.includes(term.value) || description.includes(term.value) || (Boolean(key) && tags.some(tag => tag.includes(key)));
      }
    }
  }

  const matchesSearch = (photo, terms) => terms.every(term => matchesTerm(photo, term) !== term.negate);

  // A title's style: its letters and separators, with every run of digits as #. ZMO_001.jpg and
  // ZMO_150 share the style "zmo_#"; ZMO001 is a different one.
  const titleStyle = title => nameOnly(String(title ?? '').trim()).toLowerCase().replace(/\d+/g, '#');
  const fileExtension = title => (fileEnding.exec(String(title ?? '').trim())?.[0] || '').slice(1).toLowerCase();

  // Naming styles used by more than one photo, most common first, with an example of each.
  // label shows the example with its digits as #: BLP_047.jpg is "BLP_###".
  function titleStyles(photos) {
    const styles = new Map();
    for (const photo of photos) {
      const title = String(photo.rawTitle ?? photo.title ?? '').trim();
      const key = titleStyle(title);
      if (!key.includes('#')) continue;
      const style = styles.get(key) || {key, example: nameOnly(title), count: 0};
      style.count++;
      styles.set(key, style);
    }
    return [...styles.values()].filter(style => style.count > 1)
      .map(style => ({...style, label: style.example.replace(/\d/g, '#')}))
      .sort((a, b) => b.count - a.count || naturalCompare(a.label, b.label));
  }

  // How many titles end in each file ending; '' is titles without one.
  function fileEndings(photos) {
    const endings = new Map();
    for (const photo of photos) {
      const ending = fileExtension(photo.rawTitle ?? photo.title);
      endings.set(ending, (endings.get(ending) || 0) + 1);
    }
    return [...endings].map(([ending, count]) => ({ending, count})).sort((a, b) => b.count - a.count);
  }

  // Find and replace examples shown in Rename. A click fills in the fields; the tests check each gives its result.
  const findExamples = [
    {label: 'Change a code', from: 'ZMO_001', to: 'EVT_001', find: 'ZMO', replace: 'EVT'},
    {label: 'Remove .jpg', from: 'BLP_047.jpg', to: 'BLP_047', find: '\\.(jpe?g|png|heic|tiff?|dng|raw)$', replace: '', regex: true},
    {label: 'Dashes to underscores', from: 'ZMO-001', to: 'ZMO_001', find: '-', replace: '_'},
    {label: 'Spaces to underscores', from: 'Day 1 Stage', to: 'Day_1_Stage', find: ' ', replace: '_'},
    {label: 'Add _ before the number', from: 'ZMO001', to: 'ZMO_001', find: '^([A-Za-z]+)(\\d+)', replace: '$1_$2', regex: true},
    {label: 'Take the _ out', from: 'ZMO_001', to: 'ZMO001', find: '^([A-Za-z]+)_(\\d+)', replace: '$1$2', regex: true},
    {label: 'Remove a prefix', from: 'IMG_4402.jpg', to: '4402.jpg', find: '^IMG_', replace: '', regex: true},
    {label: 'Remove -Edit and (2)', from: 'ZMO_003-Edit (2).jpg', to: 'ZMO_003.jpg', find: '(-Edit| \\(\\d+\\))+(?=\\.\\w+$|$)', replace: '', regex: true},
  ];

  root.FlickrBulk = {
    parsePlace, parseSearch, matchesSearch, titleStyle, titleStyles, fileEndings, findExamples,
    parseTaken, formatTaken, planDates, dateProblem, duplicateIds, dateFromName,
    naturalCompare, lastNumber, suggestPattern, sortPhotos, fillTokens, planRename, planDescriptions, nameKey, sameNameIds,
    parseTagInput, buildEdits, titleLimit, descriptionLimit, oneEditApart, similarTagGroups, attention,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
