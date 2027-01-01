import { demos, categories } from './catalog.js';

const grid = document.getElementById('demo-grid');
const filtersEl = document.getElementById('filters');
const resultCount = document.getElementById('result-count');
const introNote = document.getElementById('intro-note');
const emptyEl = document.getElementById('demo-empty');

const backdrop = document.getElementById('source-backdrop');
const dialog = document.getElementById('source-dialog');
const sourceTitle = document.getElementById('source-title');
const sourceSubtitle = document.getElementById('source-subtitle');
const sourceEditor = document.getElementById('source-editor');
const sourceLaunch = document.getElementById('source-launch');
const sourceClose = document.getElementById('source-close');
const sourceFiles = document.getElementById('source-files');
const sourceCode = document.getElementById('source-code');
const sourceCodeWrap = document.getElementById('source-code-wrap');
const sourcePath = document.getElementById('source-path');
const sourceSize = document.getElementById('source-size');
const sourceCopy = document.getElementById('source-copy');
const sourceRaw = document.getElementById('source-raw');

const ICONS = {
  play: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M5.2 3.7v8.6L12.3 8z"/></svg>',
  arrow: '<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7h8M7.5 4 10.5 7 7.5 10"/></svg>',
  source: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.4 4.2 1.8 8l3.6 3.8M10.6 4.2 14.2 8l-3.6 3.8M9.1 3.2 6.9 12.8"/></svg>',
  file: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" aria-hidden="true"><path d="M4 1.9h5l3 3v9.2H4z"/><path d="M9 1.9v3h3"/></svg>',
};

const sourceCache = new Map();
let currentDemo = null;
let currentFile = null;
let currentText = '';
let requestToken = 0;
let copyTimer = 0;
let lastTrigger = null;

function element(tag, className = '', text = null) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function icon(name) {
  const span = element('span');
  span.innerHTML = ICONS[name] || '';
  return span.firstElementChild || span;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);
}

function highlightJsonLine(line) {
  const pattern = /("(?:\\.|[^"\\])*")(\s*:)?|\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/g;
  let output = '';
  let last = 0;
  for (const match of line.matchAll(pattern)) {
    output += escapeHtml(line.slice(last, match.index));
    if (match[1]) {
      if (match[2]) {
        output += `<span class="tok-key">${escapeHtml(match[1])}</span><span class="tok-punct">${escapeHtml(match[2])}</span>`;
      } else {
        output += `<span class="tok-string">${escapeHtml(match[1])}</span>`;
      }
    } else if (/^(?:true|false|null)$/.test(match[0])) {
      output += `<span class="tok-keyword">${match[0]}</span>`;
    } else {
      output += `<span class="tok-number">${match[0]}</span>`;
    }
    last = match.index + match[0].length;
  }
  return output + escapeHtml(line.slice(last));
}

function highlightXmlLine(line) {
  const pattern = /<!--[\s\S]*?-->|<\/?[A-Za-z][\w:.-]*|\/?>|[A-Za-z_:][\w:.-]*(?=\s*=)|"[^"]*"|'[^']*'/g;
  let output = '';
  let last = 0;
  for (const match of line.matchAll(pattern)) {
    output += escapeHtml(line.slice(last, match.index));
    const token = match[0];
    if (token.startsWith('<!--')) {
      output += `<span class="tok-comment">${escapeHtml(token)}</span>`;
    } else if (token.startsWith('<')) {
      output += `<span class="tok-tag">${escapeHtml(token)}</span>`;
    } else if (token === '>' || token === '/>') {
      output += `<span class="tok-punct">${escapeHtml(token)}</span>`;
    } else if (token.startsWith('"') || token.startsWith("'")) {
      output += `<span class="tok-string">${escapeHtml(token)}</span>`;
    } else {
      output += `<span class="tok-attr">${escapeHtml(token)}</span>`;
    }
    last = match.index + token.length;
  }
  return output + escapeHtml(line.slice(last));
}

function renderCode(text, language) {
  const normalized = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  const lines = normalized.split('\n');
  const html = lines.map((line, index) => {
    const highlighted = language === 'json'
      ? highlightJsonLine(line)
      : language === 'xml'
        ? highlightXmlLine(line)
        : escapeHtml(line);
    return `<span class="code-line"><span class="line-num">${index + 1}</span><span class="line-text">${highlighted}</span></span>`;
  }).join('');
  sourceCode.innerHTML = html;
}

function fileUrl(entry) {
  return new URL(entry.path, document.baseURI).href;
}

function findFile(demo, wanted) {
  if (!wanted) return demo.source[0];
  const raw = String(wanted);
  return demo.source.find((entry) => (
    entry.label === raw
    || entry.path === raw
    || raw.endsWith(`/${entry.label}`)
    || raw.endsWith(`/${entry.path.replace(/^\.\//, '')}`)
  )) || demo.source[0];
}

function syncUrl(sourceId = null, fileLabel = null, category = null) {
  const url = new URL(window.location.href);
  if (sourceId) {
    url.searchParams.set('source', sourceId);
    if (fileLabel) url.searchParams.set('file', fileLabel);
  } else if (sourceId === null && !backdrop.hidden) {
    url.searchParams.delete('source');
    url.searchParams.delete('file');
  }
  if (category) {
    if (category === 'All') url.searchParams.delete('category');
    else url.searchParams.set('category', category.toLowerCase());
  }
  window.history.replaceState(null, '', url);
}

function buildCard(demo, index) {
  const card = element('article', 'demo-card');
  card.dataset.id = demo.id;
  card.style.setProperty('--card-accent', demo.accent);

  const preview = element('div', 'demo-preview');
  const image = element('img');
  image.src = demo.thumb;
  image.alt = `${demo.title} preview`;
  image.width = 1200;
  image.height = 750;
  image.decoding = 'async';
  image.loading = 'eager';
  image.fetchPriority = index === 0 ? 'high' : 'auto';
  preview.append(image, element('span', 'demo-badge', demo.badge));

  const body = element('div', 'demo-body');
  const title = element('h2', 'demo-title', demo.title);
  const description = element('p', 'demo-desc', demo.description);
  const tags = element('ul', 'demo-tags');
  for (const tag of demo.tags) tags.append(element('li', 'demo-tag', tag));

  const actions = element('div', 'demo-actions');
  const launch = element('a', 'demo-launch');
  launch.href = demo.launch;
  launch.dataset.action = 'launch';
  launch.append(icon(demo.play ? 'play' : 'arrow'), element('span', '', demo.launchLabel));

  const source = element('button', 'demo-source');
  source.type = 'button';
  source.dataset.source = demo.id;
  source.setAttribute('aria-haspopup', 'dialog');
  source.setAttribute('aria-label', `View ${demo.title} source code`);
  source.append(icon('source'), element('span', '', 'Source'));

  actions.append(launch, source);
  body.append(title, description, tags, actions);
  card.append(preview, body);
  return card;
}

function applyFilter(category, { sync = true } = {}) {
  const next = categories.includes(category) ? category : 'All';
  for (const button of filtersEl.querySelectorAll('.filter-btn')) {
    button.setAttribute('aria-pressed', String(button.dataset.category === next));
  }
  let visible = 0;
  for (const card of grid.children) {
    const demo = demos.find((entry) => entry.id === card.dataset.id);
    const show = next === 'All' || demo.filters.includes(next);
    card.hidden = !show;
    if (show) visible += 1;
  }
  resultCount.textContent = `${visible} ${visible === 1 ? 'project' : 'projects'}`;
  emptyEl.hidden = visible > 0;
  if (sync) syncUrl(null, null, next);
}

function renderFilters() {
  for (const category of categories) {
    const button = element('button', 'filter-btn');
    button.type = 'button';
    button.dataset.category = category;
    const count = category === 'All'
      ? demos.length
      : demos.filter((demo) => demo.filters.includes(category)).length;
    button.append(document.createTextNode(category), element('span', 'filter-count', String(count)));
    button.setAttribute('aria-pressed', String(category === 'All'));
    filtersEl.append(button);
  }
  filtersEl.addEventListener('click', (event) => {
    const button = event.target.closest('.filter-btn');
    if (button) applyFilter(button.dataset.category);
  });
}

function markActiveFile(entry) {
  for (const button of sourceFiles.querySelectorAll('.source-file')) {
    const active = button.dataset.label === entry.label;
    button.classList.toggle('active', active);
    if (active) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
}

async function loadSourceFile(entry) {
  const demo = currentDemo;
  if (!demo) return;
  currentFile = entry;
  currentText = '';
  markActiveFile(entry);
  sourcePath.textContent = `${demo.id}/${entry.label}`;
  sourceSize.textContent = 'loading…';
  sourceCopy.disabled = true;
  sourceCopy.textContent = 'Copy';
  sourceRaw.href = fileUrl(entry);
  sourceCodeWrap.scrollTop = 0;
  sourceCodeWrap.scrollLeft = 0;
  const token = ++requestToken;

  try {
    const url = fileUrl(entry);
    let text = sourceCache.get(url);
    if (text == null) {
      sourceCode.innerHTML = '<span class="source-message">Loading source…</span>';
      const response = await fetch(url, { cache: 'no-store' });
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
      text = await response.text();
      sourceCache.set(url, text);
    }
    if (token !== requestToken) return;
    currentText = text;
    renderCode(text, entry.language);
    sourceSize.textContent = formatBytes(new Blob([text]).size);
    sourceCopy.disabled = false;
    syncUrl(demo.id, entry.label);
  } catch (error) {
    if (token !== requestToken) return;
    sourceSize.textContent = '';
    sourceCode.innerHTML = `<span class="source-message error">Could not load ${escapeHtml(entry.label)}: ${escapeHtml(error.message || String(error))}</span>`;
  }
}

function renderSourceFiles(demo, wantedFile) {
  sourceFiles.replaceChildren();
  const active = findFile(demo, wantedFile);
  for (const entry of demo.source) {
    const button = element('button', 'source-file');
    button.type = 'button';
    button.dataset.label = entry.label;
    button.append(icon('file'), element('span', '', entry.label));
    button.addEventListener('click', () => {
      if (currentFile?.label === entry.label) return;
      loadSourceFile(entry);
    });
    sourceFiles.append(button);
  }
  return active;
}

function openSource(id, wantedFile = null, trigger = null) {
  const demo = demos.find((entry) => entry.id === id);
  if (!demo) return;
  currentDemo = demo;
  currentFile = null;
  currentText = '';
  lastTrigger = trigger || document.activeElement;
  sourceTitle.textContent = demo.title;
  sourceSubtitle.textContent = `Source · ${demo.source.length} ${demo.source.length === 1 ? 'file' : 'files'}`;
  sourceEditor.href = demo.editor;
  sourceLaunch.href = demo.launch;
  sourceLaunch.textContent = demo.launchLabel;
  const active = renderSourceFiles(demo, wantedFile);
  backdrop.hidden = false;
  document.body.classList.add('modal-open');
  loadSourceFile(active);
  requestAnimationFrame(() => dialog.focus());
}

function closeSource({ restoreFocus = true } = {}) {
  if (backdrop.hidden) return;
  backdrop.hidden = true;
  document.body.classList.remove('modal-open');
  currentDemo = null;
  currentFile = null;
  currentText = '';
  requestToken += 1;
  const url = new URL(window.location.href);
  url.searchParams.delete('source');
  url.searchParams.delete('file');
  window.history.replaceState(null, '', url);
  if (restoreFocus && lastTrigger instanceof HTMLElement) lastTrigger.focus();
}

function trapFocus(event) {
  const focusable = [...dialog.querySelectorAll('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])')]
    .filter((node) => !node.hidden && node.offsetParent !== null);
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    const copied = document.execCommand('copy');
    area.remove();
    return copied;
  } catch {
    return false;
  }
}

sourceCopy.addEventListener('click', async () => {
  if (!currentText) return;
  const copied = await copyText(currentText);
  sourceCopy.textContent = copied ? 'Copied' : 'Copy failed';
  clearTimeout(copyTimer);
  copyTimer = window.setTimeout(() => {
    sourceCopy.textContent = 'Copy';
  }, 1500);
});

sourceClose.addEventListener('click', () => closeSource());
backdrop.addEventListener('click', (event) => {
  if (event.target === backdrop) closeSource();
});
dialog.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    event.preventDefault();
    closeSource();
  } else if (event.key === 'Tab') {
    trapFocus(event);
  }
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !backdrop.hidden) {
    event.preventDefault();
    closeSource();
  }
});

grid.addEventListener('click', (event) => {
  const button = event.target.closest('.demo-source');
  if (!button) return;
  openSource(button.dataset.source, null, button);
});

renderFilters();
introNote.textContent = 'Scene JSON + SVG assets';
demos.forEach((demo, index) => grid.append(buildCard(demo, index)));

const initial = new URLSearchParams(window.location.search);
const requestedCategory = categories.find((entry) => (
  entry.toLowerCase() === String(initial.get('category') || '').toLowerCase()
));
applyFilter(requestedCategory || 'All', { sync: false });
if (initial.get('source')) openSource(initial.get('source'), initial.get('file'));
