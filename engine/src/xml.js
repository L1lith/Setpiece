// Tolerant XML reader for SVG documents.
//
// SVG in the wild, and Inkscape output in particular, is not tidy XML: it
// carries a DOCTYPE with dozens of internal entity declarations, uses
// namespace prefixes that many writers forget to declare, and contains
// self-closing root elements. This reader therefore recovers rather than
// rejects: unknown entities stay verbatim, unclosed elements are closed by
// their end tag, and mismatched tags pop to the nearest matching ancestor.
//
// The output is a plain node tree so every later stage can stay functional:
//   { kind: 'element', name, attrs, children, text }
//   { kind: 'text', value }

const PREDEFINED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const ENTITY_RE = /&(#[0-9]+|#x[0-9a-fA-F]+|[A-Za-z_][\w.:-]*);/g;

const isSpace = (c) => c === 0x20 || c === 0x0a || c === 0x09 || c === 0x0d;

/** Decode character references and the document's own declared entities. */
export function decodeEntities(value, entities) {
  if (value.indexOf('&') === -1) return value;
  return value.replace(ENTITY_RE, (match, body) => {
    if (body.charCodeAt(0) === 35 /* # */) {
      const code = body[1] === 'x' || body[1] === 'X'
        ? Number.parseInt(body.slice(2), 16)
        : Number.parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return match;
      return String.fromCodePoint(code);
    }
    const declared = entities[body];
    if (declared !== undefined) return declared;
    const pre = PREDEFINED[body];
    return pre === undefined ? match : pre;
  });
}

function readDoctype(src, start) {
  // Returns { end, entities }. The internal subset may contain '>' inside
  // quoted entity values, so track quoting and bracket depth.
  const entities = Object.create(null);
  let i = start + 9; // past '<!DOCTYPE'
  let depth = 0;
  let quote = 0;
  const subsetStart = [];
  while (i < src.length) {
    const c = src.charCodeAt(i);
    if (quote) {
      if (c === quote) quote = 0;
      i++;
      continue;
    }
    if (c === 0x22 || c === 0x27) { quote = c; i++; continue; }
    if (c === 0x5b /* [ */) { depth++; subsetStart.push(i); i++; continue; }
    if (c === 0x5d /* ] */) { depth--; i++; continue; }
    if (c === 0x3e /* > */ && depth <= 0) { i++; break; }
    i++;
  }
  const text = src.slice(start, i);
  const entityDecl = /<!ENTITY\s+([A-Za-z_][\w.:-]*)\s+(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = entityDecl.exec(text)) !== null) {
    entities[m[1]] = decodeEntities(m[2] ?? m[3] ?? '', entities);
  }
  return { end: i, entities };
}

function readName(src, i) {
  let j = i;
  while (j < src.length) {
    const c = src.charCodeAt(j);
    const ok = (c >= 0x61 && c <= 0x7a) || (c >= 0x41 && c <= 0x5a) ||
      (c >= 0x30 && c <= 0x39) || c === 0x5f || c === 0x3a || c === 0x2d || c === 0x2e;
    if (!ok) break;
    j++;
  }
  return j;
}

/**
 * Parse an SVG-flavoured XML string.
 * @param {string} src
 * @returns {{ kind: 'document', children: any[] }}
 */
export function parseXml(src) {
  if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);
  const doc = { kind: 'document', children: [], attrs: Object.create(null) };
  const stack = [doc];
  const entities = Object.assign(Object.create(null), PREDEFINED);
  const push = (node) => {
    const parent = stack[stack.length - 1];
    parent.children.push(node);
    return node;
  };
  const addText = (raw) => {
    if (!raw) return;
    const value = decodeEntities(raw, entities);
    const last = stack[stack.length - 1].children;
    const prev = last[last.length - 1];
    if (prev && prev.kind === 'text') prev.value += value;
    else push({ kind: 'text', value });
  };

  let i = 0;
  const n = src.length;
  while (i < n) {
    const lt = src.indexOf('<', i);
    if (lt === -1) { addText(src.slice(i)); break; }
    if (lt > i) addText(src.slice(i, lt));
    i = lt;
    if (src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i + 4);
      i = end === -1 ? n : end + 3;
      continue;
    }
    if (src.startsWith('<![CDATA[', i)) {
      const end = src.indexOf(']]>', i + 9);
      const value = src.slice(i + 9, end === -1 ? n : end);
      push({ kind: 'text', value, cdata: true });
      i = end === -1 ? n : end + 3;
      continue;
    }
    if (src.substr(i, 9).toUpperCase() === '<!DOCTYPE') {
      const { end, entities: declared } = readDoctype(src, i);
      Object.assign(entities, declared);
      i = end;
      continue;
    }
    if (src.startsWith('<?', i)) {
      const end = src.indexOf('?>', i + 2);
      i = end === -1 ? n : end + 2;
      continue;
    }
    if (src[i + 1] === '!') { // <!ENTITY or other declaration outside a doctype
      const end = src.indexOf('>', i + 2);
      i = end === -1 ? n : end + 1;
      continue;
    }
    if (src[i + 1] === '/') {
      let end = src.indexOf('>', i + 2);
      if (end === -1) end = n;
      const name = src.slice(i + 2, end).trim();
      i = end + 1;
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].name === name) { stack.length = k; break; }
      }
      continue;
    }

    // Start (or empty) tag.
    i++;
    const nameEnd = readName(src, i);
    const name = src.slice(i, nameEnd);
    i = nameEnd;
    const attrs = Object.create(null);
    let selfClosing = false;
    while (i < n) {
      while (i < n && isSpace(src.charCodeAt(i))) i++;
      if (i >= n) break;
      if (src[i] === '>') { i++; break; }
      if (src[i] === '/' && src[i + 1] === '>') { selfClosing = true; i += 2; break; }
      const attrEnd = readName(src, i);
      if (attrEnd === i) { i++; continue; } // skip stray characters
      const attrName = src.slice(i, attrEnd);
      i = attrEnd;
      while (i < n && isSpace(src.charCodeAt(i))) i++;
      if (src[i] !== '=') { attrs[attrName] = ''; continue; }
      i++;
      while (i < n && isSpace(src.charCodeAt(i))) i++;
      const q = src[i];
      let value;
      if (q === '"' || q === "'") {
        const close = src.indexOf(q, i + 1);
        const stop = close === -1 ? n : close;
        value = src.slice(i + 1, stop);
        i = stop + 1;
      } else {
        let j = i;
        while (j < n && !isSpace(src.charCodeAt(j)) && src[j] !== '>' && src[j] !== '/') j++;
        value = src.slice(i, j);
        i = j;
      }
      attrs[attrName] = decodeEntities(value, entities);
    }
    const el = { kind: 'element', name, local: localName(name), attrs, children: [], text: null };
    push(el);
    if (!selfClosing) stack.push(el);
  }

  // Flatten the useful text of each element (direct text children only).
  const attach = (node) => {
    if (node.kind !== 'element') return;
    for (const child of node.children) attach(child);
    if (node.children.length && node.children.some((c) => c.kind === 'text')) {
      node.text = node.children.filter((c) => c.kind === 'text').map((c) => c.value).join('');
    }
  };
  for (const child of doc.children) attach(child);
  return doc;
}

/** Local part of a possibly namespace-prefixed name: `inkscape:label` -> `label`. */
export function localName(name) {
  const colon = name.indexOf(':');
  return colon === -1 ? name : name.slice(colon + 1);
}

/**
 * Attribute lookup that accepts either the exact stored key or any namespace
 * prefix for the same local name. Inkscape files mix `inkscape:label` and
 * `label` freely depending on how the file was produced.
 */
export function attr(attrs, name) {
  const direct = attrs[name];
  if (direct !== undefined) return direct;
  const colon = name.indexOf(':');
  const local = colon === -1 ? name : name.slice(colon + 1);
  for (const key in attrs) {
    const at = key.indexOf(':');
    if ((at === -1 ? key : key.slice(at + 1)) === local) {
      if (colon === -1 || key === name) return attrs[key];
    }
  }
  return undefined;
}

/** All attributes whose local name matches, as [key, value] pairs. */
export function attrsWithLocal(attrs, local) {
  const out = [];
  for (const key in attrs) {
    const at = key.indexOf(':');
    if ((at === -1 ? key : key.slice(at + 1)) === local) out.push([key, attrs[key]]);
  }
  return out;
}
