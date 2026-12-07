// A small CSS engine: declaration parsing, selector matching, and cascade.
//
// Scope is deliberately "what actually appears in SVG documents": type,
// class, id, universal and compound selectors, descendant and child
// combinators, comma-separated lists, and `!important`. At-rules and
// pseudo-classes are recognised and skipped rather than treated as errors,
// because a stylesheet that fails to parse wholesale is worse than one that
// ignores a rule.

/** Split a declaration block into ordered [property, value, important] triples. */
export function parseDeclarations(text) {
  const out = [];
  if (!text) return out;
  let depth = 0;
  let quote = 0;
  let start = 0;
  const push = (chunk) => {
    const at = chunk.indexOf(':');
    if (at === -1) return;
    const prop = chunk.slice(0, at).trim().toLowerCase();
    let value = chunk.slice(at + 1).trim();
    if (!prop || !value) return;
    let important = false;
    if (/!\s*important\s*$/i.test(value)) {
      important = true;
      value = value.replace(/!\s*important\s*$/i, '').trim();
    }
    out.push([prop, value, important]);
  };
  const s = String(text);
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) { if (c === quote) quote = 0; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '(') { depth++; continue; }
    if (c === ')') { depth = Math.max(0, depth - 1); continue; }
    if (c === ';' && depth === 0) { push(s.slice(start, i)); start = i + 1; }
  }
  push(s.slice(start));
  return out;
}

/** Flatten shorthand properties into their longhands. */
export function expandShorthand(prop, value) {
  switch (prop) {
    case 'font': {
      // font: [style] [variant] [weight] [stretch] size[/line-height] family
      const m = /^\s*(.*?)\s*((?:\d*\.?\d+)(?:px|pt|pc|mm|cm|in|em|ex|%|rem)?)\s*(?:\/\s*[^\s]+)?\s+(.*)$/i.exec(value);
      if (!m) return [[prop, value]];
      const before = m[1].trim();
      const size = m[2].trim();
      const family = m[3].trim();
      const out = [['font-size', size], ['font-family', family]];
      for (const token of before.split(/\s+/)) {
        if (!token) continue;
        if (/^(italic|oblique|normal)$/i.test(token)) out.push(['font-style', token]);
        else if (/^(small-caps|normal)$/i.test(token)) out.push(['font-variant', token]);
        else if (/^(bold|bolder|lighter|[1-9]00)$/i.test(token)) out.push(['font-weight', token]);
        else if (/^(ultra-condensed|extra-condensed|condensed|semi-condensed|normal|semi-expanded|expanded|extra-expanded|ultra-expanded)$/i.test(token)) out.push(['font-stretch', token]);
      }
      return out;
    }
    case 'marker': {
      const parts = value.trim().split(/\s+/);
      if (parts.length === 1) {
        return [['marker-start', parts[0]], ['marker-mid', parts[0]], ['marker-end', parts[0]]];
      }
      return [['marker-start', parts[0]], ['marker-mid', parts[1]], ['marker-end', parts[2] ?? parts[1]]];
    }
    case 'stroke': {
      // `stroke` is a paint in SVG but a shorthand for dashes in CSS; SVG wins.
      return [[prop, value]];
    }
    case 'text-decoration': {
      return [['text-decoration-line', value]];
    }
    default:
      return [[prop, value]];
  }
}

/** Parse a stylesheet's rules, ignoring at-rules. */
export function parseStylesheet(text) {
  const rules = [];
  if (!text) return rules;
  const s = stripComments(String(text));
  let i = 0;
  const n = s.length;
  while (i < n) {
    const open = s.indexOf('{', i);
    if (open === -1) break;
    let selectorText = s.slice(i, open).trim();
    // Find the matching close brace, tracking nesting for @media blocks.
    let depth = 1;
    let j = open + 1;
    while (j < n && depth > 0) {
      if (s[j] === '{') depth++;
      else if (s[j] === '}') depth--;
      j++;
    }
    const body = s.slice(open + 1, j - 1);
    i = j;
    if (!selectorText || selectorText[0] === '@') {
      // Recurse into the body of grouping at-rules, drop the rest.
      if (/^@(media|supports|layer|container)\b/i.test(selectorText)) {
        for (const nested of parseStylesheet(body)) rules.push(nested);
      }
      continue;
    }
    const declarations = parseDeclarations(body);
    for (const selector of splitSelectorList(selectorText)) {
      const parsed = parseSelector(selector);
      if (parsed) rules.push({ selector: parsed, declarations, source: selector });
    }
  }
  return rules;
}

function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '');
}

function splitSelectorList(text) {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) { out.push(text.slice(start, i).trim()); start = i + 1; }
  }
  out.push(text.slice(start).trim());
  return out.filter(Boolean);
}

/**
 * Parse one complex selector into a list of compounds with combinators.
 * Returns null when the selector uses a feature we intentionally ignore
 * (pseudo-elements), so the rule can be dropped instead of mis-applied.
 */
export function parseSelector(text) {
  const s = text.trim();
  if (!s || s.indexOf('::') !== -1) return null;
  const tokens = [];
  let buffer = '';
  let pendingCombinator = null;
  const flush = () => {
    const compound = parseCompound(buffer);
    if (compound) tokens.push({ combinator: pendingCombinator, compound });
    pendingCombinator = null;
    buffer = '';
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '>' || c === '+' || c === '~') {
      flush();
      pendingCombinator = c;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\n') {
      if (buffer) { flush(); pendingCombinator = pendingCombinator ?? ' '; }
      continue;
    }
    buffer += c;
  }
  flush();
  if (!tokens.length) return null;
  if (tokens[0].combinator) tokens[0].combinator = null;
  return tokens;
}

function parseCompound(text) {
  if (!text) return null;
  const kind = { tag: null, ids: [], classes: [], pseudo: [] };
  const re = /([#.]?)([A-Za-z0-9_-]+|[*])|:([A-Za-z-]+)(?:\([^)]*\))?/g;
  let m;
  let consumed = 0;
  while ((m = re.exec(text)) !== null) {
    consumed = re.lastIndex;
    if (m[3]) { kind.pseudo.push(m[3]); continue; }
    const sigil = m[1];
    const name = m[2];
    if (sigil === '#') kind.ids.push(name);
    else if (sigil === '.') kind.classes.push(name);
    else if (name === '*') { /* universal: matches anything */ }
    else kind.tag = name.toLowerCase();
  }
  if (consumed !== text.length && text[consumed] !== undefined) {
    // Trailing attribute selector or other unsupported syntax: ignore the rule.
    if (/[[]/.test(text)) return null;
  }
  return kind;
}

/** Specificity as [ids, classes, tags]. */
function specificity(compound) {
  return [compound.ids.length, compound.classes.length + compound.pseudo.length, compound.tag ? 1 : 0];
}

export function compareSpecificity(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

function matchesCompound(compound, node, ancestors) {
  if (compound.tag && compound.tag !== node.local) return false;
  if (compound.ids.length) {
    const id = node.attrs.id;
    if (!id) return false;
    for (const want of compound.ids) if (id !== want) return false;
  }
  if (compound.classes.length) {
    const classes = node.classes;
    if (!classes || !classes.length) return false;
    for (const want of compound.classes) if (!classes.includes(want)) return false;
  }
  for (const pseudo of compound.pseudo) {
    if (pseudo === 'root') {
      if (node.parentKind !== 'document') return false;
    } else if (pseudo === 'first-child') {
      if (node.index !== 0) return false;
    } else if (pseudo === 'last-child') {
      if (node.index !== node.siblingCount - 1) return false;
    } else if (pseudo === 'nth-child' || pseudo === 'not' || pseudo === 'is' || pseudo === 'where') {
      // Not evaluated: dropping the rule is safer than matching everything.
      return false;
    }
  }
  return true;
}

/** Does a parsed selector match this node? `ancestors` is nearest-last-exclusive. */
export function matchesSelector(selector, node, ancestors) {
  let idx = selector.length - 1;
  if (!matchesCompound(selector[idx].compound, node, ancestors)) return false;
  let ancestorPos = ancestors.length - 1;
  idx--;
  while (idx >= 0) {
    const { combinator } = selector[idx + 1];
    const target = selector[idx];
    if (combinator === '>') {
      if (ancestorPos < 0) return false;
      if (!matchesCompound(target.compound, ancestors[ancestorPos], ancestors.slice(0, ancestorPos))) return false;
      ancestorPos--;
      idx--;
      continue;
    }
    if (combinator === ' ') {
      let found = false;
      while (ancestorPos >= 0) {
        if (matchesCompound(target.compound, ancestors[ancestorPos], ancestors.slice(0, ancestorPos))) {
          found = true;
          ancestorPos--;
          break;
        }
        ancestorPos--;
      }
      if (!found) return false;
      idx--;
      continue;
    }
    // Sibling combinators are not modelled (SVG has almost none); fail closed.
    return false;
  }
  return true;
}

/**
 * Build a matcher for a stylesheet: (node, ancestors) -> ordered declarations.
 * Rules are pre-sorted by specificity so the caller can apply them in order.
 */
export function createStyleIndex(stylesheetText) {
  const rules = parseStylesheet(stylesheetText).map((rule) => ({
    selector: rule.selector,
    declarations: rule.declarations,
    specificity: specificity(rule.selector[rule.selector.length - 1].compound),
    order: 0,
  }));
  rules.forEach((rule, i) => { rule.order = i; });
  // Stable sort: lower specificity first, later rules win ties.
  rules.sort((a, b) => compareSpecificity(a.specificity, b.specificity) || a.order - b.order);
  return {
    rules,
    /** Ordered declarations for a node. */
    match(node, ancestors) {
      const out = [];
      if (!rules.length) return out;
      for (const rule of rules) {
        if (matchesSelector(rule.selector, node, ancestors)) {
          for (const decl of rule.declarations) out.push(decl);
        }
      }
      return out;
    },
  };
}
