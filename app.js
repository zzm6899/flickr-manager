const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
const plain = value => typeof value === 'string' ? value : typeof value?._content === 'string' ? value._content : '';
const count = n => n.toLocaleString();
const privacyNames = {public:'Public', private:'Private', friends:'Friends', family:'Family', 'friends-family':'Friends and family'};
// Photos per page, chosen at the top of the grid and remembered in this browser.
const perPageOptions = [10, 25, 50, 100, 200];
const savedPerPage = (() => { try { return Number(localStorage.getItem('flickrManager.perPage')); } catch { return 0; } })();
const samples = [
  ['Coastal light','coast','1473116763249-2faaef81ccda'],
  ['Kyoto after dark','city','1493976040374-85c8e12f0c0e'],
  ['Mountain air','outdoors','1464822759023-fed622ff2c3b'],
  ['After the rain','city','1519501025264-65ba15a82390'],
  ['Last light on water','coast','1500375592092-40eb2168fd21'],
  ['Sunday flowers','','1490750967868-88aa4486c946'],
  ['Desert road','outdoors','1500530855697-b586d89ba3ee'],
  ['Soft morning','','1470252649378-9c29740c9fa8'],
  ['Looking up','city','1511818966892-d7d671e672a2'],
  ['Window seat','','1445116572660-236099ec97a0'],
  ['Still water','coast','1464278533981-50106e6176b1'],
  ['Night passage','city','1519608487953-e999c86e7455']
];
const state = {
  configured: false, canRemember: false, remembered: false, credentialWarning: false, uploadRunning: false, bulkVisibility: false, albumReorder: false, albumCover: false,
  bulkEdit: false, staySignedIn: false, anchor: '', statusLoaded: false, tagTools: false,
  dateEdit: false, stats: null, statsLoading: false, statsError: '', showSelected: false, selectMode: false, tagFilter: '', tagSelected: new Set(), tagNames: null, tagsLoading: false, visibleTags: [],
  connected: false, canDelete: false, loading: false, syncing: false, busy: false, stop: false,
  library: new Map(samples.map(([title, album, image], i) => {
    const id = String(i + 1);
    const url = 'https://images.unsplash.com/photo-' + image + '?auto=format&fit=crop&w=';
    const tags = [['coast', 'sea'], ['city', 'night'], ['mountains'], ['city', 'rain'], ['sea', 'sunset'], ['flowers'], ['desert', 'road'], [], ['city'], ['travel'], ['sea'], ['city', 'night']][i];
    return [id, {id, title, album, thumb:url + '600&q=80', preview:url + '1400&q=85', uploaded:1727300000 - i * 86400, privacy:i % 3 ? 'public' : 'private', description:'', taken:'', tags}];
  })),
  albums: [
    {id:'coast', title:'Coastline', description:'Along the water.', photos:3},
    {id:'city', title:'City nights', description:'An evening in the city.', photos:4},
    {id:'outdoors', title:'Outdoors', description:'Away from the city.', photos:2}
  ],
  unfiled: new Set(samples.flatMap(([, album], i) => album ? [] : [String(i + 1)])),
  view: 'all', albumId: '', albumPhotos: [], request: 0,
  selected: new Set(), matches: [], page: 0, perPage: perPageOptions.includes(savedPerPage) ? savedPerPage : 50, activity: null, reorder: null
};

async function api(path, payload) {
  const options = payload instanceof FormData ? {method:'POST', body:payload} :
    payload === undefined ? {} : {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload)};
  const response = await fetch(path, options);
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) {
    throw Object.assign(Error(data?.error || 'The local server returned an invalid response.'), {httpStatus:response.status});
  }
  return data;
}

function photoFromFlickr(photo, fallback) {
  const id = String(photo.id);
  const original = photo.server && photo.secret ? 'https://live.staticflickr.com/' + photo.server + '/' + id + '_' + photo.secret + '_m.jpg' : '';
  const friend = Number(photo.isfriend) === 1;
  const family = Number(photo.isfamily) === 1;
  let privacy = fallback?.privacy;
  if (photo.ispublic !== undefined) {
    privacy = Number(photo.ispublic) === 1 ? 'public' : 'private';
    if (privacy !== 'public' && (friend || family)) privacy = friend && family ? 'friends-family' : friend ? 'friends' : 'family';
  }
  const thumb = photo.url_m || photo.url_q || photo.url_t || photo.url_z || fallback?.thumb || original;
  return {
    id, title: plain(photo.title) || fallback?.title || 'Untitled photo',
    rawTitle: photo.title !== undefined ? plain(photo.title) : fallback?.rawTitle ?? fallback?.title ?? '',
    owner: photo.owner || fallback?.owner,
    thumb, preview: photo.url_l || photo.url_z || fallback?.preview || thumb,
    uploaded: Number(photo.dateupload || fallback?.uploaded || 0), privacy,
    description: photo.description !== undefined ? plain(photo.description) : fallback?.description,
    tags: photo.tags !== undefined ? String(photo.tags).split(' ').filter(Boolean) : fallback?.tags,
    taken: photo.datetaken || fallback?.taken || '',
    views: photo.views !== undefined ? Number(photo.views) || 0 : fallback?.views,
    takenUnknown: photo.datetakenunknown !== undefined ? Number(photo.datetakenunknown) === 1 : fallback?.takenUnknown,
    license: photo.license !== undefined ? String(photo.license) : fallback?.license,
    licenceName: photo.license !== undefined ? state.licences?.[photo.license] || '' : fallback?.licenceName,
    place: photo.latitude === undefined ? fallback?.place : Number(photo.latitude) !== 0 || Number(photo.longitude) !== 0 ?
      {lat: Number(photo.latitude), lon: Number(photo.longitude), accuracy: Math.min(16, Math.max(1, Math.trunc(Number(photo.accuracy)) || 16))} : null,
    faves: photo.count_faves !== undefined ? Number(photo.count_faves) || 0 : fallback?.faves,
    comments: photo.count_comments !== undefined ? Number(photo.count_comments) || 0 : fallback?.comments,
    located: photo.latitude !== undefined ? Number(photo.latitude) !== 0 || Number(photo.longitude) !== 0 : fallback?.located
  };
}

const isMac = /Mac/.test(navigator.platform || navigator.userAgent);
const launcher = () => state.launcher === 'windows-app' ? '<strong>Flickr Manager</strong> from the Start menu' :
  state.launcher === 'mac-app' ? '<strong>Flickr Manager</strong> from Applications' :
  '<strong>Start Flickr Manager' + ((state.platform ? state.platform === 'mac' : isMac) ? '.command' : '.cmd') + '</strong>';
const storeName = () => state.rememberIn === 'Keychain' ? 'your macOS Keychain' : 'Windows';
const currentAlbum = () => state.albums.find(album => album.id === state.albumId);
const photoLink = photo => photo.owner ? 'https://www.flickr.com/photos/' + encodeURIComponent(photo.owner) + '/' + encodeURIComponent(photo.id) : '';
const showNotice = (message, kind = 'info') => {
  if (!message) return;
  clearTimeout(showNotice.timer);
  $('notice').textContent = message;
  $('notice').className = 'notice ' + kind;
  $('notice').setAttribute('role', kind === 'error' ? 'alert' : 'status');
  $('notice').hidden = false;
  showNotice.timer = setTimeout(() => $('notice').hidden = true, kind === 'error' ? 11000 : 6500);
};
const showError = message => showNotice(message, 'error');

// Albums whose names share a start, like "Show 26 | Stage" and "Show 26 | Crew", sit together under that
// start, which folds away. Each album shows its cover. Sort order and folded groups are remembered.
const albumSortKey = 'flickrManager.albumSort';
const albumGroupsKey = 'flickrManager.albumGroupsClosed';
const remembered = (key, fallback) => { try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; } };
const remember = (key, value) => { try { localStorage.setItem(key, value); } catch {} };
const closedGroups = () => { try { return new Set(JSON.parse(remembered(albumGroupsKey, '[]'))); } catch { return new Set(); } };
const albumParts = title => {
  const match = /^(.+?)\s*(?:\||·|–|—|:|\s-\s)\s*(.+)$/.exec(title);
  return match ? [match[1].trim(), match[2].trim()] : ['', title];
};
function sortAlbums(albums, sort) {
  const size = album => Number(album.photos) || 0;
  if (sort === 'az') return [...albums].sort((a, b) => Bulk.naturalCompare(a.title, b.title));
  if (sort === 'size') return [...albums].sort((a, b) => size(b) - size(a));
  if (sort === 'new') return [...albums].sort((a, b) => (Number(b.date_create) || 0) - (Number(a.date_create) || 0));
  return albums;
}
function albumButton(album, name) {
  const cover = state.library.get(String(album.primary ?? ''))?.thumb;
  return `<button class="nav album-link" data-album="${esc(album.id)}" title="${esc(album.title)}" ${album.id === state.albumId ? 'aria-current="page"' : ''}>
    <span class="album-label">${cover ? `<img class="album-thumb" src="${esc(cover)}" alt="" loading="lazy">` : '<i class="album-thumb"></i>'}<span class="album-name">${esc(name)}</span></span>
    <span>${count(Number(album.photos) || 0)}</span></button>`;
}

function drawAlbums() {
  const query = $('albumSearch').value.trim().toLowerCase();
  const sort = remembered(albumSortKey, 'flickr');
  $('albumSort').value = sort;
  const entries = sortAlbums(state.albums.filter(album => album.title.toLowerCase().includes(query)), sort);
  // A start counts as a group once two or more albums share it, whatever the search shows.
  const shared = new Map();
  for (const album of state.albums) {
    const key = albumParts(album.title)[0].toLowerCase();
    if (key) shared.set(key, (shared.get(key) || 0) + 1);
  }
  const blocks = [], groups = new Map();
  for (const album of entries) {
    const [start, rest] = albumParts(album.title);
    const key = start.toLowerCase();
    if (!key || shared.get(key) < 2) { blocks.push({album}); continue; }
    if (!groups.has(key)) { groups.set(key, {key, name: start, albums: []}); blocks.push(groups.get(key)); }
    groups.get(key).albums.push([album, rest]);
  }
  const closed = closedGroups();
  $('albumNav').innerHTML = blocks.map(block => {
    if (block.album) return albumButton(block.album, block.album.title);
    const open = Boolean(query) || !closed.has(block.key) || block.albums.some(([album]) => album.id === state.albumId);
    const photos = block.albums.reduce((sum, [album]) => sum + (Number(album.photos) || 0), 0);
    return `<div class="album-group">
      <button type="button" class="nav album-group-head" data-album-group="${esc(block.key)}" aria-expanded="${open}" title="${esc(block.name)}: ${count(block.albums.length)} albums, ${count(photos)} photos">
        <span class="album-label"><i class="chevron" aria-hidden="true"></i><span class="album-name">${esc(block.name)}</span></span><span>${count(photos)}</span></button>
      <div class="album-group-items"${open ? '' : ' hidden'}>${block.albums.map(([album, rest]) => albumButton(album, rest)).join('')}</div>
    </div>`;
  }).join('') || '<p class="side-empty">' + (query ? 'No matching albums.' : 'No albums yet.') + '</p>';
  $('saveAlbumOrder').hidden = !state.connected || sort === 'flickr' || Boolean(query) || state.albums.length < 2 ||
    sortAlbums(state.albums, sort).every((album, index) => album === state.albums[index]);
  $('allCount').textContent = count(state.library.size);
  $('unfiledCount').textContent = count(state.unfiled.size);
  $('tagCount').textContent = count(new Set([...state.library.values()].flatMap(photo => photo.tags || [])).size);
  for (const button of document.querySelectorAll('[data-view]')) {
    if (!state.albumId && button.dataset.view === state.view) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
}

function renderSelection() {
  $('selectHint').hidden = state.selected.size > 0 || state.matches.length < 2;
  if (state.reorder) {
    $('selectionBar').hidden = true;
    return;
  }
  const n = state.selected.size;
  $('selectionBar').hidden = n === 0;
  $('selectionCount').textContent = count(n) + (n === 1 ? ' photo selected' : ' photos selected');
  const shown = new Set(state.matches.map(photo => photo.id));
  const hidden = [...state.selected].filter(id => !shown.has(id)).length;
  $('selectionHidden').hidden = !hidden;
  $('selectionHidden').textContent = hidden ? count(hidden) + ' hidden by the search or filters' : '';
  $('showSelected').setAttribute('aria-pressed', String(state.showSelected));
  $('showSelected').textContent = state.showSelected ? 'Show all matching' : 'Show selected only';
  $('invertSelection').disabled = state.showSelected || !state.matches.length || state.busy;
  const picked = n ? selectedPhotos().slice(0, 6) : [];
  $('selectionThumbs').innerHTML = picked.map(photo => photo.thumb ? `<img src="${esc(photo.thumb)}" alt="" loading="lazy" decoding="async">` : '<span class="thumb-blank"></span>').join('') +
    (n > picked.length ? `<span class="thumb-more">+${count(n - picked.length)}</span>` : '');
  $('move').hidden = !state.albumId;
  $('remove').hidden = !state.albumId;
  for (const menu of [$('albumMenu'), $('moreMenu')]) {
    const off = state.busy || state.loading;
    menu.setAttribute('aria-disabled', String(off));
    if (off || !n) menu.open = false;
  }
  const album = currentAlbum();
  const cover = $('setAlbumCover');
  cover.hidden = !album || n !== 1;
  cover.disabled = state.busy || state.loading || (album?.primary && state.selected.has(String(album.primary)));
  $('add').disabled = $('move').disabled = state.busy || state.loading;
  for (const id of ['renamePhotos','editDetails','editEach','editDates','changeVisibility','remove','createSelected','delete','clear',...photoTools]) $(id).disabled = state.busy || state.loading;
  $('markFine').hidden = !$('attention').value;
  $('markFine').disabled = state.busy || state.loading;
  const allSelected = state.matches.length && state.matches.every(photo => state.selected.has(photo.id));
  $('selectMatching').textContent = allSelected ? 'Clear matching' : 'Select all matching';
  $('selectMatching').disabled = !state.matches.length || state.busy || state.loading;
}

function render() {
  const album = currentAlbum();
  const reorder = state.reorder;
  const unfiled = state.view === 'unfiled' && !album;
  const tagsView = state.view === 'tags' && !album && !reorder;
  const statsView = state.view === 'stats' && !album && !reorder;
  const feedView = state.view === 'feed' && !album && !reorder;
  const panelView = tagsView || statsView || feedView;
  $('heading').textContent = album?.title || (feedView ? 'Comments' : statsView ? 'Stats' : tagsView ? 'Tags' : unfiled ? 'Not in an album' : 'All photos');
  $('breadcrumb').textContent = (album ? 'Albums / ' : 'Library / ') + $('heading').textContent;
  $('context').textContent = album ? album.description || '' :
    tagsView ? 'Every tag in your library. Rename, merge or remove a tag on all its photos at once.' :
    feedView ? 'What people have said on your photos in the last 30 days.' :
    statsView ? 'How your library is put together, and how people find your photos.' :
    unfiled ? 'Photos that don’t belong to an album.' : '';
  $('query').placeholder = album ? 'Search this album…' : 'Search titles, descriptions and tags…';
  $('albumTools').hidden = !album;
  const albumLink = $('viewAlbum');
  albumLink.hidden = !album?.url;
  if (album?.url) albumLink.href = album.url;
  else albumLink.removeAttribute('href');
  $('reorderAlbum').hidden = Boolean(reorder);
  $('reorderAlbum').disabled = state.busy || state.loading || state.albumPhotos.length < 2;
  $('sort').querySelector('[value=album]').hidden = !album;
  for (const id of ['newAlbum','editAlbum','deleteAlbum','refresh','connect','credentialSettings']) $(id).disabled = state.busy || state.loading || Boolean(reorder);
  for (const button of document.querySelectorAll('[data-view], #albumNav [data-album]')) button.disabled = Boolean(reorder);
  $('albumSearch').disabled = $('activity').disabled = Boolean(reorder);
  $('upload').disabled = Boolean(reorder) || ((state.busy || state.loading) && !state.uploadRunning);
  $('upload').textContent = state.uploadRunning ? 'Queue another upload' : 'Upload photos';
  renderUploadQueue();
  renderGridReorder();
  $('tagsPanel').hidden = !tagsView;
  $('statsPanel').hidden = !statsView;
  $('feedPanel').hidden = !feedView;
  $('photoToolbar').hidden = panelView || Boolean(reorder);
  $('grid').hidden = $('resultCount').hidden = $('sizeOption').hidden = panelView;
  if (panelView) {
    $('selectHint').hidden = true;
    state.matches = [];
    $('pager').hidden = $('pagerTop').hidden = $('selectionBar').hidden = true;
    if (tagsView) renderTags();
    else if (feedView) renderFeed();
    else renderStats();
    return;
  }
  const query = $('query').value.trim().toLowerCase();
  const terms = Bulk.parseSearch($('query').value);
  const visibility = $('filter').value;
  const need = $('attention').value;
  const sort = $('sort').value;
  const scope = album ? state.albumPhotos : [...state.library.values()];
  const inView = p => (!unfiled || state.unfiled.has(p.id)) && (!state.tagFilter || (p.tags || []).includes(state.tagFilter));
  const viewed = scope.filter(inView);
  const checks = healthChecks(viewed);
  for (const option of $('attention').options) {
    if (!option.value) continue;
    option.dataset.label ??= option.textContent;
    option.textContent = option.dataset.label + ' (' + count(viewed.filter(checks[option.value]).length) + ')';
  }
  $('tagFilterChip').hidden = !state.tagFilter;
  $('tagFilterChip').textContent = state.tagFilter ? 'Tagged “' + tagName(state.tagFilter) + '” ✕' : '';
  $('tagFilterChip').setAttribute('aria-label', 'Remove tag filter ' + tagName(state.tagFilter));
  if (state.showSelected && !state.selected.size) state.showSelected = false;
  const matches = reorder ? reorder.photos : state.loading ? [] : state.showSelected ? scope.filter(p => state.selected.has(p.id)) :
    scope.filter(p => inView(p) && (!visibility || p.privacy === visibility) && (!need || checks[need](p)) && Bulk.matchesSearch(p, terms));
  if (!reorder) {
    if (sort === 'title') matches.sort((a,b) => a.title.localeCompare(b.title, undefined, {numeric:true}));
    if (sort === 'old') matches.sort((a,b) => a.uploaded - b.uploaded);
    if (sort === 'new') matches.sort((a,b) => b.uploaded - a.uploaded);
    // Keep each set of duplicates side by side, oldest upload first.
    if (need === 'duplicates') matches.sort((a,b) => Bulk.naturalCompare(a.title, b.title) || (a.taken || '').localeCompare(b.taken || '') || a.uploaded - b.uploaded);
  }
  state.matches = matches;
  const pages = Math.max(1, Math.ceil(matches.length / state.perPage));
  state.page = Math.min(Math.max(0, state.page), pages - 1);
  const first = reorder ? 0 : state.page * state.perPage;
  const visible = reorder ? matches : matches.slice(first, first + state.perPage);
  $('resultCount').textContent = state.loading ? 'Loading photos…' :
    (visible.length < matches.length ? count(first + 1) + '–' + count(first + visible.length) + ' of ' : '') +
    count(matches.length) + (matches.length === 1 ? ' photo' : ' photos') + (state.showSelected ? ' selected' : '');
  $('grid').classList.toggle('select-mode', state.selectMode && !reorder);
  for (const size of ['small', 'large']) $('grid').classList.toggle(size, gridSize() === size);
  $('gridSize').value = gridSize();
  $('photoToolbar').classList.toggle('showing-selected', state.showSelected);
  const group = reorder ? groupedSelection() : null;
  const groupFirst = group ? matches.findIndex(photo => group.has(photo.id)) : -1;
  const groupLast = group ? matches.findLastIndex(photo => group.has(photo.id)) : -1;
  $('grid').classList.toggle('reordering-grid', Boolean(reorder));
  $('grid').innerHTML = visible.map((photo, index) => {
    const id = esc(photo.id), title = esc(photo.title);
    const selected = state.selected.has(photo.id);
    const meta = need === 'dateIssue' || need === 'noDate' ? Bulk.dateProblem(photo) :
      need === 'duplicates' ? 'Uploaded ' + new Date(photo.uploaded * 1000).toLocaleString() :
      state.unfiled.has(photo.id) ? 'Not in an album' : photo.privacy ? privacyNames[photo.privacy] : 'In an album';
    const reach = [photo.views && plural(photo.views, 'view'), photo.faves && plural(photo.faves, 'fave'), photo.comments && plural(photo.comments, 'comment')].filter(Boolean).join(' · ');
    const groupMember = group?.has(photo.id);
    const steps = reorder ? `<div class="grid-reorder-steps">
      <span aria-label="Position ${index + 1}">${index + 1}</span>
      <button type="button" class="square" data-grid-step="up" aria-label="Move ${title} earlier" ${(groupMember ? groupFirst : index) === 0 ? 'disabled' : ''}>↑</button>
      <button type="button" class="square" data-grid-step="down" aria-label="Move ${title} later" ${(groupMember ? groupLast : index) === matches.length - 1 ? 'disabled' : ''}>↓</button>
    </div>` : '';
    return `<article class="card${selected ? ' selected' : ''}" ${reorder ? `data-reorder-id="${id}" draggable="true"` : ''}>
      <button class="thumb" type="button" data-preview="${id}" ${reorder ? 'draggable="true" tabindex="-1"' : ''} aria-label="${reorder ? 'Drag' : 'Open'} ${title}">${photo.thumb ? `<img src="${esc(photo.thumb)}" alt="" ${reorder ? 'draggable="false"' : ''} loading="lazy" decoding="async">` : ''}</button>
      <label class="pick"><input type="checkbox" data-select="${id}" aria-label="Select ${title}" ${selected ? 'checked' : ''} ${state.busy ? 'disabled' : ''}></label>
      ${String(album?.primary ?? '') === photo.id ? '<span class="cover-badge">Album cover</span>' : ''}
      <div class="card-body"><span class="card-title" title="${title}">${title}</span><span class="card-meta">${esc(meta)}${reach ? `<span class="card-reach"> · ${esc(reach)}</span>` : ''}</span></div>
      ${steps}
    </article>`;
  }).join('') || '<div class="empty">' + (state.loading ? 'Getting the photos from Flickr.' :
    'No matching photos.' + (query || visibility || need || state.tagFilter ? ' <button class="button" type="button" id="clearFilters">Clear search and filters</button>' : '')) + '</div>';
  renderPager(matches.length, pages);
  renderSelection();
}

// Previous and next page buttons at the top and bottom of the grid, plus the page number box.
function renderPager(total, pages) {
  const hide = Boolean(state.reorder) || state.loading || !total;
  $('pagerTop').hidden = hide || total <= perPageOptions[0];
  $('pager').hidden = hide || pages < 2;
  $('perPage').value = String(state.perPage);
  for (const button of document.querySelectorAll('[data-page]')) {
    const back = ['first', 'prev'].includes(button.dataset.page);
    button.disabled = back ? state.page === 0 : state.page >= pages - 1;
  }
  $('pageStatus').textContent = 'Page ' + count(state.page + 1) + ' of ' + count(pages);
  $('pageNumber').value = String(state.page + 1);
  $('pageNumber').max = String(pages);
  $('pageTotal').textContent = count(pages);
}

function goToPage(page) {
  state.page = page;
  render();
  $('photoResultRow').scrollIntoView({block: 'nearest'});
  if ($('photoResultRow').getBoundingClientRect().top < 0) $('photoResultRow').scrollIntoView({block: 'start'});
}

function clearSelection() {
  state.selected.clear();
  state.anchor = '';
  state.showSelected = false;
}

function resetSelection() {
  clearSelection();
  state.showSelected = false;
  state.page = 0;
}

async function browse(view, albumId = '') {
  if (state.busy || state.syncing || state.reorder) return;
  const request = ++state.request;
  state.view = view;
  state.albumId = albumId;
  state.albumPhotos = [];
  state.tagFilter = '';
  state.loading = Boolean(albumId && state.connected);
  $('query').value = '';
  $('filter').value = '';
  $('attention').value = '';
  if (view === 'tags') { state.tagSelected.clear(); loadTagNames(); }
  if (view === 'stats') { loadStats(); loadTagNames(); }
  if (view === 'feed') loadFeed();
  // On a phone the menu covers the photos, so it closes once something is picked.
  document.querySelector('.sidebar').classList.remove('albums-open');
  $('toggleAlbums').setAttribute('aria-expanded', 'false');
  $('sort').value = albumId ? 'album' : 'new';
  resetSelection();
  drawAlbums();
  if (!state.connected && albumId) state.albumPhotos = [...state.library.values()].filter(p => p.album === albumId);
  render();
  if (!state.loading) return;
  try {
    const data = await api('/api/album?id=' + encodeURIComponent(albumId));
    if (request !== state.request) return;
    state.albumPhotos = data.photo.map(p => photoFromFlickr(p, state.library.get(String(p.id))));
  } catch (error) {
    if (request === state.request) showError(error.message);
  } finally {
    if (request === state.request) { state.loading = false; render(); }
  }
}

async function refreshLibrary(albumId = state.albumId) {
  const request = ++state.request;
  state.syncing = true;
  state.loading = true;
  render();
  try {
    const data = await api('/api/library');
    if (request !== state.request) return;
    state.licences = data.licenses || {};
    state.library = new Map(data.photos.map(p => [String(p.id), photoFromFlickr(p)]));
    state.unfiled = new Set(data.unfiled.map(p => String(p.id)));
    state.albums = data.albums.map(a => ({...a, id:String(a.id), title:plain(a.title) || 'Untitled album', description:plain(a.description)}));
    // A tag added since the spellings were fetched means they're out of date; they reload when next needed.
    if (state.tagNames && [...state.library.values()].some(photo => (photo.tags || []).some(tag => !state.tagNames.has(tag)))) state.tagNames = null;
    state.albumId = state.albums.some(a => a.id === albumId) ? albumId : '';
    state.albumPhotos = [];
    if (!state.albumId && $('sort').value === 'album') $('sort').value = 'new';
    if (state.albumId) {
      const result = await api('/api/album?id=' + encodeURIComponent(state.albumId));
      if (request !== state.request) return;
      state.albumPhotos = result.photo.map(p => photoFromFlickr(p, state.library.get(String(p.id))));
    }
    for (const id of state.selected) if (!state.library.has(id) && !state.albumPhotos.some(p => p.id === id)) state.selected.delete(id);
  } finally {
    if (request === state.request) { state.syncing = state.loading = false; drawAlbums(); render(); }
  }
}

function connectPrompt() {
  if (state.configured) {
    location.href = '/api/connect';
    return;
  }
  credentialSettings();
}

const keyShape = {key: /^[0-9a-f]{32}$/i, secret: /^[0-9a-f]{16}$/i};
const keyHints = {
  key: ['Flickr API keys are 32 letters and numbers. Check you copied the whole key.', 'Looks like a Flickr API key.'],
  secret: ['Flickr secrets are 16 letters and numbers. Check you copied the whole secret.', 'Looks like a Flickr secret.']
};

function credentialSettings() {
  if (location.protocol === 'file:') {
    dialog('Start Flickr Manager', '<p>Double-click ' + launcher() + '. It opens the local app in your browser, where you can enter your Flickr credentials.</p>');
    return;
  }
  const remember = state.canRemember ? `<label class="remember"><input type="checkbox" name="remember" ${state.remembered || !state.configured ? 'checked' : ''}>
    <span>Remember on this computer<small>${state.rememberIn === 'Keychain' ? 'Saves the key in your macOS Keychain' : 'Saves the key encrypted for your Windows user'} and keeps you signed in after restarts.</small></span></label>` : '';
  const forget = state.configured || state.credentialWarning ?
    '<div><button type="button" id="forgetCredentials" class="button danger">Forget API credentials</button></div>' : '';
  const status = state.credentialWarning ? '<p class="callout warn">' + esc(storeName()) + ' could not read the saved credentials. Enter them again to continue.</p>' :
    state.remembered ? '<p class="callout">Your credentials are saved on this computer. Enter new ones below to replace them.</p>' : '';
  dialog(state.configured ? 'Flickr API settings' : 'Log in to Flickr', status +
    `<ol class="mini-steps">
      <li class="active">Paste your key and secret</li><li>Approve on Flickr</li><li>Back here, signed in</li>
    </ol>
    <p>Find them under <a href="https://www.flickr.com/services/apps/by/me" target="_blank" rel="noopener noreferrer">your Flickr apps ↗</a>. No key yet? <a href="https://www.flickr.com/services/api/keys/" target="_blank" rel="noopener noreferrer">Request one ↗</a> (Flickr Pro required).</p>
    <label>API key<input name="key" maxlength="256" autocomplete="off" spellcheck="false" required placeholder="32 characters" aria-describedby="keyHint"><small class="field-hint" id="keyHint" aria-live="polite"></small></label>
    <label>API secret<span class="secret-field"><input name="secret" type="password" maxlength="256" autocomplete="off" spellcheck="false" required placeholder="16 characters" aria-describedby="secretHint"><button type="button" class="button subtle" id="toggleSecret" aria-pressed="false">Show</button></span><small class="field-hint" id="secretHint" aria-live="polite"></small></label>
    ${remember}<small>Flickr opens next. Approve Flickr Manager there and you’ll come straight back here.</small>${forget}`, 'Continue to Flickr', async form => {
      const key = form.get('key').trim(), secret = form.get('secret').trim();
      if (!key || !secret) throw Error('Enter both your Flickr API key and secret.');
      await api('/api/credentials', { key, secret, remember:form.has('remember') });
      $('dialogForm').reset();
      $('submitDialog').textContent = 'Opening Flickr…';
      location.href = '/api/connect';
    });
  const fields = $('dialogForm').elements;
  const check = name => {
    const value = fields[name].value.trim();
    const hint = $(name + 'Hint');
    const ok = keyShape[name].test(value);
    hint.textContent = value ? keyHints[name][ok ? 1 : 0] : '';
    hint.className = 'field-hint ' + (value ? ok ? 'good' : 'warn' : '');
    if (value && !ok) fields[name].setAttribute('aria-invalid', 'true');
    else fields[name].removeAttribute('aria-invalid');
  };
  for (const name of ['key', 'secret']) fields[name].oninput = () => check(name);
  // Flickr shows "Key" and "Secret" together, so a paste of both fills both fields.
  fields.key.onpaste = event => {
    const text = event.clipboardData?.getData('text') || '';
    const key = text.match(/\b[0-9a-f]{32}\b/i)?.[0];
    const secret = text.match(/\b[0-9a-f]{16}\b/i)?.[0];
    if (key && secret && text.trim() !== key) {
      event.preventDefault();
      fields.key.value = key;
      fields.secret.value = secret;
      check('key');
      check('secret');
      showNotice('Pasted the key and secret.');
    }
  };
  $('toggleSecret').onclick = () => {
    const shown = fields.secret.type === 'text';
    fields.secret.type = shown ? 'password' : 'text';
    $('toggleSecret').textContent = shown ? 'Show' : 'Hide';
    $('toggleSecret').setAttribute('aria-pressed', String(!shown));
  };
  if (forget) $('forgetCredentials').onclick = () => {
    dialog('Forget API credentials', '<p>Remove these credentials from Flickr Manager on this computer and log out?</p>',
      'Forget credentials', async () => {
        await api('/api/credentials', {action:'forget'});
        location.reload();
      });
  };
}

function authProblem(message, kind) {
  const fix = kind === 'credentials';
  dialog('Couldn’t log in to Flickr', `<p class="callout warn">${esc(message)}</p>` +
    (fix ? '<p>Open API settings to check your key and secret, then try again.</p>' :
      '<p>Nothing was changed on Flickr. You can try again now.</p>'),
    fix ? 'Check API settings' : 'Try again', () => {
      if (fix) return credentialSettings();
      location.href = '/api/connect';
    });
}

let submitAction;
const modal = $('dialog');
function dialog(title, body, label = '', submit, wide = false) {
  $('dialogTitle').textContent = title;
  previewShown = previewStep;
  $('dialogForm').oninput = $('dialogForm').onchange = null;
  $('submitDialog').classList.remove('danger-fill');
  modal.classList.remove('each');
  $('dialogBody').innerHTML = body;
  $('dialogError').hidden = true;
  $('submitDialog').hidden = !label;
  $('submitDialog').disabled = false;
  $('submitDialog').textContent = label;
  $('cancelDialog').textContent = label ? 'Cancel' : 'Close';
  $('closeDialog').disabled = false;
  $('cancelDialog').disabled = false;
  modal.classList.toggle('wide', wide);
  submitAction = submit;
  if (!modal.open) modal.showModal();
  ($('dialogBody').querySelector('input,select,textarea') || $('closeDialog')).focus();
}

function closeDialog() { if (!$('closeDialog').disabled) modal.close(); }
$('closeDialog').onclick = $('cancelDialog').onclick = closeDialog;
modal.addEventListener('cancel', event => { if ($('closeDialog').disabled) event.preventDefault(); });
$('dialogForm').onsubmit = async event => {
  event.preventDefault();
  if (!submitAction || $('submitDialog').disabled) return;
  $('submitDialog').disabled = $('closeDialog').disabled = $('cancelDialog').disabled = true;
  $('dialogError').hidden = true;
  try { await submitAction(new FormData(event.currentTarget)); }
  catch (error) {
    if (modal.open) { $('dialogError').textContent = error.message; $('dialogError').hidden = false; }
    else showError(error.message);
  } finally {
    $('submitDialog').disabled = $('closeDialog').disabled = $('cancelDialog').disabled = false;
  }
};

const newAlbumOption = 'new';

function albumField({exclude = '', defaultId = '', allowNew = false} = {}) {
  const candidates = state.albums.filter(a => a.id !== exclude);
  const names = new Map();
  for (const album of candidates) names.set(album.title, (names.get(album.title) || 0) + 1);
  const options = candidates.map(a => `<option value="${esc(a.id)}" ${a.id === defaultId ? 'selected' : ''}>${esc(a.title + (names.get(a.title) > 1 ? ' · ' + a.id : ''))}</option>`).join('');
  const fresh = allowNew ? `<option value="${newAlbumOption}">+ New album…</option>` : '';
  return `<label>Destination album<select name="album" required><option value="">Choose an album…</option>${fresh}${options}</select></label>`;
}

function privacyField(value) {
  const options = Object.entries(privacyNames).map(([key, label]) => `<option value="${key}" ${key === value ? 'selected' : ''}>${label}</option>`).join('');
  const prompt = value === '' ? '<option value="" selected disabled>Choose visibility…</option>' : '';
  return '<label>Visibility<select name="privacy" required>' + prompt + options + '</select></label>';
}

// Tag boxes: each tag is a chip with its own remove button, with suggestions underneath.
// The tags travel in a hidden field, one per line, so forms read them the same way as before.
const tagChip = tag => `<li class="tag-chip"><span>${esc(tag)}</span><button type="button" class="tag-x" data-untag aria-label="Remove ${esc(tag)}">×</button></li>`;
function tagEditor(name, label, tags = [], hint = 'Press Enter or type a comma after each tag.') {
  return `<div class="tag-field" data-tag-field="${name}">
    <label for="${name}Input">${label} <small>${hint}</small></label>
    <ul class="tag-box">${tags.map(tagChip).join('')}<li class="tag-entry"><input id="${name}Input" class="tag-input" autocomplete="off" spellcheck="false" placeholder="Add a tag…"></li></ul>
    <input type="hidden" name="${name}">
    <div class="presets tag-suggest" hidden></div>
  </div>`;
}
const tagsField = tags => tagEditor('tags', 'Tags', tags);

// related() lists suggestions for an empty box as {name, note}; allowed limits typed matches to those tags.
function wireTagEditor(field, {related = () => suggestedTags([]), allowed = null} = {}) {
  const box = field.querySelector('.tag-box');
  const entry = field.querySelector('.tag-entry');
  const input = field.querySelector('.tag-input');
  const hidden = field.querySelector('input[type=hidden]');
  const suggest = field.querySelector('.tag-suggest');
  const split = text => text.split(/[\r\n,]+/).map(tag => tag.trim()).filter(Boolean);
  const chips = () => [...box.querySelectorAll('.tag-chip span')].map(span => span.textContent);
  let ideas = null;
  const draw = () => {
    const typed = cleanTag(input.value);
    const have = new Set(chips().map(cleanTag));
    const items = typed
      ? tagStats().filter(tag => !have.has(tag.clean) && tag.clean.includes(typed) && (!allowed || allowed.has(tag.clean)))
        .sort((a, b) => b.clean.startsWith(typed) - a.clean.startsWith(typed) || b.count - a.count)
        .slice(0, 10).map(tag => ({name:tag.name, note:count(tag.count)}))
      : (ideas ||= related()).filter(item => !have.has(cleanTag(item.name))).slice(0, 10);
    suggest.innerHTML = (items.length && !typed ? '<span class="tag-suggest-label">Suggested</span>' : '') + items.map(item =>
      `<button type="button" class="chip" data-suggest="${esc(item.name)}">${esc(item.name)}${item.note ? ` <small>${esc(item.note)}</small>` : ''}</button>`).join('');
    suggest.hidden = !items.length;
  };
  const sync = () => { hidden.value = [...new Set([...chips(), ...split(input.value)])].join('\n'); draw(); };
  const changed = () => { sync(); hidden.dispatchEvent(new Event('input', {bubbles:true})); };
  const add = tags => {
    const have = new Set(chips().map(cleanTag));
    for (const tag of tags) {
      const key = cleanTag(tag);
      if (!key || have.has(key)) continue;
      have.add(key);
      entry.insertAdjacentHTML('beforebegin', tagChip(tag));
    }
  };
  input.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if ((event.key === 'Enter' || event.key === ',') && input.value.trim()) {
      event.preventDefault();
      add(split(input.value));
      input.value = '';
      changed();
    } else if (event.key === 'Backspace' && !input.value && box.querySelector('.tag-chip')) {
      [...box.querySelectorAll('.tag-chip')].pop().remove();
      changed();
    }
  });
  // Phone keyboards don't always report the comma key, so commas in the text finish tags too.
  input.addEventListener('input', () => {
    if (input.value.includes(',')) {
      const parts = input.value.split(',');
      input.value = parts.pop().trimStart();
      add(split(parts.join(',')));
    }
    sync();
  });
  input.addEventListener('paste', event => {
    const text = event.clipboardData?.getData('text') || '';
    if (!/[\r\n,]/.test(text)) return;
    event.preventDefault();
    add(split(input.value + ',' + text));
    input.value = '';
    changed();
  });
  box.addEventListener('click', event => {
    const remove = event.target.closest('[data-untag]');
    if (remove) {
      remove.closest('.tag-chip').remove();
      changed();
    }
    input.focus();
  });
  suggest.addEventListener('click', event => {
    const chip = event.target.closest('[data-suggest]');
    if (!chip) return;
    add([chip.dataset.suggest]);
    input.value = '';
    changed();
    input.focus();
  });
  field.redraw = () => { ideas = null; draw(); };
  sync();
}

// Tags worth offering for these photos: ones that turn up alongside their tags elsewhere,
// then the open album's usual tags, then the library's most used. Notes say how many already have each.
function suggestedTags(photos) {
  const ids = new Set(photos.map(photo => photo.id));
  const own = new Map();
  for (const photo of photos) for (const tag of photo.tags || []) own.set(tag, (own.get(tag) || 0) + 1);
  const score = new Map();
  const bump = (tag, by) => score.set(tag, (score.get(tag) || 0) + by);
  if (own.size) for (const photo of state.library.values()) {
    if (ids.has(photo.id)) continue;
    const tags = photo.tags || [];
    const shared = tags.filter(tag => own.has(tag)).length;
    if (shared) for (const tag of tags) bump(tag, shared);
  }
  if (state.albumId) for (const photo of state.albumPhotos) if (!ids.has(photo.id)) for (const tag of photo.tags || []) bump(tag, 0.5);
  const useful = tag => !/[:=]/.test(tag) && (own.get(tag) || 0) < Math.max(photos.length, 1);
  let ranked = [...score].sort((a, b) => b[1] - a[1]).map(([tag]) => tag).filter(useful);
  if (ranked.length < 10) {
    const seen = new Set(ranked);
    ranked = ranked.concat(tagStats().sort((a, b) => b.count - a.count).map(tag => tag.clean).filter(tag => !seen.has(tag) && useful(tag)));
  }
  return ranked.slice(0, 12).map(tag => ({name:tagName(tag), note: photos.length > 1 && own.get(tag) ? `on ${own.get(tag)} of ${photos.length}` : ''}));
}
const descriptionField = value => `<label>Description<textarea name="description" rows="3">${esc(value)}</textarea></label>`;
const parseTags = value => [...new Set(String(value).split(/\r?\n/).map(tag => tag.trim()).filter(Boolean))];

// The photo editor. Its tabs load only when opened, because each one costs a few calls to Flickr.
const photoTabs = [['details', 'Details'], ['people', 'Comments & faves'], ['info', 'Photo info'], ['views', 'Views']];
async function preview(id, tab = 'details') {
  if (state.busy) return;
  const list = state.view === 'feed' ? [] : state.matches;
  const position = list.findIndex(item => item.id === id);
  const photo = list[position] || state.library.get(id);
  if (!photo) return;
  const image = photo.preview ? `<img class="photo-preview" src="${esc(photo.preview)}" alt="${esc(photo.title)}">` : '';
  const link = photoLink(photo);
  const safeLink = link ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer">Open on Flickr ↗</a>` : '';
  if (!state.connected) return dialog(photo.title, image + '<p>Connect to Flickr to edit photo details.</p>', '', null, true);
  const view = ++preview.request;
  dialog(photo.title, image + '<p>Loading photo details…</p>', '', null, true);
  try {
    const details = await api('/api/photo?id=' + encodeURIComponent(id));
    if (!modal.open || view !== preview.request) return;
    const fields = `<label>Title<input name="title" maxlength="255" value="${esc(details.title)}"></label>
      ${descriptionField(details.description)}${tagsField(details.tags || [])}${privacyField(details.privacy || 'private')}
      ${details.dateTaken ? '<small>Taken ' + esc(details.dateTaken) + '</small>' : ''}${safeLink}`;
    const steps = list.length > 1 && position >= 0 ? `<div class="photo-step"><button type="button" class="button" data-step="-1" ${position ? '' : 'disabled'}>‹ Previous</button>
      <span>${count(position + 1)} of ${count(list.length)}</span><button type="button" class="button" data-step="1" ${position < list.length - 1 ? '' : 'disabled'}>Next ›</button></div>` : '';
    dialog('Edit photo details', `<div class="photo-tabs" role="tablist" aria-label="About this photo">${photoTabs.map(([key, name]) =>
      `<button type="button" role="tab" id="tab-${key}" data-tab="${key}" aria-controls="pane-${key}">${esc(name)}</button>`).join('')}</div>
      <div class="photo-editor"><div>${image}${steps}</div><div class="metadata">${photoTabs.map(([key]) =>
        `<div class="photo-pane" role="tabpanel" id="pane-${key}" aria-labelledby="tab-${key}" hidden>${key === 'details' ? fields : ''}</div>`).join('')}</div></div>`, 'Save details', async form => {
      const tags = parseTags(form.get('tags'));
      const update = {id};
      for (const field of ['title','description','privacy']) {
        if (form.get(field) !== String(details[field] ?? '').replace(/\r\n?/g, '\n')) update[field] = form.get(field);
      }
      if (form.get('tags') !== (details.tags || []).join('\n').replace(/\r\n?/g, '\n')) update.tags = tags;
      if (Object.keys(update).length === 1) { modal.close(); return; }
      const result = await api('/api/photo', update);
      if (Array.isArray(result.updated)) {
        for (const key of result.updated) details[key] = update[key];
      }
      if (result.errors?.length) {
        const issues = result.errors.map(e => typeof e === 'string' ? e : e.message || e.error || 'Flickr rejected a field.');
        throw Error((result.updated?.length ? 'Some fields were saved. ' : '') + issues.join(' '));
      }
      modal.close();
      showNotice('Photo details saved.');
      await refreshLibrary();
    }, true);
    const form = $('dialogForm');
    const tagField = form.querySelector('[data-tag-field]');
    wireTagEditor(tagField, {related: () => suggestedTags([photo])});
    if (!state.tagNames) loadTagNames().then(() => tagField.isConnected && tagField.redraw());
    const written = () => ['title', 'description', 'privacy', 'tags', 'comment'].map(name => form.elements[name]?.value ?? '').join('\n\n');
    const before = written();
    // The "save them first" message goes once the fields change or another tab opens.
    const calm = () => { $('dialogError').hidden = true; };
    form.oninput = calm;
    const loaded = new Set(['details']);
    let current = tab;
    const show = async key => {
      calm();
      current = key;
      for (const [name] of photoTabs) {
        $('tab-' + name).setAttribute('aria-selected', String(name === key));
        $('tab-' + name).tabIndex = name === key ? 0 : -1;
        $('pane-' + name).hidden = name !== key;
      }
      $('submitDialog').hidden = key !== 'details';
      $('cancelDialog').textContent = key === 'details' ? 'Cancel' : 'Close';
      if (loaded.has(key)) return;
      loaded.add(key);
      const pane = $('pane-' + key);
      pane.innerHTML = '<p>Loading…</p>';
      try {
        const data = await api('/api/photo-more?part=' + key + '&id=' + encodeURIComponent(id));
        if (pane.isConnected) drawPhotoPane(key, pane, data, photo);
      } catch (error) {
        loaded.delete(key);
        if (pane.isConnected) pane.innerHTML = '<p>' + esc(error.message) + '</p>';
      }
    };
    form.querySelector('.photo-tabs').onclick = event => {
      const button = event.target.closest('[data-tab]');
      if (button) show(button.dataset.tab);
    };
    form.querySelector('.photo-tabs').onkeydown = event => {
      const move = {ArrowRight: 1, ArrowLeft: -1}[event.key];
      if (!move) return;
      event.preventDefault();
      const next = photoTabs[(photoTabs.findIndex(([key]) => key === current) + move + photoTabs.length) % photoTabs.length][0];
      show(next);
      $('tab-' + next).focus();
    };
    for (const button of form.querySelectorAll('[data-step]')) button.onclick = () => {
      if (written() !== before) {
        $('dialogError').textContent = 'You have changes on this photo. Save them, or choose Cancel to drop them, before moving on.';
        $('dialogError').hidden = false;
        return;
      }
      preview(list[position + Number(button.dataset.step)].id, current);
    };
    show(tab);
  } catch (error) {
    if (modal.open && view === preview.request) {
      dialog(photo.title, image + '<p>' + esc(error.message) + '</p>' + safeLink, '', null, true);
    }
  }
}

const partProblem = (value, codes = {}) => value?.error ? '<p>' + esc(codes[value.code] || value.error) + '</p>' : '';
const dayText = seconds => seconds ? new Date(seconds * 1000).toLocaleDateString(undefined, {day:'numeric', month:'short', year:'numeric'}) : '';

function drawPhotoPane(key, pane, data, photo) {
  if (key === 'people') return drawPeople(pane, data, photo);
  if (key === 'views') {
    const off = partProblem(data.daily, {1: 'Flickr only counts daily views for Pro accounts with stats turned on.'});
    if (off) { pane.innerHTML = off; return; }
    const sum = field => data.daily.reduce((total, day) => total + day[field], 0);
    pane.innerHTML = `<h3>Last 14 days: ${plural(sum('views'), 'view')}, ${plural(sum('faves'), 'fave')}, ${plural(sum('comments'), 'comment')}</h3>
      ${columns(data.daily.map(day => ({value: day.views, label: String(Number(day.date.slice(-2))), tip: dayLabel(day.date) + ': ' + plural(day.views, 'view')})))}
      <p>${plural(photo.views || 0, 'view')} in all.</p>
      <h3>Where yesterday’s views came from</h3>${partProblem(data.domains, {2: 'Nothing was recorded yesterday.'}) || (data.domains.length ? hbars(data.domains.map(item => ({name: item.name, value: item.views}))) : '<p>Nothing was recorded yesterday.</p>')}`;
    return;
  }
  const tag = name => data.exif.tags?.find(item => item.tag === name)?.value || '';
  const biggest = Array.isArray(data.sizes) ? [...data.sizes].sort((a, b) => b.width * b.height - a.width * a.height)[0] : null;
  const facts = [
    ['Camera', data.exif.camera || [tag('Make'), tag('Model')].filter(Boolean).join(' ')], ['Lens', tag('LensModel') || tag('Lens')],
    ['Shutter', tag('ExposureTime')], ['Aperture', tag('FNumber')], ['ISO', tag('ISO')], ['Focal length', tag('FocalLength')], ['Flash', tag('Flash')],
    ['Taken', photo.takenUnknown ? '' : photo.taken], ['Size on Flickr', biggest ? count(biggest.width) + ' × ' + count(biggest.height) : ''],
    ['Licence', photo.licenceName], ['Location', photo.place ? photo.place.lat + ', ' + photo.place.lon : ''],
    ['Albums', data.places.albums?.map(item => item.title).join(', ')], ['Groups', data.places.groups?.map(item => item.title).join(', ')],
  ].filter(([, value]) => value);
  const rest = data.exif.tags || [];
  pane.innerHTML = `${partProblem(data.exif, {2: 'Camera details are hidden for this photo.'})}
    <dl class="facts">${facts.map(([name, value]) => `<dt>${esc(name)}</dt><dd>${esc(value)}</dd>`).join('')}</dl>
    ${photo.place ? `<a href="https://www.openstreetmap.org/?mlat=${photo.place.lat}&mlon=${photo.place.lon}#map=15/${photo.place.lat}/${photo.place.lon}" target="_blank" rel="noopener noreferrer">Show on a map ↗</a>` : ''}
    ${rest.length ? `<details><summary>All camera data (${count(rest.length)})</summary><dl class="facts">${rest.map(item => `<dt>${esc(item.label || item.tag)}</dt><dd>${esc(item.value)}</dd>`).join('')}</dl></details>` : ''}`;
}

function drawPeople(pane, data, photo, draft = '') {
  const list = Array.isArray(data.comments) ? data.comments : [];
  const faves = data.faves.people || [];
  pane.innerHTML = `<h3>Comments (${count(list.length)})</h3>
    ${partProblem(data.comments) || (list.length ? `<ul class="comments">${list.map(item => `<li><header><strong>${esc(item.author.name)}</strong><small>${esc(dayText(item.at))}</small>
      <button type="button" class="link-button" data-uncomment="${esc(item.id)}">Delete</button></header><p>${esc(item.text)}</p></li>`).join('')}</ul>` : '<p>No comments yet.</p>')}
    <label>Reply<textarea name="comment" rows="2" maxlength="5000"></textarea></label>
    <button type="button" class="button" data-comment disabled>Post comment</button>
    <p class="dialog-error" data-comment-error role="alert" hidden></p>
    <h3>Faves (${count(data.faves.total || 0)})</h3>
    ${partProblem(data.faves) || (faves.length ? `<p>${esc(faves.map(item => item.name).join(', '))}${data.faves.total > faves.length ? ' and ' + count(data.faves.total - faves.length) + ' more' : ''}</p>` : '<p>No faves yet.</p>')}`;
  const box = pane.querySelector('textarea'), post = pane.querySelector('[data-comment]'), problem = pane.querySelector('[data-comment-error]');
  box.oninput = () => { post.disabled = !box.value.trim(); };
  box.value = draft;
  box.oninput();
  const send = async (button, payload, message) => {
    button.disabled = true;
    problem.hidden = true;
    try {
      const result = await api('/api/comments', {photoId: photo.id, ...payload});
      const saved = state.library.get(photo.id);
      if (saved && Array.isArray(result.comments)) saved.comments = result.comments.length;
      if (pane.isConnected) drawPeople(pane, {...data, comments: result.comments}, photo, payload.action === 'add' ? '' : box.value);
      showNotice(message, 'success');
    } catch (error) {
      problem.textContent = error.message;
      problem.hidden = false;
      button.disabled = false;
    }
  };
  post.onclick = () => send(post, {action: 'add', text: box.value}, 'Comment posted.');
  // Deleting a comment can't be undone, so the first click only asks.
  for (const button of pane.querySelectorAll('[data-uncomment]')) button.onclick = event => {
    if (event.detail > 1) return; // a double-click isn't an answer
    if (button.dataset.sure) return send(button, {action: 'delete', commentId: button.dataset.uncomment}, 'Comment deleted.');
    button.dataset.sure = '1';
    button.textContent = 'Delete for good?';
  };
}
preview.request = 0;
modal.addEventListener('close', () => { preview.request++; });

const receipt = (label, total) => ({label, total, done:0, duplicates:0, failed:0, unknown:0, skipped:0, issues:[]});
const processedCount = report => report.done + report.duplicates + report.failed + report.unknown;
const summary = report => [
  count(report.done) + ' completed',
  report.duplicates && count(report.duplicates) + ' duplicates skipped',
  report.failed && count(report.failed) + ' failed',
  report.unknown && count(report.unknown) + ' unconfirmed',
  report.skipped && count(report.skipped) + ' never sent'
].filter(Boolean).join(' · ');

function workProgress(message, value, total) {
  $('workMessage').textContent = message;
  $('workProgress').max = Math.max(total, 1);
  $('workProgress').value = value;
  drawWorkClock();
}

// Time left for bulk work, from the pace so far. Waits for Flickr's hourly limit are left out of the pace
// until one happens; after that the whole run counts, since more waits are likely.
const workClock = {start: 0, paused: 0, pausedAt: 0, timer: 0, running: false};
function startWorkClock() {
  Object.assign(workClock, {start: performance.now(), paused: 0, pausedAt: 0, running: true});
  clearInterval(workClock.timer);
  workClock.timer = setInterval(drawWorkClock, 1000);
  drawWorkClock();
}
function pauseWorkClock(paused) {
  if (paused && !workClock.pausedAt) workClock.pausedAt = performance.now();
  if (!paused && workClock.pausedAt) { workClock.paused += performance.now() - workClock.pausedAt; workClock.pausedAt = 0; }
}
function stopWorkClock() {
  pauseWorkClock(false);
  clearInterval(workClock.timer);
  workClock.running = false;
  const took = (performance.now() - workClock.start) / 1000;
  $('workTiming').textContent = 'Took ' + duration(took) + '.';
}
function drawWorkClock() {
  const line = $('workTiming');
  if (!workClock.running) return;
  line.hidden = !$('uploadStats').hidden;
  if (line.hidden) return;
  const done = $('workProgress').value, total = $('workProgress').max;
  const now = performance.now();
  const elapsed = (now - workClock.start) / 1000;
  const waited = workClock.paused + (workClock.pausedAt ? now - workClock.pausedAt : 0);
  const pace = workClock.paused ? elapsed : elapsed - waited / 1000;
  const parts = [count(done) + ' of ' + count(total) + ' done'];
  if (workClock.pausedAt) parts.push('waiting for Flickr’s hourly limit');
  else if (done >= 3 && pace >= 2 && done < total) parts.push('about ' + duration((total - done) * pace / done) + ' left');
  else if (done < total) parts.push('working out the time left…');
  parts.push(duration(elapsed) + ' so far');
  line.textContent = parts.join(' · ');
}

async function runWork(label, total, run, destination) {
  if (state.busy) return;
  state.busy = true;
  state.stop = false;
  $('undoWork').hidden = true;
  $('stopWork').hidden = false;
  $('stopWork').disabled = false;
  $('stopWork').textContent = 'Stop after current';
  $('workStatus').hidden = false;
  $('closeWork').hidden = true;
  $('uploadStats').hidden = true;
  const report = receipt(label, total);
  startWorkClock();
  workProgress(label + '…', 0, total);
  render();
  try {
    await run(report);
  } catch (error) {
    report.issues.push(error.message);
  } finally {
    const accounted = processedCount(report);
    report.skipped = Math.max(0, total - accounted);
    state.activity = report;
    clearSelection();
    $('activity').hidden = false;
    $('undoWork').hidden = !(report.backup && report.done);
    $('stopWork').hidden = true;
    if (state.connected) {
      try { await refreshLibrary(destination?.()); }
      catch (error) { report.issues.push('Library refresh failed. ' + error.message); }
    }
    stopWorkClock();
    workProgress(label + ' · ' + summary(report) + (report.note ? ' · ' + report.note : '') + (report.issues.length ? ' · See activity for details' : ''), accounted, total);
    $('closeWork').hidden = false;
    state.busy = false;
    render();
    showNotice(summary(report), report.failed || report.unknown || report.skipped ? 'error' : 'success');
  }
  return report;
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const waitText = ms => ms >= 90000 ? Math.ceil(ms / 60000) + ' min' : Math.ceil(ms / 1000) + ' s';

// Flickr asks each API key to stay under 3,600 calls an hour. Before each batch, check there's room.
// Waiting here instead of inside the server keeps the progress honest and lets Stop work while paused.
async function flickrRoom(report, calls) {
  let paused = false;
  for (;;) {
    if (state.stop) { pauseWorkClock(false); return false; }
    let room;
    try { room = await api('/api/usage?need=' + Math.max(1, Math.ceil(calls))); }
    catch { return true; } // the server enforces the limit itself as well
    if (!room.resumeIn) {
      if (paused) { pauseWorkClock(false); workProgress(report.label + ' · carrying on', processedCount(report), report.total); }
      return true;
    }
    paused = true;
    pauseWorkClock(true);
    workProgress(report.label + ' · paused to stay under Flickr’s hourly limit · carries on in about ' + waitText(room.resumeIn),
      processedCount(report), report.total);
    const until = Date.now() + Math.min(room.resumeIn, 15000);
    while (Date.now() < until && !state.stop) await pause(250);
  }
}

// Roughly how many Flickr calls one bulk edit takes (Flickr has no call that edits many photos).
const editCalls = edit => ('title' in edit || 'description' in edit ? 1 : 0) + ('taken' in edit ? 1 : 0) +
  (edit.addTags?.length ? 1 : 0) + (edit.removeTags?.length ? 2 : 0) + ('license' in edit ? 1 : 0) + ('place' in edit ? 1 : 0) || 1;

// What needs fixing: checks can be switched off, and photos marked as fine for a check are left
// out of it. Both are remembered in this browser.
const healthKey = 'flickrManager.health';
const healthNames = {noDescription:'No description', noTags:'No tags', untitled:'No title', camera:'Camera filenames',
  noDate:'No date taken', dateIssue:'Dates that look wrong', duplicates:'Possible duplicates', sameName:'Same name as another photo', unfiled:'Not in an album'};
function healthPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(healthKey) || '{}');
    return {hidden: Array.isArray(saved.hidden) ? saved.hidden : [], fine: saved.fine && typeof saved.fine === 'object' ? saved.fine : {}};
  } catch { return {hidden: [], fine: {}}; }
}
function saveHealthPrefs(prefs) { try { localStorage.setItem(healthKey, JSON.stringify(prefs)); } catch {} }
function healthChecks(photos) {
  const dupes = Bulk.duplicateIds(photos);
  const names = Bulk.sameNameIds(photos);
  const {fine} = healthPrefs();
  const all = {...Bulk.attention, duplicates: photo => dupes.has(photo.id), sameName: photo => names.has(photo.id), unfiled: photo => state.unfiled.has(photo.id)};
  return Object.fromEntries(Object.entries(all).map(([key, check]) => {
    const ok = new Set(fine[key] || []);
    return [key, photo => !ok.has(photo.id) && check(photo)];
  }));
}

// Opens the bulk tool that fixes a check, with every photo that has the problem selected.
async function fixHealth(key) {
  if (!state.connected) return connectPrompt();
  if (state.busy || state.loading) return;
  await browse(key === 'unfiled' ? 'unfiled' : 'all');
  $('attention').value = key === 'unfiled' ? '' : key;
  clearSelection();
  render();
  state.selected = new Set(state.matches.map(photo => photo.id));
  state.anchor = '';
  render();
  if (!state.selected.size) return;
  if (key === 'noDescription' || key === 'noTags') return editDetails();
  if (key === 'untitled' || key === 'camera') return renamePhotos();
  if (key === 'noDate' || key === 'dateIssue') {
    const named = selectedPhotos().filter(photo => Bulk.dateFromName(photo.rawTitle ?? photo.title)).length;
    return editDates(key === 'dateIssue' ? 'shift' : named ? 'filename' : 'uploaded');
  }
  if (key === 'unfiled') return photoAction('add');
}

function addResult(report, data, length) {
  const done = Number(data.done) || 0;
  const errors = data.errors || [];
  report.done += done;
  report.failed += errors.length;
  report.unknown += Math.max(0, length - done - errors.length);
  report.issues.push(...errors);
}

// extra can be a function of the batch's ids. onResult sees each answer and returns false to stop early.
async function batches(report, action, ids, extra = {}, {size = 25, onResult} = {}) {
  for (let index = 0; index < ids.length && !state.stop; index += size) {
    const photoIds = ids.slice(index, index + size);
    workProgress(report.label + ' · batch ' + count(Math.floor(index / size) + 1), report.done + report.failed, report.total);
    // Visibility reads the photo and its permissions before changing them; a move adds then removes.
    if (!await flickrRoom(report, photoIds.length * ({visibility:3, move:2}[action] || 1))) break;
    try {
      const result = await api('/api/organize', {action, photoIds, ...(typeof extra === 'function' ? extra(photoIds) : extra)});
      addResult(report, result, photoIds.length);
      if (onResult?.(result) === false) break;
    } catch (error) {
      if (error.httpStatus >= 400 && error.httpStatus < 500) {
        report.failed += photoIds.length;
        report.issues.push('The manager rejected this batch before sending it to Flickr. ' + error.message);
      } else {
        report.unknown += photoIds.length;
        report.issues.push('Batch results unconfirmed. Refresh and review before retrying. ' + error.message);
      }
      break;
    }
  }
}

function photoAction(action) {
  if (!state.connected) return connectPrompt();
  const ids = [...state.selected];
  if (!ids.length || state.busy) return;
  if (action === 'delete') return deletePhotos();
  const album = currentAlbum();
  if ((action === 'move' || action === 'remove') && !album) return;
  const labels = {add:'Add to album', move:'Move photos', remove:'Remove from album'};
  const text = {add:'Add the selected photos to another album.', move:'Add the selected photos to the destination before removing them from ' + album?.title + '.',
    remove:'Remove the selected photos from ' + album?.title + '. They stay in your Flickr library.'};
  const warning = (action === 'remove' || action === 'move') && ids.length >= state.albumPhotos.length ?
    '<p>Flickr deletes an album when its last photo is removed.</p>' : '';
  const fields = (action === 'add' || action === 'move') ? albumField({exclude:album?.id, allowNew:true}) +
    '<label id="newAlbumField" hidden>New album name<input name="newTitle" maxlength="200" autocomplete="off"></label>' : '';
  dialog(labels[action], '<p>' + esc(count(ids.length) + ' selected. ' + text[action]) + '</p>' + warning + fields,
    labels[action], async form => {
      let albumId = action === 'remove' ? album.id : form.get('album') || undefined;
      if (albumId === newAlbumOption) {
        const title = form.get('newTitle').trim();
        if (!title) throw Error('Enter a name for the new album.');
        const created = await api('/api/albums', {action:'create', title, description:'', photoIds:ids.slice(0, 1)});
        albumId = String(created.id);
      }
      modal.close();
      await runWork(labels[action], ids.length, report => batches(report, action, ids, {albumId, fromAlbumId:album?.id}),
        action === 'add' ? undefined : () => state.albumId);
    });
  const select = $('dialogForm').elements.album;
  if (select) select.onchange = () => {
    const fresh = select.value === newAlbumOption;
    $('newAlbumField').hidden = !fresh;
    $('dialogForm').elements.newTitle.required = fresh;
    if (fresh) $('dialogForm').elements.newTitle.focus();
  };
}

// Deleting needs a separate Flickr approval. The selection is kept in this tab while you approve.
const pendingDeleteKey = 'flickrManager.pendingDelete';

function deletePhotos() {
  const ids = [...state.selected];
  if (!ids.length || state.busy) return;
  if (!state.canDelete) {
    return dialog('Allow deleting on Flickr', `<p>Flickr asks for one extra approval before an app can delete photos.</p>
      <p>Your ${count(ids.length)} selected ${ids.length === 1 ? 'photo stays' : 'photos stay'} selected. You’ll come straight back here to confirm before anything is deleted.</p>`,
      'Continue to Flickr', () => {
        try { sessionStorage.setItem(pendingDeleteKey, JSON.stringify({ids, view:state.view, albumId:state.albumId, at:Date.now()})); } catch {}
        location.href = '/api/connect?perms=delete';
      });
  }
  confirmDelete(ids);
}

function confirmDelete(ids) {
  const photos = selectedPhotos().filter(photo => ids.includes(photo.id));
  const album = currentAlbum();
  const big = ids.length >= 10;
  const shown = photos.slice(0, 12);
  dialog('Delete ' + count(ids.length) + (ids.length === 1 ? ' photo' : ' photos') + ' for good', `
    <div class="delete-preview">${shown.map(photo => `<figure>${photo.thumb ? `<img src="${esc(photo.thumb)}" alt="" loading="lazy">` : '<span class="thumb-blank"></span>'}<figcaption>${esc(photo.title || 'Untitled')}</figcaption></figure>`).join('')}
      ${ids.length > shown.length ? `<span class="delete-more">+${count(ids.length - shown.length)} more</span>` : ''}</div>
    <p class="callout warn">This deletes them from Flickr permanently, from every album, along with their comments and faves. It can’t be undone.</p>
    ${album ? `<p class="delete-alt">Only want them out of “${esc(album.title)}”? <button type="button" class="button" id="removeInstead">Remove from this album instead</button></p>` : ''}
    ${big ? '<label>Type <strong>delete</strong> to confirm<input name="confirmWord" autocomplete="off" spellcheck="false" aria-describedby="deleteHint"><small id="deleteHint">You’re deleting ' + count(ids.length) + ' photos at once.</small></label>' : ''}`,
  'Delete ' + count(ids.length) + (ids.length === 1 ? ' photo' : ' photos'), async form => {
    if (big && String(form.get('confirmWord')).trim().toLowerCase() !== 'delete') throw Error('Type delete to confirm.');
    modal.close();
    await runWork('Delete photos', ids.length, report => batches(report, 'delete', ids));
  }, true);
  $('submitDialog').classList.add('danger-fill');
  if (big) {
    const word = $('dialogForm').elements.confirmWord;
    const check = () => { $('submitDialog').disabled = word.value.trim().toLowerCase() !== 'delete'; };
    word.oninput = check;
    check();
    word.focus();
  } else {
    $('cancelDialog').focus();
  }
  if (album) $('removeInstead').onclick = () => { modal.close(); photoAction('remove'); };
}

async function resumePendingDelete() {
  let pending = null;
  try {
    pending = JSON.parse(sessionStorage.getItem(pendingDeleteKey) || 'null');
    sessionStorage.removeItem(pendingDeleteKey);
  } catch {}
  if (!pending || !Array.isArray(pending.ids) || Date.now() - pending.at > 15 * 60000) return false;
  if (pending.albumId && state.albums.some(album => album.id === pending.albumId)) await browse('all', pending.albumId);
  else if (['all', 'unfiled'].includes(pending.view)) await browse(pending.view);
  const known = id => state.library.has(id) || state.albumPhotos.some(photo => photo.id === id);
  const ids = pending.ids.filter(known);
  if (!ids.length) return false;
  state.selected = new Set(ids);
  render();
  if (state.canDelete) confirmDelete(ids);
  return true;
}

function changeVisibility() {
  if (!state.connected) return connectPrompt();
  if (!state.bulkVisibility) {
    return dialog('Restart Flickr Manager',
      '<p>The running launcher is an older version. Finish or stop any uploads, close the launcher window, and open ' + launcher() + ' again. Log in, refresh the library, and reselect the photos you want to update.</p>');
  }
  const ids = [...state.selected];
  if (!ids.length || state.busy || state.loading) return;
  const total = count(ids.length) + (ids.length === 1 ? ' selected photo' : ' selected photos');
  dialog('Change visibility', '<p>Choose who can see ' + esc(total) + ' on Flickr.</p>' +
    privacyField('') + '<p id="visibilityEffect" role="status" hidden>Anyone can see public photos wherever they appear on Flickr.</p>',
  'Apply visibility', async form => {
    const privacy = form.get('privacy');
    if (!Object.hasOwn(privacyNames, privacy)) throw Error('Choose a visibility.');
    modal.close();
    await runWork('Change visibility to ' + privacyNames[privacy], ids.length,
      report => batches(report, 'visibility', ids, {privacy}));
  });
  const privacy = $('dialogForm').elements.privacy;
  const submit = $('submitDialog');
  submit.disabled = true;
  privacy.onchange = () => {
    $('visibilityEffect').hidden = privacy.value !== 'public';
    submit.textContent = privacy.value === 'public' ? 'Make public' : 'Apply visibility';
    submit.disabled = !privacy.value;
  };
}

const Bulk = window.FlickrBulk;
// Previews list 300 rows at first; Show more adds 300 at a time and Show all lists every row.
const previewStep = 300;
let previewShown = previewStep;

// Selected photos in the order they appear in the grid, with any off-screen selections after them.
function selectedPhotos() {
  const seen = new Set();
  const list = [];
  const lookup = id => state.albumPhotos.find(photo => photo.id === id) || state.library.get(id);
  for (const photo of state.matches) if (state.selected.has(photo.id)) { list.push(photo); seen.add(photo.id); }
  for (const id of state.selected) if (!seen.has(id) && lookup(id)) list.push(lookup(id));
  return list.map(photo => ({...photo, title: photo.rawTitle ?? photo.title}));
}

const photoTools = ['setLicence', 'setPlace', 'shareGroup', 'setSafety', 'rotatePhotos', 'downloadPhotos'];
const gridSizeKey = 'flickrManager.gridSize';
const gridSize = () => { const size = remembered(gridSizeKey, 'medium'); return ['small', 'large'].includes(size) ? size : 'medium'; };
const fileSize = bytes => bytes >= 1073741824 ? (bytes / 1073741824).toFixed(1).replace('.0', '') + ' GB' : Math.round(bytes / 1048576).toLocaleString() + ' MB';
const samePlace = (a, b) => a === b || Boolean(a && b && Math.abs(a.lat - b.lat) < 1e-5 && Math.abs(a.lon - b.lon) < 1e-5);
const photosText = n => count(n) + (n === 1 ? ' photo' : ' photos');
function toolReady() {
  if (state.connected && !state.photoTools) {
    dialog('Restart Flickr Manager', '<p>The running launcher is an older version. Close it and open ' + launcher() + ' again to use this.</p>');
    return false;
  }
  return bulkReady();
}

function setLicence() {
  if (!toolReady()) return;
  const photos = selectedPhotos();
  const names = Object.entries(state.licences || {}).filter(([id]) => id !== '7');
  if (!names.length) return showError('Flickr didn’t send its list of licences. Refresh the library and try again.');
  const now = new Map();
  for (const photo of photos) now.set(photo.license, (now.get(photo.license) || 0) + 1);
  const mix = [...now].sort((a, b) => b[1] - a[1]).map(([id, n]) => count(n) + ' ' + (state.licences[id] || 'unknown')).join(' · ');
  dialog('Change licence', `<p>${esc(photosText(photos.length))} selected. Now: ${esc(mix)}.</p>
    <label>New licence<select name="license" required><option value="">Choose a licence…</option>${names.map(([id, name]) => `<option value="${esc(id)}">${esc(name)}</option>`).join('')}</select></label>
    <p class="callout warn" id="licenceNote" hidden>Creative Commons and public domain licences let other people reuse these photos. You can change it back later, but anyone who already used a photo under this licence can keep using it.</p>`,
  'Change licence', async form => {
    const license = form.get('license');
    if (!license) throw Error('Choose a licence.');
    // A photo whose licence Flickr didn't send is left out, because Undo couldn't put it back.
    const edits = photos.filter(photo => photo.license !== undefined && photo.license !== license).map(photo => ({id: photo.id, license}));
    if (!edits.length) throw Error('Every selected photo already has that licence.');
    modal.close();
    await runWork('Change licence', edits.length, report => editBatches(report, edits));
  });
  const field = $('dialogForm').elements.license;
  field.onchange = () => { $('licenceNote').hidden = !field.value || field.value === '0'; };
}

const placesKey = 'flickrManager.places';
const savedPlaces = () => { try { const list = JSON.parse(remembered(placesKey, '[]')); return Array.isArray(list) ? list.filter(item => item && Number.isFinite(item.lat) && Number.isFinite(item.lon)) : []; } catch { return []; } };
function setPlace() {
  if (!toolReady()) return;
  const photos = selectedPhotos();
  const placed = photos.filter(photo => photo.place).length;
  // Places offered: ones named here before, then the spots most of your photos already have.
  const spots = new Map();
  for (const photo of state.library.values()) if (photo.place) {
    const key = photo.place.lat.toFixed(4) + ', ' + photo.place.lon.toFixed(4);
    const spot = spots.get(key) || {lat: photo.place.lat, lon: photo.place.lon, name: key, n: 0};
    spot.n++;
    spots.set(key, spot);
  }
  const offers = [...savedPlaces(), ...[...spots.values()].sort((a, b) => b.n - a.n).slice(0, 4).map(spot => ({...spot, name: spot.name + ' (' + photosText(spot.n) + ')'}))];
  dialog('Set location', `<p>${esc(photosText(photos.length))} selected${placed ? `, ${esc(count(placed))} with a location already` : ''}.</p>
    <label>Coordinates or a map link<input name="place" autocomplete="off" spellcheck="false" placeholder="-33.8599, 151.2110">
      <small>In Google Maps, right-click the spot and click the numbers at the top to copy them, or paste the page’s link.</small></label>
    <p id="placeFound" role="status"></p>
    ${offers.length ? `<div class="presets">${offers.map((spot, index) => `<button type="button" class="chip" data-spot="${index}">${esc(spot.name)}</button>`).join('')}</div>` : ''}
    <label>Name this place <small>Optional. It’s offered here next time, only on this computer.</small><input name="placeName" maxlength="60" autocomplete="off"></label>
    ${placed ? `<label class="remember"><input type="checkbox" name="keepPlaced" checked> Leave photos that already have a location</label>
      <label class="remember"><input type="checkbox" name="clearPlace"> Remove the location instead <small>If you undo this, the location goes back with your account’s usual privacy.</small></label>` : ''}
    <p class="callout">Who can see it follows the location privacy you’ve set on Flickr. Think twice before adding your home.</p>`,
  'Set location', async form => {
    const clear = form.has('clearPlace');
    const spot = Bulk.parsePlace(form.get('place'));
    if (!clear && !spot) throw Error('Paste coordinates like -33.8599, 151.2110, or a map link that has them.');
    const place = clear ? null : {...spot, accuracy: 16};
    const edits = photos.filter(photo => photo.place !== undefined && (clear ? photo.place : !samePlace(photo.place, place) && !(form.has('keepPlaced') && photo.place))).map(photo => ({id: photo.id, place}));
    if (!edits.length) throw Error(clear ? 'None of these photos have a location.' : 'Every selected photo already has a location. Untick “Leave photos that already have a location” to replace it.');
    const name = form.get('placeName').trim();
    if (name && spot) remember(placesKey, JSON.stringify([{name, ...spot}, ...savedPlaces().filter(item => item.name !== name)].slice(0, 12)));
    modal.close();
    await runWork(clear ? 'Remove location' : 'Set location', edits.length, report => editBatches(report, edits));
  });
  const form = $('dialogForm');
  const update = () => {
    const clear = Boolean(form.elements.clearPlace?.checked);
    form.elements.place.disabled = form.elements.placeName.disabled = clear;
    if (form.elements.keepPlaced) form.elements.keepPlaced.disabled = clear;
    const spot = clear ? null : Bulk.parsePlace(form.elements.place.value);
    $('submitDialog').textContent = clear ? 'Remove location' : 'Set location';
    $('placeFound').innerHTML = spot ? `Found ${spot.lat}, ${spot.lon}. <a href="https://www.openstreetmap.org/?mlat=${spot.lat}&mlon=${spot.lon}#map=16/${spot.lat}/${spot.lon}" target="_blank" rel="noopener noreferrer">Check it on a map ↗</a>` :
      !clear && form.elements.place.value.trim() ? 'No coordinates in that yet. Short maps.app.goo.gl links don’t have any, so open the link first and copy the long one.' : '';
  };
  form.oninput = form.onchange = update;
  for (const chip of form.querySelectorAll('[data-spot]')) chip.onclick = () => {
    const spot = offers[Number(chip.dataset.spot)];
    form.elements.place.value = spot.lat + ', ' + spot.lon;
    update();
  };
}

function setSafety() {
  if (!toolReady()) return;
  const ids = [...state.selected];
  dialog('Safety and type', `<p>For ${esc(photosText(ids.length))}. Flickr doesn’t say what these are set to now, so each one is only changed if you choose something here. Undo doesn’t cover them.</p>
    <label>Safety level<select name="level"><option value="">Leave as it is</option><option value="1">Safe: fine for everyone</option><option value="2">Moderate: partial nudity and similar</option><option value="3">Restricted: not for children or work</option></select></label>
    <label>Type<select name="type"><option value="">Leave as it is</option><option value="1">Photo</option><option value="2">Screenshot</option><option value="3">Other: art, illustration, CGI</option><option value="4">Virtual photography: taken in a game</option></select></label>`,
  'Apply', async form => {
    const level = form.get('level'), type = form.get('type');
    if (!level && !type) throw Error('Choose a safety level or a type.');
    modal.close();
    await runWork(level && type ? 'Change safety and type' : level ? 'Change safety level' : 'Change type', ids.length * (level && type ? 2 : 1), async report => {
      if (level) await batches(report, 'safety', ids, {level});
      if (type && !state.stop) await batches(report, 'content', ids, {type});
    });
  });
}

function rotatePhotos() {
  if (!toolReady()) return;
  const photos = selectedPhotos(), ids = photos.map(photo => photo.id);
  dialog('Rotate photos', `<p>Rotates ${esc(photosText(ids.length))} on Flickr. To put them back, rotate them the other way.</p>
    <fieldset class="segmented three"><legend class="sr-only">How far</legend>
      <label><input type="radio" name="degrees" value="270"> ↺ Left</label><label><input type="radio" name="degrees" value="90" checked> ↻ Right</label><label><input type="radio" name="degrees" value="180"> Half turn</label></fieldset>
    ${photos[0].thumb ? `<div class="rotate-preview"><img src="${esc(photos[0].thumb)}" alt="How the first photo will look"></div>` : ''}`,
  'Rotate ' + photosText(ids.length), async form => {
    const degrees = form.get('degrees');
    modal.close();
    await runWork('Rotate photos', ids.length, report => batches(report, 'rotate', ids, {degrees}));
  });
  const form = $('dialogForm');
  const update = () => { const image = form.querySelector('.rotate-preview img'); if (image) image.style.rotate = form.elements.degrees.value + 'deg'; };
  form.onchange = update;
  update();
}

async function shareGroup() {
  if (!toolReady()) return;
  const ids = [...state.selected];
  dialog('Add to a group', '<p id="gettingGroups">Getting your groups…</p>');
  const waitingFor = $('gettingGroups'); // gone once this dialog is closed or replaced
  let groups;
  try { groups = (await api('/api/groups')).groups; }
  catch (error) { if (waitingFor.isConnected) waitingFor.textContent = error.message; return; }
  if (!modal.open || !waitingFor.isConnected) return;
  if (!groups.length) return dialog('Add to a group', '<p>You haven’t joined any groups you can post to. Join one on <a href="https://www.flickr.com/groups/" target="_blank" rel="noopener noreferrer">flickr.com ↗</a> and try again.</p>');
  const hidden = selectedPhotos().filter(photo => photo.privacy !== 'public').length;
  dialog('Add to a group', `<label>Group<select name="group" required>${groups.map(group => `<option value="${esc(group.id)}">${esc(group.name)} (${esc(photosText(group.photos))})</option>`).join('')}</select></label>
    <p>${esc(photosText(ids.length))} selected. Members of the group will see them. Many groups limit how many photos you can add each day or week, so this stops as soon as the group says you’ve reached it.</p>
    ${hidden ? `<p class="callout warn">${esc(count(hidden))} of these ${hidden === 1 ? 'isn’t' : 'aren’t'} public.</p>` : ''}`,
  'Add to group', async form => {
    const group = groups.find(item => item.id === form.get('group'));
    modal.close();
    let waiting = 0;
    await runWork('Add to ' + group.name, ids.length, report => batches(report, 'group', ids, {groupId: group.id}, {size: 10, onResult: result => {
      waiting += result.waiting || 0;
      report.note = [waiting && count(waiting) + ' waiting for a moderator', result.stopped && 'stopped: ' + result.stopped].filter(Boolean).join(' · ');
      return !result.stopped;
    }}));
  });
}

function downloadPhotos() {
  if (!toolReady()) return;
  const photos = selectedPhotos();
  const titles = new Map(photos.map(photo => [photo.id, photo.title]));
  dialog('Download originals', `<p>Saves ${esc(photosText(photos.length))} at full size, named after ${photos.length === 1 ? 'its title' : 'their titles'}.</p>
    <label>Folder name<input name="folder" maxlength="100" required value="${esc(currentAlbum()?.title || 'Photos')}"><small>It goes in Downloads, inside Flickr Manager. Photos already saved there are skipped.</small></label>
    <p class="callout">Originals are big: ${esc(photosText(photos.length))} at about 10 MB each would be ${esc(fileSize(photos.length * 10 * 1048576))}.</p>`,
  'Download ' + photosText(photos.length), async form => {
    const folder = form.get('folder').trim();
    if (!folder) throw Error('Enter a folder name.');
    modal.close();
    let kept = 0, smaller = 0;
    await runWork('Download originals', photos.length, report => batches(report, 'download', photos.map(photo => photo.id),
      ids => ({folder, titles: Object.fromEntries(ids.map(id => [id, titles.get(id) || '']))}), {size: 10, onResult: result => {
        kept += result.kept || 0;
        smaller += result.smaller || 0;
        report.note = ['saved in ' + result.folder, kept && count(kept) + ' already there', smaller && count(smaller) + ' only available smaller than the original'].filter(Boolean).join(' · ');
      }}));
  });
}

function saveAlbumOrder() {
  if (!state.connected || state.busy) return;
  const albums = sortAlbums(state.albums, remembered(albumSortKey, 'flickr'));
  const label = $('albumSort').selectedOptions[0].textContent;
  dialog('Change the album order on Flickr', `<p>Puts your ${esc(count(albums.length))} albums in this order (${esc(label)}) for everyone who visits your Flickr page:</p>
    <ol class="order-list">${albums.slice(0, 8).map(album => `<li>${esc(album.title)}</li>`).join('')}</ol>${albums.length > 8 ? `<p>…and ${esc(count(albums.length - 8))} more.</p>` : ''}
    <p>This replaces the order they’re in now. Undo doesn’t cover it.</p>`, 'Change order', async () => {
    await api('/api/albums', {action: 'order', albumIds: albums.map(album => album.id)});
    modal.close();
    remember(albumSortKey, 'flickr');
    await refreshLibrary();
    showNotice('Your albums are in the new order on Flickr.', 'success');
  });
}

// Comments on your photos. Flickr asks apps to look at most once an hour, so the server keeps the last answer.
const feedSeenKey = 'flickrManager.feedSeen';
async function loadFeed() {
  if (!state.connected || state.feedLoading) return;
  state.feedLoading = true;
  state.feedError = '';
  if (state.view === 'feed') render();
  try {
    state.feed = await api('/api/feed');
  } catch (error) { state.feedError = error.message; }
  finally {
    state.feedLoading = false;
    drawFeedCount();
    if (state.view === 'feed') render();
  }
}
function drawFeedCount() {
  const seen = Number(remembered(feedSeenKey, '0')) || 0;
  const fresh = (state.feed?.events || []).filter(event => !event.mine && event.at > seen).length;
  $('feedCount').textContent = fresh ? count(fresh) + ' new' : '';
}
function renderFeed() {
  const events = state.feed?.events || [];
  $('refreshFeed').hidden = !state.connected;
  // Flickr only wants this asked for once an hour, so the button waits until there could be something new.
  $('refreshFeed').disabled = Boolean(state.feedLoading) || Boolean(state.feed && Date.now() - state.feed.fetched < 60 * 60 * 1000);
  $('refreshFeed').title = 'Flickr allows one check an hour';
  $('feedUpdated').textContent = state.feed ? 'Checked ' + new Date(state.feed.fetched).toLocaleTimeString([], {hour:'numeric', minute:'2-digit'}) : '';
  const empty = !state.connected ? 'Log in to see comments on your photos.' : state.feedLoading && !state.feed ? 'Asking Flickr…' :
    state.feedError || 'Nothing new in the last 30 days.';
  const what = {comment: 'commented on', fave: 'faved', note: 'left a note on'};
  $('feedList').innerHTML = events.map(event => {
    const photo = state.library.get(event.photoId);
    const title = event.title || photo?.title || 'a photo';
    return `<li><button type="button" class="thumb-button" data-feed="${esc(event.photoId)}" aria-label="Open ${esc(title)}">${photo?.thumb ? `<img src="${esc(photo.thumb)}" alt="" loading="lazy">` : ''}</button>
      <div><strong>${esc(event.mine ? 'You' : event.who)}</strong> ${esc(what[event.type] || 'did something on')} “${esc(title)}”
      <small> · ${esc(event.at ? whenText(event.at * 1000) : '')}</small>${event.text ? `<p>${esc(event.text)}</p>` : ''}</div></li>`;
  }).join('') || `<li class="feed-empty"><p>${esc(empty)}</p></li>`;
  if (events.length) {
    remember(feedSeenKey, String(Math.max(...events.map(event => event.at))));
    drawFeedCount();
  }
}
$('feedList').onclick = event => {
  const button = event.target.closest('[data-feed]');
  if (!button) return;
  if (state.library.has(button.dataset.feed)) preview(button.dataset.feed, 'people');
  else showNotice('That photo isn’t in the library list. Refresh the library and try again.');
};

function bulkReady() {
  if (!state.connected) { connectPrompt(); return false; }
  if (!state.bulkEdit) {
    dialog('Restart Flickr Manager', '<p>The running launcher is an older version. Close the launcher window and open ' + launcher() + ' again to rename photos and edit descriptions in bulk.</p>');
    return false;
  }
  return state.selected.size > 0 && !state.busy && !state.loading;
}

const cleanTagName = value => String(value).toLowerCase().replace(/[^\p{L}\p{N}:=]/gu, '');
const whenText = time => new Date(time).toLocaleString(undefined, {day:'numeric', month:'short', hour:'numeric', minute:'2-digit'});

// Bulk edits and tag changes first save the titles, descriptions, tags and dates they're about to
// change (on this computer), so Undo can put them back.
async function saveBackup(label, ids) {
  if (!state.tagNames) await loadTagNames().catch(() => {});
  const photos = [...new Set(ids)].map(id => state.library.get(String(id))).filter(Boolean).map(photo => ({
    id: photo.id, title: photo.rawTitle ?? '', description: photo.description ?? '',
    tags: (photo.tags || []).map(tagName), taken: /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(photo.taken || '') ? photo.taken : '',
    license: photo.license, place: photo.place
  }));
  if (!photos.length) return '';
  try { return (await api('/api/backups', {label, photos})).id; }
  catch (error) { throw Error('Couldn’t save a backup first, so nothing was changed. ' + error.message); }
}

// Works out the edits that put photos back the way a backup has them.
async function restorePlan(id) {
  const backup = await api('/api/backups/' + encodeURIComponent(id));
  const edits = [];
  const respelled = new Set(backup.respell || []);
  let missing = 0, dated = 0;
  for (const saved of backup.photos) {
    const photo = state.library.get(saved.id);
    if (!photo) { missing++; continue; }
    const edit = {id: saved.id};
    if ((photo.rawTitle ?? '') !== saved.title) edit.title = saved.title;
    if ((photo.description ?? '') !== saved.description) edit.description = saved.description;
    if (saved.taken && photo.taken !== saved.taken) edit.taken = saved.taken;
    // Flickr always keeps a date taken, so a photo that had none can't go back to none.
    if (!saved.taken && photo.taken) dated++;
    // Flickr won't let anyone choose licence 7, so that one can't be put back.
    if (saved.license !== undefined && saved.license !== '7' && photo.license !== undefined && photo.license !== saved.license) edit.license = saved.license;
    if (saved.place !== undefined && photo.place !== undefined && !samePlace(saved.place, photo.place)) edit.place = saved.place;
    const have = new Set((photo.tags || []).map(cleanTagName));
    const want = new Map(saved.tags.map(tag => [cleanTagName(tag), tag]));
    const add = [...want].filter(([clean]) => clean && !have.has(clean)).map(([, raw]) => raw);
    const remove = [...have].filter(clean => !want.has(clean));
    // A spelling change ("Sea Life" → "sea-life") keeps the same clean form: take the tag off and put
    // the saved spelling back on.
    for (const [clean, raw] of want) {
      if (have.has(clean) && respelled.has(clean) && saved.exactTags) { remove.push(clean); add.push(raw); }
    }
    if (add.length) edit.addTags = add;
    if (remove.length) edit.removeTags = remove;
    if (Object.keys(edit).length > 1) edits.push(edit);
  }
  return {backup, edits, missing, dated};
}

async function confirmRestore(id) {
  if (!state.connected) return connectPrompt();
  if (state.busy || state.loading) return;
  let plan;
  try { plan = await restorePlan(id); }
  catch (error) { return showError(error.message); }
  const {backup, edits, missing, dated} = plan;
  const skipped = (missing ? `<p>${esc(count(missing))} ${missing === 1 ? 'photo is' : 'photos are'} no longer in your library, so ${missing === 1 ? 'it’s' : 'they’re'} skipped.</p>` : '') +
    (dated ? `<p>${esc(count(dated))} ${dated === 1 ? 'photo' : 'photos'} had no date taken before. Flickr always keeps a date, so ${dated === 1 ? 'it keeps' : 'they keep'} the one ${dated === 1 ? 'it has' : 'they have'} now.</p>` : '');
  if (!edits.length) return dialog('Undo “' + backup.label + '”', '<p>Nothing to undo. These photos already match the backup from ' + esc(whenText(backup.created)) + '.</p>' + skipped);
  dialog('Undo “' + backup.label + '”', `<p>${esc(count(edits.length))} ${edits.length === 1 ? 'photo goes' : 'photos go'} back to the titles, descriptions, tags, dates, licences and locations ${edits.length === 1 ? 'it' : 'they'} had on ${esc(whenText(backup.created))}.</p>` +
    skipped + '<p>How they are now is backed up first, so you can undo this too.</p>', 'Undo changes', async () => {
    modal.close();
    await runWork('Undo · ' + backup.label, edits.length, report => editBatches(report, edits));
  });
}

async function backupsDialog() {
  if (!state.connected) return connectPrompt();
  dialog('Backups', '<p id="gettingBackups">Loading…</p>');
  const waitingFor = $('gettingBackups');
  let backups;
  try { backups = (await api('/api/backups')).backups; }
  catch (error) { if (waitingFor.isConnected) waitingFor.textContent = error.message; return; }
  if (!waitingFor.isConnected) return;
  $('dialogBody').innerHTML = '<p>Before every bulk edit and tag change, Flickr Manager saves the titles, descriptions, tags, dates, licences and locations it’s about to change. Undo puts them back. The last 50 are kept on this computer.</p>' +
    (backups.length ? '<ul class="backup-list">' + backups.map(backup => `<li><div><strong>${esc(backup.label)}</strong>
      <small>${esc(whenText(backup.created))} · ${esc(count(backup.count))} ${backup.count === 1 ? 'photo' : 'photos'}</small></div>
      <div class="row"><button class="button" type="button" data-restore="${esc(backup.id)}">Undo</button>
      <a class="button subtle" href="/api/backups/${encodeURIComponent(backup.id)}?download=1" download>Download</a></div></li>`).join('') + '</ul>' :
      '<p class="preview-more">No backups yet.</p>');
  for (const button of $('dialogBody').querySelectorAll('[data-restore]')) button.onclick = () => confirmRestore(button.dataset.restore);
}

async function editBatches(report, edits) {
  if (!report.backup) report.backup = await saveBackup(report.label, edits.map(edit => edit.id));
  for (let index = 0; index < edits.length && !state.stop; index += 25) {
    const batch = edits.slice(index, index + 25);
    workProgress(report.label + ' · ' + count(Math.min(index + batch.length, edits.length)) + ' of ' + count(edits.length), report.done + report.failed, report.total);
    if (!await flickrRoom(report, batch.reduce((sum, edit) => sum + editCalls(edit), 0))) break;
    try {
      addResult(report, await api('/api/bulk-edit', {edits:batch, backup:report.backup}), batch.length);
    } catch (error) {
      if (error.httpStatus >= 400 && error.httpStatus < 500) {
        report.failed += batch.length;
        report.issues.push('The manager rejected this batch before sending it to Flickr. ' + error.message);
      } else {
        report.unknown += batch.length;
        report.issues.push('Batch results unconfirmed. Refresh and review before retrying. ' + error.message);
      }
      break;
    }
  }
}

document.addEventListener('click', event => {
  const more = event.target.closest('[data-preview-more]');
  if (!more) return;
  previewShown = more.dataset.previewMore === 'all' ? Infinity : previewShown + previewStep;
  $('dialogForm').dispatchEvent(new Event('input', {bubbles: true}));
});

// Sets the preview rows only when they change. Leaving a field fires a change event with the same values,
// and redrawing then would swap out the button being clicked or the field being tabbed to.
function showRows(html) {
  const box = $('previewRows');
  if (box.drawnRows === html) return;
  box.drawnRows = html;
  box.innerHTML = html;
}

function previewTable(plan, columns) {
  const shown = Math.min(plan.rows.length, previewShown);
  const rows = plan.rows.slice(0, shown).map(row => `<tr class="${row.error ? 'is-error' : row.changed ? '' : 'is-same'}">
    <td class="num">${row.position}</td>${columns(row)}</tr>`).join('');
  const left = plan.rows.length - shown;
  const more = left > 0 ? `<p class="preview-more">Showing ${count(shown)} of ${count(plan.rows.length)}.
    <button type="button" class="link-button" data-preview-more="step">Show ${count(Math.min(previewStep, left))} more</button>${left > previewStep ? ` · <button type="button" class="link-button" data-preview-more="all">Show all ${count(plan.rows.length)}</button>` : ''}</p>` : '';
  return rows ? `<table class="preview-table"><tbody>${rows}</tbody></table>${more}` : '<p class="preview-more">Nothing selected.</p>';
}

function showPlan(plan, noun) {
  const unchanged = plan.rows.length - plan.changed - plan.errors;
  $('previewSummary').textContent = count(plan.changed) + ' will change' +
    (unchanged ? ' · ' + count(unchanged) + ' unchanged' : '') + (plan.errors ? ' · ' + count(plan.errors) + ' skipped' : '');
  $('previewWarnings').hidden = !plan.warnings.length;
  $('previewWarnings').textContent = plan.warnings.join(' ');
  // Being asked for something you haven't typed yet isn't a problem, so it doesn't look like one.
  const asking = plan.warnings.every(warning => /^(Enter|Choose) /.test(warning));
  $('previewWarnings').classList.toggle('gentle', asking);
  $('previewWarnings').classList.toggle('warn', !asking);
  $('submitDialog').disabled = !plan.changed;
  $('submitDialog').textContent = plan.changed ? noun(plan.changed) : 'Nothing to change';
}

const previewPane = `<section class="bulk-preview" aria-labelledby="previewHeading">
  <div class="preview-head"><h3 id="previewHeading">Preview</h3><span id="previewSummary" role="status"></span></div>
  <p class="callout warn" id="previewWarnings" hidden></p>
  <div class="preview-scroll" id="previewRows"></div>
</section>`;

const findFields = prefix => `<label>Find<input name="${prefix}find" autocomplete="off" spellcheck="false" placeholder="Text to look for, e.g. ZMO or .jpg"></label>
  <label>Replace with<input name="${prefix}replace" autocomplete="off" spellcheck="false" placeholder="Leave empty to delete what's found"></label>
  <div class="row"><label class="remember"><input type="checkbox" name="${prefix}matchCase"> Match case</label>
  <label class="remember"><input type="checkbox" name="${prefix}regex"> Regular expression</label></div>`;

const findExamples = Bulk.findExamples;

// Shows a title with what Find matches marked, so it's clear what will be replaced.
function markMatches(text, find, regex, matchCase) {
  if (!find) return esc(text);
  let expression;
  try { expression = new RegExp(regex ? find : find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), matchCase ? 'g' : 'gi'); }
  catch { return esc(text); }
  let marked = '', last = 0;
  for (const match of text.matchAll(expression)) {
    if (!match[0]) continue;
    marked += esc(text.slice(last, match.index)) + '<mark>' + esc(match[0]) + '</mark>';
    last = match.index + match[0].length;
  }
  return marked + esc(text.slice(last));
}

function renamePhotos(startMode = 'pattern') {
  if (!bulkReady()) return;
  const photos = selectedPhotos();
  // Names already used by photos outside the selection, so the preview can flag a clash.
  const chosen = new Set(photos.map(photo => photo.id));
  const taken = new Set();
  for (const photo of state.library.values()) if (!chosen.has(photo.id)) taken.add(Bulk.nameKey(photo.rawTitle ?? photo.title));
  taken.delete('');
  const suggestion = Bulk.suggestPattern(photos.map(photo => photo.title));
  dialog('Rename ' + count(photos.length) + (photos.length === 1 ? ' photo' : ' photos'), `<div class="bulk-layout">
    <div class="bulk-controls">
      <div class="segmented three" role="radiogroup" aria-label="How to rename">
        <label><input type="radio" name="mode" value="pattern" ${startMode === 'pattern' ? 'checked' : ''}> Numbered</label>
        <label><input type="radio" name="mode" value="affix" ${startMode === 'affix' ? 'checked' : ''}> Add text</label>
        <label><input type="radio" name="mode" value="replace" ${startMode === 'replace' ? 'checked' : ''}> Find and replace</label>
      </div>
      <fieldset class="bulk-fields" id="renamePattern">
        <label>Name pattern<input name="pattern" value="${esc(suggestion.pattern)}" autocomplete="off" spellcheck="false">
          <small>{n} is the number, {name} the current title without .jpg, {title} the whole title, {date} and {time} the date and time taken. Examples: <code>zmo_{n}</code>, <code>{date}_{n}</code></small></label>
        <div class="field-row">
          <label>Numbering<select name="numbering"><option value="sequence">Count up</option><option value="keep">Keep existing numbers</option></select></label>
          <label>Start at<input name="start" type="number" value="1" min="0" max="999999999" inputmode="numeric"></label>
          <label>Digits<input name="digits" type="number" value="${suggestion.digits}" min="1" max="8" inputmode="numeric"></label>
        </div>
        <label class="remember"><input type="checkbox" name="restartDaily"> Start the numbers again each day (by date taken)</label>
        <label>Order<select name="order">
          <option value="title">By current title (001, 002, 010…)</option>
          <option value="shown">As shown in the grid</option>
          <option value="taken">By date taken</option>
          <option value="uploaded">By upload date</option>
        </select></label>
      </fieldset>
      <fieldset class="bulk-fields" id="renameAffix" hidden disabled>
        <label>Add to the start<input name="prefix" autocomplete="off" spellcheck="false" placeholder="e.g. EVENT26_"></label>
        <label>Add to the end<input name="suffix" autocomplete="off" spellcheck="false" placeholder="e.g. _day1"></label>
        <label class="remember"><input type="checkbox" name="keepExtension" checked> Keep .jpg and other file endings at the very end</label>
        <small>{date}, {time} and {name} work here too. Text a title already starts or ends with isn’t added twice.</small>
      </fieldset>
      <fieldset class="bulk-fields" id="renameReplace" hidden disabled>
        <p class="field-help">Looks for the Find text in every selected title and puts the Replace with text in its place. Matches are marked in the preview.</p>
        ${findFields('')}
        <p class="find-count" id="findCount" role="status" hidden></p>
        <p class="field-help" id="regexHelp" hidden>In a regular expression, <code>^</code> is the start of the title, <code>$</code> the end, <code>\\d+</code> any number and <code>[A-Za-z]+</code> any letters. Brackets keep a part, and <code>$1</code>, <code>$2</code> put it back in Replace with.</p>
        <details class="examples" open>
          <summary>Examples: click one to try it</summary>
          <ul class="example-list">${findExamples.map((example, index) => `<li><button type="button" data-example="${index}">
            <span class="example-label">${esc(example.label)}</span>${example.regex ? '<span class="example-kind">Regular expression</span>' : ''}
            <span class="example-result">${esc(example.from)} <span aria-hidden="true">→</span><span class="sr-only">becomes</span> ${esc(example.to)}</span>
          </button></li>`).join('')}</ul>
        </details>
      </fieldset>
      <label>Letter case<select name="caseMode"><option value="keep">Keep as typed</option><option value="lower">lowercase</option><option value="upper">UPPERCASE</option><option value="title">Title Case</option></select></label>
      <label class="remember"><input type="checkbox" name="onlyChanged"> Only list titles that change</label>
    </div>
    ${previewPane}
  </div>`, 'Rename', async form => {
    const plan = planFromForm(form);
    const edits = Bulk.buildEdits({titles:plan.rows});
    if (!edits.length) throw Error('None of the titles would change.');
    modal.close();
    await runWork('Rename photos', edits.length, report => editBatches(report, edits));
  }, true);

  const form = $('dialogForm');
  const planFromForm = data => Bulk.planRename(photos, {
    mode: data.get('mode'), pattern: data.get('pattern'), numbering: data.get('numbering'), restart: data.has('restartDaily') ? 'day' : '',
    start: data.get('start'), digits: data.get('digits'), order: data.get('order'),
    prefix: data.get('prefix') || '', suffix: data.get('suffix') || '', keepExtension: data.has('keepExtension'),
    find: data.get('find') || '', replace: data.get('replace') || '', matchCase: data.has('matchCase'),
    regex: data.has('regex'), caseMode: data.get('caseMode')
  });
  const update = () => {
    const mode = form.elements.mode.value;
    $('renamePattern').hidden = $('renamePattern').disabled = mode !== 'pattern';
    $('renameAffix').hidden = $('renameAffix').disabled = mode !== 'affix';
    $('renameReplace').hidden = $('renameReplace').disabled = mode !== 'replace';
    form.elements.start.disabled = form.elements.restartDaily.disabled = form.elements.numbering.value === 'keep';
    let plan;
    try { plan = planFromForm(new FormData(form)); }
    catch (error) { plan = {rows:[], warnings:[error.message], changed:0, errors:0}; }
    const clashes = plan.rows.filter(row => row.changed && taken.has(Bulk.nameKey(row.to)));
    for (const row of clashes) row.clash = true;
    if (clashes.length) plan.warnings.push(count(clashes.length) + (clashes.length === 1 ? ' new title is' : ' new titles are') + ' already used by other photos in your library.');
    showPlan(plan, n => 'Rename ' + count(n) + (n === 1 ? ' photo' : ' photos'));
    $('findCount').hidden = mode !== 'replace' || plan.found == null;
    $('regexHelp').hidden = mode !== 'replace' || !form.elements.regex.checked;
    $('findCount').textContent = plan.found ? 'Found in ' + count(plan.found) + ' of ' + count(photos.length) + (photos.length === 1 ? ' title.' : ' titles.')
      : 'Not in any of the ' + count(photos.length) + (photos.length === 1 ? ' title.' : ' titles.');
    const listed = form.elements.onlyChanged.checked ? {...plan, rows: plan.rows.filter(row => row.changed || row.error)} : plan;
    const marking = mode === 'replace' && form.elements.find.value;
    const fromCell = row => !row.from ? '<em>Untitled</em>' : marking ? markMatches(row.from, form.elements.find.value, form.elements.regex.checked, form.elements.matchCase.checked) : esc(row.from);
    showRows(!listed.rows.length && plan.rows.length ? '<p class="preview-more">No titles change.</p>' : previewTable(listed, row => `<td class="old">${fromCell(row)}</td>
      <td class="arrow" aria-hidden="true">→</td><td class="new">${row.error ? `<span class="row-error">${esc(row.error)}</span>` : esc(row.to)}${row.clash ? '<small class="row-note">Another photo already has this name</small>' : ''}</td>`));
  };
  form.oninput = form.onchange = update;
  $('renameReplace').onclick = event => {
    const button = event.target.closest('[data-example]');
    if (!button) return;
    const example = findExamples[Number(button.dataset.example)];
    form.elements.find.value = example.find;
    form.elements.replace.value = example.replace;
    form.elements.regex.checked = Boolean(example.regex);
    form.elements.matchCase.checked = false;
    update();
    form.elements.find.focus();
  };
  update();
  const first = startMode === 'affix' ? form.elements.prefix : startMode === 'replace' ? form.elements.find : form.elements.pattern;
  first.focus();
  first.select?.();
}

// Remembers the last few description snippets on this computer so event text is one click away.
const recentKey = 'flickrManager.recentDescriptions';
function recentTexts() {
  try { return JSON.parse(localStorage.getItem(recentKey) || '[]').filter(text => typeof text === 'string').slice(0, 6); }
  catch { return []; }
}
function rememberText(text) {
  if (!text.trim()) return;
  try { localStorage.setItem(recentKey, JSON.stringify([text, ...recentTexts().filter(item => item !== text)].slice(0, 6))); } catch {}
}

function editDetails() {
  if (!bulkReady()) return;
  const photos = selectedPhotos();
  if (photos.some(photo => photo.description === undefined)) {
    return dialog('Refresh the library', '<p>Some selected photos were loaded before descriptions were available. Choose <strong>Refresh library</strong>, then select them again.</p>');
  }
  const recent = recentTexts();
  const sources = photos.filter(photo => photo.description?.trim() || photo.tags?.length);
  dialog('Edit ' + count(photos.length) + (photos.length === 1 ? ' description' : ' descriptions'), `<div class="bulk-layout">
    <div class="bulk-controls">
      <label>Description<select name="descMode">
        <option value="append">Add text to the end</option>
        <option value="prepend">Add text to the start</option>
        <option value="replace">Replace the whole description</option>
        <option value="copy" ${sources.length && photos.length > 1 ? '' : 'disabled'}>Copy from one of these photos</option>
        <option value="findReplace">Find and replace</option>
        <option value="clear">Clear the description</option>
        <option value="keep">Leave descriptions unchanged</option>
      </select></label>
      <fieldset class="bulk-fields" id="descText">
        <label>Text<textarea name="text" rows="4" maxlength="10000"></textarea>
          <small>{title}, {date} and {n} are filled in for each photo.</small></label>
        ${recent.length ? `<div class="presets recent" role="group" aria-label="Recent text">${recent.map((text, index) =>
          `<button type="button" class="chip" data-recent="${index}" title="${esc(text)}">${esc(text.length > 32 ? text.slice(0, 31) + '…' : text)}</button>`).join('')}</div>` : ''}
        <label id="separatorField">Separate from existing text with<select name="separator">
          <option value="blank">A blank line</option><option value="newline">A new line</option><option value="space">A space</option><option value="none">Nothing</option>
        </select></label>
      </fieldset>
      <fieldset class="bulk-fields" id="descCopy" hidden disabled>
        <label>Copy from<select name="source">${sources.map(photo => `<option value="${esc(photo.id)}">${esc(photo.title || 'Untitled')}${photo.description?.trim() ? ' · ' + esc(photo.description.trim().slice(0, 40)) : ''}</option>`).join('')}</select></label>
        <label class="remember"><input type="checkbox" name="copyTags" checked> Also add its tags</label>
      </fieldset>
      <fieldset class="bulk-fields" id="descFind" hidden disabled>${findFields('')}</fieldset>
      ${tagEditor('addTags', 'Add tags', [], 'Existing tags stay. Press Enter or type a comma after each one.')}
      ${tagEditor('removeTags', 'Remove tags', [], 'Taken off any selected photo that has them.')}
    </div>
    ${previewPane}
  </div>`, 'Update', async form => {
    const {plan, tags, removals, mode, text} = planFromForm(form);
    if (tags.length > 75 || tags.some(tag => tag.length > 200 || tag.includes('"'))) {
      throw Error('Use up to 75 tags, with at most 200 characters and no double quotes per tag.');
    }
    const edits = plan.rows.filter(row => row.changed).map(row => Object.assign({id:row.id},
      row.descChanged ? {description:row.to} : {}, row.adds.length ? {addTags:row.adds} : {}, row.drops.length ? {removeTags:row.drops} : {}));
    if (!edits.length) throw Error('Nothing would change.');
    if (['append', 'prepend', 'replace'].includes(mode)) rememberText(text);
    modal.close();
    await runWork('Update descriptions and tags', edits.length, report => editBatches(report, edits));
  }, true);

  const form = $('dialogForm');
  const planFromForm = data => {
    const mode = data.get('descMode');
    const source = mode === 'copy' ? photos.find(photo => photo.id === data.get('source')) : null;
    let tags = Bulk.parseTagInput(data.get('addTags'));
    if (source && data.has('copyTags')) tags = [...new Set([...tags, ...(source.tags || []).map(tagName)])];
    const removeKeys = new Set(Bulk.parseTagInput(data.get('removeTags')).map(cleanTag));
    const removals = new Map(photos.map(photo => [photo.id, (photo.tags || []).filter(tag => removeKeys.has(tag)).map(tagName)]));
    const plan = Bulk.planDescriptions(photos, source ? {mode:'replace', text:source.description || '', literal:true} : {
      mode, text: data.get('text') || '', separator: data.get('separator'),
      find: data.get('find') || '', replace: data.get('replace') || '', matchCase: data.has('matchCase'), regex: data.has('regex')
    });
    const uniqueTags = [...new Map(tags.map(tag => [cleanTag(tag), tag])).values()];
    // Each row lists only the tags that would really be added to or taken off that photo.
    plan.rows = plan.rows.map(row => {
      if (row.error) return row;
      const own = photos.find(photo => photo.id === row.id).tags || [];
      const adds = uniqueTags.filter(tag => !own.includes(cleanTag(tag)));
      const drops = removals.get(row.id);
      return {...row, descChanged:row.changed, adds, drops, changed:row.changed || adds.length > 0 || drops.length > 0};
    });
    plan.changed = plan.rows.filter(row => row.changed).length;
    if (tags.length || removeKeys.size || source) plan.warnings = plan.warnings.filter(warning => !/^Enter (the )?text/.test(warning));
    return {plan, tags, removals, mode, text: data.get('text') || ''};
  };
  const update = () => {
    const mode = form.elements.descMode.value;
    $('descText').hidden = $('descText').disabled = !['append', 'prepend', 'replace'].includes(mode);
    $('separatorField').hidden = mode === 'replace';
    $('descCopy').hidden = $('descCopy').disabled = mode !== 'copy';
    $('descFind').hidden = $('descFind').disabled = mode !== 'findReplace';
    let result;
    try { result = planFromForm(new FormData(form)); }
    catch (error) { result = {plan:{rows:[], warnings:[error.message], changed:0, errors:0}}; }
    const {plan} = result;
    showPlan(plan, n => 'Update ' + count(n) + (n === 1 ? ' photo' : ' photos'));
    showRows(previewTable(plan, row => `<td class="desc-cell"><strong>${esc(row.title) || '<em>Untitled</em>'}</strong>
      ${row.error ? `<span class="row-error">${esc(row.error)}</span>` :
        row.descChanged ? `<span class="desc-new">${esc(row.to) || '<em>No description</em>'}</span>` +
          (row.from ? `<span class="desc-old">Was: ${esc(row.from)}</span>` : '') :
        `<span class="desc-same">${esc(row.from) || '<em>No description</em>'}</span>`}
      ${row.adds?.length ? `<span class="tag-add">+ ${esc(row.adds.join(', '))}</span>` : ''}
      ${row.drops?.length ? `<span class="tag-drop">− ${esc(row.drops.join(', '))}</span>` : ''}</td>`));
  };
  const tagFields = [...form.querySelectorAll('[data-tag-field]')];
  wireTagEditor(tagFields[0], {related: () => suggestedTags(photos)});
  // Removal only offers tags the selected photos actually have, most common first.
  const own = new Map();
  for (const photo of photos) for (const tag of photo.tags || []) own.set(tag, (own.get(tag) || 0) + 1);
  wireTagEditor(tagFields[1], {allowed: new Set(own.keys()), related: () => [...own].sort((a, b) => b[1] - a[1])
    .map(([tag, n]) => ({name:tagName(tag), note: photos.length > 1 ? `on ${n} of ${photos.length}` : ''}))});
  form.oninput = form.onchange = update;
  form.onclick = event => {
    const chip = event.target.closest('[data-recent]');
    if (!chip) return;
    form.elements.text.value = recent[Number(chip.dataset.recent)];
    update();
    form.elements.text.focus();
  };
  update();
  form.elements.text.focus();
  // Swap in Flickr's own tag spellings once they arrive.
  if (!state.tagNames) loadTagNames().then(() => {
    if (!form.contains(tagFields[0])) return;
    for (const field of tagFields) field.redraw();
    update();
  });
}

// A row per selected photo, for rewriting titles and descriptions individually in one go.
function editEach() {
  if (!bulkReady()) return;
  const photos = selectedPhotos();
  if (photos.length > 200) return dialog('Too many photos', '<p>Edit one by one works with up to 200 photos at a time. Narrow the selection, or use <strong>Descriptions &amp; tags…</strong> to change them all at once.</p>');
  if (photos.some(photo => photo.description === undefined)) {
    return dialog('Refresh the library', '<p>Some selected photos were loaded before descriptions were available. Choose <strong>Refresh library</strong>, then select them again.</p>');
  }
  const original = photos.map(photo => ({title: photo.title || '', description: String(photo.description || '').replace(/\r\n?/g, '\n')}));
  dialog('Edit ' + count(photos.length) + (photos.length === 1 ? ' photo' : ' photos') + ' one by one', `<p class="each-hint">Tab moves to the next box. Only photos you change are saved.</p>
    <ol class="each-list">${photos.map((photo, index) => `<li class="each-row">
      ${photo.thumb ? `<img src="${esc(photo.thumb)}" alt="" loading="lazy" decoding="async">` : '<span class="thumb-blank"></span>'}
      <div class="each-fields">
        <label>Title<input name="title-${index}" maxlength="255" value="${esc(original[index].title)}" autocomplete="off"></label>
        <label>Description<textarea name="description-${index}" rows="2" maxlength="10000">${esc(original[index].description)}</textarea></label>
        ${index < photos.length - 1 ? `<button type="button" class="button subtle fill-down" data-fill="${index}">Copy this description to the photos below</button>` : ''}
      </div>
    </li>`).join('')}</ol>`, 'Save', async form => {
    const titles = [], descriptions = [];
    photos.forEach((photo, index) => {
      const title = form.get('title-' + index).trim();
      const description = form.get('description-' + index).replace(/\r\n?/g, '\n');
      if (title !== original[index].title) titles.push({id:photo.id, changed:true, to:title});
      if (description !== original[index].description) descriptions.push({id:photo.id, changed:true, to:description});
    });
    const edits = Bulk.buildEdits({titles, descriptions});
    if (!edits.length) throw Error('Nothing has changed yet.');
    modal.close();
    await runWork('Save photo details', edits.length, report => editBatches(report, edits));
  }, true);
  modal.classList.add('each');
  const form = $('dialogForm');
  const changed = () => photos.filter((photo, index) =>
    form.elements['title-' + index].value.trim() !== original[index].title ||
    form.elements['description-' + index].value.replace(/\r\n?/g, '\n') !== original[index].description).length;
  const update = () => {
    const n = changed();
    $('submitDialog').disabled = !n;
    $('submitDialog').textContent = n ? 'Save ' + count(n) + (n === 1 ? ' photo' : ' photos') : 'No changes yet';
    form.querySelectorAll('.each-row').forEach((row, index) => row.classList.toggle('is-changed',
      form.elements['title-' + index].value.trim() !== original[index].title ||
      form.elements['description-' + index].value.replace(/\r\n?/g, '\n') !== original[index].description));
  };
  form.oninput = update;
  form.onclick = event => {
    const button = event.target.closest('[data-fill]');
    if (!button) return;
    const from = Number(button.dataset.fill);
    const text = form.elements['description-' + from].value;
    for (let index = from + 1; index < photos.length; index++) form.elements['description-' + index].value = text;
    update();
  };
  update();
}

// Flickr compares tags by their "clean" form: lower case, no spaces or punctuation.
const cleanTag = value => String(value).toLowerCase().replace(/[^\p{L}\p{N}:=]/gu, '');
const tagName = clean => state.tagNames?.get(clean)?.[0] || clean;
const tagLimit = 500;

function tagStats() {
  const stats = new Map();
  for (const photo of state.library.values()) {
    for (const clean of photo.tags || []) {
      const entry = stats.get(clean) || stats.set(clean, {clean, count:0, photoIds:[]}).get(clean);
      entry.count++;
      entry.photoIds.push(photo.id);
    }
  }
  for (const entry of stats.values()) {
    entry.raw = state.tagNames?.get(entry.clean) || [];
    entry.name = entry.raw[0] || entry.clean;
  }
  return [...stats.values()];
}

async function loadTagNames(force = false) {
  if (!state.connected || state.tagsLoading || (state.tagNames && !force)) return;
  state.tagsLoading = true;
  try {
    const data = await api('/api/tags');
    state.tagNames = new Map(data.tags.map(tag => [tag.clean, tag.raw.length ? tag.raw : [tag.clean]]));
  } catch (error) {
    showError('Couldn’t load tag spellings. ' + error.message);
  } finally {
    state.tagsLoading = false;
    if (['tags', 'stats'].includes(state.view)) render();
  }
}

function renderTags() {
  const query = $('tagQuery').value.trim().toLowerCase();
  const cleanQuery = cleanTag(query);
  const sort = $('tagSort').value;
  const all = tagStats();
  const matches = tag => !query || tag.name.toLowerCase().includes(query) || (cleanQuery && tag.clean.includes(cleanQuery));
  let rows;
  if (sort === 'similar') {
    rows = Bulk.similarTagGroups(all).filter(group => group.some(matches))
      .flatMap(group => group.map((tag, index) => ({...tag, first:index === 0, similar:group.filter(other => other !== tag).map(other => other.name)})));
  } else {
    rows = all.filter(matches).sort(sort === 'name' ? (a, b) => Bulk.naturalCompare(a.name, b.name) :
      (a, b) => b.count - a.count || Bulk.naturalCompare(a.name, b.name));
  }
  for (const clean of state.tagSelected) if (!all.some(tag => tag.clean === clean)) state.tagSelected.delete(clean);
  const shown = rows.slice(0, tagLimit);
  state.visibleTags = shown.map(tag => tag.clean);
  $('tagResultCount').textContent = state.loading ? 'Loading tags…' : sort === 'similar' ?
    count(rows.length) + ' tags that look like each other' :
    (shown.length < rows.length ? 'Showing ' + count(shown.length) + ' of ' : '') + count(rows.length) + (rows.length === 1 ? ' tag' : ' tags') +
    (query && rows.length !== all.length ? ' matching “' + query + '”' : '');
  const busy = state.busy || state.loading;
  $('tagList').innerHTML = shown.map(tag => {
    const clean = esc(tag.clean), name = esc(tag.name);
    const extra = tag.raw.length > 1 ? `<small>Also written ${esc(tag.raw.slice(1).join(', '))}</small>` :
      tag.similar?.length ? `<small>Looks like ${esc(tag.similar.join(', '))}</small>` : '';
    return `<li class="tag-row${state.tagSelected.has(tag.clean) ? ' selected' : ''}${tag.first ? ' group-start' : ''}">
      <label class="tag-pick"><input type="checkbox" data-tag-select="${clean}" aria-label="Select tag ${name}" ${state.tagSelected.has(tag.clean) ? 'checked' : ''} ${busy ? 'disabled' : ''}></label>
      <button type="button" class="tag-name" data-tag-open="${clean}" title="Show photos tagged ${name}"><span>${name}</span>${extra}</button>
      <span class="tag-count">${count(tag.count)} ${tag.count === 1 ? 'photo' : 'photos'}</span>
      <span class="tag-actions"><button type="button" class="button subtle" data-tag-rename="${clean}" ${busy ? 'disabled' : ''}>Rename</button><button type="button" class="button subtle danger" data-tag-remove="${clean}" ${busy ? 'disabled' : ''}>Remove</button></span>
    </li>`;
  }).join('') || `<li class="empty">${state.loading ? 'Getting your tags from Flickr.' :
    query ? 'No tags match “' + esc(query) + '”. <button class="button" type="button" id="clearTagQuery">Clear search</button>' :
    sort === 'similar' ? 'No look-alike tags found. Nice and tidy.' :
    'None of these photos have tags yet. <button class="button" type="button" id="tagsToPhotos">Go to All photos</button> and use <strong>Descriptions &amp; tags…</strong> to add some.'}</li>`;
  const selected = state.tagSelected.size;
  $('tagSelectionBar').hidden = !selected;
  $('tagSelectionCount').textContent = count(selected) + (selected === 1 ? ' tag selected' : ' tags selected');
  $('mergeTags').disabled = selected < 2 || busy;
  $('mergeTags').title = selected < 2 ? 'Select two or more tags to merge them' : '';
  $('removeTags').disabled = busy;
  $('refreshTags').disabled = busy || !state.connected;
}

// Stats: library figures are worked out here; view counts come from Flickr's stats (Flickr Pro).
const percent = (part, whole) => whole ? (part / whole * 100).toFixed(1) + '%' : '0.0%';
const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayLabel = date => new Date(date + 'T00:00:00Z').toLocaleDateString(undefined, {weekday:'short', day:'numeric', month:'short', timeZone:'UTC'});

async function loadStats(force = false) {
  if (!state.connected || state.statsLoading || (state.stats && !force)) return;
  state.statsLoading = true;
  state.statsError = '';
  if (state.view === 'stats') render();
  try {
    [state.stats, state.account] = await Promise.all([api('/api/stats' + (force ? '?force=1' : '')), state.account || api('/api/account').catch(() => null)]);
  } catch (error) {
    state.statsError = error.message;
  } finally {
    state.statsLoading = false;
    if (state.view === 'stats') render();
  }
}

function deltaBadge(now, before, label) {
  if (!before && !now) return '';
  if (!before) return `<span class="delta up">▲ new ${esc(label)}</span>`;
  const change = (now - before) / before * 100;
  if (Math.abs(change) < 0.05) return `<span class="delta flat">● no change ${esc(label)}</span>`;
  return `<span class="delta ${change > 0 ? 'up' : 'down'}">${change > 0 ? '▲' : '▼'} ${Math.abs(change).toFixed(1)}% ${esc(label)}</span>`;
}

const kpi = (label, value, note = '') => `<div class="kpi"><span class="kpi-label">${esc(label)}</span><span class="kpi-value">${value}</span>${note}</div>`;

// Vertical bars. Each bar may carry a role class (prior, history, muted) and a label shown above it.
function columns(items, {labelAll = false} = {}) {
  const max = Math.max(1, ...items.map(item => item.value));
  const labelled = new Set(labelAll ? items.map((_, index) => index) :
    [items.findIndex(item => item.value === max), items.length - 1]);
  return `<div class="columns">${items.map((item, index) => {
    const height = item.value / max * 100;
    return `<div class="col ${item.role || ''}" role="img" aria-label="${esc(item.tip)}" data-tip="${esc(item.tip)}" style="--h:${height}%">
      <div class="bar" style="height:${height}%"></div>${labelled.has(index) && item.value ? `<span class="value">${count(item.value)}</span>` : ''}</div>`;
  }).join('')}</div><div class="col-labels" aria-hidden="true">${items.map(item => `<span>${esc(item.label)}</span>`).join('')}</div>`;
}

function hbars(items, action = '') {
  const max = Math.max(1, ...items.map(item => item.value));
  return `<ul class="hbars">${items.map(item => `<li class="hbar" data-tip="${esc(item.tip || item.name + ': ' + count(item.value))}">
    ${action ? `<button type="button" class="name" data-${action}="${esc(item.key)}" title="${esc(item.name)}">${esc(item.name)}</button>` : `<span class="name" title="${esc(item.name)}">${esc(item.name)}</span>`}
    <span class="track"><span class="fill" style="display:block;width:${item.value / max * 100}%"></span></span>
    <span class="num">${count(item.value)}</span></li>`).join('')}</ul>`;
}

// Photo thumbnails with a bold figure, an optional second line and the title, linked to Flickr when possible.
function gallery(list, caption) {
  return `<div class="popular">${list.map(photo => {
    const owner = state.library.get(photo.id)?.owner;
    const image = photo.thumb ? `<img src="${esc(photo.thumb)}" alt="" loading="lazy">` : '<span class="thumb-blank"></span>';
    const [bold, extra] = caption(photo);
    const text = `<figcaption><b>${bold}</b>${extra ? `<small>${extra}</small>` : ''}<span>${esc(photo.title || 'Untitled')}</span></figcaption>`;
    return owner ? `<figure><a href="https://www.flickr.com/photos/${encodeURIComponent(owner)}/${encodeURIComponent(photo.id)}" target="_blank" rel="noopener noreferrer">${image}</a>${text}</figure>` : `<figure>${image}${text}</figure>`;
  }).join('')}</div>`;
}

// One 100% bar with a legend that carries the numbers.
const stackBar = (shares, total) =>
  `<div class="stack" role="img" aria-label="${esc(shares.map(share => share.name + ' ' + percent(share.value, total)).join(', '))}">${shares.filter(share => share.value).map(share =>
    `<span style="flex:${share.value};background:${share.color}" data-tip="${esc(share.name)}: ${count(share.value)} (${percent(share.value, total)})"></span>`).join('')}</div>
  <ul class="legend">${shares.map(share => `<li><i style="background:${share.color}"></i><span>${esc(share.name)}</span><b>${count(share.value)}</b><span>${percent(share.value, total)}</span></li>`).join('')}</ul>`;

const fullDay = date => new Date(date + 'T00:00:00Z').toLocaleDateString(undefined, {weekday:'short', day:'numeric', month:'short', year:'numeric', timeZone:'UTC'});
const plural = (n, word) => count(n) + ' ' + word + (n === 1 ? '' : 's');

// Only the period is worth showing beside a panel's title: “Views · last 14 days” gives “last 14 days”.
const panelPeriod = eyebrow => {
  const period = /^(?:Views|Engagement|Library) · (last .*|all time|\w{3}, .*)$/i.exec(eyebrow)?.[1];
  return period ? ` <small>${esc(period)}</small>` : '';
};
const panel = (eyebrow, title, finding, body, wide = false) =>
  `<article class="panel${wide ? ' span-2' : ''}"><h3>${esc(title)}${panelPeriod(eyebrow)}</h3>${finding ? `<p class="finding">${finding}</p>` : ''}${body}</article>`;

function renderStats() {
  const photos = [...state.library.values()];
  const total = photos.length;
  const stats = state.stats;
  const now = new Date();
  const thisYear = now.getFullYear();
  $('statsUpdated').textContent = !state.connected ? 'Sample library' : state.statsLoading ? 'Loading stats from Flickr…' :
    stats?.fetched ? 'Views updated ' + new Date(stats.fetched).toLocaleTimeString([], {hour:'numeric', minute:'2-digit'}) : '';
  $('refreshStats').hidden = !state.connected;
  $('refreshStats').disabled = state.statsLoading;

  // Headline numbers.
  const daily = stats?.daily || [];
  const yesterday = daily.at(-1)?.views || 0, dayBefore = daily.at(-2)?.views || 0;
  const libraryViews = photos.reduce((sum, photo) => sum + (photo.views || 0), 0);
  const checks = healthChecks(photos);
  const prefs = healthPrefs();
  const counted = Object.keys(healthNames).filter(key => !prefs.hidden.includes(key));
  const attentionCount = photos.filter(photo => counted.some(key => checks[key](photo))).length;
  $('statsKpis').innerHTML = [
    kpi('Photos', count(total), `<span class="kpi-note">${count(state.albums.length)} ${state.albums.length === 1 ? 'album' : 'albums'} · ${count(state.unfiled.size)} not in an album</span>`),
    stats?.available ? kpi('All-time views', count(stats.totals.all), `<span class="kpi-note">${count(stats.totals.photos)} on photos · ${count(stats.totals.photostream)} on your photostream</span>`) :
      kpi('Photo views', count(libraryViews), '<span class="kpi-note">Added up from your photos</span>'),
    stats?.available ? kpi('Views yesterday', count(yesterday), deltaBadge(yesterday, dayBefore, 'vs the day before')) : '',
    kpi('Need attention', count(attentionCount), `<span class="kpi-note">${percent(attentionCount, total)} of photos have something to fix</span>`),
  ].join('');

  const panels = [];
  let healthShown = false;
  const pushHealth = () => {
    healthShown = true;
    // Library health: each row shows its photos, opens the tool that fixes them, or stops being counted.
    const fixable = new Set(['noDescription', 'noTags', 'untitled', 'camera', 'noDate', 'dateIssue', 'unfiled']);
    const health = counted.map(key => ({key, name: healthNames[key], value: photos.filter(checks[key]).length}));
    const worst = health.reduce((best, row) => row.value > best.value ? row : best, health[0] || {value: 0});
    const hiddenRows = prefs.hidden.filter(key => healthNames[key]);
    const fineCount = Object.values(prefs.fine).reduce((sum, ids) => sum + ids.length, 0);
    const dateReasons = new Map();
    for (const photo of photos) if (checks.dateIssue(photo)) {
      const reason = Bulk.dateProblem(photo);
      dateReasons.set(reason, (dateReasons.get(reason) || 0) + 1);
    }
    panels.push(panel('Library · health', 'What needs fixing', worst.value ? `${count(worst.value)} photos (${percent(worst.value, total)}) have ${worst.name.toLowerCase()}.` : 'Nothing needs fixing. Nice and tidy.',
      `<ul class="health">${health.map(row => `<li><span>${esc(row.name)}${row.key === 'dateIssue' && dateReasons.size ? `<small>${esc([...dateReasons].map(([reason, n]) => reason + ' ' + count(n)).join(' · '))}</small>` : ''}</span>
        <b>${count(row.value)}</b>
        <span class="health-actions">${row.value ? `<button class="button" type="button" data-health="${row.key}">Show</button>` : '<span></span>'}${row.value && fixable.has(row.key) ? `<button class="button" type="button" data-health-fix="${row.key}">Fix…</button>` : '<span></span>'}
        <button class="square subtle" type="button" data-health-hide="${row.key}" aria-label="Stop counting ${esc(row.name.toLowerCase())}" title="Stop counting this">×</button></span></li>`).join('')}</ul>
      ${hiddenRows.length ? `<p class="note health-note">Not counted: ${esc(hiddenRows.map(key => healthNames[key]).join(', '))}. <button class="link-button" type="button" data-health-unhide>Count them again</button></p>` : ''}
      ${fineCount ? `<p class="note health-note">${count(fineCount)} ${fineCount === 1 ? 'photo is' : 'photos are'} marked as fine and left out. <button class="link-button" type="button" data-health-unfine>Count ${fineCount === 1 ? 'it' : 'them'} again</button></p>` : ''}
      <p class="note">Select photos in a check’s list and choose <strong>Mark as fine</strong> to leave them out of it.</p>`)
    );
  };
  // Views over time, from Flickr.
  if (!state.connected) {
    panels.push(panel('Views', 'How people find your photos', '', '<p class="panel-empty">Log in to see views from Flickr. <button class="button" type="button" data-stats-login>Log in to Flickr</button></p>', true));
  } else if (state.statsLoading && !stats) {
    panels.push(panel('Views', 'Views over the last 14 days', '', '<p class="panel-empty">Getting your stats from Flickr…</p>', true));
  } else if (state.statsError || stats && !stats.available) {
    panels.push(panel('Views', 'Views from Flickr', '', `<p class="panel-empty">${esc(state.statsError || stats.reason)}</p>`, true));
  } else if (stats) {
    const recent = daily.slice(-7).reduce((sum, day) => sum + day.views, 0);
    const earlier = daily.slice(0, 7).reduce((sum, day) => sum + day.views, 0);
    const finding = earlier ? `${count(recent)} views in the last 7 days, ${recent >= earlier ? 'up' : 'down'} ${Math.abs((recent - earlier) / earlier * 100).toFixed(1)}% on the week before.` : `${count(recent)} views in the last 7 days.`;
    panels.push(panel('Views · last 14 days', 'Views per day', finding,
      columns(daily.map((day, index) => ({value: day.views, label: String(Number(day.date.slice(-2))), tip: `${dayLabel(day.date)}: ${count(day.views)} views`, role: index < 7 ? 'muted' : ''}))) +
      '<p class="note">Faded bars are the week before. Flickr counts days from midnight GMT and keeps 28 days.</p>', true));
    pushHealth();
    const popular = stats.popular.length ? stats.popular : [...photos].filter(photo => photo.views).sort((a, b) => b.views - a.views).slice(0, 12);
    panels.push(panel('Views · all time', 'Most viewed photos', popular.length ? `“${esc(popular[0].title || 'Untitled')}” leads with ${count(popular[0].views)} views.` : '',
      popular.length ? gallery(popular, photo => [plural(photo.views, 'view')]) : '<p class="panel-empty">No views recorded yet.</p>', true));
    panels.push(panel('Views · ' + dayLabel(stats.domainsDate), 'Where views came from', stats.domains.length ? `Most views came from ${esc(stats.domains[0].name)}.` : '',
      stats.domains.length ? hbars(stats.domains.map(domain => ({name: domain.name, value: domain.views}))) : '<p class="panel-empty">No referrers were recorded for that day.</p>'));
  }

  if (!healthShown) pushHealth();

  // Uploads per year, highlighting this year and last year.
  const years = new Map();
  for (const photo of photos) if (photo.uploaded) {
    const year = new Date(photo.uploaded * 1000).getFullYear();
    years.set(year, (years.get(year) || 0) + 1);
  }
  const yearList = [...years].sort((a, b) => a[0] - b[0]).slice(-8);
  const thisYearCount = years.get(thisYear) || 0, lastYearCount = years.get(thisYear - 1) || 0;
  panels.push(panel('Library · by year', 'Photos uploaded each year',
    yearList.length ? `${count(thisYearCount)} uploaded in ${thisYear}${lastYearCount ? `, compared with ${count(lastYearCount)} in ${thisYear - 1}` : ''}.` : '',
    yearList.length ? columns(yearList.map(([year, value]) => ({value, label: String(year), tip: `${year}: ${count(value)} photos`,
      role: year === thisYear ? '' : year === thisYear - 1 ? 'prior' : 'history'})), {labelAll:true}) : '<p class="panel-empty">No upload dates yet.</p>'));

  // Uploads in each of the last 12 months.
  const months = Array.from({length:12}, (_, index) => {
    const date = new Date(thisYear, now.getMonth() - 11 + index, 1);
    return {key: date.getFullYear() + '-' + date.getMonth(), month: date.getMonth(), year: date.getFullYear(), value: 0};
  });
  for (const photo of photos) if (photo.uploaded) {
    const date = new Date(photo.uploaded * 1000);
    const slot = months.find(month => month.key === date.getFullYear() + '-' + date.getMonth());
    if (slot) slot.value++;
  }
  const busiest = months.reduce((best, month) => month.value > best.value ? month : best, months[0]);
  panels.push(panel('Library · last 12 months', 'Uploads per month', busiest.value ? `Your busiest month was ${monthNames[busiest.month]} ${busiest.year}, with ${count(busiest.value)} uploads.` : 'No uploads in the last 12 months.',
    columns(months.map(month => ({value: month.value, label: monthNames[month.month].slice(0, 1), tip: `${monthNames[month.month]} ${month.year}: ${count(month.value)} uploads`})))));

  // Who can see the photos: one 100% bar, with a legend that carries the numbers.
  const shares = [['public', 'Public'], ['friends', 'Friends'], ['family', 'Family'], ['friends-family', 'Friends and family'], ['private', 'Private']]
    .map(([key, name], index) => ({key, name, color:`var(--cat-${index + 1})`, value: photos.filter(photo => photo.privacy === key).length}));
  const top = shares.reduce((best, share) => share.value > best.value ? share : best, shares[0]);
  panels.push(panel('Library · visibility', 'Who can see your photos', total ? `${percent(top.value, total)} of your photos are ${top.name.toLowerCase()}.` : '',
    stackBar(shares, total)));

  // Tags and albums, each opening what they describe.
  const tags = tagStats().sort((a, b) => b.count - a.count).slice(0, 10);
  panels.push(panel('Library · tags', 'Most used tags', tags.length ? `“${esc(tags[0].name)}” is on ${count(tags[0].count)} photos.` : '',
    tags.length ? hbars(tags.map(tag => ({key: tag.clean, name: tag.name, value: tag.count})), 'stats-tag') : '<p class="panel-empty">No tags yet.</p>'));
  const albums = [...state.albums].map(album => ({...album, size: Number(album.photos) || 0})).sort((a, b) => b.size - a.size).slice(0, 8);
  panels.push(panel('Library · albums', 'Biggest albums', albums.length ? `“${esc(albums[0].title)}” is the biggest, with ${count(albums[0].size)} photos.` : '',
    albums.length ? hbars(albums.map(album => ({key: album.id, name: album.title, value: album.size})), 'stats-album') : '<p class="panel-empty">No albums yet.</p>'));

  // Album views come with the album list. The panel only shows once any album has been viewed.
  const viewedAlbums = state.albums.map(album => ({key: album.id, name: album.title, value: Number(album.count_views) || 0}))
    .filter(album => album.value).sort((a, b) => b.value - a.value).slice(0, 8);
  if (viewedAlbums.length) panels.push(panel('Views · albums', 'Most viewed albums', `“${esc(viewedAlbums[0].name)}” leads with ${plural(viewedAlbums[0].value, 'view')}.`,
    hbars(viewedAlbums, 'stats-album')));

  // Faves and comments, when Flickr sends the counts with the library.
  if (photos.some(photo => photo.faves !== undefined)) {
    const faves = photos.reduce((sum, photo) => sum + (photo.faves || 0), 0);
    const comments = photos.reduce((sum, photo) => sum + (photo.comments || 0), 0);
    const loved = photos.filter(photo => photo.faves || photo.comments)
      .sort((a, b) => (b.faves || 0) - (a.faves || 0) || (b.comments || 0) - (a.comments || 0)).slice(0, 12);
    panels.push(panel('Engagement · all time', 'Most faved photos', loved.length ? `${plural(faves, 'fave')} and ${plural(comments, 'comment')} across your library. “${esc(loved[0].title || 'Untitled')}” leads with ${plural(loved[0].faves || 0, 'fave')}.` : '',
      loved.length ? gallery(loved, photo => [plural(photo.faves || 0, 'fave'), plural(photo.comments || 0, 'comment')]) : '<p class="panel-empty">No faves or comments yet.</p>', true));
  }

  // The days with the most photos taken, which are usually events and shoots. Dates that look wrong are left out.
  const days = new Map();
  for (const photo of photos) if (photo.taken && !Bulk.dateProblem(photo)) {
    const day = photo.taken.slice(0, 10);
    days.set(day, (days.get(day) || 0) + 1);
  }
  const shoots = [...days].sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0])).slice(0, 8);
  if (shoots.length) panels.push(panel('Library · date taken', 'Busiest days behind the camera', `${fullDay(shoots[0][0])} is your biggest day, with ${plural(shoots[0][1], 'photo')}.`,
    hbars(shoots.map(([day, value]) => ({key: day, name: fullDay(day), value})))));

  // How titles are named and which file endings they carry. Each row opens a search for those photos.
  const quoted = text => /\s/.test(text) ? '"' + text.replace(/"/g, '') + '"' : text;
  const styles = Bulk.titleStyles(photos);
  if (styles.length) panels.push(panel('Library · names', 'How titles are named', `${esc(styles[0].label)} is the most common style, with ${plural(styles[0].count, 'photo')}.${styles.length > 1 ? ` ${count(styles.length)} styles in all.` : ''}`,
    hbars(styles.slice(0, 10).map(style => ({key: 'like:' + quoted(style.example), name: style.label, value: style.count, tip: `${style.label}, like ${style.example}: ${count(style.count)}`})), 'stats-search')));
  const endings = Bulk.fileEndings(photos);
  if (endings.some(item => item.ending)) {
    const top = endings[0];
    panels.push(panel('Library · names', 'File endings in titles', top.ending ? `${percent(top.count, total)} of titles end in .${esc(top.ending)}.` : `${percent(top.count, total)} of titles have no file ending.`,
      hbars(endings.map(item => ({key: 'ext:' + (item.ending || 'none'), name: item.ending ? '.' + item.ending : 'No file ending', value: item.count})), 'stats-search')));
  }

  // Licences and locations, when Flickr sends them with the library.
  if (photos.some(photo => photo.license !== undefined)) {
    const licences = new Map();
    for (const photo of photos) if (photo.license !== undefined) licences.set(photo.license, (licences.get(photo.license) || 0) + 1);
    const rows = [...licences].map(([id, value]) => ({key: id, name: state.licences?.[id] || 'Licence ' + id, value})).sort((a, b) => b.value - a.value);
    panels.push(panel('Library · licences', 'How your photos are licensed', `${percent(rows[0].value, total)} of your photos are under “${esc(rows[0].name)}”.`, hbars(rows.map(row => ({...row, key: 'license:' + row.key})), 'stats-search')));
  }
  if (photos.some(photo => photo.located !== undefined)) {
    const located = photos.filter(photo => photo.located).length;
    panels.push(panel('Library · location', 'Photos on the map', located ? `${plural(located, 'photo')} (${percent(located, total)}) have a location.` : 'None of your photos have a location yet.',
      stackBar([{name: 'Has a location', value: located, color: 'var(--cat-2)'}, {name: 'No location', value: total - located, color: 'var(--line)'}], total) +
      (located < total ? '<p class="note"><button class="link-button" type="button" data-stats-search="-has:location">Show photos with no location</button></p>' : '')));
  }
  const account = state.account;
  if (account?.plan && !account.plan.error) {
    const biggest = account.limits?.maxUpload || account.plan.maxBytes;
    panels.push(panel('Account', 'Your Flickr plan', account.plan.pro ? 'You’re on Flickr Pro.' : 'You’re on a free Flickr account.', `<dl class="facts">
      <dt>Photos</dt><dd>${count(total)}</dd><dt>Videos</dt><dd>${count(account.plan.videos)}</dd>
      ${biggest ? `<dt>Largest photo Flickr takes</dt><dd>${fileSize(biggest)}</dd>` : ''}
      ${account.plan.usedBytes ? `<dt>Uploaded this month</dt><dd>${fileSize(account.plan.usedBytes)}</dd>` : ''}</dl>`));
  }

  $('statsGrid').innerHTML = panels.join('');
}

$('statsGrid').onclick = event => {
  const target = event.target;
  if (target.closest('[data-stats-login]')) return connectPrompt();
  const tag = target.closest('[data-stats-tag]');
  if (tag) return openTag(tag.dataset.statsTag);
  const album = target.closest('[data-stats-album]');
  if (album) return browse('all', album.dataset.statsAlbum);
  const search = target.closest('[data-stats-search]');
  if (search) return browse('all').then(() => { $('query').value = search.dataset.statsSearch; state.page = 0; render(); });
  const fix = target.closest('[data-health-fix]');
  if (fix) return fixHealth(fix.dataset.healthFix);
  const hide = target.closest('[data-health-hide]');
  if (hide) {
    const prefs = healthPrefs();
    prefs.hidden = [...new Set([...prefs.hidden, hide.dataset.healthHide])];
    saveHealthPrefs(prefs);
    showNotice('“' + healthNames[hide.dataset.healthHide] + '” isn’t counted any more. Count it again at the bottom of What needs fixing.', 'success');
    return renderStats();
  }
  if (target.closest('[data-health-unhide]')) { saveHealthPrefs({...healthPrefs(), hidden: []}); return renderStats(); }
  if (target.closest('[data-health-unfine]')) { saveHealthPrefs({...healthPrefs(), fine: {}}); return renderStats(); }
  const health = target.closest('[data-health]');
  if (!health) return;
  if (health.dataset.health === 'unfiled') return browse('unfiled');
  browse('all').then(() => {
    $('attention').value = health.dataset.health;
    if (['sameName', 'duplicates'].includes(health.dataset.health)) $('sort').value = 'title';
    render();
  });
};
$('markFine').onclick = () => {
  const key = $('attention').value;
  if (!key || !state.selected.size) return;
  const prefs = healthPrefs();
  const ids = [...state.selected];
  prefs.fine[key] = [...new Set([...(prefs.fine[key] || []), ...ids])];
  saveHealthPrefs(prefs);
  clearSelection();
  render();
  showNotice(count(ids.length) + (ids.length === 1 ? ' photo is' : ' photos are') + ' marked as fine for “' + healthNames[key] + '”.', 'success');
};
$('refreshStats').onclick = () => loadStats(true);

// One tooltip for every chart mark that has data-tip.
document.addEventListener('pointermove', event => {
  const mark = event.target.closest?.('#statsPanel [data-tip]');
  const tip = $('chartTip');
  if (!mark) { tip.hidden = true; return; }
  tip.textContent = mark.dataset.tip;
  tip.hidden = false;
  const x = Math.min(event.clientX + 14, window.innerWidth - tip.offsetWidth - 8);
  const y = event.clientY - tip.offsetHeight - 12;
  tip.style.left = x + 'px';
  tip.style.top = (y < 8 ? event.clientY + 18 : y) + 'px';
});

// Theme: Auto follows the computer's setting; Light and Dark are remembered on this computer.
const themeKey = 'flickrManager.theme';
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
function applyTheme(choice) {
  if (choice === 'light' || choice === 'dark') document.documentElement.dataset.theme = choice;
  else document.documentElement.dataset.theme = darkQuery.matches ? 'dark' : 'light';
  for (const option of document.querySelectorAll('input[name=theme]')) option.checked = option.value === choice;
}
let themeChoice = 'system';
try { themeChoice = localStorage.getItem(themeKey) || 'system'; } catch {}
applyTheme(themeChoice);
darkQuery.addEventListener('change', () => { if (themeChoice === 'system') applyTheme('system'); });
for (const option of document.querySelectorAll('input[name=theme]')) option.onchange = () => {
  themeChoice = option.value;
  try { localStorage.setItem(themeKey, themeChoice); } catch {}
  applyTheme(themeChoice);
};

function openTag(clean) {
  if (state.busy || state.syncing) return;
  state.request++;
  state.view = 'all';
  state.albumId = '';
  state.albumPhotos = [];
  state.loading = false;
  state.tagFilter = clean;
  for (const id of ['query', 'filter', 'attention']) $(id).value = '';
  $('sort').value = 'new';
  resetSelection();
  drawAlbums();
  render();
  $('query').focus();
}

function clearFilters() {
  for (const id of ['query', 'filter', 'attention']) $(id).value = '';
  state.tagFilter = '';
  resetSelection();
  render();
  $('query').focus();
}

function tagReady() {
  if (!state.connected) { connectPrompt(); return false; }
  if (!state.tagTools) {
    dialog('Restart Flickr Manager', '<p>The running launcher is an older version. Close the launcher window and open ' + launcher() + ' again to manage tags.</p>');
    return false;
  }
  return !state.busy && !state.loading;
}

const validTag = value => value && value.length <= 200 && !/["\r\n]/.test(value);

async function runTagWork(label, action, jobs) {
  const total = jobs.reduce((sum, job) => sum + job.photoIds.length, 0);
  await runWork(label, total, async report => {
    report.backup = await saveBackup(label, jobs.flatMap(job => job.photoIds));
    for (const job of jobs) {
      for (let index = 0; index < job.photoIds.length && !state.stop; index += 25) {
        const photoIds = job.photoIds.slice(index, index + 25);
        workProgress(label + ' · “' + tagName(job.from) + '”', processedCount(report), total);
        if (!await flickrRoom(report, photoIds.length * 3)) return;
        try {
          addResult(report, await api('/api/tags', {action, from:job.from, to:job.to, photoIds, backup:report.backup}), photoIds.length);
        } catch (error) {
          if (error.httpStatus >= 400 && error.httpStatus < 500) report.failed += photoIds.length;
          else report.unknown += photoIds.length;
          report.issues.push('“' + tagName(job.from) + '”: ' + error.message);
          return;
        }
      }
    }
  });
  state.tagSelected.clear();
  await loadTagNames(true);
}

function renameTag(clean) {
  if (!tagReady()) return;
  const all = tagStats();
  const tag = all.find(item => item.clean === clean);
  if (!tag) return;
  dialog('Rename tag', `<p>Changes “${esc(tag.name)}” on ${count(tag.count)} ${tag.count === 1 ? 'photo' : 'photos'}.</p>
    <label>New name<input name="to" value="${esc(tag.name)}" maxlength="200" required autocomplete="off" spellcheck="false" aria-describedby="tagRenameNote"></label>
    <p class="callout" id="tagRenameNote" hidden></p>`, 'Rename tag', async form => {
    const to = form.get('to').trim();
    if (!validTag(to)) throw Error('Enter a tag up to 200 characters, without double quotes.');
    if (to === tag.name) throw Error('Enter a different name.');
    modal.close();
    await runTagWork('Rename tag', 'rename', [{from:tag.clean, to, photoIds:tag.photoIds}]);
  });
  const input = $('dialogForm').elements.to;
  input.oninput = () => {
    const target = all.find(item => item.clean === cleanTag(input.value.trim()) && item.clean !== tag.clean);
    $('tagRenameNote').hidden = !target;
    $('tagRenameNote').textContent = target ? '“' + target.name + '” already exists on ' + count(target.count) + ' photos, so the two tags will be merged.' : '';
  };
  input.select();
}

function mergeTags() {
  if (!tagReady()) return;
  const tags = tagStats().filter(tag => state.tagSelected.has(tag.clean)).sort((a, b) => b.count - a.count);
  if (tags.length < 2) return;
  const photos = new Set(tags.flatMap(tag => tag.photoIds)).size;
  dialog('Merge ' + count(tags.length) + ' tags', `<p>Pick the tag to keep. The others are replaced with it on every photo (${count(photos)} photos in total).</p>
    <fieldset class="merge-options"><legend>Keep</legend>
      ${tags.map((tag, index) => `<label class="remember"><input type="radio" name="target" value="${esc(tag.clean)}" ${index ? '' : 'checked'}> <span>${esc(tag.name)} <small>${count(tag.count)} ${tag.count === 1 ? 'photo' : 'photos'}</small></span></label>`).join('')}
      <label class="remember"><input type="radio" name="target" value=""> <span>A new name</span></label>
    </fieldset>
    <label id="mergeNameField" hidden>New tag<input name="newName" maxlength="200" autocomplete="off" spellcheck="false"></label>`, 'Merge tags', async form => {
    const target = form.get('target');
    const to = target ? tags.find(tag => tag.clean === target).name : form.get('newName').trim();
    if (!validTag(to)) throw Error('Enter a tag up to 200 characters, without double quotes.');
    const jobs = tags.filter(tag => tag.clean !== cleanTag(to) || tag.name !== to)
      .filter(tag => tag.clean !== target)
      .map(tag => ({from:tag.clean, to, photoIds:tag.photoIds}));
    if (!jobs.length) throw Error('Those tags are already the same.');
    modal.close();
    await runTagWork('Merge tags', 'rename', jobs);
  });
  const form = $('dialogForm');
  form.onchange = () => {
    const custom = !form.elements.target.value;
    $('mergeNameField').hidden = !custom;
    form.elements.newName.required = custom;
    if (custom) form.elements.newName.focus();
  };
}

function removeTags(cleans) {
  if (!tagReady()) return;
  const tags = tagStats().filter(tag => cleans.includes(tag.clean));
  if (!tags.length) return;
  const photos = new Set(tags.flatMap(tag => tag.photoIds)).size;
  const names = tags.slice(0, 5).map(tag => '“' + esc(tag.name) + '”').join(', ') + (tags.length > 5 ? ' and ' + count(tags.length - 5) + ' more' : '');
  dialog(tags.length === 1 ? 'Remove tag' : 'Remove ' + count(tags.length) + ' tags',
    `<p>Remove ${names} from ${count(photos)} ${photos === 1 ? 'photo' : 'photos'}? The photos stay, and you can’t undo this from Flickr Manager.</p>`,
    tags.length === 1 ? 'Remove tag' : 'Remove tags', async () => {
      modal.close();
      await runTagWork('Remove tags', 'remove', tags.map(tag => ({from:tag.clean, photoIds:tag.photoIds})));
    });
  $('submitDialog').classList.add('danger-fill');
}

const takenInput = value => value ? value.replace(' ', 'T') : '';
const takenLabel = value => value ? value.slice(0, 16) : 'No date';

function editDates(startMode = 'shift') {
  if (!bulkReady()) return;
  if (!state.dateEdit) {
    dialog('Restart Flickr Manager', '<p>Close the launcher window and open ' + launcher() + ' again to change dates taken.</p>');
    return;
  }
  const photos = Bulk.sortPhotos(selectedPhotos(), 'taken');
  const first = photos.find(photo => photo.taken && !photo.takenUnknown)?.taken || '';
  dialog('Change date taken for ' + count(photos.length) + (photos.length === 1 ? ' photo' : ' photos'), `<div class="bulk-layout">
    <div class="bulk-controls">
      <div class="segmented wrap" role="radiogroup" aria-label="How to change dates">
        <label><input type="radio" name="mode" value="shift" ${startMode === 'shift' ? 'checked' : ''}> Move by an amount</label>
        <label><input type="radio" name="mode" value="set" ${startMode === 'set' ? 'checked' : ''}> Set one date</label>
        <label><input type="radio" name="mode" value="filename" ${startMode === 'filename' ? 'checked' : ''}> From the title</label>
        <label><input type="radio" name="mode" value="uploaded" ${startMode === 'uploaded' ? 'checked' : ''}> Upload date</label>
      </div>
      <fieldset class="bulk-fields" id="dateShift">
        <label>Direction<select name="direction"><option value="1">Later</option><option value="-1">Earlier</option></select></label>
        <div class="field-row even">
          <label>Days<input name="days" type="number" min="0" max="36500" value="0" inputmode="numeric"></label>
          <label>Hours<input name="hours" type="number" min="0" max="999" value="0" inputmode="numeric"></label>
          <label>Minutes<input name="minutes" type="number" min="0" max="999" value="0" inputmode="numeric"></label>
        </div>
        <small>Use this when the camera clock was wrong, for example still on daylight saving or another time zone. Every photo moves by the same amount.</small>
      </fieldset>
      <fieldset class="bulk-fields" id="dateSet" hidden disabled>
        <label>Date and time<input name="when" type="datetime-local" step="1" value="${esc(takenInput(first))}"></label>
        <label class="remember"><input type="checkbox" name="keepTime"> Keep each photo’s time of day</label>
      </fieldset>
      <p class="muted-note" id="dateFilename" hidden>Uses the date in each title, as cameras and phones name files: IMG_20231104_103000, PXL_20231104_…, 2023-11-04 10.30.00 or IMG-20231104-WA0001. Photos with no date in the title are left alone.</p>
      <p class="muted-note" id="dateUploaded" hidden>Sets each date taken to when the photo was uploaded, in this computer’s time zone. Handy when a photo has no date at all and went up the day it was taken.</p>
    </div>
    ${previewPane}
  </div>`, 'Change dates', async form => {
    const plan = planFromForm(form);
    const edits = Bulk.buildEdits({dates:plan.rows});
    if (!edits.length) throw Error('None of the dates would change.');
    modal.close();
    await runWork('Change dates taken', edits.length, report => editBatches(report, edits));
  }, true);
  const form = $('dialogForm');
  const planFromForm = data => Bulk.planDates(photos, {
    mode: data.get('mode'), direction: data.get('direction'), days: data.get('days'), hours: data.get('hours'),
    minutes: data.get('minutes'), when: data.get('when') || '', keepTime: data.has('keepTime')
  });
  const update = () => {
    const mode = form.elements.mode.value;
    $('dateShift').hidden = $('dateShift').disabled = mode !== 'shift';
    $('dateSet').hidden = $('dateSet').disabled = mode !== 'set';
    $('dateFilename').hidden = mode !== 'filename';
    $('dateUploaded').hidden = mode !== 'uploaded';
    const plan = planFromForm(new FormData(form));
    showPlan(plan, n => 'Change ' + count(n) + (n === 1 ? ' date' : ' dates'));
    showRows(previewTable(plan, row => `<td class="old"><strong class="row-title">${esc(row.title) || '<em>Untitled</em>'}</strong>${esc(takenLabel(row.from))}</td>
      <td class="arrow" aria-hidden="true">→</td><td class="new">${row.error ? `<span class="row-error">${esc(row.error)}</span>` : esc(takenLabel(row.to))}</td>`));
  };
  form.oninput = form.onchange = update;
  update();
  if (startMode === 'shift') {
    form.elements.hours.focus();
    form.elements.hours.select();
  }
}

function editAlbum(album) {
  if (!state.connected) return connectPrompt();
  if (!album && !state.selected.size) return uploader('new');
  const photos = album ? [] : selectedPhotos();
  const fields = `<label>Album name<input name="title" maxlength="200" required value="${esc(album?.title)}"></label>${descriptionField(album?.description)}`;
  // Editing an album also picks its cover from a grid of its photos.
  const coverPicker = album && state.albumCover ? `<fieldset class="cover-picker"><legend>Cover photo</legend>
      <input type="search" class="cover-search" aria-label="Find a photo by title" placeholder="Find a photo by title…">
      <div class="cover-grid" id="coverGrid"><p class="muted-note">Loading the album’s photos…</p></div>
      <small id="coverNote"></small>
    </fieldset>` : '';
  const createFields = album ? '' : `<div class="field-row album-create">
      <label>Order<select name="order">
        <option value="shown">As shown in the grid</option>
        <option value="title">By title (001, 002, 010…)</option>
        <option value="taken">By date taken</option>
        <option value="uploaded">By upload date</option>
      </select></label>
      <label>Cover<select name="cover"><option value="">First photo in the order</option>${photos.slice(0, 500).map(photo =>
        `<option value="${esc(photo.id)}">${esc(photo.title || 'Untitled')}</option>`).join('')}</select></label>
    </div>
    <div class="cover-preview" id="coverPreview"></div>
    <p class="muted-note">${count(photos.length)} ${photos.length === 1 ? 'photo goes' : 'photos go'} in, in the order you choose. You can reorder later.</p>`;
  dialog(album ? 'Edit album' : 'Create album from ' + count(photos.length) + (photos.length === 1 ? ' photo' : ' photos'), fields + coverPicker + createFields,
  album ? 'Save album' : 'Create album', async form => {
    const title = form.get('title').trim();
    const description = form.get('description');
    if (!title) throw Error('Enter an album name.');
    if (album) {
      const textChanged = title !== album.title || description !== String(album.description ?? '').replace(/\r\n?/g, '\n');
      const cover = form.get('cover');
      const coverChanged = Boolean(cover) && cover !== String(album.primary ?? '');
      if (!textChanged && !coverChanged) { modal.close(); return; }
      if (textChanged) await api('/api/albums', {action:'edit', albumId:album.id, title, description});
      if (coverChanged) {
        try { await api('/api/albums', {action:'cover', albumId:album.id, photoId:cover}); }
        catch (error) { throw Error((textChanged ? 'The name and description were saved, but the cover wasn’t. ' : '') + error.message); }
        album.primary = cover;
      }
      modal.close();
      showNotice(coverChanged && !textChanged ? 'Album cover saved.' : 'Album updated.');
      await refreshLibrary(album.id);
      return;
    }
    const ordered = Bulk.sortPhotos(photos, form.get('order')).map(photo => photo.id);
    const cover = form.get('cover') || ordered[0];
    // Flickr puts the cover in first, so the rest follow in order and the album is reordered if the cover belongs elsewhere.
    const rest = ordered.filter(id => id !== cover);
    const data = await api('/api/albums', {action:'create', title, description, photoIds:[cover]});
    modal.close();
    $('sort').value = 'album';
    $('query').value = '';
    $('filter').value = '';
    await runWork('Create album', ordered.length, async report => {
      report.done = 1;
      await batches(report, 'add', rest, {albumId:data.id});
      if (ordered[0] !== cover && !report.failed && !report.unknown && !state.stop) {
        try {
          await api('/api/albums', {action:'reorder', albumId:String(data.id), originalPhotoIds:[cover, ...rest], photoIds:ordered});
        } catch (error) {
          report.issues.push('The album was created, but its order couldn’t be set. Use Reorder photos to fix it. ' + error.message);
        }
      }
    }, () => String(data.id));
  }, !album || Boolean(coverPicker));
  if (album) return coverPicker && pickCover(album);
  const form = $('dialogForm');
  const showCover = () => {
    const order = Bulk.sortPhotos(photos, form.elements.order.value);
    const photo = photos.find(item => item.id === form.elements.cover.value) || order[0];
    $('coverPreview').innerHTML = photo?.thumb ? `<img src="${esc(photo.thumb)}" alt=""><span><small>Cover</small>${esc(photo.title || 'Untitled')}</span>` : '';
  };
  form.onchange = showCover;
  showCover();
}

// Fills the Edit album cover grid. The current choice stays first so it's always clear what the cover is.
function pickCover(album) {
  const grid = $('coverGrid');
  const search = $('dialogForm').querySelector('.cover-search');
  const limit = 120;
  let photos = [];
  const draw = () => {
    const query = search.value.trim().toLowerCase();
    const picked = grid.querySelector('input[name=cover]:checked')?.value || String(album.primary ?? '');
    const matches = photos.filter(photo => !query || String(photo.title || '').toLowerCase().includes(query));
    const chosen = photos.find(photo => photo.id === picked);
    const shown = [...(chosen ? [chosen] : []), ...matches.filter(photo => photo.id !== picked)].slice(0, limit);
    grid.innerHTML = shown.map(photo => `<label class="cover-option" title="${esc(photo.title || 'Untitled')}">
      <input type="radio" name="cover" value="${esc(photo.id)}" ${photo.id === picked ? 'checked' : ''}>
      <img src="${esc(photo.thumb)}" alt="" loading="lazy"><span>${esc(photo.title || 'Untitled')}</span>
    </label>`).join('');
    const hits = matches.length;
    $('coverNote').textContent = !photos.length ? 'This album has no photos yet.'
      : query && !hits ? 'No photos match “' + search.value.trim() + '”.'
      : hits > limit - 1 ? 'Showing ' + count(limit) + ' of ' + count(hits) + '. Search by title to find others.'
      : count(photos.length) + (photos.length === 1 ? ' photo' : ' photos') + ' in this album.';
  };
  search.addEventListener('input', draw);
  const ready = String(state.albumId) === String(album.id) && state.albumPhotos.length ? Promise.resolve(state.albumPhotos)
    : api('/api/album?id=' + encodeURIComponent(album.id)).then(data => data.photo.map(photo => photoFromFlickr(photo, state.library.get(String(photo.id)))));
  ready.then(list => {
    if (!grid.isConnected) return;
    photos = list;
    draw();
  }).catch(error => {
    if (grid.isConnected) grid.innerHTML = '<p class="muted-note">Couldn’t load the album’s photos. ' + esc(error.message) + '</p>';
  });
}

$('deleteAlbum').onclick = () => {
  const album = currentAlbum();
  if (!album) return;
  if (!state.connected) return connectPrompt();
  dialog('Delete album', '<p>Delete “' + esc(album.title) + '”? The photos stay in your Flickr library.</p>', 'Delete album', async () => {
    await api('/api/albums', {action:'delete', albumId:album.id});
    modal.close();
    resetSelection();
    state.view = 'all';
    showNotice('Album deleted.');
    await refreshLibrary('');
  });
};

function reorderAlbum() {
  const album = currentAlbum();
  if (!album || state.loading || state.busy || state.reorder) return;
  if (!state.connected) return connectPrompt();
  if (!state.albumReorder) {
    return dialog('Restart Flickr Manager', '<p>Close the old launcher and open ' + launcher() + ' again to reorder albums.</p>');
  }
  const photos = state.albumPhotos.slice();
  if (photos.length < 2) return;
  state.reorder = {
    albumId:album.id, photos, originalPhotoIds:photos.map(photo => photo.id),
    originalSelection:new Set(state.selected), saving:false, message:'', error:''
  };
  $('gridAlbumOrder').value = 'manual';
  render();
  $('gridAlbumOrder').focus();
}

function groupedSelection() {
  return state.selected.size > 1 && state.selected.size < state.reorder.photos.length ? state.selected : null;
}

const gridOrderChanged = draft => draft.photos.some((photo, index) => photo.id !== draft.originalPhotoIds[index]);

function renderGridReorder() {
  const draft = state.reorder;
  $('gridReorder').hidden = !draft;
  $('photoToolbar').hidden = Boolean(draft);
  $('grid').inert = Boolean(draft?.saving);
  if (!draft) return;
  const dirty = gridOrderChanged(draft);
  const group = groupedSelection();
  const selected = state.selected.size;
  $('gridReorderHelp').textContent = 'Select photos to move them to the top or bottom. Drag thumbnails or use the arrows to place them between other photos.' +
    (group ? ' Drag any selected thumbnail to move the ' + count(group.size) + ' selected photos together.' : '');
  $('gridReorderStatus').textContent = draft.saving ? 'Saving album order…' :
    draft.message || (dirty ? 'Unsaved changes.' : 'Current album order.');
  $('gridReorderError').hidden = !draft.error;
  $('gridReorderError').textContent = draft.error;
  $('saveGridOrder').disabled = $('resetGridOrder').disabled = draft.saving || !dirty;
  $('cancelGridOrder').disabled = $('gridAlbumOrder').disabled = draft.saving;
  $('moveGridTop').disabled = draft.saving || !selected ||
    draft.photos.slice(0, selected).every(photo => state.selected.has(photo.id));
  $('moveGridBottom').disabled = draft.saving || !selected ||
    draft.photos.slice(-selected).every(photo => state.selected.has(photo.id));
  $('clearGridSelection').hidden = selected === 0;
  $('clearGridSelection').disabled = draft.saving;
}

function movingGridPhotos(id) {
  const group = groupedSelection();
  return group?.has(id) ? group : new Set([id]);
}

function moveGridPhotos(id, target, before) {
  const draft = state.reorder;
  if (!draft || draft.saving) return;
  const ids = movingGridPhotos(id);
  if (!target || ids.has(target)) return;
  const selected = draft.photos.filter(photo => ids.has(photo.id));
  const remaining = draft.photos.filter(photo => !ids.has(photo.id));
  const index = remaining.findIndex(photo => photo.id === target);
  if (!selected.length || index < 0) return;
  const position = index + (before ? 0 : 1);
  draft.photos = [...remaining.slice(0, position), ...selected, ...remaining.slice(position)];
  draft.message = (selected.length === 1 ? selected[0].title : count(selected.length) + ' selected photos') +
    ' moved to position ' + count(position + 1) + '.';
  draft.error = '';
  $('gridAlbumOrder').value = 'manual';
  render();
}

function moveGridSelectionToEdge(top) {
  const draft = state.reorder;
  if (!draft || draft.saving || !state.selected.size) return;
  const unselected = photo => !state.selected.has(photo.id);
  const target = top ? draft.photos.find(unselected) : draft.photos.findLast(unselected);
  moveGridPhotos(state.selected.values().next().value, target?.id, top);
}

function stepGridPhoto(button) {
  const draft = state.reorder;
  if (!draft || draft.saving) return;
  const id = button.closest('[data-reorder-id]').dataset.reorderId;
  const ids = movingGridPhotos(id);
  const up = button.dataset.gridStep === 'up';
  const index = up ? draft.photos.findIndex(photo => ids.has(photo.id)) :
    draft.photos.findLastIndex(photo => ids.has(photo.id));
  moveGridPhotos(id, draft.photos[index + (up ? -1 : 1)]?.id, up);
  const row = $('grid').querySelector('[data-reorder-id="' + CSS.escape(id) + '"]');
  const next = row?.querySelector('[data-grid-step="' + button.dataset.gridStep + '"]:enabled') ||
    row?.querySelector('[data-grid-step]:enabled');
  next?.focus();
}

function cancelGridOrder() {
  const draft = state.reorder;
  if (!draft || draft.saving) return;
  endGridDrag();
  state.selected = draft.originalSelection;
  state.anchor = '';
  state.reorder = null;
  render();
  $('reorderAlbum').focus();
}

async function saveGridOrder() {
  const draft = state.reorder;
  if (!draft || draft.saving || !gridOrderChanged(draft)) return;
  endGridDrag();
  draft.saving = true;
  draft.error = '';
  renderGridReorder();
  try {
    await api('/api/albums', {action:'reorder', albumId:draft.albumId,
      originalPhotoIds:draft.originalPhotoIds, photoIds:draft.photos.map(photo => photo.id)});
  } catch (error) {
    draft.error = error.message;
    draft.saving = false;
    renderGridReorder();
    return;
  }
  state.reorder = null;
  showNotice('Album order saved.');
  await browse('all', draft.albumId);
}

let draggingThumbnail = '';
let thumbnailDropTarget = null;
let gridDragPoint = null;
let gridScrollFrame = 0;
let lastGridScrollFrame = 0;

function clearThumbnailDrop() {
  thumbnailDropTarget?.classList.remove('drop-before', 'drop-after');
  thumbnailDropTarget = null;
}

function endGridDrag() {
  draggingThumbnail = '';
  stopGridScroll();
  clearThumbnailDrop();
  $('grid').querySelector('.is-dragging')?.classList.remove('is-dragging');
}

function beforeGridThumbnail(x, card) {
  const bounds = card.getBoundingClientRect();
  return x < bounds.left + bounds.width / 2;
}

function markThumbnailDrop({x, y}) {
  const card = document.elementFromPoint(x, y)?.closest('[data-reorder-id]');
  if (!card || movingGridPhotos(draggingThumbnail).has(card.dataset.reorderId)) {
    clearThumbnailDrop();
    return null;
  }
  const side = beforeGridThumbnail(x, card) ? 'drop-before' : 'drop-after';
  if (thumbnailDropTarget !== card || !card.classList.contains(side)) {
    clearThumbnailDrop();
    thumbnailDropTarget = card;
    card.classList.add(side);
  }
  return card;
}

function gridScrollSpeed({y}) {
  const toolbar = $('gridReorder').getBoundingClientRect();
  const top = toolbar.top <= 10 ? toolbar.bottom : 0;
  const band = Math.min(100, (window.innerHeight - top) / 3);
  if (band <= 0) return 0;
  const up = (top + band - y) / band;
  const down = (y - (window.innerHeight - band)) / band;
  if (up > 0) return -(120 + 1680 * Math.min(1, up) ** 2);
  return down > 0 ? 120 + 1680 * Math.min(1, down) ** 2 : 0;
}

function stopGridScroll() {
  cancelAnimationFrame(gridScrollFrame);
  gridScrollFrame = lastGridScrollFrame = 0;
  gridDragPoint = null;
}

function scrollGridDuringDrag(time) {
  gridScrollFrame = 0;
  if (!state.reorder || !draggingThumbnail || !gridDragPoint) return;
  const speed = gridScrollSpeed(gridDragPoint);
  if (!speed) { lastGridScrollFrame = 0; return; }
  const elapsed = lastGridScrollFrame ? Math.min(32, time - lastGridScrollFrame) : 16;
  lastGridScrollFrame = time;
  const before = window.scrollY;
  window.scrollBy(0, Math.sign(speed) * Math.max(1, Math.round(Math.abs(speed) * elapsed / 1000)));
  if (window.scrollY === before) { lastGridScrollFrame = 0; return; }
  markThumbnailDrop(gridDragPoint);
  gridScrollFrame = requestAnimationFrame(scrollGridDuringDrag);
}

function setAlbumCover() {
  const album = currentAlbum();
  if (!album || state.selected.size !== 1 || state.loading || state.busy) return;
  if (!state.connected) return connectPrompt();
  if (!state.albumCover) {
    return dialog('Restart Flickr Manager', '<p>Close the old launcher and open ' + launcher() + ' again to set an album cover.</p>');
  }
  const photo = state.albumPhotos.find(photo => state.selected.has(photo.id));
  if (!photo || String(album.primary ?? '') === photo.id) return;
  dialog('Set album cover', '<p>Use “' + esc(photo.title) + '” as the cover for “' + esc(album.title) + '”?</p>',
    'Set album cover', async () => {
      await api('/api/albums', {action:'cover', albumId:album.id, photoId:photo.id});
      album.primary = photo.id;
      modal.close();
      render();
      showNotice('Album cover saved.');
    });
}

function duration(seconds) {
  const total = Math.max(1, Math.ceil(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total % 3600 / 60);
  if (hours) return hours + ' h ' + minutes + ' min';
  if (minutes) return minutes + ' min ' + total % 60 + ' s';
  return total + ' s';
}

function uploadMeter(files, report) {
  const started = performance.now();
  let remaining = files.reduce((bytes, file) => bytes + file.size, 0);
  let confirmed = 0;
  let average = 0;
  let currentBytes = 0;
  let currentStart = started;
  const stats = $('uploadStats');
  stats.hidden = false;

  function update(finished = false) {
    const now = performance.now();
    const elapsed = (now - started) / 1000;
    const processed = processedCount(report);
    const parts = [count(processed) + ' / ' + count(files.length) + ' processed'];
    const rate = finished ? confirmed / Math.max(elapsed, 0.001) : average;
    if (rate > 0) {
      const mb = rate >= 1_000_000;
      const amount = (rate / (mb ? 1_000_000 : 1_000)).toLocaleString(undefined, {maximumFractionDigits:1});
      parts.push('Average ' + amount + (mb ? ' MB/s' : ' kB/s'));
      if (!finished && !state.stop && remaining) {
        const currentETA = currentBytes / rate - (now - currentStart) / 1000;
        const nextETA = (remaining - currentBytes) / rate;
        parts.push(currentBytes && currentETA <= 0 ? 'working out the time left…' : 'about ' + duration(Math.max(0, currentETA) + nextETA) + ' left');
      }
    } else if (!finished) parts.push('Measuring upload speed…');
    parts.push('Elapsed ' + duration(elapsed));
    stats.textContent = parts.join(' · ');
  }

  const tick = setInterval(update, 1000);
  return {
    start(file) {
      currentBytes = file.size;
      currentStart = performance.now();
      update();
    },
    settled(file, uploaded) {
      remaining -= file.size;
      currentBytes = 0;
      if (uploaded) {
        confirmed += file.size;
        average = confirmed / Math.max((performance.now() - started) / 1000, 0.001);
      }
    },
    finish() {
      clearInterval(tick);
      update(true);
    }
  };
}

const uploadPath = file => file.webkitRelativePath || file.name;
const uploadKey = file => JSON.stringify([uploadPath(file), file.size, file.lastModified]);
const waitingUploads = [];
let pausedUpload;

function renderUploadQueue() {
  $('queuedUploads').hidden = waitingUploads.length === 0;
  $('continueUploads').hidden = !pausedUpload;
  $('continueUploads').disabled = state.busy || state.loading || state.uploadRunning || Boolean(state.reorder);
  const unsent = pausedUpload?.recovery?.files.length;
  $('queuedUploadStatus').textContent = pausedUpload ?
    (unsent ? 'Paused. Resuming sends ' + count(unsent) + ' unsent from the previous batch first.' : 'Paused. Review activity before continuing.') :
    'Batches start in order. Each keeps its own album and upload settings.';
  $('queuedUploadList').innerHTML = waitingUploads.map(({files, settings}, index) => {
    const destination = settings.newAlbum?.title || state.albums.find(a => a.id === settings.albumId)?.title ||
      (settings.albumId ? 'Selected album' : 'No album');
    return `<li><span>${count(files.length)} ${files.length === 1 ? 'photo' : 'photos'} · ${esc(destination)}</span><button class="button subtle" data-remove-batch="${index}" type="button">Remove batch</button></li>`;
  }).join('');
}

async function drainUploads() {
  if (state.uploadRunning || state.busy || pausedUpload) return;
  state.uploadRunning = true;
  try {
    while (waitingUploads.length && !pausedUpload) {
      const {files, settings} = waitingUploads.shift();
      const report = await startUpload(files, settings);
      if (report && (report.recovery ||
        (waitingUploads.length && (state.stop || report.unknown || report.albumCreateUnconfirmed)))) {
        pausedUpload = report;
      }
    }
  } finally {
    state.uploadRunning = false;
    render();
  }
}

function queueUpload(files, settings) {
  waitingUploads.push({files, settings});
  renderUploadQueue();
  void drainUploads();
}

function resumeUploads() {
  if (state.uploadRunning || state.busy || state.loading || !pausedUpload) return;
  if (pausedUpload.recovery) {
    waitingUploads.unshift(pausedUpload.recovery);
    pausedUpload.recovery = null;
  }
  pausedUpload = null;
  void drainUploads();
}

function startUpload(files, settings) {
  let createdAlbumId;
  return runWork('Upload photos', files.length, async report => {
    const destinationId = await uploadQueue(files, report, settings);
    if (settings.newAlbum && destinationId) {
      createdAlbumId = destinationId;
      $('query').value = '';
      $('filter').value = '';
    }
  }, () => createdAlbumId);
}

async function uploadQueue(files, report, settings) {
  let {albumId} = settings;
  const {newAlbum, description, privacy, encodedTags, avoidDuplicates, skipNames} = settings;
  const meter = uploadMeter(files, report);
  let nextIndex = 0;
  let canResume = true;
  let repeatedNames = settings.repeatedNames;
  try {
    const matchedNames = new Set();
    if (skipNames && albumId) {
      workProgress('Checking filenames in the destination album…', 0, report.total);
      const counts = new Map();
      for (const file of files) counts.set(file.name, (counts.get(file.name) || 0) + 1);
      repeatedNames ??= new Set([...counts].filter(([, count]) => count > 1).map(([name]) => name));
      const album = await api('/api/album?id=' + encodeURIComponent(albumId)).catch(error => {
        throw Error('Could not check filenames in the destination album. No photos were sent. ' + error.message);
      });
      for (const photo of album.photo) {
        const name = plain(photo.title);
        if (counts.has(name) && !repeatedNames.has(name)) matchedNames.add(name);
      }
    }
    while (nextIndex < files.length) {
      if (state.stop) break;
      if (!await flickrRoom(report, albumId || newAlbum ? 2 : 1)) break;
      const file = files[nextIndex++];
      const path = uploadPath(file);
      const processed = processedCount(report);
      if (matchedNames.has(file.name)) {
        report.duplicates++;
        report.issues.push(path + ' · skipped because the destination already has this exact filename.');
        meter.settled(file, false);
        continue;
      }
      workProgress('Uploading ' + path, processed, report.total);
      meter.start(file);
      const body = new FormData();
      body.set('photo', file);
      body.set('title', file.name);
      body.set('privacy', privacy);
      if (description) body.set('description', description);
      if (encodedTags) body.set('tags', encodedTags);
      if (avoidDuplicates) body.set('dedup', '1');
      let uploaded;
      try {
        uploaded = await api('/api/upload', body);
        if (uploaded.duplicate) {
          report.duplicates++;
          report.issues.push(path + (uploaded.unconfirmed ?
            ' · the connection dropped, and Flickr already has an identical photo' + (uploaded.existing ? ' (photo ' + uploaded.existing + ')' : '') +
            ', so it wasn’t sent again. Check your library if you wanted a second copy.' :
            ' · skipped because Flickr detected a duplicate.'));
          meter.settled(file, false);
          continue;
        }
        if (!uploaded.id) throw Error('Flickr did not return a photo ID.');
      } catch (error) {
        meter.settled(file, false);
        if (error.httpStatus >= 400 && error.httpStatus < 500) {
          report.failed++;
          report.issues.push(path + ' · ' + error.message);
          continue;
        }
        report.unknown++;
        report.issues.push(path + ' · upload unconfirmed. Flickr may have received this photo. Refresh the library and check before retrying it. ' + error.message);
        break;
      }
      if (newAlbum && !albumId) {
        workProgress('Creating “' + newAlbum.title + '”', processed, report.total);
        try {
          const album = await api('/api/albums', {action:'create', ...newAlbum, photoIds:[uploaded.id]});
          if (!album.id) throw Error('Flickr did not return an album ID.');
          albumId = String(album.id);
        } catch (error) {
          canResume = false;
          report.albumCreateUnconfirmed = true;
          report.issues.push(path + ' uploaded as photo ' + uploaded.id +
            '. Could not confirm creation of “' + newAlbum.title + '”, so the remaining uploads were skipped. ' +
            'Check Albums and Not in an album before retrying. ' + error.message);
          report.done++;
          meter.settled(file, true);
          break;
        }
      } else if (albumId) {
        workProgress('Adding ' + path + ' to the album', processed, report.total);
        try {
          const result = await api('/api/organize', {action:'add', albumId, photoIds:[uploaded.id]});
          if (result.done !== 1) throw Error((result.errors || []).join(' ') || 'Album filing was unconfirmed.');
        } catch (error) {
          report.issues.push(path + ' · uploaded as photo ' + uploaded.id + ', but album filing was not confirmed. Add the existing photo to the album. ' + error.message);
        }
      }
      report.done++;
      meter.settled(file, true);
    }
  } finally {
    if (canResume && nextIndex < files.length) {
      report.recovery = {files:files.slice(nextIndex), settings:{...settings, repeatedNames, albumId, newAlbum:albumId ? null : newAlbum}};
    }
    meter.finish();
  }
  return albumId;
}

function uploader(destination = state.albumId ? 'existing' : 'none') {
  if (!state.connected) return connectPrompt();
  let queue = [];
  const waiting = state.uploadRunning || Boolean(pausedUpload);
  dialog('Upload photos', `<div class="upload-layout">
    <section class="upload-files" aria-labelledby="uploadFilesTitle">
      <h3 id="uploadFilesTitle">Files</h3>
      <div class="drop upload-sources" id="drop">
        <label class="button upload-picker">Choose files<input id="uploadFiles" type="file" accept="image/*" multiple></label>
        <label class="button upload-picker">Choose folder<input id="uploadFolder" type="file" webkitdirectory multiple></label>
        <small>Drop images here or choose a folder to include its subfolders. Up to 100 MB per image.</small>
      </div>
      <p id="queueCount" role="status">No files selected.</p><ul id="queueList" class="queue" hidden></ul>
    </section>
    <section class="upload-options">
      <fieldset class="upload-destination">
        <legend>Destination</legend>
        <div class="destination-options">
          <label><input type="radio" name="destination" value="existing" ${destination === 'existing' ? 'checked' : ''} ${state.albums.length ? '' : 'disabled'}> Existing album</label>
          <label><input type="radio" name="destination" value="new" ${destination === 'new' ? 'checked' : ''}> New album</label>
          <label><input type="radio" name="destination" value="none" ${destination === 'none' ? 'checked' : ''}> No album</label>
        </div>
      </fieldset>
      <fieldset class="upload-fields" id="uploadExisting" aria-label="Existing album">
        ${albumField({defaultId:state.albumId})}
        <label class="remember"><input type="checkbox" name="skipNames"> Skip filenames already in this album</label>
        <small>Matches Flickr titles. Leave this off if different photos share a filename.</small>
      </fieldset>
      <fieldset class="upload-fields" id="uploadNew" aria-label="New album">
        <label>Album name<input name="albumTitle" maxlength="200" required></label>
        <label>Album description <small>Optional</small><textarea name="albumDescription" rows="2" maxlength="10000"></textarea></label>
        <small>The first photo that uploads successfully becomes the album cover.</small>
      </fieldset>
      ${privacyField('private')}
      <label class="remember"><input type="checkbox" name="avoidDuplicates" checked> Skip duplicates detected by Flickr</label>
      <details class="photo-details"><summary>Photo details</summary>
        <div class="upload-fields">${descriptionField('')}${tagsField([])}</div>
      </details>
    </section>
  </div>`,
  'Start upload', async form => {
    if (!queue.length) throw Error('Choose at least one image.');
    const files = queue.slice();
    const mode = form.get('destination');
    const albumId = mode === 'existing' ? form.get('album') : '';
    const newAlbum = mode === 'new' ? {
      title: form.get('albumTitle').trim(),
      description: form.get('albumDescription')
    } : null;
    if (newAlbum && !newAlbum.title) throw Error('Enter an album name.');
    if (mode === 'existing' && !albumId) throw Error('Choose an album.');
    const description = form.get('description');
    const privacy = form.get('privacy');
    const tags = parseTags(form.get('tags'));
    if (tags.length > 75 || tags.some(tag => tag.length > 200 || tag.includes('"'))) {
      throw Error('Use up to 75 tags, with at most 200 characters and no double quotes per tag.');
    }
    const encodedTags = tags.map(tag => /\s/.test(tag) ? '"' + tag + '"' : tag).join(' ');
    modal.close();
    queueUpload(files, {albumId, newAlbum, description, privacy, encodedTags,
      avoidDuplicates:form.has('avoidDuplicates'), skipNames:form.has('skipNames')});
  }, true);
  function updateDestination() {
    const mode = $('dialogForm').elements.destination.value;
    $('uploadExisting').disabled = $('uploadExisting').hidden = mode !== 'existing';
    $('uploadNew').disabled = $('uploadNew').hidden = mode !== 'new';
    $('submitDialog').textContent = waiting ? 'Queue upload' : mode === 'new' ? 'Create album and upload' : 'Start upload';
  }
  for (const option of $('dialogForm').elements.destination) option.onchange = updateDestination;
  updateDestination();
  wireTagEditor($('dialogForm').querySelector('[data-tag-field]'));
  if (destination === 'new') $('uploadNew').querySelector('input').focus();
  const fileInput = $('uploadFiles');
  function enqueue(files) {
    const added = [...files].filter(file => file.type.startsWith('image/') && file.size > 0 && file.size <= 100 * 1024 * 1024);
    const queuedKeys = new Set(queue.map(uploadKey));
    for (const file of added) {
      const key = uploadKey(file);
      if (queuedKeys.has(key)) continue;
      queuedKeys.add(key);
      queue.push(file);
    }
    $('queueCount').textContent = count(queue.length) + ' queued' + (added.length < files.length ? ' · Some files were unsupported or too large.' : '');
    $('queueList').innerHTML = queue.map((file, index) => `<li><span>${esc(uploadPath(file))}</span><button class="button subtle" type="button" data-unqueue="${index}" aria-label="Remove ${esc(uploadPath(file))}">Remove</button></li>`).join('');
    $('queueList').hidden = !queue.length;
  }
  $('queueList').onclick = event => {
    const button = event.target.closest('[data-unqueue]');
    if (button) { queue.splice(Number(button.dataset.unqueue), 1); enqueue([]); }
  };
  for (const input of [fileInput, $('uploadFolder')]) {
    input.onchange = () => { enqueue(input.files); input.value = ''; };
  }
  const drop = $('drop');
  drop.ondragover = event => { event.preventDefault(); drop.classList.add('dragging'); };
  drop.ondragleave = () => drop.classList.remove('dragging');
  drop.ondrop = event => { event.preventDefault(); drop.classList.remove('dragging'); enqueue(event.dataTransfer.files); };
}

for (const action of ['add','move','remove','delete']) $(action).onclick = () => photoAction(action);
$('changeVisibility').onclick = changeVisibility;
$('tagQuery').oninput = $('tagSort').onchange = () => render();
$('refreshTags').onclick = async () => {
  if (state.busy || state.loading) return;
  try { await refreshLibrary(); await loadTagNames(true); } catch (error) { showError(error.message); }
};
$('clearTags').onclick = () => { state.tagSelected.clear(); render(); };
$('mergeTags').onclick = mergeTags;
$('removeTags').onclick = () => removeTags([...state.tagSelected]);
$('tagFilterChip').onclick = () => { state.tagFilter = ''; state.anchor = ''; render(); $('query').focus(); };
$('attention').onchange = () => {
  if (['sameName', 'duplicates'].includes($('attention').value)) $('sort').value = 'title';
  state.page = 0; state.anchor = ''; state.showSelected = false; render();
};
$('tagList').onchange = event => {
  const input = event.target.closest('[data-tag-select]');
  if (!input) return;
  if (input.checked) state.tagSelected.add(input.dataset.tagSelect);
  else state.tagSelected.delete(input.dataset.tagSelect);
  render();
  $('tagList').querySelector('[data-tag-select="' + CSS.escape(input.dataset.tagSelect) + '"]')?.focus({preventScroll:true});
};
$('tagList').onclick = event => {
  const target = event.target;
  if (target.closest('#clearTagQuery')) { $('tagQuery').value = ''; render(); $('tagQuery').focus(); return; }
  if (target.closest('#tagsToPhotos')) return browse('all');
  const open = target.closest('[data-tag-open]');
  if (open) return openTag(open.dataset.tagOpen);
  const rename = target.closest('[data-tag-rename]');
  if (rename) return renameTag(rename.dataset.tagRename);
  const remove = target.closest('[data-tag-remove]');
  if (remove) return removeTags([remove.dataset.tagRemove]);
};
$('editDetails').onclick = editDetails;
$('editDates').onclick = () => editDates();
$('renamePhotos').onclick = () => renamePhotos();
$('editEach').onclick = editEach;
$('setLicence').onclick = setLicence;
$('setPlace').onclick = setPlace;
$('setSafety').onclick = setSafety;
$('rotatePhotos').onclick = rotatePhotos;
$('shareGroup').onclick = shareGroup;
$('downloadPhotos').onclick = downloadPhotos;
$('saveAlbumOrder').onclick = saveAlbumOrder;
$('refreshFeed').onclick = () => loadFeed();
$('gridSize').onchange = () => { remember(gridSizeKey, $('gridSize').value); render(); };
// Selection menus close after a choice, a click elsewhere or Escape, and only one is open at a time.
const menus = [$('albumMenu'), $('moreMenu')];
for (const menu of menus) {
  // Closing a dialog returns focus to where it was, and the menu's own buttons are hidden by then.
  menu.addEventListener('click', event => { if (event.target.closest('.menu-items')) menu.querySelector('summary').focus(); }, true);
  menu.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !menu.open) return;
    event.stopPropagation();
    menu.open = false;
    menu.querySelector('summary').focus();
  });
}
document.addEventListener('click', event => {
  for (const menu of menus) if (menu.open && event.target.closest('summary')?.parentElement !== menu) menu.open = false;
});
$('showSelected').onclick = () => {
  state.showSelected = !state.showSelected;
  state.page = 0;
  state.anchor = '';
  render();
  $('showSelected').focus();
};
$('invertSelection').onclick = () => {
  for (const photo of state.matches) {
    if (state.selected.has(photo.id)) state.selected.delete(photo.id);
    else state.selected.add(photo.id);
  }
  state.anchor = '';
  render();
  ($('selectionBar').hidden ? $('selectMatching') : $('invertSelection')).focus();
};
$('selectMode').onclick = () => {
  state.selectMode = !state.selectMode;
  $('selectMode').setAttribute('aria-pressed', String(state.selectMode));
  $('selectMode').textContent = state.selectMode ? 'Select mode: on' : 'Select mode';
  render();
};
// Search tips. Every example is a button that runs that search, so it can be tried straight away.
const searchExamples = [
  [['sunset bondi'], 'both words, anywhere'],
  [['"opening night"'], 'an exact phrase'],
  [['-blurry'], 'leave out photos with a word'],
  [['tag:cosplay'], 'photos with that tag'],
  [['title:zmo', 'desc:stage'], 'only look in the title or description'],
  [['zmo-010..zmo-050'], 'numbered titles in a range (zmo-010..050 works too)'],
  [['taken:2026-11'], 'taken in a year, month or day'],
  [['after:2026-11-04', 'before:2026'], 'taken on or after, or before, a date'],
  [['starts:ZMO_', 'ends:_d1'], 'titles that start or end with this'],
  [['ext:jpeg', 'ext:none', '-ext:jpg'], 'titles ending in .jpeg, with no file ending, or leaving out .jpg'],
  [['has:location', '-has:location'], 'photos with, or without, a location. Also has:comments, has:faves, has:views, has:date'],
  [['license:0', 'licence:attribution'], 'photos under a licence, by its number or part of its name'],
  [['like:ZMO_001'], 'titles named the same way with any number: ZMO_002 and ZMO_150, but not ZMO001'],
  [['like:ZMO001 OR like:ZMO_001'], 'photos that match either side'],
];
$('searchHelp').onclick = event => {
  event.preventDefault();
  dialog('Search tips', `<p>Search looks in titles, descriptions and tags, and every word has to match. Click an example to try it.</p>
    <table class="tips-table"><tbody>${searchExamples.map(([queries, meaning]) => `<tr><td>${queries.map(query =>
      `<button type="button" class="try-search" data-try="${esc(query)}"><code>${esc(query)}</code></button>`).join(' ')}</td><td>${esc(meaning)}</td></tr>`).join('')}</tbody></table>
    <p>Mix them: <button type="button" class="try-search" data-try="starts:BLP -ext:jpg"><code>starts:BLP -ext:jpg</code></button> finds BLP titles without .jpg. Your selection stays when you search again, so you can pick photos from several searches.</p>
    <p>Stats lists how your titles are named and which file endings they have. Click one to see those photos.</p>`);
  for (const example of $('dialogBody').querySelectorAll('[data-try]')) example.onclick = () => {
    modal.close();
    $('query').value = example.dataset.try;
    state.page = 0; state.anchor = ''; state.showSelected = false;
    render();
    $('query').focus();
  };
};
$('newAlbum').onclick = $('createSelected').onclick = () => editAlbum();
$('editAlbum').onclick = () => editAlbum(currentAlbum());
$('reorderAlbum').onclick = reorderAlbum;
$('cancelGridOrder').onclick = cancelGridOrder;
$('saveGridOrder').onclick = saveGridOrder;
$('moveGridTop').onclick = () => moveGridSelectionToEdge(true);
$('moveGridBottom').onclick = () => moveGridSelectionToEdge(false);
$('resetGridOrder').onclick = () => {
  const draft = state.reorder;
  if (!draft || draft.saving) return;
  draft.photos = state.albumPhotos.slice();
  draft.message = draft.error = '';
  $('gridAlbumOrder').value = 'manual';
  render();
  $('gridAlbumOrder').focus();
};
$('clearGridSelection').onclick = () => {
  if (!state.reorder || state.reorder.saving) return;
  clearSelection();
  render();
  $('gridAlbumOrder').focus();
};
$('gridAlbumOrder').onchange = event => {
  const draft = state.reorder;
  const order = event.target.value;
  if (!draft || draft.saving || order === 'manual') return;
  if (order === 'title') draft.photos.sort((a,b) => a.title.localeCompare(b.title, undefined, {numeric:true}));
  else {
    const direction = order === 'newest' ? -1 : 1;
    draft.photos.sort((a,b) => Number(!a.uploaded) - Number(!b.uploaded) || direction * (a.uploaded - b.uploaded));
  }
  draft.message = draft.error = '';
  render();
};
$('setAlbumCover').onclick = setAlbumCover;
$('upload').onclick = () => uploader();
$('continueUploads').onclick = resumeUploads;
$('queuedUploadList').onclick = event => {
  const button = event.target.closest('[data-remove-batch]');
  if (!button) return;
  waitingUploads.splice(Number(button.dataset.removeBatch), 1);
  renderUploadQueue();
};
$('credentialSettings').onclick = credentialSettings;
$('connect').onclick = async () => {
  if (!state.connected) return connectPrompt();
  if (state.busy || state.uploadRunning) return showError('Wait for the current task to finish before logging out.');
  try {
    await api('/api/disconnect', {});
    // Named places and the last comment seen belong to the account that's leaving.
    try { for (const key of [placesKey, feedSeenKey]) localStorage.removeItem(key); } catch { /* storage is off */ }
    location.reload();
  }
  catch (error) { showError(error.message); }
};
$('refresh').onclick = async () => {
  if (state.busy || state.loading) return;
  resetSelection();
  try { await refreshLibrary(); } catch (error) { showError(error.message); }
};
$('undoWork').onclick = () => { if (state.activity?.backup) confirmRestore(state.activity.backup); };
$('backupsButton').onclick = backupsDialog;
$('startAtLogin').onchange = async event => {
  const box = event.currentTarget;
  box.disabled = true;
  try {
    const result = await api('/api/startup', {enabled: box.checked});
    box.checked = result.enabled;
    showNotice(result.enabled ? 'Flickr Manager will start in the background when you sign in.' : 'Flickr Manager won’t start when you sign in.', 'success');
  } catch (error) {
    box.checked = !box.checked;
    showError(error.message);
  } finally {
    box.disabled = false;
  }
};
$('activity').onclick = () => {
  const report = pausedUpload || state.activity;
  if (!report || state.busy || state.loading) return;
  const resume = report.recovery;
  dialog(report.label, '<p>' + esc(summary(report)) + '</p>' +
    (report.issues.length ? '<ul class="queue">' + report.issues.map(issue => '<li>' + esc(issue) + '</li>').join('') + '</ul>' : '') +
    (resume ? '<p>Resume sends only the photos that never went to Flickr. Keep this tab open to retain the files.</p>' : '') +
    '<div class="row"><button class="button" type="button" id="activityRefresh">Refresh library</button>' +
    (resume ? '<button class="button" type="button" id="discardUnsent">Discard unsent</button>' : '') +
    '<span role="status" id="activityRefreshStatus"></span></div>',
  resume ? 'Resume ' + count(resume.files.length) + (resume.files.length === 1 ? ' unsent photo' : ' unsent photos') : '',
  () => {
    modal.close();
    resumeUploads();
  });
  if (resume) $('discardUnsent').onclick = () => {
    report.recovery = null;
    if (!waitingUploads.length) pausedUpload = null;
    renderUploadQueue();
    $('activity').click();
  };
  $('activityRefresh').onclick = async event => {
    const button = event.currentTarget;
    button.disabled = $('submitDialog').disabled = true;
    if (resume) $('discardUnsent').disabled = true;
    $('activityRefreshStatus').textContent = 'Refreshing…';
    try {
      await refreshLibrary();
      if (button.isConnected) $('activityRefreshStatus').textContent = 'Library refreshed.';
    } catch (error) {
      if (button.isConnected) $('activityRefreshStatus').textContent = error.message;
    } finally {
      if (button.isConnected) {
        button.disabled = $('submitDialog').disabled = false;
        if (resume) $('discardUnsent').disabled = false;
      }
    }
  };
};
$('stopWork').onclick = () => { state.stop = true; $('stopWork').disabled = true; $('stopWork').textContent = 'Stopping…'; };
$('closeWork').onclick = () => { $('workStatus').hidden = true; };
$('albumSearch').oninput = drawAlbums;
$('albumSort').onchange = () => { remember(albumSortKey, $('albumSort').value); drawAlbums(); };
$('toggleAlbums').onclick = () => {
  const expanded = document.querySelector('.sidebar').classList.toggle('albums-open');
  $('toggleAlbums').setAttribute('aria-expanded', String(expanded));
};
$('albumNav').addEventListener('click', event => {
  const head = event.target.closest('[data-album-group]');
  if (!head) return;
  const closed = closedGroups();
  if (head.getAttribute('aria-expanded') === 'true') closed.add(head.dataset.albumGroup);
  else closed.delete(head.dataset.albumGroup);
  remember(albumGroupsKey, JSON.stringify([...closed]));
  drawAlbums();
  $('albumNav').querySelector(`[data-album-group="${CSS.escape(head.dataset.albumGroup)}"]`)?.focus();
});
$('albumNav').onclick = event => {
  const album = event.target.closest('[data-album]');
  if (album) browse('all', album.dataset.album);
};
for (const button of document.querySelectorAll('[data-view]')) button.onclick = () => browse(button.dataset.view);
// Searching and filtering keep the selection, so you can build one up across several searches.
$('query').oninput = $('filter').onchange = () => { state.page = 0; state.anchor = ''; state.showSelected = false; render(); };
$('sort').onchange = () => { state.page = 0; render(); };
for (const pager of [$('pager'), $('pagerTop')]) pager.addEventListener('click', event => {
  const button = event.target.closest('[data-page]');
  if (!button || button.disabled) return;
  const last = Math.ceil(state.matches.length / state.perPage) - 1;
  goToPage({first: 0, prev: state.page - 1, next: state.page + 1, last}[button.dataset.page]);
  if (button.disabled) (button.dataset.page === 'next' || button.dataset.page === 'last' ? button.previousElementSibling : button.nextElementSibling)?.focus?.();
});
$('pageNumber').onchange = () => goToPage(Math.trunc(Number($('pageNumber').value) || 1) - 1);
// A new page size keeps the first photo on screen in view.
$('perPage').onchange = () => {
  const firstShown = state.page * state.perPage;
  state.perPage = Number($('perPage').value);
  try { localStorage.setItem('flickrManager.perPage', String(state.perPage)); } catch {}
  state.page = Math.floor(firstShown / state.perPage);
  render();
};
$('clear').onclick = () => { clearSelection(); render(); $('selectMatching').focus(); };
$('selectMatching').onclick = () => {
  const clear = state.matches.every(photo => state.selected.has(photo.id));
  state.selected = new Set(clear ? [] : state.matches.map(p => p.id));
  state.anchor = '';
  render();
};
let shiftPick = false;
$('grid').addEventListener('click', event => {
  if (event.target.closest('[data-select]')) shiftPick = event.shiftKey;
}, true);

// Selects or clears one photo; with range, also every photo between it and the last one picked.
function pickPhoto(id, checked, range) {
  const from = range && state.anchor ? state.matches.findIndex(photo => photo.id === state.anchor) : -1;
  const to = state.matches.findIndex(photo => photo.id === id);
  const ids = from >= 0 && to >= 0 ? state.matches.slice(Math.min(from, to), Math.max(from, to) + 1).map(photo => photo.id) : [id];
  for (const each of ids) {
    if (checked) state.selected.add(each);
    else state.selected.delete(each);
  }
  state.anchor = id;
  if (ids.length > 1 || state.reorder) {
    render();
    $('grid').querySelector('[data-select="' + CSS.escape(id) + '"]')?.focus({preventScroll:true});
    return;
  }
  const input = $('grid').querySelector('[data-select="' + CSS.escape(id) + '"]');
  if (input) {
    input.checked = checked;
    input.closest('.card').classList.toggle('selected', checked);
  }
  renderSelection();
}

$('grid').onchange = event => {
  const input = event.target.closest('[data-select]');
  if (!input || state.busy) return;
  const range = shiftPick;
  shiftPick = false;
  pickPhoto(input.dataset.select, input.checked, range);
};
$('grid').onclick = event => {
  if (state.reorder) {
    const step = event.target.closest('[data-grid-step]');
    if (step) stepGridPhoto(step);
    return;
  }
  if (event.target.closest('#clearFilters')) return clearFilters();
  const button = event.target.closest('[data-preview]');
  if (!button) return;
  // Like a file manager: Ctrl/⌘-click toggles a photo and Shift-click selects a range instead of opening it.
  if ((state.selectMode || event.ctrlKey || event.metaKey || event.shiftKey) && !state.busy) {
    event.preventDefault();
    const id = button.dataset.preview;
    pickPhoto(id, event.shiftKey ? true : !state.selected.has(id), event.shiftKey);
    return;
  }
  preview(button.dataset.preview);
};
$('grid').addEventListener('mousedown', event => {
  if (event.shiftKey && event.target.closest('[data-preview]')) event.preventDefault();
});

$('grid').ondragstart = event => {
  if (!state.reorder) return;
  const card = event.target.closest('[data-reorder-id]');
  if (!card || state.reorder.saving) return event.preventDefault();
  draggingThumbnail = card.dataset.reorderId;
  event.dataTransfer.setData('application/x-flickr-manager-order', draggingThumbnail);
  event.dataTransfer.effectAllowed = 'move';
  card.classList.add('is-dragging');
};
document.addEventListener('dragenter', event => { if (draggingThumbnail) event.preventDefault(); });
document.addEventListener('dragover', event => {
  if (!state.reorder || !draggingThumbnail || state.reorder.saving) return;
  const x = event.clientX, y = event.clientY;
  const bounds = $('grid').getBoundingClientRect();
  if (x < bounds.left || x > bounds.right || y < 0 || y >= window.innerHeight) {
    stopGridScroll();
    clearThumbnailDrop();
    return;
  }
  event.preventDefault();
  gridDragPoint = {x, y};
  event.dataTransfer.dropEffect = markThumbnailDrop(gridDragPoint) ? 'move' : 'none';
  if (!gridScrollSpeed(gridDragPoint)) stopGridScroll();
  else if (!gridScrollFrame) gridScrollFrame = requestAnimationFrame(scrollGridDuringDrag);
});
$('grid').ondrop = event => {
  if (!state.reorder || !draggingThumbnail || state.reorder.saving) return;
  event.preventDefault();
  const card = event.target.closest('[data-reorder-id]');
  const id = draggingThumbnail;
  endGridDrag();
  if (card) moveGridPhotos(id, card.dataset.reorderId, beforeGridThumbnail(event.clientX, card));
};
$('grid').ondragend = endGridDrag;
document.addEventListener('drop', () => { if (draggingThumbnail) endGridDrag(); });
document.addEventListener('dragleave', event => {
  if (!draggingThumbnail || event.relatedTarget ||
      (event.clientX > 0 && event.clientX < window.innerWidth && event.clientY > 0 && event.clientY < window.innerHeight)) return;
  stopGridScroll();
  clearThumbnailDrop();
});
window.addEventListener('blur', stopGridScroll);

document.addEventListener('keydown', event => {
  if (modal.open || event.defaultPrevented || event.altKey) return;
  const typing = event.target.closest?.('input, textarea, select, [contenteditable]');
  const tagsView = state.view === 'tags' && !state.albumId;
  if (event.key === 'Escape' && tagsView && state.tagSelected.size) {
    state.tagSelected.clear();
    render();
    return;
  }
  if (event.key === 'Escape' && state.selected.size && !state.busy && !state.reorder) {
    clearSelection();
    render();
    return;
  }
  if (typing) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a' && tagsView && state.visibleTags.length && !state.busy) {
    event.preventDefault();
    state.tagSelected = new Set(state.visibleTags);
    render();
  } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a' && state.matches.length && !state.busy && !state.loading) {
    event.preventDefault();
    state.selected = new Set(state.matches.map(photo => photo.id));
    state.anchor = '';
    render();
    showNotice(count(state.selected.size) + ' photos selected. Press Esc to clear.');
  } else if (event.key === '/' && !event.ctrlKey && !event.metaKey && !state.reorder) {
    event.preventDefault();
    $(tagsView ? 'tagQuery' : 'query').focus();
  } else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !event.ctrlKey && !event.metaKey && !event.shiftKey && !$('pager').hidden) {
    // Left and right arrows turn the page, unless the focus is in a field.
    const next = state.page + (event.key === 'ArrowRight' ? 1 : -1);
    if (next < 0 || next * state.perPage >= state.matches.length) return;
    event.preventDefault();
    goToPage(next);
  }
});

let welcomeDismissed = false;
try { welcomeDismissed = sessionStorage.getItem('welcomeDismissed') === '1'; } catch {}

function renderWelcome() {
  const show = state.statusLoaded && !state.connected && !welcomeDismissed;
  $('welcome').hidden = !show;
  if (!show) return;
  $('stepKey').classList.toggle('done', state.configured);
  $('stepEnter').classList.toggle('done', state.configured);
  $('welcomeTitle').textContent = state.configured ? 'Finish logging in' : 'Connect your Flickr account';
  $('welcomeText').textContent = state.configured ?
    'Your API key is ready. Approve Flickr Manager on Flickr and you’ll come straight back to your library.' :
    'You’re looking at a sample library. Log in to search, rename and organize your own photos. The first time takes about two minutes.';
  $('welcomeLogin').textContent = state.configured ? 'Continue to Flickr' : 'Log in to Flickr';
}

$('welcomeLogin').onclick = connectPrompt;
$('welcomeDismiss').onclick = () => {
  welcomeDismissed = true;
  try { sessionStorage.setItem('welcomeDismissed', '1'); } catch {}
  renderWelcome();
  $('workspace').focus();
};

// Updates: the local server checks this app's GitHub releases and can install a newer one.
async function checkForUpdate(force = false) {
  try {
    state.update = await api('/api/update' + (force ? '?force=1' : ''));
    state.updateError = '';
  } catch (error) {
    state.updateError = error.message;
    if (force) throw error;
  }
  const update = state.update;
  $('updatePill').hidden = !update?.newer;
  $('updatePill').textContent = update?.newer ? 'Update to ' + update.latest : '';
  return update;
}

// Automatic updates are on unless switched off in the updates dialog (remembered in this browser).
const autoUpdateKey = 'flickrManager.autoUpdate';
const failedUpdateKey = 'flickrManager.autoUpdateFailed';
const stored = key => { try { return localStorage.getItem(key); } catch { return null; } };
const store = (key, value) => { try { value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value); } catch {} };
const autoUpdateOn = () => stored(autoUpdateKey) !== 'off';
// Only update when nothing would be lost: no task, no upload waiting in this tab, no dialog open.
const idleForUpdate = () => !state.busy && !state.uploadRunning && !waitingUploads.length && !pausedUpload && !modal.open && !state.reorder;

async function installAndRestart(update) {
  if (state.busy || state.uploadRunning) throw Error('Wait for the current task or upload to finish before updating.');
  const from = state.version;
  await api('/api/update', {});
  dialog('Updating Flickr Manager', '<p>Installing version ' + esc(update.latest) + ' and restarting. This takes a few seconds.</p><progress aria-label="Restarting"></progress>');
  $('cancelDialog').disabled = $('closeDialog').disabled = true;
  for (let attempt = 0; attempt < 40; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 1000));
    try {
      const status = await api('/api/status');
      if (status.version && status.version !== from) {
        try { sessionStorage.setItem('flickrManager.updatedTo', status.version); } catch {}
        location.reload();
        return;
      }
    } catch {}
  }
  $('cancelDialog').disabled = $('closeDialog').disabled = false;
  $('dialogBody').innerHTML = '<p>The update is installed. ' + (['windows-app', 'mac-app'].includes(state.launcher) ? 'Choose Quit at the bottom of the sidebar' : 'Close the Flickr Manager window that’s running in the background') + ' and open ' + launcher() + ' again to finish.</p>';
}

async function maybeAutoUpdate() {
  const update = state.update;
  if (!autoUpdateOn() || !update?.newer || !update.canInstall || !idleForUpdate()) return;
  if (stored(failedUpdateKey) === update.latest) return; // tried and failed already; the button still works
  try {
    await installAndRestart(update);
  } catch (error) {
    store(failedUpdateKey, update.latest);
    if (modal.open) modal.close();
    showError('Couldn’t update to ' + update.latest + ' automatically. ' + error.message + ' Use the update button to try again.');
  }
}

function updatesDialog() {
  const update = state.update;
  const current = state.version || update?.current || '';
  const notes = update?.notes ? `<details class="release-notes" ${update.newer ? 'open' : ''}><summary>What’s new in ${esc(update.latest)}</summary><pre>${esc(update.notes)}</pre></details>` : '';
  const link = update?.download?.url || update?.url;
  const body = !update ? `<p>${state.updateError ? 'Couldn’t check for updates. ' + esc(state.updateError) : 'Checking GitHub for updates…'}</p>` :
    update.newer ? `<p class="callout">Version <strong>${esc(update.latest)}</strong> is out. You have ${esc(current)}.</p>${notes}
      ${update.canInstall ? '<p>Updating replaces the app files, keeps your settings and saved sign-in, and restarts Flickr Manager. Your previous version is kept in the <code>.previous-version</code> folder.</p>' :
        `<p>${esc(update.reason)}</p>`}` :
    `<p>You’re on the latest version (${esc(current)}).</p>${notes}`;
  const footer = `<label class="remember"><input type="checkbox" id="autoUpdateToggle" ${autoUpdateOn() ? 'checked' : ''}>
      <span>Install updates automatically<small>Checks GitHub when Flickr Manager opens and every few hours, and only updates when nothing is running.</small></span></label>
    <div class="row">${link ? `<a class="button" href="${esc(link)}" target="_blank" rel="noopener noreferrer">${update?.download ? 'Download ' + esc(update.download.name) : 'Open on GitHub'} ↗</a>` : ''}
    <button type="button" class="button subtle" id="checkAgain">Check again</button><span id="updateStatus" role="status"></span></div>`;
  dialog('Flickr Manager updates', body + footer, update?.newer && update.canInstall ? 'Update now' : '', async () => {
    store(failedUpdateKey, null);
    await installAndRestart(update);
  }, true);
  $('autoUpdateToggle').onchange = event => {
    store(autoUpdateKey, event.target.checked ? null : 'off');
    showNotice(event.target.checked ? 'Updates will install automatically.' : 'Automatic updates are off. The update button still shows new versions.', 'success');
  };
  $('checkAgain').onclick = async () => {
    $('checkAgain').disabled = true;
    $('updateStatus').textContent = 'Checking…';
    try { await checkForUpdate(true); updatesDialog(); }
    catch (error) { $('updateStatus').textContent = error.message; $('checkAgain').disabled = false; }
  };
}

function startAgainHint() {
  if (state.launcher === 'windows-app') return 'Open it again from the Start menu.';
  if (state.launcher === 'mac-app') return 'Open it again from Applications.';
  return 'Open it again with Start Flickr Manager.';
}

// Covers the app rather than replacing it, so nothing still running trips over missing parts.
function showStopped() {
  state.stopped = true;
  document.title = 'Flickr Manager stopped';
  for (const element of document.body.children) element.inert = true;
  const screen = document.createElement('main');
  screen.className = 'stopped';
  screen.innerHTML = `<div class="stopped-card"><img src="icon.svg" alt="">
    <h1>Flickr Manager has stopped</h1>
    <p>You can close this tab. ${esc(startAgainHint())}</p></div>`;
  document.body.append(screen);
}

$('quitApp').onclick = () => {
  if (modal.open) return;
  const working = state.busy || state.uploadRunning;
  dialog('Quit Flickr Manager', `<p>${working ? '<strong>Work is still running.</strong> Quitting now stops it part-way, so some photos may not be updated. ' : ''}
    Flickr Manager stops running on this computer. ${esc(startAgainHint())}</p>`, 'Quit', async () => {
    await api('/api/quit', {});
    modal.close();
    setTimeout(showStopped);
  });
  if (working) $('submitDialog').classList.add('danger-fill');
};

$('versionButton').onclick = $('updatePill').onclick = () => {
  updatesDialog();
  if (!state.update) checkForUpdate(true).then(() => { if (modal.open && $('dialogTitle').textContent === 'Flickr Manager updates') updatesDialog(); }, () => {
    if (modal.open && $('dialogTitle').textContent === 'Flickr Manager updates') updatesDialog();
  });
};

// The sign-in redirect reports its outcome in the address; show it once and tidy the URL.
function readSignInResult() {
  const params = new URLSearchParams(location.search);
  if (![...params.keys()].some(key => ['auth_error', 'signed_in'].includes(key))) return null;
  history.replaceState(null, '', location.pathname);
  return {error: params.get('auth_error'), kind: params.get('auth_kind'), signedIn: params.get('signed_in')};
}

drawAlbums();
render();
renderWelcome();
if (location.protocol !== 'file:') {
  const signIn = readSignInResult();
  api('/api/status').then(async status => {
    state.configured = status.configured !== false;
    state.bulkVisibility = status.bulkVisibility === true;
    state.albumReorder = status.albumReorder === true;
    state.albumCover = status.albumCover === true;
    state.bulkEdit = status.bulkEdit === true;
    state.tagTools = status.tagTools === true;
    state.dateEdit = status.dateEdit === true;
    state.photoTools = status.photoTools === true;
    state.canRemember = Boolean(status.canRemember);
    state.rememberIn = status.rememberIn || '';
    state.platform = status.platform || '';
    state.remembered = Boolean(status.remembered);
    state.credentialWarning = Boolean(status.credentialWarning);
    state.staySignedIn = Boolean(status.staySignedIn);
    state.connected = Boolean(status.connected);
    state.canDelete = Boolean(status.canDelete);
    state.statusLoaded = true;
    state.version = status.version || '';
    state.launcher = status.launcher || '';
    $('quitApp').hidden = !status.app;
    if (['windows-app', 'mac-app'].includes(state.launcher)) api('/api/startup').then(startup => {
      $('startupOption').hidden = !startup.supported;
      $('startAtLogin').checked = startup.enabled;
    }, () => {});
    $('versionButton').textContent = state.version ? 'Version ' + state.version : 'Check for updates';
    checkForUpdate().then(maybeAutoUpdate);
    setInterval(() => { if (!state.stopped) checkForUpdate().then(maybeAutoUpdate); }, 3 * 60 * 60 * 1000);
    let updatedTo = '';
    try { updatedTo = sessionStorage.getItem('flickrManager.updatedTo') || ''; sessionStorage.removeItem('flickrManager.updatedTo'); } catch {}
    if (updatedTo) showNotice('Updated to Flickr Manager ' + updatedTo + '.', 'success');
    $('accountHint').textContent = state.configured ? 'API key ready · not signed in' : 'Not signed in';
    renderWelcome();
    if (signIn?.error) authProblem(signIn.error, signIn.kind);
    else if (status.notice) showError(status.notice);
    else if (state.credentialWarning && !state.connected) showError(storeName() + ' could not read your saved API credentials. Open API settings to enter them again.');
    if (!state.connected) return;
    state.library.clear();
    state.albums = [];
    state.unfiled.clear();
    state.albumId = '';
    state.albumPhotos = [];
    resetSelection();
    drawAlbums();
    document.body.classList.add('connected');
    $('accountName').textContent = status.name || 'Flickr account';
    $('accountHint').textContent = state.staySignedIn ? 'Signed in · remembered on this computer' : 'Signed in for this session';
    $('connect').textContent = 'Log out';
    $('refresh').hidden = false;
    if (signIn?.signedIn && signIn.signedIn !== 'delete') showNotice('Signed in as ' + (status.name || 'your Flickr account') + '. Loading your library…', 'success');
    try {
      await refreshLibrary();
      if (signIn?.signedIn === 'delete' && !await resumePendingDelete()) showNotice('Delete access approved. Select the photos to delete, then choose Delete.', 'success');
    } catch (error) {
      state.library.clear();
      state.albums = [];
      state.unfiled.clear();
      drawAlbums();
      render();
      showError(error.message);
    }
  }).catch(error => showError(error.message));
}
