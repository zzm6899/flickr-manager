const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
const plain = value => typeof value === 'string' ? value : typeof value?._content === 'string' ? value._content : '';
const count = n => n.toLocaleString();
const privacyNames = {public:'Public', private:'Private', friends:'Friends', family:'Family', 'friends-family':'Friends and family'};
const pageSize = 48;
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
  tagFilter: '', tagSelected: new Set(), tagNames: null, tagsLoading: false, visibleTags: [],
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
  selected: new Set(), matches: [], limit: pageSize, activity: null, reorder: null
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
    taken: photo.datetaken || fallback?.taken || ''
  };
}

const isMac = /Mac/.test(navigator.platform || navigator.userAgent);
const launcher = () => '<strong>Start Flickr Manager' + ((state.platform ? state.platform === 'mac' : isMac) ? '.command' : '.cmd') + '</strong>';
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

function drawAlbums() {
  const query = $('albumSearch').value.trim().toLowerCase();
  const entries = state.albums.filter(album => album.title.toLowerCase().includes(query));
  $('albumNav').innerHTML = entries.map(album => `<button class="nav" data-album="${esc(album.id)}" ${album.id === state.albumId ? 'aria-current="page"' : ''}><span><span aria-hidden="true">▱</span> ${esc(album.title)}</span><span>${esc(album.photos ?? '')}</span></button>`).join('') ||
    '<p class="side-empty">' + (query ? 'No matching albums.' : 'No albums yet.') + '</p>';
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
  $('move').hidden = !state.albumId;
  $('remove').hidden = !state.albumId;
  const album = currentAlbum();
  const cover = $('setAlbumCover');
  cover.hidden = !album || n !== 1;
  cover.disabled = state.busy || state.loading || (album?.primary && state.selected.has(String(album.primary)));
  $('add').disabled = state.busy || state.loading || !state.albums.some(album => album.id !== state.albumId);
  $('move').disabled = state.busy || state.loading || state.albums.length < 2;
  for (const id of ['renamePhotos','editDetails','changeVisibility','remove','createSelected','delete','clear']) $(id).disabled = state.busy || state.loading;
  const allSelected = state.matches.length && state.matches.every(photo => state.selected.has(photo.id));
  $('selectMatching').textContent = allSelected ? 'Clear matching' : 'Select all matching';
  $('selectMatching').disabled = !state.matches.length || state.busy || state.loading;
}

function render() {
  const album = currentAlbum();
  const reorder = state.reorder;
  const unfiled = state.view === 'unfiled' && !album;
  const tagsView = state.view === 'tags' && !album && !reorder;
  $('heading').textContent = album?.title || (tagsView ? 'Tags' : unfiled ? 'Not in an album' : 'All photos');
  $('breadcrumb').textContent = (album ? 'Albums / ' : 'Library / ') + $('heading').textContent;
  $('context').textContent = album ? album.description || 'Photos in this album.' :
    tagsView ? 'Every tag in your library. Rename, merge or remove a tag on all its photos at once.' :
    unfiled ? 'Photos that don’t belong to an album.' : 'Browse and organize your photo library.';
  $('query').placeholder = album ? 'Search within this album…' : 'Search photo titles…';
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
  $('upload').textContent = state.uploadRunning ? 'Queue another upload' : '↑ Upload photos';
  renderUploadQueue();
  renderGridReorder();
  $('tagsPanel').hidden = !tagsView;
  $('photoToolbar').hidden = tagsView || Boolean(reorder);
  $('grid').hidden = $('resultCount').hidden = tagsView;
  if (tagsView) $('selectHint').hidden = true;
  if (tagsView) {
    state.matches = [];
    $('loadMore').hidden = $('selectionBar').hidden = true;
    renderTags();
    return;
  }
  const query = $('query').value.trim().toLowerCase();
  const visibility = $('filter').value;
  const need = $('attention').value;
  const sort = $('sort').value;
  const scope = album ? state.albumPhotos : [...state.library.values()];
  const inView = p => (!unfiled || state.unfiled.has(p.id)) && (!state.tagFilter || (p.tags || []).includes(state.tagFilter));
  for (const option of $('attention').options) {
    if (!option.value) continue;
    option.dataset.label ??= option.textContent;
    option.textContent = option.dataset.label + ' (' + count(scope.filter(p => inView(p) && Bulk.attention[option.value](p)).length) + ')';
  }
  $('tagFilterChip').hidden = !state.tagFilter;
  $('tagFilterChip').textContent = state.tagFilter ? 'Tagged “' + tagName(state.tagFilter) + '” ✕' : '';
  $('tagFilterChip').setAttribute('aria-label', 'Remove tag filter ' + tagName(state.tagFilter));
  const matches = reorder ? reorder.photos : state.loading ? [] : scope.filter(p => inView(p) &&
    (!visibility || p.privacy === visibility) && (!need || Bulk.attention[need](p)) && p.title.toLowerCase().includes(query));
  if (!reorder) {
    if (sort === 'title') matches.sort((a,b) => a.title.localeCompare(b.title, undefined, {numeric:true}));
    if (sort === 'old') matches.sort((a,b) => a.uploaded - b.uploaded);
    if (sort === 'new') matches.sort((a,b) => b.uploaded - a.uploaded);
  }
  state.matches = matches;
  const visible = reorder ? matches : matches.slice(0, state.limit);
  $('resultCount').textContent = state.loading ? 'Loading photos…' : (visible.length < matches.length ? count(visible.length) + ' of ' : '') +
    count(matches.length) + (matches.length === 1 ? ' photo' : ' photos');
  const group = reorder ? groupedSelection() : null;
  const first = group ? matches.findIndex(photo => group.has(photo.id)) : -1;
  const last = group ? matches.findLastIndex(photo => group.has(photo.id)) : -1;
  $('grid').classList.toggle('reordering-grid', Boolean(reorder));
  $('grid').innerHTML = visible.map((photo, index) => {
    const id = esc(photo.id), title = esc(photo.title);
    const selected = state.selected.has(photo.id);
    const meta = state.unfiled.has(photo.id) ? 'Not in an album' : photo.privacy ? privacyNames[photo.privacy] : 'In an album';
    const groupMember = group?.has(photo.id);
    const steps = reorder ? `<div class="grid-reorder-steps">
      <span aria-label="Position ${index + 1}">${index + 1}</span>
      <button type="button" class="square" data-grid-step="up" aria-label="Move ${title} earlier" ${(groupMember ? first : index) === 0 ? 'disabled' : ''}>↑</button>
      <button type="button" class="square" data-grid-step="down" aria-label="Move ${title} later" ${(groupMember ? last : index) === matches.length - 1 ? 'disabled' : ''}>↓</button>
    </div>` : '';
    return `<article class="card${selected ? ' selected' : ''}" ${reorder ? `data-reorder-id="${id}" draggable="true"` : ''}>
      <button class="thumb" type="button" data-preview="${id}" ${reorder ? 'draggable="true" tabindex="-1"' : ''} aria-label="${reorder ? 'Drag' : 'Open'} ${title}">${photo.thumb ? `<img src="${esc(photo.thumb)}" alt="" ${reorder ? 'draggable="false"' : ''} loading="lazy" decoding="async">` : ''}</button>
      <label class="pick"><input type="checkbox" data-select="${id}" aria-label="Select ${title}" ${selected ? 'checked' : ''} ${state.busy ? 'disabled' : ''}></label>
      ${String(album?.primary ?? '') === photo.id ? '<span class="cover-badge">Album cover</span>' : ''}
      <div class="card-body"><span class="card-title" title="${title}">${title}</span><span class="card-meta">${esc(meta)}</span></div>
      ${steps}
    </article>`;
  }).join('') || '<div class="empty">' + (state.loading ? 'Getting the photos from Flickr.' :
    'No matching photos.' + (query || visibility || need || state.tagFilter ? ' <button class="button" type="button" id="clearFilters">Clear search and filters</button>' : '')) + '</div>';
  $('loadMore').hidden = visible.length >= matches.length;
  renderSelection();
}

function clearSelection() {
  state.selected.clear();
  state.anchor = '';
}

function resetSelection() {
  clearSelection();
  state.limit = pageSize;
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
    state.library = new Map(data.photos.map(p => [String(p.id), photoFromFlickr(p)]));
    state.unfiled = new Set(data.unfiled.map(p => String(p.id)));
    state.albums = data.albums.map(a => ({...a, id:String(a.id), title:plain(a.title) || 'Untitled album', description:plain(a.description)}));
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
  $('dialogForm').oninput = $('dialogForm').onchange = null;
  $('submitDialog').classList.remove('danger-fill');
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

function albumField({exclude = '', defaultId = ''} = {}) {
  const candidates = state.albums.filter(a => a.id !== exclude);
  const names = new Map();
  for (const album of candidates) names.set(album.title, (names.get(album.title) || 0) + 1);
  const options = candidates.map(a => `<option value="${esc(a.id)}" ${a.id === defaultId ? 'selected' : ''}>${esc(a.title + (names.get(a.title) > 1 ? ' · ' + a.id : ''))}</option>`).join('');
  return `<label>Destination album<select name="album" required><option value="">Choose an album…</option>${options}</select></label>`;
}

function privacyField(value) {
  const options = Object.entries(privacyNames).map(([key, label]) => `<option value="${key}" ${key === value ? 'selected' : ''}>${label}</option>`).join('');
  const prompt = value === '' ? '<option value="" selected disabled>Choose visibility…</option>' : '';
  return '<label>Visibility<select name="privacy" required>' + prompt + options + '</select></label>';
}

const tagsField = tags => `<label>Tags <small>Put one tag on each line.</small><textarea name="tags" rows="2">${esc(tags.join('\n'))}</textarea></label>`;
const descriptionField = value => `<label>Description<textarea name="description" rows="3">${esc(value)}</textarea></label>`;
const parseTags = value => [...new Set(String(value).split(/\r?\n/).map(tag => tag.trim()).filter(Boolean))];

async function preview(id) {
  if (state.busy) return;
  const photo = state.matches.find(item => item.id === id);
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
    dialog('Edit photo details', `<div class="photo-editor"><div>${image}</div><div class="metadata">${fields}</div></div>`, 'Save details', async form => {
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
  } catch (error) {
    if (modal.open && view === preview.request) {
      dialog(photo.title, image + '<p>' + esc(error.message) + '</p>' + safeLink, '', null, true);
    }
  }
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
}

async function runWork(label, total, run, destination) {
  if (state.busy) return;
  state.busy = true;
  state.stop = false;
  $('stopWork').hidden = false;
  $('stopWork').disabled = false;
  $('stopWork').textContent = 'Stop after current';
  $('workStatus').hidden = false;
  $('uploadStats').hidden = true;
  const report = receipt(label, total);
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
    $('stopWork').hidden = true;
    if (state.connected) {
      try { await refreshLibrary(destination?.()); }
      catch (error) { report.issues.push('Library refresh failed. ' + error.message); }
    }
    workProgress(label + ' · ' + summary(report) + (report.issues.length ? ' · See activity for details' : ''), accounted, total);
    state.busy = false;
    render();
    showNotice(summary(report), report.failed || report.unknown || report.skipped ? 'error' : 'success');
  }
  return report;
}

function addResult(report, data, length) {
  const done = Number(data.done) || 0;
  const errors = data.errors || [];
  report.done += done;
  report.failed += errors.length;
  report.unknown += Math.max(0, length - done - errors.length);
  report.issues.push(...errors);
}

async function batches(report, action, ids, extra = {}) {
  for (let index = 0; index < ids.length && !state.stop; index += 25) {
    const photoIds = ids.slice(index, index + 25);
    workProgress(report.label + ' · batch ' + count(Math.floor(index / 25) + 1), report.done + report.failed, report.total);
    try {
      const result = await api('/api/organize', {action, photoIds, ...extra});
      addResult(report, result, photoIds.length);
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
  const album = currentAlbum();
  if ((action === 'move' || action === 'remove') && !album) return;
  if (action === 'delete' && !state.canDelete) {
    return dialog('Authorize photo deletion', '<p>Flickr requires extra permission to permanently delete photos. After you return, select your photos again and confirm the deletion.</p>',
      'Authorize on Flickr', () => { location.href = '/api/connect?perms=delete'; });
  }
  const labels = {add:'Add to album', move:'Move photos', remove:'Remove from album', delete:'Permanently delete photos'};
  const text = {add:'Add the selected photos to another album.', move:'Add the selected photos to the destination before removing them from ' + album?.title + '.',
    remove:'Remove the selected photos from ' + album?.title + '. They stay in your Flickr library.',
    delete:'Permanently delete ' + count(ids.length) + ' selected photos from your Flickr account and all its albums. This cannot be undone.'};
  const warning = (action === 'remove' || action === 'move') && ids.length >= state.albumPhotos.length ?
    '<p>Flickr deletes an album when its last photo is removed.</p>' : '';
  const fields = (action === 'add' || action === 'move') ? albumField({exclude:album?.id}) : '';
  dialog(labels[action], '<p>' + esc(count(ids.length) + ' selected. ' + text[action]) + '</p>' + warning + fields,
    labels[action], async form => {
      const albumId = action === 'remove' ? album.id : form.get('album') || undefined;
      modal.close();
      await runWork(labels[action], ids.length, report => batches(report, action, ids, {albumId, fromAlbumId:album?.id}));
    });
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
const previewLimit = 300;

// Selected photos in the order they appear in the grid, with any off-screen selections after them.
function selectedPhotos() {
  const seen = new Set();
  const list = [];
  const lookup = id => state.albumPhotos.find(photo => photo.id === id) || state.library.get(id);
  for (const photo of state.matches) if (state.selected.has(photo.id)) { list.push(photo); seen.add(photo.id); }
  for (const id of state.selected) if (!seen.has(id) && lookup(id)) list.push(lookup(id));
  return list.map(photo => ({...photo, title: photo.rawTitle ?? photo.title}));
}

function bulkReady() {
  if (!state.connected) { connectPrompt(); return false; }
  if (!state.bulkEdit) {
    dialog('Restart Flickr Manager', '<p>The running launcher is an older version. Close the launcher window and open ' + launcher() + ' again to rename photos and edit descriptions in bulk.</p>');
    return false;
  }
  return state.selected.size > 0 && !state.busy && !state.loading;
}

async function editBatches(report, edits) {
  for (let index = 0; index < edits.length && !state.stop; index += 25) {
    const batch = edits.slice(index, index + 25);
    workProgress(report.label + ' · ' + count(Math.min(index + batch.length, edits.length)) + ' of ' + count(edits.length), report.done + report.failed, report.total);
    try {
      addResult(report, await api('/api/bulk-edit', {edits:batch}), batch.length);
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

function previewTable(plan, columns) {
  const rows = plan.rows.slice(0, previewLimit).map(row => `<tr class="${row.error ? 'is-error' : row.changed ? '' : 'is-same'}">
    <td class="num">${row.position}</td>${columns(row)}</tr>`).join('');
  const more = plan.rows.length > previewLimit ? `<p class="preview-more">…and ${count(plan.rows.length - previewLimit)} more.</p>` : '';
  return rows ? `<table class="preview-table"><tbody>${rows}</tbody></table>${more}` : '<p class="preview-more">Nothing selected.</p>';
}

function showPlan(plan, noun) {
  const unchanged = plan.rows.length - plan.changed - plan.errors;
  $('previewSummary').textContent = count(plan.changed) + ' will change' +
    (unchanged ? ' · ' + count(unchanged) + ' unchanged' : '') + (plan.errors ? ' · ' + count(plan.errors) + ' skipped' : '');
  $('previewWarnings').hidden = !plan.warnings.length;
  $('previewWarnings').textContent = plan.warnings.join(' ');
  $('submitDialog').disabled = !plan.changed;
  $('submitDialog').textContent = plan.changed ? noun(plan.changed) : 'Nothing to change';
}

const previewPane = `<section class="bulk-preview" aria-labelledby="previewHeading">
  <div class="preview-head"><h3 id="previewHeading">Preview</h3><span id="previewSummary" role="status"></span></div>
  <p class="callout warn" id="previewWarnings" hidden></p>
  <div class="preview-scroll" id="previewRows"></div>
</section>`;

const findFields = prefix => `<label>Find<input name="${prefix}find" autocomplete="off" spellcheck="false"></label>
  <label>Replace with<input name="${prefix}replace" autocomplete="off" spellcheck="false"></label>
  <div class="row"><label class="remember"><input type="checkbox" name="${prefix}matchCase"> Match case</label>
  <label class="remember"><input type="checkbox" name="${prefix}regex"> Regular expression</label></div>`;

function renamePhotos() {
  if (!bulkReady()) return;
  const photos = selectedPhotos();
  const suggestion = Bulk.suggestPattern(photos.map(photo => photo.title));
  dialog('Rename ' + count(photos.length) + (photos.length === 1 ? ' photo' : ' photos'), `<div class="bulk-layout">
    <div class="bulk-controls">
      <div class="segmented" role="radiogroup" aria-label="How to rename">
        <label><input type="radio" name="mode" value="pattern" checked> Numbered sequence</label>
        <label><input type="radio" name="mode" value="replace"> Find and replace</label>
      </div>
      <fieldset class="bulk-fields" id="renamePattern">
        <label>Name pattern<input name="pattern" value="${esc(suggestion.pattern)}" autocomplete="off" spellcheck="false">
          <small>{n} is the number, {title} the current title, {date} the date taken. Example: <code>zmo_{n}</code></small></label>
        <div class="field-row">
          <label>Numbering<select name="numbering"><option value="sequence">Count up</option><option value="keep">Keep existing numbers</option></select></label>
          <label>Start at<input name="start" type="number" value="1" min="0" max="999999999" inputmode="numeric"></label>
          <label>Digits<input name="digits" type="number" value="${suggestion.digits}" min="1" max="8" inputmode="numeric"></label>
        </div>
        <label>Order<select name="order">
          <option value="title">By current title (001, 002, 010…)</option>
          <option value="shown">As shown in the grid</option>
          <option value="taken">By date taken</option>
          <option value="uploaded">By upload date</option>
        </select></label>
      </fieldset>
      <fieldset class="bulk-fields" id="renameReplace" hidden disabled>
        <div class="presets" role="group" aria-label="Quick fixes">
          <button type="button" class="chip" data-preset="dash">- → _</button>
          <button type="button" class="chip" data-preset="space">space → _</button>
          <button type="button" class="chip" data-preset="ext">Remove .jpg</button>
        </div>
        ${findFields('')}
      </fieldset>
      <label>Letter case<select name="caseMode"><option value="keep">Keep as typed</option><option value="lower">lowercase</option><option value="upper">UPPERCASE</option></select></label>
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
    mode: data.get('mode'), pattern: data.get('pattern'), numbering: data.get('numbering'),
    start: data.get('start'), digits: data.get('digits'), order: data.get('order'),
    find: data.get('find') || '', replace: data.get('replace') || '', matchCase: data.has('matchCase'),
    regex: data.has('regex'), caseMode: data.get('caseMode')
  });
  const update = () => {
    const replace = form.elements.mode.value === 'replace';
    $('renamePattern').hidden = $('renamePattern').disabled = replace;
    $('renameReplace').hidden = $('renameReplace').disabled = !replace;
    form.elements.start.disabled = form.elements.numbering.value === 'keep';
    let plan;
    try { plan = planFromForm(new FormData(form)); }
    catch (error) { plan = {rows:[], warnings:[error.message], changed:0, errors:0}; }
    showPlan(plan, n => 'Rename ' + count(n) + (n === 1 ? ' photo' : ' photos'));
    $('previewRows').innerHTML = previewTable(plan, row => `<td class="old">${esc(row.from) || '<em>Untitled</em>'}</td>
      <td class="arrow" aria-hidden="true">→</td><td class="new">${row.error ? `<span class="row-error">${esc(row.error)}</span>` : esc(row.to)}</td>`);
  };
  form.oninput = form.onchange = update;
  $('renameReplace').onclick = event => {
    const preset = event.target.closest('[data-preset]')?.dataset.preset;
    if (!preset) return;
    const values = {dash:['-', '_'], space:[' ', '_'], ext:['\\.(jpe?g|png|heic|tiff?|dng|raw)$', '']}[preset];
    form.elements.find.value = values[0];
    form.elements.replace.value = values[1];
    form.elements.regex.checked = preset === 'ext';
    if (preset === 'dash') form.elements.caseMode.value = 'lower';
    update();
  };
  update();
  form.elements.pattern.focus();
  form.elements.pattern.select();
}

function editDetails() {
  if (!bulkReady()) return;
  const photos = selectedPhotos();
  if (photos.some(photo => photo.description === undefined)) {
    return dialog('Refresh the library', '<p>Some selected photos were loaded before descriptions were available. Choose <strong>Refresh library</strong>, then select them again.</p>');
  }
  dialog('Edit ' + count(photos.length) + (photos.length === 1 ? ' description' : ' descriptions'), `<div class="bulk-layout">
    <div class="bulk-controls">
      <label>Description<select name="descMode">
        <option value="append">Add text to the end</option>
        <option value="prepend">Add text to the start</option>
        <option value="replace">Replace the whole description</option>
        <option value="findReplace">Find and replace</option>
        <option value="clear">Clear the description</option>
        <option value="keep">Leave descriptions unchanged</option>
      </select></label>
      <fieldset class="bulk-fields" id="descText">
        <label>Text<textarea name="text" rows="4" maxlength="10000"></textarea>
          <small>{title}, {date} and {n} are filled in for each photo.</small></label>
        <label id="separatorField">Separate from existing text with<select name="separator">
          <option value="blank">A blank line</option><option value="newline">A new line</option><option value="space">A space</option><option value="none">Nothing</option>
        </select></label>
      </fieldset>
      <fieldset class="bulk-fields" id="descFind" hidden disabled>${findFields('')}</fieldset>
      <label>Add tags <small>Optional. One per line or separated by commas. Existing tags stay.</small><textarea name="addTags" rows="2"></textarea></label>
    </div>
    ${previewPane}
  </div>`, 'Update', async form => {
    const {plan, tags} = planFromForm(form);
    if (tags.length > 75 || tags.some(tag => tag.length > 200 || tag.includes('"'))) {
      throw Error('Use up to 75 tags, with at most 200 characters and no double quotes per tag.');
    }
    const edits = Bulk.buildEdits({descriptions:plan.rows.map(row => row.tagsOnly ? {...row, changed:false} : row), addTags:tags});
    if (!edits.length) throw Error('Nothing would change.');
    modal.close();
    await runWork('Update descriptions', edits.length, report => editBatches(report, edits));
  }, true);

  const form = $('dialogForm');
  const planFromForm = data => {
    const tags = Bulk.parseTagInput(data.get('addTags'));
    const plan = Bulk.planDescriptions(photos, {
      mode: data.get('descMode'), text: data.get('text') || '', separator: data.get('separator'),
      find: data.get('find') || '', replace: data.get('replace') || '', matchCase: data.has('matchCase'), regex: data.has('regex')
    });
    if (tags.length) {
      plan.rows = plan.rows.map(row => row.error ? row : {...row, changed: true, tagsOnly: !row.changed});
      plan.changed = plan.rows.filter(row => row.changed).length;
      plan.warnings = plan.warnings.filter(warning => !/^Enter (the )?text/.test(warning));
    }
    return {plan, tags};
  };
  const update = () => {
    const mode = form.elements.descMode.value;
    $('descText').hidden = $('descText').disabled = !['append', 'prepend', 'replace'].includes(mode);
    $('separatorField').hidden = mode === 'replace';
    $('descFind').hidden = $('descFind').disabled = mode !== 'findReplace';
    let result;
    try { result = planFromForm(new FormData(form)); }
    catch (error) { result = {plan:{rows:[], warnings:[error.message], changed:0, errors:0}, tags:[]}; }
    const {plan, tags} = result;
    showPlan(plan, n => 'Update ' + count(n) + (n === 1 ? ' photo' : ' photos'));
    const tagLine = tags.length ? `<span class="tag-add">+ ${esc(tags.join(', '))}</span>` : '';
    $('previewRows').innerHTML = previewTable(plan, row => `<td class="desc-cell"><strong>${esc(row.title) || '<em>Untitled</em>'}</strong>
      ${row.error ? `<span class="row-error">${esc(row.error)}</span>` :
        row.changed && !row.tagsOnly ? `<span class="desc-new">${esc(row.to) || '<em>No description</em>'}</span>` +
          (row.from ? `<span class="desc-old">Was: ${esc(row.from)}</span>` : '') :
        `<span class="desc-same">${esc(row.from) || '<em>No description</em>'}</span>`}${tagLine}</td>`);
  };
  form.oninput = form.onchange = update;
  update();
  form.elements.text.focus();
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
    if (state.view === 'tags') render();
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
    for (const job of jobs) {
      for (let index = 0; index < job.photoIds.length && !state.stop; index += 25) {
        const photoIds = job.photoIds.slice(index, index + 25);
        workProgress(label + ' · “' + tagName(job.from) + '”', processedCount(report), total);
        try {
          addResult(report, await api('/api/tags', {action, from:job.from, to:job.to, photoIds}), photoIds.length);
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

function editAlbum(album) {
  if (!state.connected) return connectPrompt();
  const ids = [...state.selected];
  if (!album && !ids.length) return uploader('new');
  const fields = `<label>Album name<input name="title" maxlength="200" required value="${esc(album?.title)}"></label>${descriptionField(album?.description)}`;
  dialog(album ? 'Edit album' : 'Create album', fields +
    (album ? '' : '<p>The first selected photo becomes the cover. The other selected photos are added in batches.</p>'),
  album ? 'Save album' : 'Create album', async form => {
    const title = form.get('title').trim();
    const description = form.get('description');
    if (!title) throw Error('Enter an album name.');
    if (album) {
      await api('/api/albums', {action:'edit', albumId:album.id, title, description});
      modal.close();
      showNotice('Album updated.');
      await refreshLibrary(album.id);
      return;
    }
    const data = await api('/api/albums', {action:'create', title, description, photoIds:ids.slice(0, 1)});
    modal.close();
    $('sort').value = 'album';
    $('query').value = '';
    $('filter').value = '';
    await runWork('Create album', ids.length, async report => {
      report.done = 1;
      await batches(report, 'add', ids.slice(1), {albumId:data.id});
    }, () => String(data.id));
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
        parts.push(currentBytes && currentETA <= 0 ? 'ETA recalculating' : 'ETA ~' + duration(Math.max(0, currentETA) + nextETA));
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
          report.issues.push(path + ' · skipped because Flickr detected a duplicate.');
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
$('renamePhotos').onclick = renamePhotos;
$('tagQuery').oninput = $('tagSort').onchange = () => render();
$('refreshTags').onclick = async () => {
  if (state.busy || state.loading) return;
  try { await refreshLibrary(); await loadTagNames(true); } catch (error) { showError(error.message); }
};
$('clearTags').onclick = () => { state.tagSelected.clear(); render(); };
$('mergeTags').onclick = mergeTags;
$('removeTags').onclick = () => removeTags([...state.tagSelected]);
$('tagFilterChip').onclick = () => { state.tagFilter = ''; resetSelection(); render(); $('query').focus(); };
$('attention').onchange = () => { resetSelection(); render(); };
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
  try { await api('/api/disconnect', {}); location.reload(); }
  catch (error) { showError(error.message); }
};
$('refresh').onclick = async () => {
  if (state.busy || state.loading) return;
  resetSelection();
  try { await refreshLibrary(); } catch (error) { showError(error.message); }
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
$('albumSearch').oninput = drawAlbums;
$('toggleAlbums').onclick = () => {
  const expanded = document.querySelector('.sidebar').classList.toggle('albums-open');
  $('toggleAlbums').setAttribute('aria-expanded', String(expanded));
};
$('albumNav').onclick = event => {
  const album = event.target.closest('[data-album]');
  if (album) browse('all', album.dataset.album);
};
for (const button of document.querySelectorAll('[data-view]')) button.onclick = () => browse(button.dataset.view);
$('query').oninput = $('filter').onchange = () => { resetSelection(); render(); };
$('sort').onchange = () => { state.limit = pageSize; render(); };
$('loadMore').onclick = () => {
  const previous = state.limit;
  state.limit += pageSize;
  render();
  $('grid').querySelectorAll('.thumb')[previous]?.focus();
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
    state.limit = Math.max(state.limit, Math.max(from, to) + 1);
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
  if ((event.ctrlKey || event.metaKey || event.shiftKey) && !state.busy) {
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
    state.canRemember = Boolean(status.canRemember);
    state.rememberIn = status.rememberIn || '';
    state.platform = status.platform || '';
    state.remembered = Boolean(status.remembered);
    state.credentialWarning = Boolean(status.credentialWarning);
    state.staySignedIn = Boolean(status.staySignedIn);
    state.connected = Boolean(status.connected);
    state.canDelete = Boolean(status.canDelete);
    state.statusLoaded = true;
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
    if (signIn?.signedIn === 'delete') showNotice('Delete access approved. Select the photos again, then choose Delete.', 'success');
    else if (signIn?.signedIn) showNotice('Signed in as ' + (status.name || 'your Flickr account') + '. Loading your library…', 'success');
    try { await refreshLibrary(); } catch (error) {
      state.library.clear();
      state.albums = [];
      state.unfiled.clear();
      drawAlbums();
      render();
      showError(error.message);
    }
  }).catch(error => showError(error.message));
}
