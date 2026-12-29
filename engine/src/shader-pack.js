// Minecraft OptiFine/Iris shader-pack reader and GLSL -> WebGL2 translator.
//
// A pack is a `shaders/` directory containing `program/*.glsl` libraries and
// per-dimension `.vsh` / `.fsh` wrappers. Those shaders target desktop
// OpenGL 2.1 / GLSL 1.20-1.30 and Iris' compatibility profile, so they cannot
// be handed to WebGL2 directly. This module resolves includes, evaluates the
// preprocessor's conditionals using Iris-style feature defines and rewrites
// the legacy fixed-function interface (gl_Vertex, gl_ModelViewMatrix,
// gl_FragData, texture2D, ...) into GLSL ES 3.00 with explicit attribute
// locations and fragment outputs. The renderer supplies the matching
// uniforms and textures.
//
// No zip decoding lives here: the browser importer extracts the archive with
// the vendored fflate and passes a normalized path -> byte map, keeping the
// engine zero-dependency and Node-testable.

const decoder = new TextDecoder();

const POSIX_NORMALIZE = (path) => {
  const parts = [];
  for (const part of String(path || '').replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
};

const dirnameOf = (path) => {
  const index = path.lastIndexOf('/');
  return index < 0 ? '' : path.slice(0, index);
};

const BASE_DEFINES = Object.freeze({
  MC_VERSION: '12108',
  MC_GL_VERSION: '460',
  MC_GL_RENDERER: '"ANGLE"',
  MC_RENDER_QUALITY: '1',
  MC_HAND_DEPTH: '0.5',
  MC_ANISOTROPIC_FILTERING: '0',
  IS_IRIS: '1',
  IRIS_VERSION: '10800',
  MC_RENDER_STAGE_NONE: '0',
  MC_RENDER_STAGE_SKY: '1',
  MC_RENDER_STAGE_SUNSET: '2',
  MC_RENDER_STAGE_SUNRISE: '3',
  MC_RENDER_STAGE_CUSTOM_SKY: '4',
  MC_RENDER_STAGE_SUN: '5',
  MC_RENDER_STAGE_MOON: '6',
  MC_RENDER_STAGE_STARS: '7',
  MC_RENDER_STAGE_VOID: '8',
  MC_RENDER_STAGE_TERRAIN_SOLID: '9',
  MC_RENDER_STAGE_TERRAIN_CUTOUT_MIPPED: '10',
  MC_RENDER_STAGE_TERRAIN_CUTOUT: '11',
  MC_RENDER_STAGE_ENTITIES: '12',
  MC_RENDER_STAGE_BLOCK_ENTITIES: '13',
  MC_RENDER_STAGE_DESTROY: '14',
  MC_RENDER_STAGE_OUTLINE: '15',
  MC_RENDER_STAGE_DEBUG: '16',
  MC_RENDER_STAGE_HAND_SOLID: '17',
  MC_RENDER_STAGE_TERRAIN_TRANSLUCENT: '18',
  MC_RENDER_STAGE_TRIPWIRE: '19',
  MC_RENDER_STAGE_PARTICLES: '20',
  MC_RENDER_STAGE_CLOUDS: '21',
  MC_RENDER_STAGE_RAIN_SNOW: '22',
  MC_RENDER_STAGE_WORLD_BORDER: '23',
  MC_RENDER_STAGE_HAND_TRANSLUCENT: '24',
});

const STAGE_ATTRS = `
layout(location = 0) in vec4 a_pack_vertex;
layout(location = 1) in vec3 a_pack_normal;
layout(location = 2) in vec4 a_pack_uv0;
layout(location = 3) in vec4 a_pack_uv1;
layout(location = 4) in vec4 a_pack_color;
layout(location = 5) in vec4 a_pack_entity;
layout(location = 6) in vec4 a_pack_miduv;
layout(location = 7) in vec4 a_pack_tangent;
`;

// Geometry input modes bind the backend's existing vertex buffers (voxel:
// position/normal/uv/color/bary/tile+flags; quad: position/uv; mesh:
// position/normal/uv/color). The legacy gl_* names become mutable globals that
// a small prologue fills at the top of main(), so a pack vertex shader can be
// linked without building a second copy of every mesh in the pack layout.
const PACK_LEGACY_GLOBALS = `
vec4 a_pack_vertex;
vec3 a_pack_normal;
vec4 a_pack_uv0;
vec4 a_pack_uv1;
vec4 a_pack_color;
vec4 a_pack_entity;
vec4 a_pack_miduv;
vec4 a_pack_tangent;
`;

// Iris/OptiFine map legacy gl_MultiTexCoord1 (lightmap) as
// (blockLight * 16 + 8) / 256, (skyLight * 16 + 8) / 256. The 15-level value
// is 248/256 = 0.96875.
const LIGHTMAP_FULL = '0.96875';

const INPUT_MODES = {
  fullscreen: {
    attrs: STAGE_ATTRS,
    vars: '',
    uniforms: '',
    prelude: '',
  },
  voxel: {
    attrs: `
layout(location = 0) in vec3 st_attr_pos;
layout(location = 1) in vec3 st_attr_normal;
layout(location = 2) in vec2 st_attr_uv;
layout(location = 3) in vec4 st_attr_color;
layout(location = 4) in vec2 st_attr_bary;
layout(location = 5) in vec2 st_attr_voxel;
${PACK_LEGACY_GLOBALS}`,
    vars: '',
    uniforms: `
uniform vec2 u_pack_atlas_grid;
`,
    prelude: `
  float packFlags = st_attr_voxel.y;
  float packTile = st_attr_voxel.x;
  float packTint = mod(floor(packFlags / 4.0), 2.0);
  float packBlockLevel = mod(floor(packFlags / 8.0), 16.0);
  float packEmission = mod(floor(packFlags / 128.0), 16.0);
  float packSkyLevel = mod(floor(packFlags / 524288.0), 16.0);
  float packMaterialCode = mod(floor(packFlags / 32768.0), 16.0);
  // Keep the raw (possibly greedy-merged, >1) voxel UV here. The fragment
  // shader's atlas helper wraps it per cell and selects the atlas layer; doing
  // fract() in the vertex shader collapses every integer cell corner to 0 and
  // made the whole block sample one texel of the atlas.
  st_packTile = packTile;
  vec3 packColor = packTile < -0.5 ? st_attr_color.rgb : (packTint > 0.5 ? st_attr_color.rgb : vec3(1.0));
  a_pack_vertex = vec4(st_attr_pos, 1.0);
  a_pack_normal = st_attr_normal;
  a_pack_color = vec4(packColor, 1.0);
  a_pack_uv0 = vec4(st_attr_uv, 0.0, 0.0);
  a_pack_uv1 = vec4(((max(packBlockLevel, packEmission) * 16.0 + 8.0) / 256.0), ((packSkyLevel * 16.0 + 8.0) / 256.0), 0.0, 0.0);
  float packEntity = 0.0;
  if (packMaterialCode == 4.0) packEntity = 15300.0;
  else if (packMaterialCode == 5.0) packEntity = 15800.0;
  else if (packMaterialCode == 1.0) packEntity = 10000.0;
  else if (packMaterialCode == 2.0) packEntity = 10500.0;
  else if (packMaterialCode == 3.0) packEntity = 15000.0;
  else if (packMaterialCode == 6.0) packEntity = 15900.0;
  else if (packMaterialCode == 7.0) packEntity = 20000.0;
  a_pack_entity = vec4(packEntity, 0.0, 0.0, 0.0);
  a_pack_miduv = a_pack_uv0;
  a_pack_tangent = vec4(1.0, 0.0, 0.0, 1.0);
`,
  },
  quad: {
    attrs: `
layout(location = 0) in vec2 st_attr_pos;
layout(location = 1) in vec2 st_attr_uv;
${PACK_LEGACY_GLOBALS}`,
    vars: '',
    uniforms: '',
    prelude: `
  a_pack_vertex = vec4(st_attr_pos, 0.0, 1.0);
  a_pack_normal = vec3(0.0, 0.0, 1.0);
  a_pack_color = vec4(1.0);
  a_pack_uv0 = vec4(st_attr_uv, 0.0, 0.0);
  a_pack_uv1 = vec4(0.0, ${LIGHTMAP_FULL}, 0.0, 0.0);
  a_pack_entity = vec4(0.0);
  a_pack_miduv = a_pack_uv0;
  a_pack_tangent = vec4(1.0, 0.0, 0.0, 1.0);
`,
  },
  mesh: {
    attrs: `
layout(location = 0) in vec3 st_attr_pos;
layout(location = 1) in vec3 st_attr_normal;
layout(location = 2) in vec2 st_attr_uv;
layout(location = 3) in vec4 st_attr_color;
${PACK_LEGACY_GLOBALS}`,
    vars: '',
    uniforms: '',
    prelude: `
  a_pack_vertex = vec4(st_attr_pos, 1.0);
  a_pack_normal = st_attr_normal;
  a_pack_color = st_attr_color;
  a_pack_uv0 = vec4(st_attr_uv, 0.0, 0.0);
  a_pack_uv1 = vec4(0.0, ${LIGHTMAP_FULL}, 0.0, 0.0);
  a_pack_entity = vec4(0.0);
  a_pack_miduv = a_pack_uv0;
  a_pack_tangent = vec4(1.0, 0.0, 0.0, 1.0);
`,
  },
};

const LEGACY_UNIFORMS = `
uniform mat4 st_ModelViewMatrix;
uniform mat4 st_ProjectionMatrix;
uniform mat4 st_ModelViewProjectionMatrix;
uniform mat3 st_NormalMatrix;
uniform mat4 st_TextureMatrix[3];
uniform float st_FogStart;
uniform float st_FogEnd;
uniform float st_FogDensity;
uniform float st_FogScale;
uniform vec4 st_FogColor;
`;

const FRAGMENT_OUTPUTS = (indices) => indices
  .map((index) => `layout(location = ${index}) out vec4 st_FragData${index};`)
  .join('\n');

const VERTEX_PREAMBLE = `
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DShadow;
precision highp sampler3D;
${STAGE_ATTRS}
${LEGACY_UNIFORMS}
vec4 st_ftransform() {
  return st_ProjectionMatrix * st_ModelViewMatrix * a_pack_vertex;
}
`;

const FRAGMENT_PREAMBLE = `
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DShadow;
precision highp sampler3D;
${LEGACY_UNIFORMS}
vec4 st_shadow2D(sampler2DShadow shadowTex, vec3 shadowCoord) {
  float value = texture(shadowTex, shadowCoord);
  return vec4(value, value, value, 1.0);
}
vec4 st_shadow2D(sampler2D shadowTex, vec3 shadowCoord) {
  float value = texture(shadowTex, shadowCoord.xy).r;
  return vec4(value, value, value, 1.0);
}
`;

function decodeText(bytes) {
  if (typeof bytes === 'string') return bytes;
  try {
    return decoder.decode(bytes || new Uint8Array());
  } catch {
    return '';
  }
}

function normalizeEntries(files) {
  const map = new Map();
  if (files instanceof Map) {
    for (const [path, value] of files) {
      map.set(POSIX_NORMALIZE(path), value instanceof Uint8Array ? value : new Uint8Array(value || []));
    }
  } else if (files && typeof files === 'object') {
    for (const [path, value] of Object.entries(files)) {
      map.set(POSIX_NORMALIZE(path), value instanceof Uint8Array ? value : new Uint8Array(value || []));
    }
  }
  return map;
}

/**
 * Locate the `shaders` directory inside an extracted archive and re-root every
 * path relative to it. Returns null when no shaders directory exists.
 */
function extractShadersMap(entries) {
  const keys = [...entries.keys()];
  let bestPrefix = null;
  for (const key of keys) {
    const lower = key.toLowerCase();
    let prefix = null;
    if (lower.startsWith('shaders/')) prefix = '';
    else {
      const index = lower.indexOf('/shaders/');
      if (index >= 0) prefix = key.slice(0, index + 1);
    }
    if (prefix == null) continue;
    if (bestPrefix == null || prefix.length < bestPrefix.length) bestPrefix = prefix;
  }
  if (bestPrefix == null) {
    // Some packs omit the shaders folder in the archive root.
    if (keys.some((key) => /(^|\/)shaders\.properties$/i.test(key))) bestPrefix = '';
    else return null;
  }
  const out = new Map();
  for (const [key, value] of entries) {
    if (!key.startsWith(bestPrefix)) continue;
    const rel = key.slice(bestPrefix.length).replace(/^shaders\//, '');
    if (rel) out.set(rel, value);
  }
  return { files: out, prefix: bestPrefix };
}

function parseProperties(text) {
  const customTextures = {};
  const profiles = {};
  const customUniforms = {};
  const programToggles = {};
  const programToggleEntries = [];
  const condStack = [];
  const currentCondition = () => condStack.map((frame) => frame.current).filter(Boolean).join(' && ');
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      // shaders.properties supports #ifdef/#ifndef/#if/#elif/#else/#endif
      // using the same pack defines as the shader preprocessor. Ignoring
      // these directives made Solas' `#ifndef SSAO` block permanently disable
      // deferred/AO and left colortex5 black.
      const match = /^#\s*(ifdef|ifndef|if|elif|else|endif)\b\s*(.*)$/.exec(line);
      if (!match) continue;
      const command = match[1];
      const rest = match[2].trim();
      if (command === 'ifdef' || command === 'ifndef' || command === 'if') {
        const parent = currentCondition();
        const expr = command === 'ifdef' ? `defined(${rest})`
          : command === 'ifndef' ? `!defined(${rest})` : `(${rest})`;
        condStack.push({ parent, branches: [expr], current: parent ? `(${parent}) && (${expr})` : expr, inElse: false });
      } else if (command === 'elif' && condStack.length) {
        const frame = condStack[condStack.length - 1];
        const expr = `(${rest})`;
        frame.branches.push(expr);
        const none = frame.branches.map((branch) => `!(${branch})`).join(' && ');
        const combined = frame.branches.length > 1 ? `(${none}) && ${expr}` : expr;
        frame.current = frame.parent ? `(${frame.parent}) && (${combined})` : combined;
      } else if (command === 'else' && condStack.length) {
        const frame = condStack[condStack.length - 1];
        if (!frame.inElse) {
          frame.inElse = true;
          const negated = frame.branches.map((branch) => `!(${branch})`).join(' && ');
          frame.current = frame.parent ? `(${frame.parent}) && (${negated})` : negated;
        }
      } else if (command === 'endif' && condStack.length) {
        condStack.pop();
      }
      continue;
    }
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    const condition = currentCondition();
    if (key.startsWith('texture.')) {
      const name = key.slice('texture.'.length);
      // texture.composite.colortex7=<file> and texture.noise=<file>.
      customTextures[name] = value;
    } else if (key.startsWith('profile.')) {
      profiles[key.slice('profile.'.length)] = value;
    } else if (key.startsWith('uniform.') || key.startsWith('variable.')) {
      customUniforms[key] = value;
    } else if (key.startsWith('program.') && key.endsWith('.enabled')) {
      programToggleEntries.push({ key, value, condition });
      if (!condition) programToggles[key] = value;
    }
  }
  return { customTextures, profiles, customUniforms, programToggles, programToggleEntries };
}

export function parseShaderPack(files, { name = null } = {}) {
  const entries = normalizeEntries(files);
  const shaders = extractShadersMap(entries);
  if (!shaders) throw new Error('shader pack does not contain a shaders/ folder');
  const packFiles = shaders.files;
  const propertiesText = packFiles.has('shaders.properties')
    ? decodeText(packFiles.get('shaders.properties'))
    : '';
  const properties = parseProperties(propertiesText);
  const textCache = new Map();
  const readText = (path) => {
    const normalized = POSIX_NORMALIZE(path);
    if (textCache.has(normalized)) return textCache.get(normalized);
    const bytes = packFiles.get(normalized);
    const text = bytes ? decodeText(bytes) : null;
    textCache.set(normalized, text);
    return text;
  };
  const packName = name
    || (shaders.prefix ? shaders.prefix.replace(/\/$/, '').split('/').pop() : '')
    || 'Shader pack';
  const worldDirs = ['world0', 'world-1', 'world1'].filter((dir) => (
    [...packFiles.keys()].some((path) => path.startsWith(`${dir}/`))
  ));
  return {
    name: String(packName || 'Shader pack'),
    rootPrefix: shaders.prefix,
    files: packFiles,
    properties,
    propertiesText,
    customTextures: properties.customTextures,
    customUniforms: properties.customUniforms,
    profiles: properties.profiles,
    programToggles: properties.programToggles,
    programToggleEntries: properties.programToggleEntries || [],
    worldDirs,
    readText,
    text: (path) => readText(path),
    has: (path) => packFiles.has(POSIX_NORMALIZE(path)),
    bytes: (path) => packFiles.get(POSIX_NORMALIZE(path)) || null,
  };
}

export function shaderPackProgramPath(pack, name, stage, dimension = 'overworld') {
  const ext = stage === 'vertex' ? 'vsh' : 'fsh';
  const worlds = dimension === 'nether' ? ['world-1']
    : dimension === 'end' ? ['world1']
      : ['world0', 'world', 'overworld'];
  const candidates = [];
  for (const world of worlds) candidates.push(`${world}/${name}.${ext}`);
  candidates.push(`${name}.${ext}`);
  for (const candidate of candidates) {
    if (pack.files.has(candidate)) return candidate;
  }
  // A few packs ship a single stage-switched .glsl without wrappers.
  for (const world of worlds) candidates.push(`${world}/${name}.glsl`);
  candidates.push(`${name}.glsl`);
  for (const candidate of candidates) {
    if (pack.files.has(candidate)) return candidate;
  }
  return null;
}

// --- Minimal C preprocessor -------------------------------------------------

function stripCommentsForConditionals(line) {
  let text = String(line || '').replace(/\/\/.*$/, '');
  text = text.replace(/\/\*[\s\S]*?\*\//g, ' ');
  return text.trim();
}

function tokenizeExpression(text) {
  const tokens = [];
  const source = String(text || '');
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (/\s/.test(char)) { index += 1; continue; }
    if (/[0-9]/.test(char)) {
      let end = index + 1;
      if (char === '0' && /[xX]/.test(source[index + 1] || '')) {
        end = index + 2;
        while (/[0-9a-fA-F]/.test(source[end] || '')) end += 1;
        tokens.push({ type: 'num', value: parseInt(source.slice(index + 2, end), 16) || 0 });
        index = end;
        continue;
      }
      while (/[0-9a-fA-FxX.]/.test(source[end] || '')) end += 1;
      let raw = source.slice(index, end);
      if (/[uUlLfF]$/.test(raw)) raw = raw.slice(0, -1);
      tokens.push({ type: 'num', value: Number(raw) || 0 });
      index = end;
      continue;
    }
    if (/[A-Za-z_]/.test(char)) {
      let end = index + 1;
      while (/[A-Za-z0-9_]/.test(source[end] || '')) end += 1;
      tokens.push({ type: 'id', value: source.slice(index, end) });
      index = end;
      continue;
    }
    const pair = source.slice(index, index + 2);
    if (['||', '&&', '==', '!=', '<=', '>=', '<<', '>>'].includes(pair)) {
      tokens.push({ type: 'op', value: pair });
      index += 2;
      continue;
    }
    if ('+-*/%&|^~!<>?:(),'.includes(char)) {
      tokens.push({ type: 'op', value: char });
      index += 1;
      continue;
    }
    index += 1;
  }
  return tokens;
}

function evaluateExpressionTokens(tokens) {
  let pos = 0;
  const peek = () => tokens[pos];
  const eat = (value) => {
    const token = tokens[pos];
    if (token && token.value === value) { pos += 1; return true; }
    return false;
  };
  const parsePrimary = () => {
    const token = tokens[pos];
    if (!token) return 0;
    if (token.value === '(') { pos += 1; const value = parseTernary(); eat(')'); return value; }
    if (token.value === '!') { pos += 1; return parsePrimary() ? 0 : 1; }
    if (token.value === '~') { pos += 1; return ~Math.trunc(parsePrimary()); }
    if (token.value === '-') { pos += 1; return -parsePrimary(); }
    if (token.value === '+') { pos += 1; return parsePrimary(); }
    if (token.type === 'num') { pos += 1; return token.value; }
    if (token.type === 'id') {
      pos += 1;
      if (token.value === 'true') return 1;
      if (token.value === 'false') return 0;
      return 0;
    }
    pos += 1;
    return 0;
  };
  const binaryLevels = [
    ['||'], ['&&'], ['|'], ['^'], ['&'], ['==', '!='], ['<', '<=', '>', '>='], ['<<', '>>'], ['+', '-'], ['*', '/', '%'],
  ];
  const parseLevel = (level) => {
    if (level >= binaryLevels.length) return parsePrimary();
    let left = parseLevel(level + 1);
    while (true) {
      const token = peek();
      if (!token || !binaryLevels[level].includes(token.value)) break;
      const op = token.value;
      pos += 1;
      const right = parseLevel(level + 1);
      switch (op) {
        case '||': left = left || right ? 1 : 0; break;
        case '&&': left = left && right ? 1 : 0; break;
        case '|': left = left | right; break;
        case '^': left = left ^ right; break;
        case '&': left = left & right; break;
        case '==': left = left === right ? 1 : 0; break;
        case '!=': left = left !== right ? 1 : 0; break;
        case '<': left = left < right ? 1 : 0; break;
        case '<=': left = left <= right ? 1 : 0; break;
        case '>': left = left > right ? 1 : 0; break;
        case '>=': left = left >= right ? 1 : 0; break;
        case '<<': left = left << right; break;
        case '>>': left = left >> right; break;
        case '+': left = left + right; break;
        case '-': left = left - right; break;
        case '*': left = left * right; break;
        case '/': left = right ? left / right : 0; break;
        case '%': left = right ? left % right : 0; break;
        default: break;
      }
    }
    return left;
  };
  const parseTernary = () => {
    const condition = parseLevel(0);
    if (eat('?')) {
      const whenTrue = parseTernary();
      eat(':');
      const whenFalse = parseTernary();
      return condition ? whenTrue : whenFalse;
    }
    return condition;
  };
  parsed: {
    return parseTernary();
  }
}

function collectMacroArguments(text, startIndex) {
  // startIndex points at '('; returns { args, endIndex } or null.
  let depth = 0;
  const args = [];
  let current = '';
  for (let index = startIndex; index < text.length; index++) {
    const char = text[index];
    if (char === '(') {
      depth += 1;
      if (depth === 1) continue;
    } else if (char === ')') {
      depth -= 1;
      if (depth === 0) { args.push(current.trim()); return { args, endIndex: index + 1 }; }
    } else if (char === ',' && depth === 1) {
      args.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  return null;
}

function substituteMacroBody(body, params, args) {
  let out = body;
  params.forEach((param, index) => {
    out = out.replace(new RegExp(`\\b${param}\\b`, 'g'), args[index] ?? '');
  });
  return out;
}

function expandConditionalExpression(text, macros, depth = 0) {
  if (depth > 32) return text;
  let out = '';
  const source = String(text || '');
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (/[A-Za-z_]/.test(char)) {
      let end = index + 1;
      while (/[A-Za-z0-9_]/.test(source[end] || '')) end += 1;
      const word = source.slice(index, end);
      if (word === 'defined') {
        let cursor = end;
        while (/\s/.test(source[cursor] || '')) cursor += 1;
        let paren = false;
        if (source[cursor] === '(') { paren = true; cursor += 1; while (/\s/.test(source[cursor] || '')) cursor += 1; }
        const nameStart = cursor;
        while (/[A-Za-z0-9_]/.test(source[cursor] || '')) cursor += 1;
        const name = source.slice(nameStart, cursor);
        if (paren) { while (/\s/.test(source[cursor] || '')) cursor += 1; if (source[cursor] === ')') cursor += 1; }
        out += macros.has(name) ? ' 1 ' : ' 0 ';
        index = cursor;
        continue;
      }
      const macro = macros.get(word);
      if (macro) {
        let cursor = end;
        if (macro.params) {
          while (/\s/.test(source[cursor] || '')) cursor += 1;
          if (source[cursor] === '(') {
            const parsed = collectMacroArguments(source, cursor);
            if (parsed) {
              const expandedArgs = parsed.args.map((arg) => expandConditionalExpression(arg, macros, depth + 1));
              const body = substituteMacroBody(macro.body, macro.params, expandedArgs);
              out += ` ${expandConditionalExpression(body, macros, depth + 1)} `;
              index = parsed.endIndex;
              continue;
            }
          }
        } else {
          out += ` ${expandConditionalExpression(macro.body, macros, depth + 1)} `;
          index = end;
          continue;
        }
      }
      out += word;
      index = end;
      continue;
    }
    out += char;
    index += 1;
  }
  return out;
}

function evaluateConditional(expression, macros) {
  const expanded = expandConditionalExpression(stripCommentsForConditionals(expression), macros);
  return Boolean(evaluateExpressionTokens(tokenizeExpression(expanded)));
}

function preprocessShader(pack, entryPath, stage, defines = {}) {
  const macros = new Map();
  const entryText = pack.readText(entryPath) || '';
  if (!/^\s*#\s*define\s+(?:VSH|FSH)\b/m.test(entryText)) {
    if (stage === 'vertex') macros.set('VSH', { params: null, body: '1' });
    else macros.set('FSH', { params: null, body: '1' });
  }
  for (const [key, value] of Object.entries({ ...BASE_DEFINES, ...defines })) {
    if (value === undefined || value === null || value === false) continue;
    macros.set(key, { params: null, body: String(value === true ? 1 : value) });
  }
  const output = [];
  const errors = [];
  const includeStack = [];
  const defineLines = [];

  const processSource = (source, currentPath, depth) => {
    if (depth > 40) return;
    const rawLines = String(source || '').replace(/\r/g, '').split('\n');
    // Join backslash continuations before directive parsing.
    const lines = [];
    for (let i = 0; i < rawLines.length; i++) {
      let line = rawLines[i];
      while (/\\\s*$/.test(line) && i + 1 < rawLines.length) {
        line = line.replace(/\\\s*$/, '') + rawLines[++i];
      }
      lines.push(line);
    }
    const stack = [];
    const isActive = () => stack.every((frame) => frame.active);
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
      const line = lines[lineIndex];
      const directive = /^\s*#\s*([A-Za-z_]\w*)\b(.*)$/.exec(line);
      if (!directive) {
        if (isActive()) output.push(line);
        continue;
      }
      const command = directive[1];
      const rest = directive[2].trim();
      if (command === 'if' || command === 'ifdef' || command === 'ifndef') {
        const parentActive = stack.length ? stack[stack.length - 1].active : true;
        let condition = false;
        if (parentActive) {
          if (command === 'ifdef') condition = macros.has(rest.split(/\s+/)[0]);
          else if (command === 'ifndef') condition = !macros.has(rest.split(/\s+/)[0]);
          else condition = evaluateConditional(rest, macros);
        }
        stack.push({ parentActive, taken: Boolean(condition), active: parentActive && Boolean(condition) });
        continue;
      }
      if (command === 'elif') {
        const frame = stack[stack.length - 1];
        if (!frame) continue;
        const condition = frame.parentActive && !frame.taken && evaluateConditional(rest, macros);
        frame.active = Boolean(condition);
        if (condition) frame.taken = true;
        continue;
      }
      if (command === 'else') {
        const frame = stack[stack.length - 1];
        if (!frame) continue;
        frame.active = frame.parentActive && !frame.taken;
        frame.taken = true;
        continue;
      }
      if (command === 'endif') {
        stack.pop();
        continue;
      }
      if (!isActive()) continue;
      if (command === 'define') {
        const match = /^([A-Za-z_]\w*)(?:\(([^)]*)\))?\s*(.*)$/.exec(rest);
        if (!match) continue;
        const name = match[1];
        const params = match[2] != null ? match[2].split(',').map((param) => param.trim()).filter(Boolean) : null;
        const body = stripCommentsForConditionals(match[3] || '');
        macros.set(name, { params, body });
        output.push(line);
        defineLines.push(line);
      } else if (command === 'undef') {
        macros.delete(rest.split(/\s+/)[0]);
        output.push(line);
      } else if (command === 'include') {
        const match = /^["<]([^">]+)[">]/.exec(rest);
        if (!match) continue;
        const includeName = match[1];
        let includePath;
        if (includeName.startsWith('/')) includePath = POSIX_NORMALIZE(includeName.slice(1));
        else includePath = POSIX_NORMALIZE(`${dirnameOf(currentPath)}/${includeName}`);
        const bytes = pack.bytes(includePath);
        if (!bytes) {
          errors.push({ path: currentPath, line: lineIndex + 1, message: `include not found: ${includeName}` });
          continue;
        }
        if (includeStack.includes(includePath) || depth >= 40) continue;
        includeStack.push(includePath);
        processSource(decodeText(bytes), includePath, depth + 1);
        includeStack.pop();
      } else if (command === 'version' || command === 'extension' || command === 'line' || command === 'pragma') {
        // WebGL2 uses a single GLSL ES 3.00 header emitted by the translator.
      } else if (command === 'error') {
        errors.push({ path: currentPath, line: lineIndex + 1, message: rest || '#error' });
      }
      // Unknown directives are ignored.
    }
  };
  processSource(pack.readText(entryPath) || '', entryPath, 0);
  return { text: output.join('\n'), errors, macros, defineLines };
}

// --- GLSL ES 3.00 translation ----------------------------------------------

function replaceLegacyBuiltins(source, stage) {
  let code = source;
  // `texture` is the block atlas sampler uniform in OptiFine shaders, while
  // GLSL ES 3.00's sampling function is also named `texture`. Rename the
  // sampler (and non-call references) before rewriting texture2D calls.
  code = code.replace(/\b(uniform\s+(?:highp\s+|mediump\s+|lowp\s+)?sampler(?:2D|2DArray|3D|Cube)\s+)texture\b(?!\s*\()/g, '$1st_texture')
    .replace(/\btexture\b(?!\s*\()/g, 'st_texture');
  const fragIndices = new Set();
  code = code.replace(/gl_FragData\s*\[\s*(\d+)\s*\]/g, (_, index) => {
    const number = Number(index);
    fragIndices.add(number);
    return `st_FragData${number}`;
  });
  if (/gl_FragColor\b/.test(code)) {
    fragIndices.add(0);
    code = code.replace(/\bgl_FragColor\b/g, 'st_FragData0');
  }
  code = code.replace(/\bgl_Fog\.color\b/g, 'st_FogColor')
    .replace(/\bgl_Fog\.start\b/g, 'st_FogStart')
    .replace(/\bgl_Fog\.end\b/g, 'st_FogEnd')
    .replace(/\bgl_Fog\.density\b/g, 'st_FogDensity')
    .replace(/\bgl_Fog\.scale\b/g, 'st_FogScale')
    .replace(/\bgl_Fog\b/g, 'st_Fog');
  code = code.replace(/\bgl_ModelViewProjectionMatrix\b/g, 'st_ModelViewProjectionMatrix')
    .replace(/\bgl_ModelViewMatrix\b/g, 'st_ModelViewMatrix')
    .replace(/\bgl_ProjectionMatrix\b/g, 'st_ProjectionMatrix')
    .replace(/\bgl_NormalMatrix\b/g, 'st_NormalMatrix')
    .replace(/\bgl_TextureMatrix\b/g, 'st_TextureMatrix')
    .replace(/\bgl_MultiTexCoord0\b/g, 'a_pack_uv0')
    .replace(/\bgl_MultiTexCoord1\b/g, 'a_pack_uv1')
    .replace(/\bgl_MultiTexCoord2\b/g, 'a_pack_uv2')
    .replace(/\bgl_MultiTexCoord3\b/g, 'a_pack_uv3')
    .replace(/\bgl_Color\b/g, 'a_pack_color')
    .replace(/\bgl_Normal\b/g, 'a_pack_normal')
    .replace(/\bgl_Vertex\b/g, 'a_pack_vertex')
    .replace(/\bmc_Entity\b/g, 'a_pack_entity')
    .replace(/\bmc_midTexCoord\b/g, 'a_pack_miduv')
    .replace(/\bat_tangent\b/g, 'a_pack_tangent')
    .replace(/\bftransform\s*\(/g, 'st_ftransform(')
    .replace(/\btexture2DGradARB\s*\(/g, 'textureGrad(')
    .replace(/\btexture2DLodARB\s*\(/g, 'textureLod(')
    .replace(/\btexture2DLod\s*\(/g, 'textureLod(')
    .replace(/\btexture2DProj\s*\(/g, 'textureProj(')
    .replace(/\btexture2D\s*\(/g, 'texture(')
    .replace(/\btexture3D\s*\(/g, 'texture(')
    .replace(/\bshadow2D\s*\(/g, 'st_shadow2D(');
  // Remove the pack's declarations of the attributes we inject ourselves.
  code = code.replace(/^[ \t]*(?:attribute|in)\s+(?:highp\s+|mediump\s+|lowp\s+)?(?:vec[234]|mat[234])\s+a_pack_(?:vertex|normal|uv0|uv1|uv2|uv3|color|entity|miduv|tangent)\s*;[ \t]*$/gm, '');
  code = code.replace(/\battribute\b/g, 'in');
  code = code.replace(/\bvarying\b/g, stage === 'vertex' ? 'out' : 'in');
  // Legacy sampler2DShadow declaration style occasionally uses `sampler2D`
  // shadow helpers; leave types alone and let the renderer bind accordingly.
  return { code, fragIndices: [...fragIndices].sort((a, b) => a - b) };
}

function hoistGlobalInitializers(code) {
  // GLSL 1.20 allowed non-constant global initializers (varyings/uniforms);
  // GLSL ES 3.00 requires constant global initializers. Move every top-level
  // variable initializer into the beginning of main(), preserving order.
  const lines = code.split('\n');
  const assignments = [];
  const output = [];
  let braceDepth = 0;
  let inBlockComment = false;
  let pending = null; // { lines: string[], declType, name, exprLines }
  const declarationStart = /^(\s*)([A-Za-z_]\w*)\s+([A-Za-z_]\w*)(\s*\[[^\]]*\])?\s*=\s*(.*)$/;
  const excludedTypes = new Set(['const', 'uniform', 'in', 'out', 'attribute', 'varying', 'layout', 'precision', 'struct', 'return', 'void']);
  const stripComments = (line) => {
    let out = '';
    let inString = false;
    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      const next = line[i + 1];
      if (inBlockComment) {
        if (char === '*' && next === '/') { inBlockComment = false; i += 1; }
        continue;
      }
      if (inString) {
        if (char === '\\' && i + 1 < line.length) { i += 1; continue; }
        if (char === '"') inString = false;
        continue;
      }
      if (char === '/' && next === '/') break;
      if (char === '/' && next === '*') { inBlockComment = true; i += 1; continue; }
      if (char === '"') { inString = true; continue; }
      out += char;
    }
    return out;
  };
  for (const raw of lines) {
    const stripped = stripComments(raw);
    const prevDepth = braceDepth;
    if (pending) {
      pending.exprLines.push(raw);
      pending.rawLines.push(raw);
      for (const char of stripped) {
        if (char === '{') braceDepth += 1;
        else if (char === '}') braceDepth = Math.max(0, braceDepth - 1);
      }
      if (prevDepth === 0 && braceDepth === 0 && /;\s*$/.test(stripped)) {
        const expr = pending.exprLines.join('\n').trim().replace(/;\s*$/, '');
        output.push(`${pending.indent}${pending.type} ${pending.name};`);
        assignments.push(`${pending.name} = ${expr};`);
        pending = null;
      }
      continue;
    }
    if (prevDepth === 0 && braceDepth === 0) {
      const trimmed = stripped.trim();
      const indentMatch = /^(\s*)/.exec(raw);
      if (trimmed && !trimmed.startsWith('#') && !trimmed.startsWith('//') && !trimmed.startsWith('/*')) {
        const decl = declarationStart.exec(raw.replace(/\/\/.*$/, ''));
        if (decl) {
          const type = decl[2];
          const name = decl[3];
          const hasArray = Boolean(decl[4]);
          if (!excludedTypes.has(type) && !hasArray) {
            // A complete single-line declaration can be hoisted immediately;
            // an initializer with open parentheses continues on later lines.
            const rest = decl[5];
            const joinedLine = rest.replace(/;\s*$/, '').trim();
            if (rest.includes(';')) {
              output.push(`${indentMatch[1]}${type} ${name};`);
              assignments.push(`${name} = ${joinedLine};`);
              continue;
            }
            pending = {
              indent: indentMatch[1], type, name,
              exprLines: [raw.slice(raw.indexOf('=') + 1)],
              rawLines: [raw],
            };
            continue;
          }
        }
      }
    }
    for (const char of stripped) {
      if (char === '{') braceDepth += 1;
      else if (char === '}') braceDepth = Math.max(0, braceDepth - 1);
    }
    output.push(raw);
  }
  if (pending) {
    // Unfinished initializer: restore its text rather than corrupting code.
    output.push(...pending.rawLines);
  }
  if (!assignments.length) return code;
  let result = output.join('\n');
  const mainMatch = /void\s+main\s*\(\s*\)\s*\{/.exec(result);
  if (!mainMatch) return code;
  const insertAt = mainMatch.index + mainMatch[0].length;
  result = `${result.slice(0, insertAt)}\n${assignments.join('\n')}\n${result.slice(insertAt)}`;
  return result;
}

// GLSL 1.20/1.30 implicitly converts integer arithmetic to float. WebGL2's
// GLSL ES 3.00 does not. Rather than lose Iris-compatible shader packs to a
// hundred small errors, insert explicit float()/vecN() casts around operands
// that the pack wrote as integer expressions. The pass is deliberately
// conservative: it only touches tokens it can type from declarations, numeric
// literals and #define numeric options, and never edits preprocessor lines.
const FLOAT_MATH_FUNCS = new Set([
  'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sinh', 'cosh', 'tanh', 'pow', 'exp', 'exp2', 'log', 'log2',
  'sqrt', 'inversesqrt', 'floor', 'ceil', 'fract', 'trunc', 'round', 'roundEven', 'length', 'distance', 'dot',
  'cross', 'normalize', 'reflect', 'refract', 'faceforward', 'radians', 'degrees', 'dFdx', 'dFdy', 'fwidth',
]);
const FLOAT_OVERLOADED_FUNCS = new Set(['abs', 'sign', 'min', 'max', 'clamp', 'mix', 'step', 'smoothstep', 'mod', 'modf']);
const TEXTURE_FUNCS = new Set(['texture', 'textureLod', 'textureGrad', 'textureProj', 'textureProjLod', 'textureProjGrad', 'texelFetch']);
const TYPE_INT_NAMES = new Set(['int', 'uint', 'bool']);
const TYPE_INT_VEC = new Set(['ivec2', 'ivec3', 'ivec4', 'uvec2', 'uvec3', 'uvec4', 'bvec2', 'bvec3', 'bvec4']);
const TYPE_FLOAT_NAMES = new Set(['float', 'double']);
const TYPE_FLOAT_VEC = new Set(['vec2', 'vec3', 'vec4', 'dvec2', 'dvec3', 'dvec4']);
const TYPE_FLOAT_MAT = new Set(['mat2', 'mat3', 'mat4', 'mat2x2', 'mat2x3', 'mat2x4', 'mat3x2', 'mat3x3', 'mat3x4', 'mat4x2', 'mat4x3', 'mat4x4']);
const GLSL_PUNCT = ['<<=', '>>=', '++', '--', '<=', '>=', '==', '!=', '&&', '||', '^^', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<', '>>'];
const GLSL_SINGLE = '+-*/%<>=!&|^~?:;,()[]{}.#';

function tokenizeGlslSource(code) {
  const tokens = [];
  let index = 0;
  const source = String(code || '');
  while (index < source.length) {
    const start = index;
    // Preprocessor lines are opaque and never rewritten.
    let lineStart = index === 0 || source[index - 1] === '\n';
    if (lineStart) {
      let probe = index;
      while (probe < source.length && (source[probe] === ' ' || source[probe] === '\t')) probe += 1;
      if (source[probe] === '#') {
        while (probe < source.length && source[probe] !== '\n') {
          if (source[probe] === '\\' && source[probe + 1] === '\n') probe += 2;
          else if (source[probe] === '\\' && source[probe + 1] === '\r' && source[probe + 2] === '\n') probe += 3;
          else probe += 1;
        }
        tokens.push({ type: 'preproc', text: source.slice(start, probe) });
        index = probe;
        continue;
      }
    }
    const char = source[index];
    const next = source[index + 1];
    if (/\s/.test(char)) {
      while (index < source.length && /\s/.test(source[index])) index += 1;
      tokens.push({ type: 'ws', text: source.slice(start, index) });
      continue;
    }
    if (char === '/' && next === '/') {
      while (index < source.length && source[index] !== '\n') index += 1;
      tokens.push({ type: 'ws', text: source.slice(start, index) });
      continue;
    }
    if (char === '/' && next === '*') {
      index += 2;
      while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) index += 1;
      index = Math.min(source.length, index + 2);
      tokens.push({ type: 'ws', text: source.slice(start, index) });
      continue;
    }
    if (char === '"') {
      index += 1;
      while (index < source.length && source[index] !== '"') {
        if (source[index] === '\\') index += 1;
        index += 1;
      }
      index = Math.min(source.length, index + 1);
      tokens.push({ type: 'string', text: source.slice(start, index) });
      continue;
    }
    if (/[0-9]/.test(char) || (char === '.' && /[0-9]/.test(next || ''))) {
      if (char === '0' && /[xX]/.test(next || '')) {
        index += 2;
        while (/[0-9a-fA-F]/.test(source[index] || '')) index += 1;
      } else {
        while (/[0-9]/.test(source[index] || '')) index += 1;
        if (source[index] === '.') {
          index += 1;
          while (/[0-9]/.test(source[index] || '')) index += 1;
        }
        if (/[eE]/.test(source[index] || '')) {
          index += 1;
          if (/[+-]/.test(source[index] || '')) index += 1;
          while (/[0-9]/.test(source[index] || '')) index += 1;
        }
      }
      while (/[uUlLfF]/.test(source[index] || '')) index += 1;
      tokens.push({ type: 'number', text: source.slice(start, index) });
      continue;
    }
    if (/[A-Za-z_]/.test(char)) {
      index += 1;
      while (/[A-Za-z0-9_]/.test(source[index] || '')) index += 1;
      tokens.push({ type: 'ident', text: source.slice(start, index) });
      continue;
    }
    let matched = null;
    for (const op of GLSL_PUNCT) {
      if (source.startsWith(op, index)) { matched = op; break; }
    }
    if (!matched && GLSL_SINGLE.includes(char)) matched = char;
    if (matched) {
      index += matched.length;
      tokens.push({ type: 'op', text: matched });
      continue;
    }
    index += 1;
    tokens.push({ type: 'op', text: char });
  }
  return tokens;
}

function coerceLegacyNumbers(code) {
  const macroTypes = new Map();
  for (const [name, value] of Object.entries(BASE_DEFINES)) {
    if (/^[-+]?\d+$/.test(value)) macroTypes.set(name, 'int');
    else if (/^[-+]?(?:\d+\.\d*|\.\d+)/.test(value)) macroTypes.set(name, 'float');
  }
  for (const rawLine of code.split('\n')) {
    const match = /^\s*#\s*define\s+([A-Za-z_]\w*)\s+(.+?)\s*$/.exec(rawLine);
    if (!match) continue;
    const body = stripCommentsForConditionals(match[2]);
    if (/^[-+]?\d+$/.test(body)) macroTypes.set(match[1], 'int');
    else if (/^[-+]?(?:\d+\.\d*|\.\d+|\d+[eE][-+]?\d+)/.test(body)) macroTypes.set(match[1], 'float');
  }

  const ALL_TYPES = new Set([
    'int', 'uint', 'bool', 'float', 'double',
    'ivec2', 'ivec3', 'ivec4', 'uvec2', 'uvec3', 'uvec4', 'bvec2', 'bvec3', 'bvec4',
    'vec2', 'vec3', 'vec4', 'dvec2', 'dvec3', 'dvec4',
    'mat2', 'mat3', 'mat4', 'mat2x2', 'mat2x3', 'mat2x4', 'mat3x2', 'mat3x3', 'mat3x4', 'mat4x2', 'mat4x3', 'mat4x4',
  ]);
  const INT_SCALARS = new Set(['int', 'uint']);
  const INT_VECS = new Set(['ivec2', 'ivec3', 'ivec4', 'uvec2', 'uvec3', 'uvec4']);
  const FLOAT_SCALARS = new Set(['float', 'double']);
  const FLOAT_VECS = new Set(['vec2', 'vec3', 'vec4', 'dvec2', 'dvec3', 'dvec4']);
  const isCastableInt = (type) => INT_SCALARS.has(type) || INT_VECS.has(type);
  const isIntish = (type) => isCastableInt(type) || /^bvec[234]$/.test(type || '') || type === 'bool';
  const isFloatScalar = (type) => FLOAT_SCALARS.has(type);
  const isFloatVec = (type) => FLOAT_VECS.has(type);
  const isFloatish = (type) => isFloatScalar(type) || isFloatVec(type) || /^[d]?mat[234]/.test(type || '');
  const floatVersionOf = (type) => {
    if (isFloatish(type)) return type.startsWith('d') ? type.slice(1) : type;
    if (INT_SCALARS.has(type)) return 'float';
    if (type === 'ivec2' || type === 'uvec2') return 'vec2';
    if (type === 'ivec3' || type === 'uvec3') return 'vec3';
    if (type === 'ivec4' || type === 'uvec4') return 'vec4';
    return null;
  };
  const floatVecType = (type) => {
    if (type === 'vec4' || type === 'ivec4') return 'vec4';
    if (type === 'vec3' || type === 'ivec3') return 'vec3';
    if (type === 'vec2' || type === 'ivec2') return 'vec2';
    return null;
  };
  const combineNumeric = (left, right, op = '') => {
    if (!left) return right || null;
    if (!right) return left || null;
    if (['==', '!=', '<', '<=', '>', '>=', '&&', '||'].includes(op)) {
      if (isFloatish(left) || isFloatish(right)) {
        return floatVecType(left) || floatVecType(right) ? (floatVecType(left) || floatVecType(right)).replace(/^vec/, 'vec') : 'float';
      }
      return 'bool';
    }
    if (['|', '^', '&', '<<', '>>'].includes(op)) {
      return /vec[234]$/.test(left) ? left : (isIntish(left) ? 'int' : null);
    }
    if (isFloatish(left) || isFloatish(right)) {
      if (/mat4/.test(left) || /mat4/.test(right)) return 'mat4';
      if (/mat3/.test(left) || /mat3/.test(right)) return 'mat3';
      if (/mat2/.test(left) || /mat2/.test(right)) return 'mat2';
      if (floatVecType(left) === 'vec4' || floatVecType(right) === 'vec4') return 'vec4';
      if (floatVecType(left) === 'vec3' || floatVecType(right) === 'vec3') return 'vec3';
      if (floatVecType(left) === 'vec2' || floatVecType(right) === 'vec2') return 'vec2';
      return 'float';
    }
    if (isIntish(left) || isIntish(right)) {
      if (left === 'ivec4' || right === 'ivec4') return 'ivec4';
      if (left === 'ivec3' || right === 'ivec3') return 'ivec3';
      if (left === 'ivec2' || right === 'ivec2') return 'ivec2';
      return 'int';
    }
    return null;
  };

  const FLOAT_MATH = FLOAT_MATH_FUNCS;
  const OVERLOADED = FLOAT_OVERLOADED_FUNCS;
  const TEXTURE = TEXTURE_FUNCS;
  const BUILTINS = new Map(Object.entries({
    gl_FragCoord: 'vec4', gl_PointCoord: 'vec2', gl_FragColor: 'vec4', gl_Position: 'vec4', gl_FragDepth: 'float', gl_FrontFacing: 'bool', gl_VertexID: 'int', gl_InstanceID: 'int',
    a_pack_vertex: 'vec4', a_pack_normal: 'vec3', a_pack_uv0: 'vec4', a_pack_uv1: 'vec4',
    a_pack_color: 'vec4', a_pack_entity: 'vec4', a_pack_miduv: 'vec4', a_pack_tangent: 'vec4',
    st_ModelViewMatrix: 'mat4', st_ProjectionMatrix: 'mat4', st_ModelViewProjectionMatrix: 'mat4',
    st_NormalMatrix: 'mat3', st_TextureMatrix: 'mat4', st_FogColor: 'vec4', st_FogStart: 'float',
    st_FogEnd: 'float', st_FogDensity: 'float', st_FogScale: 'float',
  }));
  const KEYWORDS = new Set(['if', 'else', 'for', 'while', 'switch', 'case', 'default', 'return', 'break', 'continue', 'discard', 'do', 'struct']);

  for (let pass = 0; pass < 8; pass++) {
    const tokens = tokenizeGlslSource(code);
    const isWs = (token) => !token || token.type === 'ws';
    const nextNonWs = (index) => {
      let i = index;
      while (i < tokens.length && isWs(tokens[i])) i += 1;
      return i;
    };
    const prevNonWs = (index) => {
      let i = index;
      while (i >= 0 && isWs(tokens[i])) i -= 1;
      return i;
    };
    // Sequential scope-aware declaration scan.
    const tokenTypes = new Map(); // identifier token index -> declared type
    const scopeStack = [new Map(BUILTINS)];
    const allGlobals = new Map(BUILTINS);
    const functionTypes = new Map();
    let pendingParamTypes = null;
    let functionParamDepth = 0;
    let parenDepth = 0;
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (isWs(token) || token.type === 'preproc') continue;
      if (token.type === 'op') {
        if (token.text === '(') {
          parenDepth += 1;
        } else if (token.text === ')') {
          if (functionParamDepth && parenDepth === functionParamDepth) functionParamDepth = 0;
          parenDepth = Math.max(0, parenDepth - 1);
        } else if (token.text === '{') {
          const scope = new Map(pendingParamTypes || []);
          pendingParamTypes = null;
          scopeStack.push(scope);
        } else if (token.text === '}') {
          if (scopeStack.length > 1) scopeStack.pop();
        }
        continue;
      }
      if (token.type === 'ident' && ALL_TYPES.has(token.text)) {
        const type = token.text;
        const nameIndex = nextNonWs(i + 1);
        const nameToken = tokens[nameIndex];
        if (nameToken?.type !== 'ident') continue;
        const after = nextNonWs(nameIndex + 1);
        if (tokens[after]?.text === '(') {
          // Function declaration or constructor call. A constructor has no
          // identifier before '('; here we have type + name + '('.
          if (KEYWORDS.has(nameToken.text)) continue;
          functionTypes.set(nameToken.text, type);
          functionParamDepth = parenDepth + 1;
          pendingParamTypes = new Map();
          tokenTypes.set(nameIndex, type);
          continue;
        }
        // Variable declaration (possibly comma-separated). Record the first
        // declarator and scan the rest of the declaration for commas.
        const isParam = functionParamDepth && parenDepth >= functionParamDepth;
        const targetScope = isParam ? pendingParamTypes : scopeStack[scopeStack.length - 1];
        const record = (index, declaredType) => {
          const target = tokens[index];
          if (target?.type !== 'ident') return;
          tokenTypes.set(index, declaredType);
          targetScope.set(target.text, declaredType);
          if (!isParam) allGlobals.set(target.text, declaredType);
        };
        record(nameIndex, type);
        let cursor = after;
        if (tokens[cursor]?.text === '[') {
          let depth = 0;
          for (; cursor < tokens.length; cursor++) {
            if (tokens[cursor].text === '[') depth += 1;
            else if (tokens[cursor].text === ']') { depth -= 1; if (depth === 0) break; }
          }
          cursor = nextNonWs(cursor + 1);
        }
        let guard = 0;
        while (cursor < tokens.length && guard++ < 200) {
          if (tokens[cursor]?.text === ',') {
            const nextName = nextNonWs(cursor + 1);
            if (tokens[nextName]?.type === 'ident') record(nextName, type);
            cursor = nextName;
            continue;
          }
          if (tokens[cursor]?.text === ';') break;
          if (tokens[cursor]?.text === '=') {
            let depth = 0;
            cursor += 1;
            while (cursor < tokens.length) {
              const text = tokens[cursor]?.text;
              if (text === '(' || text === '[' || text === '{') depth += 1;
              else if (text === ')' || text === ']' || text === '}') {
                if (depth === 0) break;
                depth -= 1;
              } else if (depth === 0 && (text === ';' || text === ',')) break;
              cursor += 1;
            }
            continue;
          }
          cursor += 1;
        }
        continue;
      }
      if (token.type === 'ident' && !KEYWORDS.has(token.text)) {
        let resolved = null;
        for (let s = scopeStack.length - 1; s >= 0; s--) {
          if (scopeStack[s].has(token.text)) { resolved = scopeStack[s].get(token.text); break; }
        }
        if (!resolved && allGlobals.has(token.text)) resolved = allGlobals.get(token.text);
        if (resolved) tokenTypes.set(i, resolved);
      }
    }

    const lookupTypeAt = (tokenIndex, name) => {
      if (tokenTypes.has(tokenIndex)) return tokenTypes.get(tokenIndex);
      if (macroTypes.has(name)) return macroTypes.get(name);
      if (allGlobals.has(name)) return allGlobals.get(name);
      return null;
    };

    const callReturnType = (name, argTypes) => {
      if (ALL_TYPES.has(name)) return name;
      if (TEXTURE.has(name)) return name === 'textureSize' ? 'ivec2' : 'vec4';
      if (name === 'textureSize') return 'ivec2';
      if (name === 'any' || name === 'all' || name === 'not' || name === 'lessThan' || name === 'greaterThan' || name === 'equal') return 'bool';
      if (FLOAT_MATH.has(name)) {
        if (name === 'dot' || name === 'length' || name === 'distance' || name === 'faceforward') return 'float';
        const first = argTypes.find(Boolean);
        if (first && /^[d]?vec[234]$/.test(first)) return first.replace(/^d/, '');
        if (name === 'cross') return 'vec3';
        return 'float';
      }
      if (OVERLOADED.has(name)) {
        const anyFloat = argTypes.some((type) => type && isFloatish(type));
        if (anyFloat) {
          const vec = argTypes.map(floatVecType).find(Boolean);
          return vec || 'float';
        }
        if (argTypes.some((type) => type && /^u?ivec[234]$/.test(type))) {
          return /ivec4|uvec4/.test(argTypes.join(',')) ? 'ivec4' : (/ivec3|uvec3/.test(argTypes.join(',')) ? 'ivec3' : 'ivec2');
        }
        if (argTypes.some((type) => type && isIntish(type))) return 'int';
        return argTypes.find(Boolean) || null;
      }
      if (functionTypes.has(name)) return functionTypes.get(name);
      return null;
    };

    const inferRangeType = (startIndex, endIndex) => {
      let pos = nextNonWs(startIndex);
      const limit = endIndex;
      const peek = () => (pos <= limit ? tokens[pos] : null);
      const parsePrimary = () => {
        const tokenIndex = pos;
        const token = peek();
        if (!token) return null;
        if (token.text === '(') {
          pos = nextNonWs(pos + 1);
          let type = parseTernary();
          if (peek()?.text === ')') pos = nextNonWs(pos + 1);
          // Postfix swizzle / indexing after a group.
          while (pos <= limit && (peek()?.text === '.' || peek()?.text === '[')) {
            if (peek().text === '.') { pos = nextNonWs(pos + 1); const field = peek(); if (field?.type === 'ident') { if (type && /[d]?vec[234]$/.test(type)) type = field.text.length === 1 ? 'float' : type.replace(/^d/, ''); pos = nextNonWs(pos + 1); } }
            else { let depth = 0; while (pos <= limit) { const t = tokens[pos]?.text; if (t === '[') depth += 1; else if (t === ']') { depth -= 1; if (depth === 0) { pos = nextNonWs(pos + 1); break; } } pos += 1; } if (type && /[d]?vec[234]$/.test(type)) type = 'float'; }
          }
          return type;
        }
        if (token.type === 'number') {
          pos = nextNonWs(pos + 1);
          return /[.eE]|[fF]$/.test(token.text) ? 'float' : 'int';
        }
        if (token.type === 'ident') {
          pos = nextNonWs(pos + 1);
          let type = null;
          if (peek()?.text === '(') {
            pos = nextNonWs(pos + 1);
            const args = [];
            while (pos <= limit) {
              if (peek()?.text === ')') { pos = nextNonWs(pos + 1); break; }
              args.push(parseTernary());
              if (peek()?.text === ',') { pos = nextNonWs(pos + 1); continue; }
              if (peek()?.text === ')') { pos = nextNonWs(pos + 1); break; }
              break;
            }
            type = callReturnType(token.text, args);
          } else {
            type = lookupTypeAt(tokenIndex, token.text);
            if (!type && functionTypes.has(token.text)) type = functionTypes.get(token.text);
          }
          while (pos <= limit) {
            if (peek()?.text === '.') {
              pos = nextNonWs(pos + 1);
              const field = peek();
              if (field?.type === 'ident') {
                if (type && /^[diu]?vec[234]$/.test(type)) {
                  type = field.text.length === 1 ? (/^(i|u)vec/.test(type) ? 'int' : 'float') : type.replace(/^[d]/, '');
                }
                pos = nextNonWs(pos + 1);
                continue;
              }
              break;
            }
            if (peek()?.text === '[') {
              let depth = 0;
              while (pos <= limit) {
                const text = tokens[pos]?.text;
                if (text === '[') depth += 1;
                else if (text === ']') { depth -= 1; if (depth === 0) { pos = nextNonWs(pos + 1); break; } }
                pos += 1;
              }
              if (type && /^[d]?vec[234]$/.test(type)) type = 'float';
              continue;
            }
            break;
          }
          return type;
        }
        return null;
      };
      const parseUnary = () => {
        const token = peek();
        if (token && ['+', '-', '!', '~', '++', '--'].includes(token.text)) {
          pos = nextNonWs(pos + 1);
          const inner = parseUnary();
          return token.text === '!' ? 'bool' : inner;
        }
        return parsePrimary();
      };
      const levels = [['||'], ['&&'], ['|'], ['^'], ['&'], ['==', '!='], ['<', '<=', '>', '>='], ['<<', '>>'], ['+', '-'], ['*', '/', '%']];
      const parseBinary = (level) => {
        if (level >= levels.length) return parseUnary();
        let left = parseBinary(level + 1);
        while (pos <= limit) {
          const token = peek();
          if (!token || !levels[level].includes(token.text)) break;
          const op = token.text;
          pos = nextNonWs(pos + 1);
          const right = parseBinary(level + 1);
          left = combineNumeric(left, right, op);
        }
        return left;
      };
      const parseTernary = () => {
        const condition = parseBinary(0);
        if (peek()?.text === '?') {
          pos = nextNonWs(pos + 1);
          const whenTrue = parseTernary();
          if (peek()?.text === ':') pos = nextNonWs(pos + 1);
          const whenFalse = parseTernary();
          if (whenTrue && whenFalse) {
            if (isFloatish(whenTrue) || isFloatish(whenFalse)) {
              return floatVecType(whenTrue) || floatVecType(whenFalse) || 'float';
            }
            return whenTrue;
          }
          return whenTrue || whenFalse;
        }
        return condition;
      };
      return parseTernary();
    };

    const findMatchingForward = (index, open, close) => {
      let depth = 0;
      for (let i = index; i < tokens.length; i++) {
        if (tokens[i].text === open) depth += 1;
        else if (tokens[i].text === close) {
          depth -= 1;
          if (depth === 0) return i;
        }
      }
      return -1;
    };
    const findMatchingBackward = (index, open, close) => {
      let depth = 0;
      for (let i = index; i >= 0; i--) {
        if (tokens[i].text === close) depth += 1;
        else if (tokens[i].text === open) {
          depth -= 1;
          if (depth === 0) return i;
        }
      }
      return -1;
    };
    const splitCallArgs = (open, close) => {
      const args = [];
      let start = nextNonWs(open + 1);
      let depth = 0;
      for (let i = open + 1; i <= close; i++) {
        const text = tokens[i].text;
        if (text === '(' || text === '[' || text === '{') depth += 1;
        else if (text === ')' || text === ']' || text === '}') {
          if (i === close && depth === 0) {
            if (prevNonWs(i - 1) >= start) args.push({ start, end: prevNonWs(i - 1) });
            break;
          }
          depth -= 1;
        } else if (text === ',' && depth === 0) {
          args.push({ start, end: prevNonWs(i - 1) });
          start = nextNonWs(i + 1);
        }
      }
      return args;
    };
    const ARITH_PRECEDENCE = { '+': 7, '-': 7, '*': 9, '/': 9, '%': 9, '<<': 8, '>>': 8, '&': 6, '^': 5, '|': 4, '==': 3, '!=': 3, '<': 4, '<=': 4, '>': 4, '>=': 4, '&&': 2, '||': 1 };

    const parseOperandEndingAt = (endIndex) => {
      let end = endIndex;
      while ((tokens[end]?.text === '++' || tokens[end]?.text === '--') && tokens[end].type === 'op') end = prevNonWs(end - 1);
      if (end < 0) return null;
      let start = end;
      const token = tokens[end];
      if (token.type === 'number') {
        return { type: /[.eE]|[fF]$/.test(token.text) ? 'float' : 'int', start, end };
      }
      if (token.text === ')' || token.text === ']') {
        const open = token.text === ')' ? '(' : '[';
        const openIndex = findMatchingBackward(end, open, token.text);
        if (openIndex < 0) return null;
        start = openIndex;
        if (token.text === ')') {
          const before = prevNonWs(openIndex - 1);
          if (tokens[before]?.type === 'ident' && !KEYWORDS.has(tokens[before].text)) start = before;
        }
        return { type: inferRangeType(start, end), start, end };
      }
      if (token.type === 'ident') {
        // Walk back through member access and indexing, including a call or
        // parenthesised expression immediately before `.field`.
        let cursor = prevNonWs(start - 1);
        while (cursor >= 0) {
          if (tokens[cursor].text === '.') {
            const left = prevNonWs(cursor - 1);
            if (tokens[left]?.text === ')' || tokens[left]?.text === ']') {
              const open = tokens[left].text === ')' ? '(' : '[';
              const openIndex = findMatchingBackward(left, open, tokens[left].text);
              if (openIndex < 0) break;
              start = openIndex;
              if (tokens[left].text === ')') {
                const before = prevNonWs(openIndex - 1);
                if (tokens[before]?.type === 'ident' && !KEYWORDS.has(tokens[before].text)) start = before;
              }
              cursor = prevNonWs(start - 1);
              continue;
            }
            if (tokens[left]?.type === 'ident') { start = left; cursor = prevNonWs(left - 1); continue; }
            break;
          }
          if (tokens[cursor].text === ']') {
            const open = findMatchingBackward(cursor, '[', ']');
            if (open < 0) break;
            start = open;
            cursor = prevNonWs(open - 1);
            continue;
          }
          if (tokens[cursor].type === 'ident' && start === end) {
            // Function call `name(...).field` already handled by ')' branch;
            // a bare identifier directly before a field is part of chain only
            // if separated by `.` which was handled above.
          }
          break;
        }
        // Unary sign is part of the operand only when not preceded by a value.
        const signIndex = prevNonWs(start - 1);
        const signToken = tokens[signIndex];
        if (signToken && (signToken.text === '-' || signToken.text === '+') && signToken.type === 'op') {
          const beforeSign = prevNonWs(signIndex - 1);
          const beforeToken = beforeSign >= 0 ? tokens[beforeSign] : null;
          const unaryContext = !beforeToken
            || (beforeToken.type === 'op' && ![')', ']', '++', '--'].includes(beforeToken.text))
            || [',', '?', ':', ';'].includes(beforeToken.text)
            || KEYWORDS.has(beforeToken.text);
          if (unaryContext) start = signIndex;
        }
        return { type: inferRangeType(start, end), start, end };
      }
      return null;
    };
    const operandLeft = (operatorIndex, precedence) => {
      let end = prevNonWs(operatorIndex - 1);
      if (end < 0) return null;
      let span = parseOperandEndingAt(end);
      if (!span) return null;
      // Include preceding operators that bind at least as tightly (left
      // associative), e.g. `worldDay % 5 * 0.5` -> operand `worldDay % 5`.
      for (let guard = 0; guard < 64; guard++) {
        const prevOp = prevNonWs(span.start - 1);
        if (prevOp < 0) break;
        const text = tokens[prevOp]?.text;
        const prevPrec = ARITH_PRECEDENCE[text];
        if (!prevPrec || prevPrec < precedence) break;
        if (tokens[prevOp].type !== 'op') break;
        const leftOfPrev = parseOperandEndingAt(prevNonWs(prevOp - 1));
        if (!leftOfPrev) break;
        span = { start: leftOfPrev.start, end: span.end, type: combineNumeric(leftOfPrev.type, span.type, text) };
      }
      return span;
    };
    const operandRight = (operatorIndex, precedence) => {
      let start = nextNonWs(operatorIndex + 1);
      if (start >= tokens.length) return null;
      // Include unary +/- of the right operand.
      if (tokens[start]?.type === 'op' && (tokens[start].text === '+' || tokens[start].text === '-')) {
        start = nextNonWs(start + 1);
        if (start >= tokens.length) return null;
      }
      // Parse prefix operand.
      let span = null;
      const token = tokens[start];
      if (token.type === 'number') {
        span = { type: /[.eE]|[fF]$/.test(token.text) ? 'float' : 'int', start, end: start };
      } else if (token.type === 'ident') {
        const after = nextNonWs(start + 1);
        if (tokens[after]?.text === '(') {
          const close = findMatchingForward(after, '(', ')');
          if (close < 0) return null;
          // Subsequent `.field` / `[index]` belongs to the call result.
          let end = close;
          let cursor = nextNonWs(close + 1);
          while (cursor < tokens.length) {
            if (tokens[cursor].text === '.' && tokens[nextNonWs(cursor + 1)]?.type === 'ident') {
              end = nextNonWs(cursor + 1);
              cursor = nextNonWs(end + 1);
              continue;
            }
            if (tokens[cursor].text === '[') {
              const indexClose = findMatchingForward(cursor, '[', ']');
              if (indexClose < 0) break;
              end = indexClose;
              cursor = nextNonWs(indexClose + 1);
              continue;
            }
            break;
          }
          span = { type: inferRangeType(start, end), start, end };
        } else {
          let end = start;
          let cursor = after;
          while (cursor < tokens.length) {
            if (tokens[cursor].text === '.' && tokens[nextNonWs(cursor + 1)]?.type === 'ident') {
              end = nextNonWs(cursor + 1);
              cursor = nextNonWs(end + 1);
              continue;
            }
            if (tokens[cursor].text === '[') {
              const indexClose = findMatchingForward(cursor, '[', ']');
              if (indexClose < 0) break;
              end = indexClose;
              cursor = nextNonWs(indexClose + 1);
              continue;
            }
            break;
          }
          span = { type: inferRangeType(start, end), start, end };
        }
      } else if (token.text === '(') {
        const close = findMatchingForward(start, '(', ')');
        if (close < 0) return null;
        let end = close;
        let cursor = nextNonWs(close + 1);
        while (cursor < tokens.length) {
          if (tokens[cursor].text === '.' && tokens[nextNonWs(cursor + 1)]?.type === 'ident') {
            end = nextNonWs(cursor + 1);
            cursor = nextNonWs(end + 1);
            continue;
          }
          if (tokens[cursor].text === '[') {
            const indexClose = findMatchingForward(cursor, '[', ']');
            if (indexClose < 0) break;
            end = indexClose;
            cursor = nextNonWs(indexClose + 1);
            continue;
          }
          break;
        }
        span = { type: inferRangeType(start, end), start, end };
      }
      if (!span) return null;
      // Right operand includes following tighter-binding operators.
      for (let guard = 0; guard < 64; guard++) {
        const nextOp = nextNonWs(span.end + 1);
        if (nextOp >= tokens.length) break;
        const text = tokens[nextOp]?.text;
        const nextPrec = ARITH_PRECEDENCE[text];
        if (!nextPrec || nextPrec <= precedence || tokens[nextOp].type !== 'op') break;
        const rightOfNext = operandRight(nextOp, nextPrec);
        if (!rightOfNext) break;
        span = { start: span.start, end: rightOfNext.end, type: combineNumeric(span.type, rightOfNext.type, text) };
      }
      return span;
    };

    const edits = [];
    const addCast = (span, type) => {
      if (!span || !isCastableInt(type)) return;
      const target = floatVersionOf(type);
      if (!target) return;
      edits.push({ start: span.start, end: span.end, call: target });
    };
    // Arithmetic/comparison binary operations.
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token.type !== 'op') continue;
      const op = token.text;
      if (!['+', '-', '*', '/', '<', '<=', '>', '>=', '==', '!='].includes(op)) continue;
      if (op === '+' || op === '-') {
        const prev = prevNonWs(i - 1);
        const prevToken = prev >= 0 ? tokens[prev] : null;
        if (!prevToken || (prevToken.type === 'op' && ![')', ']'].includes(prevToken.text)) || KEYWORDS.has(prevToken.text)) continue;
      }
      const precedence = ARITH_PRECEDENCE[op];
      const left = operandLeft(i, precedence);
      const right = operandRight(i, precedence);
      if (!left?.type || !right?.type) continue;
      if (isFloatish(left.type) && isCastableInt(right.type)) addCast(right, right.type);
      else if (isFloatish(right.type) && isCastableInt(left.type)) addCast(left, left.type);
    }
    // Assignments to floating variables with an integer right-hand side.
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token.type !== 'op' || !['=', '+=', '-=', '*=', '/='].includes(token.text)) continue;
      const lhsIndex = prevNonWs(i - 1);
      const lhsToken = tokens[lhsIndex];
      if (!lhsToken || lhsToken.type !== 'ident') continue;
      const targetType = lookupTypeAt(lhsIndex, lhsToken.text);
      if (!targetType || !isFloatish(targetType)) continue;
      const rhsStart = nextNonWs(i + 1);
      if (rhsStart >= tokens.length) continue;
      let depth = 0;
      let rhsEnd = -1;
      for (let j = rhsStart; j < tokens.length; j++) {
        const text = tokens[j]?.text;
        if (!tokens[j] || tokens[j].type === 'preproc') break;
        if (text === '(' || text === '[' || text === '{') depth += 1;
        else if (text === ')' || text === ']' || text === '}') {
          if (depth === 0) { rhsEnd = prevNonWs(j - 1); break; }
          depth -= 1;
        } else if (depth === 0 && (text === ';' || text === ',')) { rhsEnd = prevNonWs(j - 1); break; }
      }
      if (rhsEnd < rhsStart) continue;
      const rhsType = inferRangeType(rhsStart, rhsEnd);
      if (isCastableInt(rhsType)) addCast({ start: rhsStart, end: rhsEnd }, rhsType);
    }
    // Function arguments.
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].type !== 'ident') continue;
      const name = tokens[i].text;
      if (!FLOAT_MATH.has(name) && !OVERLOADED.has(name) && !TEXTURE.has(name)) continue;
      const open = nextNonWs(i + 1);
      if (tokens[open]?.text !== '(') continue;
      const close = findMatchingForward(open, '(', ')');
      if (close < 0) continue;
      const args = splitCallArgs(open, close);
      if (!args.length) continue;
      const types = args.map((arg) => inferRangeType(arg.start, arg.end));
      if (name === 'texelFetch') continue; // sampler, ivec2, int are all correct
      if (TEXTURE.has(name)) {
        args.forEach((arg, index) => {
          if (index === 0) return;
          if (isCastableInt(types[index])) addCast(arg, types[index]);
        });
      } else if (FLOAT_MATH.has(name)) {
        args.forEach((arg, index) => { if (isCastableInt(types[index])) addCast(arg, types[index]); });
      } else {
        const hasFloat = types.some((type) => type && isFloatish(type));
        if (!hasFloat) continue;
        args.forEach((arg, index) => { if (isCastableInt(types[index])) addCast(arg, types[index]); });
      }
    }
    if (!edits.length) break;
    const bySpan = new Map();
    for (const edit of edits) {
      const key = `${edit.start}:${edit.end}`;
      if (!bySpan.has(key)) bySpan.set(key, edit);
    }
    const before = new Map();
    const after = new Map();
    for (const edit of bySpan.values()) {
      const list = before.get(edit.start) || [];
      list.push(`${edit.call}(`);
      before.set(edit.start, list);
      const tail = after.get(edit.end) || [];
      tail.push(')');
      after.set(edit.end, tail);
    }
    code = tokens.map((token, index) => {
      const prefix = (before.get(index) || []).join('');
      const suffix = (after.get(index) || []).join('');
      return `${prefix}${token.text}${suffix}`;
    }).join('');
  }
  return code;
}

function insertBeforeMainEnd(code, snippet) {
  const match = /void\s+main\s*\(\s*\)\s*\{/.exec(code);
  if (!match) return code;
  let depth = 0;
  let start = match.index + match[0].length - 1;
  for (let i = start; i < code.length; i++) {
    const ch = code[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return `${code.slice(0, i)}\n${snippet}\n${code.slice(i)}`;
    }
  }
  return code;
}

function replacePackSamplerCalls(code, sampler, helper) {
  const re = new RegExp(`\\btexture\\s*\\(\\s*${sampler}\\s*,`, 'g');
  let out = '';
  let last = 0;
  let match;
  while ((match = re.exec(code))) {
    const start = match.index;
    const open = code.indexOf('(', start);
    if (open < 0) break;
    let depth = 1;
    let i = open + 1;
    while (i < code.length && depth > 0) {
      const ch = code[i];
      if (ch === '(') depth += 1;
      else if (ch === ')') depth -= 1;
      i += 1;
    }
    if (depth !== 0) break;
    const comma = code.indexOf(',', open + 1);
    if (comma < 0 || comma >= i) break;
    const args = code.slice(comma + 1, i - 1).trim();
    out += code.slice(last, start) + `${helper}(${sampler}, ${args})`;
    last = i;
    re.lastIndex = i;
  }
  return out + code.slice(last);
}

// Voxel faces in this engine carry raw tile-local/greedy-merged UVs and the
// texture-array layer index separately. Packs expect a single sampler2D
// (gtexture / texture), so we sample the pack's atlas in the fragment stage:
// wrapping fract(uv) per fragment repeats the tile correctly across a merged
// greedy quad, while the flat layer index picks the atlas cell. Doing fract()
// per vertex collapsed integer cell corners (0 and 1 both -> 0). The helper is
// placed at the very top of the fragment source because some packs (Solas)
// sample the atlas in helper functions defined before main().
function injectVoxelAtlasSampling(code) {
  const declarationsOnly = code
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ');
  const samplers = ['st_texture', 'gtexture'].filter((name) => (
    new RegExp(`\\buniform\\s+sampler2D\\s+[^;]*\\b${name}\\b`).test(declarationsOnly)
  ));
  if (!samplers.length) return code;
  let result = code;
  for (const sampler of samplers) {
    result = replacePackSamplerCalls(result, sampler, 'st_packSampleAtlas');
  }
  const helper = `flat in float st_packTile;
uniform vec2 u_pack_atlas_grid;
vec4 st_packSampleAtlas(sampler2D atlas, vec2 uv) {
  if (st_packTile < -0.5) return vec4(1.0);
  vec2 stGrid = max(u_pack_atlas_grid, vec2(1.0));
  vec2 stCell = vec2(mod(st_packTile, stGrid.x), floor(st_packTile / stGrid.x));
  vec2 stFrac = clamp(fract(uv), 0.0015, 0.9985);
  return texture(atlas, (stCell + stFrac) / stGrid);
}
`;
  return `${helper}${result}`;
}

export function translateShaderPackSource(source, {
  stage = 'fragment',
  pack = null,
  entryPath = '',
  defines = {},
  inputMode = 'fullscreen',
  alphaTest = false,
} = {}) {
  const pre = pack
    ? preprocessShader(pack, entryPath, stage, defines)
    : { text: String(source || ''), errors: [], macros: new Map(), defineLines: [] };
  let code = pre.text;
  // Drop any residual version/extension directives (some included files have
  // their own comments or wrappers).
  code = code.replace(/^\s*#\s*version\b.*$/gm, '').replace(/^\s*#\s*extension\b.*$/gm, '');
  const replaced = replaceLegacyBuiltins(code, stage);
  // ES3 forbids implicit int->float arithmetic. Iris-style packs rely on the
  // legacy permissive conversion for a few well-known engine constants and
  // the eye-brightness integer pair; promote those declarations up front.
  replaced.code = replaced.code
    .replace(/\buniform\s+ivec2\s+(eyeBrightnessSmooth|eyeBrightness)\s*;/g, 'uniform vec2 $1;')
    .replace(/\buniform\s+int\s+bedrockLevel\s*;/g, 'uniform float bedrockLevel;')
    .replace(/\bconst\s+int\s+(shadowMapResolution|noiseTextureResolution)\s*=\s*(\d+)\s*;/g,
      (_, name, value) => `const float ${name} = ${value}.0;`)
    .replace(/\bframeCounter\s*\*/g, 'float(frameCounter) *')
    .replace(/\bworldTime\s*\*/g, 'float(worldTime) *');
  replaced.code = hoistGlobalInitializers(replaced.code);
  replaced.code = coerceLegacyNumbers(replaced.code);
  if (stage === 'fragment' && inputMode === 'voxel') {
    replaced.code = injectVoxelAtlasSampling(replaced.code);
  }
  if (stage === 'fragment' && alphaTest) {
    // Minecraft applies an alpha cutout test outside the pack shader; without
    // it an SVG quad's transparent pixels write opaque sky/black. Do it after
    // the pack has produced its colour output so pack alpha handling still
    // runs first.
    replaced.code = insertBeforeMainEnd(replaced.code, 'if (st_FragData0.a < 0.1) discard;');
  }
  const fragIndices = replaced.fragIndices.length ? replaced.fragIndices : (stage === 'fragment' ? [0] : []);
  let fragmentSource = replaced.code;
  if (stage === 'vertex' && inputMode !== 'fullscreen') {
    const mode = INPUT_MODES[inputMode] || INPUT_MODES.fullscreen;
    const mainMatch = /void\s+main\s*\(\s*\)\s*\{/.exec(fragmentSource);
    if (mainMatch) {
      const insertAt = mainMatch.index + mainMatch[0].length;
      fragmentSource = `${fragmentSource.slice(0, insertAt)}\n${mode.prelude}\n${fragmentSource.slice(insertAt)}`;
    }
    const vertexPreamble = [
      'precision highp float;',
      'precision highp int;',
      'precision highp sampler2D;',
      'precision highp sampler2DShadow;',
      'precision highp sampler3D;',
      mode.attrs,
      inputMode === 'voxel' ? 'flat out float st_packTile;' : '',
      LEGACY_UNIFORMS,
      mode.uniforms,
      'vec4 st_ftransform() {',
      '  return st_ProjectionMatrix * st_ModelViewMatrix * a_pack_vertex;',
      '}',
    ].join('\n');
    const vertexDefines = Object.entries({ ...BASE_DEFINES, ...defines })
      .filter(([, value]) => value !== undefined && value !== null && value !== false)
      .map(([key, value]) => `#define ${key} ${value === true ? 1 : value}`)
      .join('\n');
    // Parse Iris DRAWBUFFERS (fragment only; vertex source keeps null).
    const drawBuffers = null;
    const macros = {};
    for (const [key, macro] of pre.macros.entries()) {
      if (macro && !macro.params) macros[key] = macro.body;
    }
    return {
      source: `#version 300 es\n${vertexPreamble}\n${vertexDefines}\n${fragmentSource}\n`,
      errors: pre.errors,
      fragIndices,
      drawBuffers,
      macros,
    };
  }
  // Iris DRAWBUFFERS maps gl_FragData attachment order to colortex indices.
  // Packs may re-specify it later in the shader; the last active directive wins.
  let drawBuffers = null;
  if (stage === 'fragment') {
    const matches = [...replaced.code.matchAll(/DRAWBUFFERS\s*:\s*([0-9A-Fa-f]+)/g)];
    if (matches.length) {
      const digits = matches[matches.length - 1][1];
      drawBuffers = [...digits].map((digit) => parseInt(digit, 16));
    }
  }
  const header = `#version 300 es\n${stage === 'vertex' ? VERTEX_PREAMBLE : `${FRAGMENT_PREAMBLE}\n${FRAGMENT_OUTPUTS(fragIndices)}`}\n`;
  const defineHeader = Object.entries({ ...BASE_DEFINES, ...defines })
    .filter(([, value]) => value !== undefined && value !== null && value !== false)
    .map(([key, value]) => `#define ${key} ${value === true ? 1 : value}`)
    .join('\n');
  const macros = {};
  for (const [key, macro] of pre.macros.entries()) {
    if (macro && !macro.params) macros[key] = macro.body;
  }
  return {
    source: `${header}${defineHeader}\n${fragmentSource}\n`,
    errors: pre.errors,
    fragIndices,
    drawBuffers,
    macros,
  };
}

export function translateShaderPackProgram(pack, name, {
  dimension = 'overworld',
  defines = {},
  inputMode = 'fullscreen',
} = {}) {
  const vertexPath = shaderPackProgramPath(pack, name, 'vertex', dimension);
  const fragmentPath = shaderPackProgramPath(pack, name, 'fragment', dimension);
  const missing = [];
  if (!vertexPath) missing.push(`${name}.vsh`);
  if (!fragmentPath) missing.push(`${name}.fsh`);
  if (missing.length) {
    return { name, ok: false, missing, error: `missing shader program files: ${missing.join(', ')}`, vertex: null, fragment: null };
  }
  let vertex;
  let fragment;
  try {
    vertex = translateShaderPackSource(pack.readText(vertexPath), { stage: 'vertex', pack, entryPath: vertexPath, defines, inputMode });
    fragment = translateShaderPackSource(pack.readText(fragmentPath), {
      stage: 'fragment', pack, entryPath: fragmentPath, defines, inputMode,
      alphaTest: inputMode !== 'fullscreen',
    });
  } catch (error) {
    return { name, ok: false, missing: [], error: String(error?.message || error), vertex: null, fragment: null };
  }
  const errors = [...vertex.errors, ...fragment.errors];
  return {
    name,
    ok: errors.length === 0,
    missing: [],
    error: errors.length ? errors.map((entry) => `${entry.path}:${entry.line}: ${entry.message}`).join('\n') : null,
    vertex: vertex.source,
    fragment: fragment.source,
    vertexPath,
    fragmentPath,
    fragIndices: fragment.fragIndices,
    drawBuffers: fragment.drawBuffers || null,
    inputMode,
    macros: fragment.macros || {},
  };
}

export function listShaderPackPrograms(pack, dimension = 'overworld') {
  const names = new Set();
  const worlds = dimension === 'nether' ? ['world-1']
    : dimension === 'end' ? ['world1']
      : ['world0', 'world', 'overworld'];
  const rootEntries = [...pack.files.keys()];
  for (const path of rootEntries) {
    if (path.endsWith('.fsh') || path.endsWith('.vsh') || path.endsWith('.glsl')) {
      const base = path.replace(/\.(fsh|vsh|glsl)$/, '');
      if (!base.includes('/')) names.add(base);
    }
  }
  for (const world of worlds) {
    for (const path of rootEntries) {
      if (!path.startsWith(`${world}/`)) continue;
      if (!/\.(fsh|vsh|glsl)$/.test(path)) continue;
      const base = path.slice(world.length + 1).replace(/\.(fsh|vsh|glsl)$/, '');
      if (!base.includes('/')) names.add(base);
    }
  }
  // Preferred render order; unknown names sort after the standard chain.
  const order = ['shadow', 'shadowcomp', 'gbuffers_terrain', 'gbuffers_water', 'gbuffers_textured', 'gbuffers_basic',
    'gbuffers_block', 'gbuffers_entities', 'gbuffers_hand', 'deferred', 'deferred1', 'composite', 'composite1', 'composite2',
    'composite3', 'composite4', 'composite5', 'composite6', 'composite7', 'composite8', 'composite9', 'composite10',
    'composite11', 'composite12', 'composite13', 'composite14', 'composite15', 'final', 'prepare', 'prepare1'];
  return [...names].sort((a, b) => {
    const ai = order.indexOf(a);
    const bi = order.indexOf(b);
    if (ai >= 0 && bi >= 0) return ai - bi;
    if (ai >= 0) return -1;
    if (bi >= 0) return 1;
    return a.localeCompare(b);
  });
}

export function shaderPackTexturePath(pack, name) {
  const raw = pack?.customTextures?.[name];
  if (!raw) return null;
  const candidates = [POSIX_NORMALIZE(raw)];
  if (!raw.includes('/')) candidates.push(POSIX_NORMALIZE(`tex/${raw}`));
  for (const candidate of candidates) {
    if (pack.bytes(candidate)) return candidate;
  }
  return null;
}

// shaders.properties custom uniforms (`uniform.float.timeAngle=...`,
// `variable.float.tAmin=...`) are small numeric expressions evaluated in
// declaration order. BSL and Solas both derive their day/night `timeAngle`,
// `timeBrightness` and `shadowFade` this way from Iris' `sunAngle`, so a fixed
// noon value cannot drive a real day/night cycle. This is a deliberately tiny
// arithmetic evaluator (no eval), supporting the functions those properties use.
function tokenizePackExpression(source) {
  const tokens = [];
  const text = String(source || '');
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (/\s/.test(ch)) { i += 1; continue; }
    const number = /^(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?/.exec(text.slice(i));
    if (number) {
      tokens.push({ type: 'number', value: Number(number[0]) });
      i += number[0].length;
      continue;
    }
    const identifier = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*/.exec(text.slice(i));
    if (identifier) {
      tokens.push({ type: 'id', value: identifier[0] });
      i += identifier[0].length;
      continue;
    }
    const two = text.slice(i, i + 2);
    if (['<=', '>=', '==', '!=', '&&', '||'].includes(two)) {
      tokens.push({ type: 'op', value: two });
      i += 2;
      continue;
    }
    if ('+-*/%()?:,<>!'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i += 1;
      continue;
    }
    throw new Error(`unsupported token ${ch}`);
  }
  return tokens;
}

function callPackFunction(rawName, args) {
  const name = String(rawName || '').toLowerCase();
  const a = Number(args[0]) || 0;
  const b = Number(args[1]) || 0;
  const c = Number(args[2]) || 0;
  switch (name) {
    case 'if': return a !== 0 ? b : c;
    case 'frac': return a - Math.floor(a);
    case 'clamp': return Math.min(Math.max(a, b), c);
    case 'max': return Math.max(a, b);
    case 'min': return Math.min(a, b);
    case 'sin': return Math.sin(a);
    case 'cos': return Math.cos(a);
    case 'tan': return Math.tan(a);
    case 'abs': return Math.abs(a);
    case 'floor': return Math.floor(a);
    case 'ceil': return Math.ceil(a);
    case 'round': return Math.round(a);
    case 'sqrt': return Math.sqrt(a);
    case 'sign': return Math.sign(a);
    case 'pow': return Math.pow(a, b);
    case 'mod': return a - b * Math.floor(a / b);
    case 'step': return a >= b ? 1 : 0;
    case 'smoothstep': {
      const t = Math.min(1, Math.max(0, (c - a) / (b - a || 1)));
      return t * t * (3 - 2 * t);
    }
    case 'mix': return a + (b - a) * c;
    case 'exp': return Math.exp(a);
    case 'log': return Math.log(a);
    case 'atan': return Math.atan2(a, b || 1);
    case 'asin': return Math.asin(a);
    case 'acos': return Math.acos(a);
    default: return 0;
  }
}

export function evaluatePackExpression(source, scope = {}) {
  let tokens;
  try { tokens = tokenizePackExpression(source); } catch { return null; }
  let pos = 0;
  const peek = () => tokens[pos];
  const take = () => tokens[pos++];
  const peekOp = (value) => peek()?.type === 'op' && peek().value === value;
  const read = (name) => (Object.prototype.hasOwnProperty.call(scope, name) ? Number(scope[name]) || 0 : 0);
  const parseExpression = () => parseTernary();
  const parseTernary = () => {
    const condition = parseOr();
    if (peekOp('?')) {
      take();
      const whenTrue = parseExpression();
      if (!peekOp(':')) throw new Error('expected :');
      take();
      const whenFalse = parseExpression();
      return condition !== 0 ? whenTrue : whenFalse;
    }
    return condition;
  };
  const parseOr = () => {
    let value = parseAnd();
    while (peekOp('||')) { take(); const right = parseAnd(); value = value !== 0 || right !== 0 ? 1 : 0; }
    return value;
  };
  const parseAnd = () => {
    let value = parseEquality();
    while (peekOp('&&')) { take(); const right = parseEquality(); value = value !== 0 && right !== 0 ? 1 : 0; }
    return value;
  };
  const parseEquality = () => {
    let value = parseRelational();
    while (peekOp('==') || peekOp('!=')) {
      const op = take().value;
      const right = parseRelational();
      value = (op === '==' ? value === right : value !== right) ? 1 : 0;
    }
    return value;
  };
  const parseRelational = () => {
    let value = parseAdditive();
    while (peekOp('<') || peekOp('<=') || peekOp('>') || peekOp('>=')) {
      const op = take().value;
      const right = parseAdditive();
      value = (op === '<' ? value < right : op === '<=' ? value <= right : op === '>' ? value > right : value >= right) ? 1 : 0;
    }
    return value;
  };
  const parseAdditive = () => {
    let value = parseMultiplicative();
    while (peekOp('+') || peekOp('-')) {
      const op = take().value;
      const right = parseMultiplicative();
      value = op === '+' ? value + right : value - right;
    }
    return value;
  };
  const parseMultiplicative = () => {
    let value = parseUnary();
    while (peekOp('*') || peekOp('/') || peekOp('%')) {
      const op = take().value;
      const right = parseUnary();
      value = op === '*' ? value * right : op === '/' ? value / right : value - right * Math.floor(value / right);
    }
    return value;
  };
  const parseUnary = () => {
    if (peekOp('+')) { take(); return parseUnary(); }
    if (peekOp('-')) { take(); return -parseUnary(); }
    if (peekOp('!')) { take(); return parseUnary() !== 0 ? 0 : 1; }
    return parsePrimary();
  };
  const parsePrimary = () => {
    const token = take();
    if (!token) throw new Error('unexpected end');
    if (token.type === 'number') return token.value;
    if (token.type === 'id') {
      if (peekOp('(')) {
        take();
        const args = [];
        if (!peekOp(')')) {
          args.push(parseExpression());
          while (peekOp(',')) { take(); args.push(parseExpression()); }
        }
        if (!peekOp(')')) throw new Error('expected )');
        take();
        return callPackFunction(token.value, args);
      }
      return read(token.value);
    }
    if (token.value === '(') {
      const value = parseExpression();
      if (!peekOp(')')) throw new Error('expected )');
      take();
      return value;
    }
    throw new Error(`unexpected token ${token.value}`);
  };
  try {
    const value = parseExpression();
    if (pos !== tokens.length) return null;
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

export function evaluatePackCustomUniforms(customUniforms, baseScope = {}) {
  const scope = {};
  for (const [key, raw] of Object.entries(baseScope || {})) {
    if (raw && typeof raw === 'object') {
      for (const [innerKey, innerValue] of Object.entries(raw)) {
        if (Number.isFinite(Number(innerValue))) scope[`${key}.${innerKey}`] = Number(innerValue);
      }
    } else if (Number.isFinite(Number(raw))) {
      scope[key] = Number(raw);
    }
  }
  const uniforms = {};
  const variables = {};
  for (const [key, expression] of Object.entries(customUniforms || {})) {
    const match = /^(uniform|variable)\.(float|int|bool)\.(.+)$/.exec(key);
    if (!match || typeof expression !== 'string') continue;
    const value = evaluatePackExpression(expression, scope);
    if (value == null) continue;
    const numeric = match[2] === 'bool' ? (value !== 0 ? 1 : 0) : (match[2] === 'int' ? Math.trunc(value) : value);
    scope[match[3]] = numeric;
    if (match[1] === 'uniform') uniforms[match[3]] = numeric;
    else variables[match[3]] = numeric;
  }
  return { uniforms, variables, scope };
}

export { BASE_DEFINES };
