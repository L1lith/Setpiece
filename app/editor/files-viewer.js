// In-editor project file browser and script viewer/editor.
//
// The viewer lists project-local files (scene.json, assets/ and scripts/),
// previews images and SVG, shows text/JSON/binary content, and allows editing
// .js/.mjs files under scripts/. Script files are saved through the host so an
// open folder/OPFS/IDB project stays in sync and exported bundles include them.

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'bmp', 'ico']);
const TEXT_EXTENSIONS = new Set([
  'js', 'mjs', 'jsx', 'ts', 'tsx', 'json', 'svg', 'txt', 'md',
  'css', 'html', 'htm', 'xml', 'yml', 'yaml', 'wgsl', 'glsl', 'vert', 'frag', 'csv',
]);
const MIME_BY_EXTENSION = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon',
  svg: 'image/svg+xml', json: 'application/json',
};

function byId(id) {
  return document.getElementById(id);
}

function extensionOf(path) {
  const name = String(path || '').split('/').pop() || '';
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

function formatBytes(bytes) {
  const size = Number(bytes) || 0;
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(2)} MB`;
}

function isEditableScript(path) {
  return /^scripts\/.+\.(?:m?js)$/i.test(String(path || ''));
}

async function gunzipBytes(bytes) {
  if (typeof DecompressionStream !== 'function') throw new Error('gzip preview unavailable');
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function hexDump(bytes, limit = 2048) {
  const length = Math.min(bytes.length, limit);
  const lines = [];
  for (let offset = 0; offset < length; offset += 16) {
    const slice = bytes.subarray(offset, Math.min(length, offset + 16));
    const hex = [...slice].map((value) => value.toString(16).padStart(2, '0')).join(' ').padEnd(47, ' ');
    const ascii = [...slice].map((value) => (value >= 32 && value < 127 ? String.fromCharCode(value) : '.')).join('');
    lines.push(`${offset.toString(16).padStart(8, '0')}  ${hex}  ${ascii}`);
  }
  if (bytes.length > limit) lines.push(`... ${bytes.length - limit} more bytes`);
  return lines.join('\n');
}

export function createProjectFilesViewer(host) {
  const dom = {
    dialog: byId('files-dialog'),
    subtitle: byId('files-subtitle'),
    close: byId('files-close'),
    refresh: byId('files-refresh'),
    newScript: byId('files-new-script'),
    filter: byId('files-filter'),
    list: byId('files-list'),
    fileName: byId('files-file-name'),
    fileMeta: byId('files-file-meta'),
    previewToggle: byId('files-preview-toggle'),
    setEntry: byId('files-set-entry'),
    save: byId('files-save'),
    revert: byId('files-revert'),
    content: byId('files-content'),
    status: byId('files-status'),
  };
  if (!dom.dialog) return null;

  const state = {
    open: false,
    files: [],
    selected: null,
    entry: null,
    filter: '',
    isScript: false,
    isSvg: false,
    isImage: false,
    sourceMode: false,
    bytes: null,
    text: '',
    loadedText: '',
    dirty: false,
    status: '',
    statusError: false,
    token: 0,
    imageUrl: null,
    textarea: null,
    metaBase: '',
  };
  const drafts = new Map();

  function setStatus(text, { error = false } = {}) {
    state.status = String(text || '');
    state.statusError = Boolean(error);
    if (!dom.status) return;
    dom.status.textContent = state.status;
    dom.status.classList.toggle('error', state.statusError);
  }

  function revokeImage() {
    if (state.imageUrl) {
      try { URL.revokeObjectURL(state.imageUrl); } catch { /* ignore */ }
      state.imageUrl = null;
    }
  }

  function setMeta(extra = '') {
    if (!dom.fileMeta) return;
    const suffix = extra || state.metaBase;
    dom.fileMeta.textContent = suffix;
  }

  function updateButtons() {
    const script = state.isScript && state.selected;
    if (dom.save) {
      dom.save.hidden = !script;
      dom.save.disabled = !state.dirty;
    }
    if (dom.revert) {
      dom.revert.hidden = !script;
      dom.revert.disabled = !state.dirty;
    }
    if (dom.setEntry) {
      dom.setEntry.hidden = !script;
      const isEntry = state.selected && state.selected === state.entry;
      dom.setEntry.disabled = Boolean(isEntry);
      dom.setEntry.textContent = isEntry ? 'Entry file' : 'Set as entry';
    }
    if (dom.previewToggle) {
      dom.previewToggle.hidden = !state.isSvg;
      dom.previewToggle.textContent = state.sourceMode ? 'Preview' : 'Source';
      dom.previewToggle.setAttribute('aria-pressed', String(state.sourceMode));
    }
  }

  function updateSubtitle() {
    if (!dom.subtitle) return;
    const label = host.projectLabel?.() || 'Project files';
    dom.subtitle.textContent = `${label} · ${state.files.length} file${state.files.length === 1 ? '' : 's'}`;
  }

  function badgeFor(path) {
    if (path === state.entry) return 'ENTRY';
    const ext = extensionOf(path);
    if (ext === 'js' || ext === 'mjs') return 'JS';
    if (ext === 'json') return 'JSON';
    if (ext === 'svg' || ext === 'svgz') return 'SVG';
    if (IMAGE_EXTENSIONS.has(ext)) return 'IMG';
    return (ext || 'FILE').toUpperCase().slice(0, 5);
  }

  function renderList() {
    if (!dom.list) return;
    dom.list.replaceChildren();
    const filter = state.filter.trim().toLowerCase();
    const visible = state.files.filter((path) => !filter || path.toLowerCase().includes(filter));
    if (!visible.length) {
      const empty = document.createElement('div');
      empty.className = 'files-empty';
      empty.textContent = state.files.length ? 'No matching files' : 'No files';
      dom.list.appendChild(empty);
      return;
    }
    for (const path of visible) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'files-row';
      row.dataset.path = path;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(path === state.selected));
      if (path === state.selected) row.classList.add('active');
      if (path === state.entry) row.classList.add('entry');
      row.title = path;
      const label = document.createElement('span');
      label.className = 'files-row-path';
      label.textContent = path;
      const badge = document.createElement('span');
      badge.className = 'files-badge';
      badge.textContent = badgeFor(path);
      row.append(label, badge);
      row.addEventListener('click', () => { selectFile(path).catch(() => {}); });
      dom.list.appendChild(row);
    }
  }

  function renderEmpty(message = 'Select a file to view') {
    if (!dom.content) return;
    revokeImage();
    dom.content.className = 'files-content empty';
    dom.content.replaceChildren(document.createTextNode(message));
    state.isScript = false;
    state.isSvg = false;
    state.isImage = false;
    state.textarea = null;
    updateButtons();
  }

  function createImage(url, path) {
    const wrap = document.createElement('div');
    wrap.className = 'files-image-wrap';
    const img = document.createElement('img');
    img.src = url;
    img.alt = path;
    img.addEventListener('load', () => {
      if (!state.imageUrl || state.imageUrl !== url) return;
      setMeta(`${state.metaBase}${img.naturalWidth && img.naturalHeight ? ` · ${img.naturalWidth}×${img.naturalHeight}` : ''}`);
    });
    img.addEventListener('error', () => {
      if (state.imageUrl !== url) return;
      setStatus(`could not preview ${path}`, { error: true });
    });
    wrap.appendChild(img);
    return wrap;
  }

  function renderTextDocument(text, { editable = false } = {}) {
    if (!dom.content) return;
    dom.content.className = editable ? 'files-content editing' : 'files-content';
    dom.content.replaceChildren();
    if (editable) {
      const textarea = document.createElement('textarea');
      textarea.className = 'files-editor';
      textarea.spellcheck = false;
      textarea.value = text;
      textarea.setAttribute('aria-label', `Edit ${state.selected}`);
      textarea.addEventListener('input', () => {
        state.text = textarea.value;
        state.dirty = state.text !== state.loadedText;
        if (state.dirty) drafts.set(state.selected, state.text);
        else drafts.delete(state.selected);
        updateButtons();
        setStatus(state.dirty ? 'unsaved changes' : '');
      });
      state.textarea = textarea;
      dom.content.appendChild(textarea);
    } else {
      state.textarea = null;
      const pre = document.createElement('pre');
      pre.className = 'files-code';
      pre.textContent = text;
      dom.content.appendChild(pre);
    }
  }

  function renderSvg() {
    if (!dom.content || !state.selected) return;
    if (state.sourceMode) {
      renderTextDocument(state.text, { editable: false });
      return;
    }
    revokeImage();
    const url = URL.createObjectURL(new Blob([state.bytes], { type: 'image/svg+xml' }));
    state.imageUrl = url;
    dom.content.className = 'files-content';
    dom.content.replaceChildren(createImage(url, state.selected));
    state.textarea = null;
  }

  async function selectFile(path, { force = false } = {}) {
    if (!path) return;
    if (!force && state.selected === path && !state.dirty) return;
    if (state.dirty && state.selected && state.selected !== path) {
      drafts.set(state.selected, state.textarea?.value ?? state.text);
    }
    const token = ++state.token;
    revokeImage();
    state.selected = path;
    state.sourceMode = false;
    state.isScript = isEditableScript(path);
    state.isSvg = false;
    state.isImage = false;
    state.textarea = null;
    updateButtons();
    renderList();
    if (dom.fileName) dom.fileName.textContent = path;
    if (dom.fileMeta) dom.fileMeta.textContent = 'loading…';
    dom.content.className = 'files-content empty';
    dom.content.replaceChildren(document.createTextNode('Loading…'));
    let bytes;
    try {
      bytes = await host.readFile(path);
    } catch (error) {
      if (token !== state.token) return;
      renderEmpty('Could not read file');
      setStatus(error?.message || String(error), { error: true });
      if (dom.fileMeta) dom.fileMeta.textContent = '';
      return;
    }
    if (token !== state.token) return;
    let ext = extensionOf(path);
    let displayBytes = bytes;
    if (ext === 'svgz') {
      try {
        displayBytes = await gunzipBytes(bytes);
        ext = 'svg';
      } catch {
        // Fall through to the binary preview.
      }
    }
    state.bytes = displayBytes;
    state.isSvg = ext === 'svg';
    state.isImage = IMAGE_EXTENSIONS.has(ext) || state.isSvg;
    state.metaBase = `${formatBytes(displayBytes.length)}${state.selected === state.entry ? ' · entry' : ''}`;
    if (dom.fileName) dom.fileName.textContent = path;
    setMeta(state.metaBase);

    if (state.isScript) {
      const loaded = new TextDecoder().decode(displayBytes);
      state.loadedText = loaded;
      const hasDraft = drafts.has(path);
      state.text = hasDraft ? drafts.get(path) : loaded;
      state.dirty = state.text !== loaded;
      if (!state.dirty) drafts.delete(path);
      renderTextDocument(state.text, { editable: true });
      updateButtons();
      setStatus(state.dirty ? 'unsaved changes' : '');
      return;
    }
    state.isScript = false;
    state.dirty = false;
    updateButtons();
    if (state.isSvg) {
      state.text = new TextDecoder().decode(displayBytes);
      renderSvg();
      setStatus('');
      return;
    }
    if (IMAGE_EXTENSIONS.has(ext)) {
      revokeImage();
      const url = URL.createObjectURL(new Blob([displayBytes], { type: MIME_BY_EXTENSION[ext] || 'application/octet-stream' }));
      state.imageUrl = url;
      dom.content.className = 'files-content';
      dom.content.replaceChildren(createImage(url, path));
      state.textarea = null;
      setStatus('');
      return;
    }
    if (TEXT_EXTENSIONS.has(ext)) {
      let text = new TextDecoder().decode(displayBytes);
      if (ext === 'json') {
        try { text = JSON.stringify(JSON.parse(text), null, 2); } catch { /* show raw */ }
      }
      state.text = text;
      renderTextDocument(text, { editable: false });
      setStatus('');
      return;
    }
    state.text = '';
    dom.content.className = 'files-content';
    dom.content.replaceChildren();
    const pre = document.createElement('pre');
    pre.className = 'files-code';
    pre.textContent = hexDump(displayBytes);
    dom.content.appendChild(pre);
    state.textarea = null;
    setStatus('');
  }

  async function refresh({ preserve = true } = {}) {
    let files = [];
    try {
      if (typeof host.refresh === 'function') await host.refresh();
      files = await host.listFiles();
    } catch (error) {
      setStatus(error?.message || String(error), { error: true });
    }
    state.files = Array.isArray(files) ? files : [];
    state.entry = host.getEntry?.() || null;
    renderList();
    updateSubtitle();
    if (preserve && state.selected && state.files.includes(state.selected)) {
      await selectFile(state.selected, { force: true });
    } else if (state.selected && !state.files.includes(state.selected)) {
      state.selected = null;
      if (dom.fileName) dom.fileName.textContent = 'No file selected';
      if (dom.fileMeta) dom.fileMeta.textContent = '';
      renderEmpty('Select a file to view');
    }
  }

  async function save() {
    if (!state.isScript || !state.selected) return false;
    const value = state.textarea?.value ?? state.text ?? '';
    try {
      await host.writeScript(state.selected, value);
      state.loadedText = value;
      state.text = value;
      state.dirty = false;
      drafts.delete(state.selected);
      state.bytes = new TextEncoder().encode(value);
      state.metaBase = `${formatBytes(state.bytes.length)}${state.selected === state.entry ? ' · entry' : ''}`;
      setMeta(state.metaBase);
      updateButtons();
      setStatus(`saved ${state.selected}`);
      renderList();
      return true;
    } catch (error) {
      setStatus(`save failed: ${error?.message || error}`, { error: true });
      return false;
    }
  }

  async function newScript() {
    try {
      const path = await host.createScript();
      await refresh({ preserve: false });
      if (path && state.files.includes(path)) {
        await selectFile(path, { force: true });
        state.textarea?.focus();
        setStatus(`created ${path}`);
      }
      return path;
    } catch (error) {
      setStatus(`could not create script: ${error?.message || error}`, { error: true });
      return null;
    }
  }

  async function setEntry() {
    if (!state.isScript || !state.selected) return false;
    try {
      await host.setEntry(state.selected);
      state.entry = host.getEntry?.() || state.selected;
      updateButtons();
      renderList();
      updateSubtitle();
      setStatus(`${state.selected} is the script entry`);
      return true;
    } catch (error) {
      setStatus(`could not set entry: ${error?.message || error}`, { error: true });
      return false;
    }
  }

  async function open(path = null) {
    state.open = true;
    dom.dialog.hidden = false;
    state.filter = '';
    if (dom.filter) dom.filter.value = '';
    await refresh({ preserve: false });
    const preferred = path && state.files.includes(path)
      ? path
      : (state.entry && state.files.includes(state.entry) ? state.entry : state.files[0] || null);
    if (preferred) await selectFile(preferred, { force: true });
    else renderEmpty('No files in this project yet');
  }

  function close({ force = false } = {}) {
    if (!state.open) return false;
    if (!force && state.dirty && typeof window.confirm === 'function'
      && !window.confirm('Discard unsaved script changes?')) return false;
    state.open = false;
    dom.dialog.hidden = true;
    revokeImage();
    state.token += 1;
    return true;
  }

  dom.close?.addEventListener('click', () => close());
  dom.dialog.addEventListener('pointerdown', (event) => {
    if (event.target === dom.dialog) close();
  });
  dom.refresh?.addEventListener('click', () => {
    refresh({ preserve: true }).catch(() => {});
  });
  dom.newScript?.addEventListener('click', () => { newScript().catch(() => {}); });
  dom.filter?.addEventListener('input', () => {
    state.filter = dom.filter.value || '';
    renderList();
  });
  dom.save?.addEventListener('click', () => { save().catch(() => {}); });
  dom.revert?.addEventListener('click', () => {
    if (state.selected) {
      drafts.delete(state.selected);
      state.dirty = false;
      selectFile(state.selected, { force: true }).catch(() => {});
    }
  });
  dom.setEntry?.addEventListener('click', () => { setEntry().catch(() => {}); });
  dom.previewToggle?.addEventListener('click', () => {
    if (!state.isSvg) return;
    state.sourceMode = !state.sourceMode;
    renderSvg();
    updateButtons();
  });
  document.addEventListener('keydown', (event) => {
    if (!state.open) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && state.isScript) {
      event.preventDefault();
      event.stopPropagation();
      save().catch(() => {});
    }
  }, true);

  const api = {
    open,
    close,
    refresh,
    select: async (path) => { await selectFile(path, { force: true }); return api.state(); },
    save: async () => { const ok = await save(); return { ok, ...api.state() }; },
    newScript: async () => { const path = await newScript(); return { path, ...api.state() }; },
    setEntry: async () => { const ok = await setEntry(); return { ok, ...api.state() }; },
    state() {
      return {
        open: state.open,
        files: state.files.slice(),
        selected: state.selected,
        entry: state.entry,
        filter: state.filter,
        isScript: state.isScript,
        isSvg: state.isSvg,
        isImage: state.isImage,
        sourceMode: state.sourceMode,
        dirty: state.dirty,
        bytes: state.bytes?.length || 0,
        status: state.status,
        statusError: state.statusError,
        text: state.isScript ? state.textarea?.value ?? state.text : null,
      };
    },
  };
  return api;
}
