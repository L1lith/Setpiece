// In-editor project file browser, viewer and script editor.
//
// Lists project-local files (scene.json, assets/ and scripts/), previews
// images/SVG, shows highlighted text/JSON and binary content, imports/renames/
// duplicates/downloads/deletes files, and edits .js/.mjs scripts under scripts/
// with lightweight syntax highlighting. All writes go through the host so an
// open folder/OPFS/IDB project and exported bundles stay in sync.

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
const JS_KEYWORDS = new Set([
  'import', 'export', 'from', 'default', 'as', 'function', 'return', 'const', 'let', 'var',
  'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'break', 'continue', 'new', 'class',
  'extends', 'super', 'this', 'typeof', 'instanceof', 'in', 'of', 'await', 'async', 'try',
  'catch', 'finally', 'throw', 'yield', 'delete', 'void', 'true', 'false', 'null', 'undefined',
  'static', 'get', 'set',
]);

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

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function span(className, text) {
  return `<span class="${className}">${escapeHtml(text)}</span>`;
}

function languageForPath(path) {
  const ext = extensionOf(path);
  if (['js', 'mjs', 'jsx', 'ts', 'tsx'].includes(ext)) return 'js';
  if (ext === 'json') return 'json';
  if (['svg', 'svgz', 'html', 'htm', 'xml'].includes(ext)) return 'markup';
  if (ext === 'css') return 'css';
  if (['wgsl', 'glsl', 'vert', 'frag'].includes(ext)) return 'js';
  return 'plain';
}

// Lightweight tokenizers keep the viewer dependency-free and fast. Every source
// character is passed through escapeHtml before a span wrapper is added.
function highlightJs(source) {
  let out = '';
  let i = 0;
  const length = source.length;
  while (i < length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      let end = source.indexOf('\n', i);
      if (end < 0) end = length;
      out += span('tok-comment', source.slice(i, end));
      i = end;
      continue;
    }
    if (ch === '/' && next === '*') {
      let end = source.indexOf('*/', i + 2);
      end = end < 0 ? length : end + 2;
      out += span('tok-comment', source.slice(i, end));
      i = end;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < length) {
        if (source[j] === '\\') { j += 2; continue; }
        if (source[j] === ch) { j += 1; break; }
        if (ch !== '`' && source[j] === '\n') break;
        j += 1;
      }
      out += span('tok-string', source.slice(i, j));
      i = j;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < length && /[0-9a-fA-FxX._]/.test(source[j])) j += 1;
      out += span('tok-number', source.slice(i, j));
      i = j;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < length && /[A-Za-z0-9_$]/.test(source[j])) j += 1;
      const word = source.slice(i, j);
      if (JS_KEYWORDS.has(word)) {
        out += span('tok-keyword', word);
      } else {
        let k = j;
        while (k < length && /\s/.test(source[k])) k += 1;
        out += source[k] === '(' ? span('tok-function', word) : escapeHtml(word);
      }
      i = j;
      continue;
    }
    if (/[{}()[\];,.]/.test(ch) || /[=+\-*%<>!&|?:~^]/.test(ch)) {
      out += span('tok-punct', ch);
      i += 1;
      continue;
    }
    out += escapeHtml(ch);
    i += 1;
  }
  return out;
}

function highlightJson(source) {
  let out = '';
  let i = 0;
  const length = source.length;
  while (i < length) {
    const ch = source[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < length) {
        if (source[j] === '\\') { j += 2; continue; }
        if (source[j] === '"') { j += 1; break; }
        j += 1;
      }
      let k = j;
      while (k < length && /\s/.test(source[k])) k += 1;
      out += span(source[k] === ':' ? 'tok-key' : 'tok-string', source.slice(i, j));
      i = j;
      continue;
    }
    if (/[0-9-]/.test(ch)) {
      let j = i + 1;
      while (j < length && /[0-9.eE+-]/.test(source[j])) j += 1;
      out += span('tok-number', source.slice(i, j));
      i = j;
      continue;
    }
    if (/[A-Za-z]/.test(ch)) {
      let j = i + 1;
      while (j < length && /[A-Za-z]/.test(source[j])) j += 1;
      const word = source.slice(i, j);
      out += ['true', 'false', 'null'].includes(word) ? span('tok-keyword', word) : escapeHtml(word);
      i = j;
      continue;
    }
    if (/[{}[\],:]/.test(ch)) {
      out += span('tok-punct', ch);
      i += 1;
      continue;
    }
    out += escapeHtml(ch);
    i += 1;
  }
  return out;
}

function highlightMarkup(source) {
  let out = '';
  let i = 0;
  const length = source.length;
  while (i < length) {
    if (source.startsWith('<!--', i)) {
      let end = source.indexOf('-->', i + 4);
      end = end < 0 ? length : end + 3;
      out += span('tok-comment', source.slice(i, end));
      i = end;
      continue;
    }
    if (source[i] === '<') {
      const closing = source[i + 1] === '/';
      const start = i;
      let j = i + (closing ? 2 : 1);
      if (source[j] === '!' || source[j] === '?') {
        let end = source.indexOf('>', j);
        end = end < 0 ? length : end + 1;
        out += span('tok-tag', source.slice(start, end));
        i = end;
        continue;
      }
      let nameEnd = j;
      while (nameEnd < length && /[A-Za-z0-9_:.-]/.test(source[nameEnd])) nameEnd += 1;
      out += span('tok-tag', source.slice(start, j));
      out += span('tok-tag', source.slice(j, nameEnd));
      i = nameEnd;
      while (i < length) {
        const ch = source[i];
        if (ch === '>') {
          out += span('tok-tag', ch);
          i += 1;
          break;
        }
        if (ch === '/' && source[i + 1] === '>') {
          out += span('tok-tag', '/>');
          i += 2;
          break;
        }
        if (/\s/.test(ch)) {
          out += escapeHtml(ch);
          i += 1;
          continue;
        }
        if (/[A-Za-z_:@#]/.test(ch)) {
          let k = i + 1;
          while (k < length && /[A-Za-z0-9_:.@#-]/.test(source[k])) k += 1;
          out += span('tok-attr', source.slice(i, k));
          i = k;
          continue;
        }
        if (ch === '"' || ch === "'") {
          let k = i + 1;
          while (k < length) {
            if (source[k] === '\\') { k += 2; continue; }
            if (source[k] === ch) { k += 1; break; }
            k += 1;
          }
          out += span('tok-string', source.slice(i, k));
          i = k;
          continue;
        }
        out += escapeHtml(ch);
        i += 1;
      }
      continue;
    }
    if (source[i] === '&') {
      const match = /^&[A-Za-z0-9#]+;/.exec(source.slice(i));
      if (match) {
        out += span('tok-number', match[0]);
        i += match[0].length;
        continue;
      }
    }
    out += escapeHtml(source[i]);
    i += 1;
  }
  return out;
}

function highlightCss(source) {
  let out = '';
  let i = 0;
  let depth = 0;
  const length = source.length;
  while (i < length) {
    const ch = source[i];
    if (ch === '/' && source[i + 1] === '*') {
      let end = source.indexOf('*/', i + 2);
      end = end < 0 ? length : end + 2;
      out += span('tok-comment', source.slice(i, end));
      i = end;
      continue;
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < length) {
        if (source[j] === '\\') { j += 2; continue; }
        if (source[j] === ch) { j += 1; break; }
        j += 1;
      }
      out += span('tok-string', source.slice(i, j));
      i = j;
      continue;
    }
    if (ch === '{') { depth += 1; out += span('tok-punct', ch); i += 1; continue; }
    if (ch === '}') { depth = Math.max(0, depth - 1); out += span('tok-punct', ch); i += 1; continue; }
    if (ch === ';' || ch === ':') { out += span('tok-punct', ch); i += 1; continue; }
    if (/[A-Za-z0-9_#.%/-]/.test(ch)) {
      let j = i + 1;
      while (j < length && /[A-Za-z0-9_#.%()/-]/.test(source[j])) j += 1;
      const word = source.slice(i, j);
      let k = j;
      while (k < length && /\s/.test(source[k])) k += 1;
      if (depth === 0 && source[k] === '{') out += span('tok-tag', word);
      else if (source[k] === ':' && /^[A-Za-z-]+$/.test(word)) out += span('tok-key', word);
      else if (/^[0-9.]+(?:px|em|rem|%|s|ms|deg|vh|vw|fr)?$/.test(word)) out += span('tok-number', word);
      else out += escapeHtml(word);
      i = j;
      continue;
    }
    out += escapeHtml(ch);
    i += 1;
  }
  return out;
}

function highlightSource(source, language) {
  const value = String(source ?? '');
  if (value.length > 300_000) return escapeHtml(value);
  if (language === 'js') return highlightJs(value);
  if (language === 'json') return highlightJson(value);
  if (language === 'markup') return highlightMarkup(value);
  if (language === 'css') return highlightCss(value);
  return escapeHtml(value);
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
    import: byId('files-import'),
    importInput: byId('files-import-input'),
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
    menu: byId('files-context-menu'),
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
    highlight: null,
    language: 'plain',
    metaBase: '',
    renaming: null,
    menuPath: null,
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
    dom.fileMeta.textContent = extra || state.metaBase;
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

  function menuClose() {
    if (dom.menu) dom.menu.hidden = true;
    state.menuPath = null;
  }

  function menuButton(label, action, { danger = false, shortcut = '' } = {}) {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('role', 'menuitem');
    if (danger) button.classList.add('danger');
    const text = document.createElement('span');
    text.textContent = label;
    button.appendChild(text);
    if (shortcut) {
      const hint = document.createElement('span');
      hint.className = 'menu-shortcut';
      hint.textContent = shortcut;
      button.appendChild(hint);
    }
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      menuClose();
      Promise.resolve(action()).catch((error) => setStatus(String(error?.message || error), { error: true }));
    });
    return button;
  }

  function showFileMenu(event, path) {
    if (!dom.menu) return;
    menuClose();
    state.menuPath = path;
    dom.menu.replaceChildren();
    dom.menu.appendChild(menuButton('Open', () => selectFile(path, { force: true })));
    dom.menu.appendChild(menuButton('Rename', () => beginRename(path), { shortcut: 'F2' }));
    dom.menu.appendChild(menuButton('Duplicate', () => duplicateFile(path)));
    dom.menu.appendChild(menuButton('Download', () => downloadFile(path)));
    if (isEditableScript(path) && path !== state.entry) {
      dom.menu.appendChild(menuButton('Set as entry', () => setEntryFor(path)));
    }
    const sep = document.createElement('div');
    sep.className = 'menu-sep';
    sep.setAttribute('role', 'separator');
    dom.menu.appendChild(sep);
    dom.menu.appendChild(menuButton('Delete', () => deleteFile(path), { danger: true }));
    dom.menu.hidden = false;
    const rect = dom.menu.getBoundingClientRect();
    const x = Math.max(8, Math.min(window.innerWidth - rect.width - 8, event.clientX));
    const y = Math.max(8, Math.min(window.innerHeight - rect.height - 8, event.clientY));
    dom.menu.style.left = `${x}px`;
    dom.menu.style.top = `${y}px`;
  }

  function renderRenameRow(path) {
    const wrap = document.createElement('div');
    wrap.className = 'files-row editing';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'files-rename-input';
    input.value = path;
    input.spellcheck = false;
    input.setAttribute('aria-label', `Rename ${path}`);
    let finished = false;
    const finish = async (commit) => {
      if (finished) return;
      finished = true;
      const next = input.value.trim();
      state.renaming = null;
      if (commit && next && next !== path) await commitRename(path, next);
      else renderList();
    };
    input.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter') {
        event.preventDefault();
        finish(true).catch(() => {});
      } else if (event.key === 'Escape') {
        event.preventDefault();
        finish(false).catch(() => {});
      }
    });
    input.addEventListener('click', (event) => event.stopPropagation());
    input.addEventListener('blur', () => {
      if (state.renaming === path) finish(true).catch(() => {});
    });
    wrap.appendChild(input);
    return { wrap, input };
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
      if (state.renaming === path) {
        const { wrap, input } = renderRenameRow(path);
        dom.list.appendChild(wrap);
        requestAnimationFrame(() => {
          if (!input.isConnected) return;
          input.focus();
          const slash = input.value.lastIndexOf('/');
          input.setSelectionRange(slash + 1, input.value.length);
        });
        continue;
      }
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
      row.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (state.selected !== path) selectFile(path, { force: true }).catch(() => {});
        showFileMenu(event, path);
      });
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
    state.highlight = null;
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

  function renderTextDocument(text, { editable = false, language = 'plain' } = {}) {
    if (!dom.content) return;
    dom.content.className = editable ? 'files-content editing' : 'files-content';
    dom.content.replaceChildren();
    if (editable) {
      const wrap = document.createElement('div');
      wrap.className = 'files-editor-wrap';
      const pre = document.createElement('pre');
      pre.className = 'files-highlight';
      pre.setAttribute('aria-hidden', 'true');
      const code = document.createElement('code');
      code.innerHTML = highlightSource(text, language);
      pre.appendChild(code);
      const textarea = document.createElement('textarea');
      textarea.className = 'files-editor';
      textarea.spellcheck = false;
      textarea.wrap = 'off';
      textarea.value = text;
      textarea.setAttribute('aria-label', `Edit ${state.selected}`);
      const syncScroll = () => {
        pre.scrollTop = textarea.scrollTop;
        pre.scrollLeft = textarea.scrollLeft;
      };
      textarea.addEventListener('scroll', syncScroll);
      textarea.addEventListener('input', () => {
        state.text = textarea.value;
        state.dirty = state.text !== state.loadedText;
        if (state.dirty) drafts.set(state.selected, state.text);
        else drafts.delete(state.selected);
        code.innerHTML = highlightSource(state.text, language);
        syncScroll();
        updateButtons();
        setStatus(state.dirty ? 'unsaved changes' : '');
      });
      textarea.addEventListener('keydown', (event) => {
        if (event.key === 'Tab') {
          event.preventDefault();
          const start = textarea.selectionStart;
          const end = textarea.selectionEnd;
          textarea.setRangeText('  ', start, end, 'end');
          textarea.dispatchEvent(new Event('input', { bubbles: true }));
          return;
        }
        if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
          event.preventDefault();
          const start = textarea.selectionStart;
          const end = textarea.selectionEnd;
          const before = textarea.value.slice(0, start);
          const line = before.slice(before.lastIndexOf('\n') + 1);
          let indent = /^[ \t]*/.exec(line)?.[0] || '';
          if (/[{[(\]]\s*$/.test(line)) indent += '  ';
          textarea.setRangeText(`\n${indent}`, start, end, 'end');
          textarea.dispatchEvent(new Event('input', { bubbles: true }));
        }
      });
      wrap.append(pre, textarea);
      dom.content.appendChild(wrap);
      state.textarea = textarea;
      state.highlight = code;
      syncScroll();
    } else {
      state.textarea = null;
      state.highlight = null;
      const pre = document.createElement('pre');
      pre.className = 'files-code';
      pre.innerHTML = highlightSource(text, language);
      dom.content.appendChild(pre);
    }
  }

  function renderSvg() {
    if (!dom.content || !state.selected) return;
    if (state.sourceMode) {
      renderTextDocument(state.text, { editable: false, language: 'markup' });
      return;
    }
    revokeImage();
    const url = URL.createObjectURL(new Blob([state.bytes], { type: 'image/svg+xml' }));
    state.imageUrl = url;
    dom.content.className = 'files-content';
    dom.content.replaceChildren(createImage(url, state.selected));
    state.textarea = null;
    state.highlight = null;
  }

  async function selectFile(path, { force = false } = {}) {
    if (!path) return;
    if (!force && state.selected === path && !state.dirty) return;
    if (state.dirty && state.selected && state.selected !== path) {
      drafts.set(state.selected, state.textarea?.value ?? state.text);
    }
    menuClose();
    if (state.renaming && state.renaming !== path) state.renaming = null;
    const token = ++state.token;
    revokeImage();
    state.selected = path;
    state.sourceMode = false;
    state.isScript = isEditableScript(path);
    state.isSvg = false;
    state.isImage = false;
    state.textarea = null;
    state.highlight = null;
    state.language = languageForPath(path);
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
      renderTextDocument(state.text, { editable: true, language: 'js' });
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
      state.highlight = null;
      setStatus('');
      return;
    }
    if (TEXT_EXTENSIONS.has(ext)) {
      let text = new TextDecoder().decode(displayBytes);
      if (ext === 'json') {
        try { text = JSON.stringify(JSON.parse(text), null, 2); } catch { /* show raw */ }
      }
      state.text = text;
      renderTextDocument(text, { editable: false, language: languageForPath(path) });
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
    state.highlight = null;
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

  async function setEntryFor(path) {
    if (!isEditableScript(path)) return false;
    try {
      await host.setEntry(path);
      state.entry = host.getEntry?.() || path;
      updateButtons();
      renderList();
      updateSubtitle();
      setStatus(`${path} is the script entry`);
      return true;
    } catch (error) {
      setStatus(`could not set entry: ${error?.message || error}`, { error: true });
      return false;
    }
  }

  async function setEntry() {
    return setEntryFor(state.selected);
  }

  async function importFiles(fileList) {
    const files = [...(fileList || [])];
    if (!files.length) return [];
    try {
      const imported = await host.importFiles(files);
      await refresh({ preserve: false });
      if (imported[0] && state.files.includes(imported[0])) {
        await selectFile(imported[0], { force: true });
      } else if (!state.selected && state.files.length) {
        await selectFile(state.files[0], { force: true });
      }
      setStatus(imported.length
        ? `imported ${imported.join(', ')}`
        : 'no files imported');
      return imported;
    } catch (error) {
      setStatus(`import failed: ${error?.message || error}`, { error: true });
      return [];
    }
  }

  async function duplicateFile(path) {
    try {
      const copy = await host.duplicate(path);
      await refresh({ preserve: false });
      if (copy && state.files.includes(copy)) await selectFile(copy, { force: true });
      setStatus(`duplicated ${path}`);
      return copy;
    } catch (error) {
      setStatus(`duplicate failed: ${error?.message || error}`, { error: true });
      return null;
    }
  }

  async function downloadFile(path) {
    try {
      const bytes = await host.readFile(path);
      const ext = extensionOf(path);
      const blob = new Blob([bytes], { type: MIME_BY_EXTENSION[ext] || 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = String(path).split('/').pop() || 'file';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 100);
      setStatus(`downloaded ${path}`);
      return true;
    } catch (error) {
      setStatus(`download failed: ${error?.message || error}`, { error: true });
      return false;
    }
  }

  async function deleteFile(path) {
    if (path !== 'scene.json' && typeof window.confirm === 'function'
      && !window.confirm(`Delete ${path}?`)) return false;
    try {
      await host.delete(path);
      drafts.delete(path);
      if (state.selected === path) {
        state.selected = null;
        state.dirty = false;
        state.textarea = null;
      }
      await refresh({ preserve: false });
      const next = state.files.includes(state.entry) ? state.entry : (state.files[0] || null);
      if (next) await selectFile(next, { force: true });
      else renderEmpty('No files in this project yet');
      setStatus(`deleted ${path}`);
      return true;
    } catch (error) {
      setStatus(`delete failed: ${error?.message || error}`, { error: true });
      return false;
    }
  }

  function beginRename(path) {
    state.renaming = path;
    menuClose();
    renderList();
  }

  async function commitRename(path, nextPath) {
    try {
      const renamed = await host.rename(path, nextPath);
      if (drafts.has(path)) {
        const draft = drafts.get(path);
        drafts.delete(path);
        drafts.set(renamed, draft);
      }
      if (state.selected === path) state.selected = renamed;
      state.renaming = null;
      await refresh({ preserve: true });
      if (state.selected === renamed) await selectFile(renamed, { force: true });
      setStatus(`renamed to ${renamed}`);
      return renamed;
    } catch (error) {
      state.renaming = null;
      renderList();
      setStatus(`rename failed: ${error?.message || error}`, { error: true });
      return null;
    }
  }

  async function open(path = null) {
    state.open = true;
    state.renaming = null;
    menuClose();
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
    menuClose();
    state.open = false;
    state.renaming = null;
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
    menuClose();
    refresh({ preserve: true }).catch(() => {});
  });
  dom.newScript?.addEventListener('click', () => { menuClose(); newScript().catch(() => {}); });
  dom.import?.addEventListener('click', () => { menuClose(); dom.importInput?.click(); });
  dom.importInput?.addEventListener('change', () => {
    const files = [...(dom.importInput.files || [])];
    dom.importInput.value = '';
    if (files.length) importFiles(files).catch(() => {});
  });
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
  document.addEventListener('pointerdown', (event) => {
    if (state.menuPath && dom.menu && !dom.menu.hidden && !dom.menu.contains(event.target)) menuClose();
  }, true);
  document.addEventListener('keydown', (event) => {
    if (!state.open) return;
    if (event.key === 'Escape') {
      if (state.menuPath) {
        event.preventDefault();
        event.stopPropagation();
        menuClose();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === 'F2' && state.selected && !state.renaming
      && !['INPUT', 'TEXTAREA'].includes(event.target?.tagName)) {
      event.preventDefault();
      event.stopPropagation();
      beginRename(state.selected);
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
    rename: async (path, nextPath) => { const renamed = await commitRename(path, nextPath); return { renamed, ...api.state() }; },
    duplicate: async (path) => { const copy = await duplicateFile(path); return { copy, ...api.state() }; },
    delete: async (path, { confirm = true } = {}) => {
      if (confirm) return { ok: await deleteFile(path), ...api.state() };
      try {
        await host.delete(path);
        drafts.delete(path);
        if (state.selected === path) state.selected = null;
        await refresh({ preserve: false });
        const next = state.files.includes(state.entry) ? state.entry : (state.files[0] || null);
        if (next) await selectFile(next, { force: true });
        else renderEmpty('No files in this project yet');
        setStatus(`deleted ${path}`);
        return { ok: true, ...api.state() };
      } catch (error) {
        setStatus(`delete failed: ${error?.message || error}`, { error: true });
        return { ok: false, ...api.state() };
      }
    },
    importFiles: importFiles,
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
        renaming: state.renaming,
        highlighted: Boolean(state.highlight?.querySelector?.('span')),
      };
    },
  };
  return api;
}
