// Terrain Diffusion plugin (built-in).
//
// Adapts the procedural pipeline from xandergos/terrain-diffusion
// (https://github.com/xandergos/terrain-diffusion, MIT) to a zero-dependency
// browser plugin: five Perlin fBm fields (elevation, temperature, temperature
// spread, precipitation, precipitation spread) are quantile-mapped to
// physical-looking targets, combined through the same lapse-rate and aridity
// shaping, then refined with diffusion smoothing and slope-weighted detail.
// The repository's learned checkpoints are Python weights and are not bundled;
// this keeps the synthetic-map stage deterministic and offline while
// exercising the same outputs and controls.
//
// Sampling is pointwise in world space (plus a finite diffusion kernel), so
// preview tiles, origin shifts and later expansion agree with generate().

const PRESETS = {
  balanced: { temp: 0, precip: 0 },
  verdant: { temp: 0.06, precip: 0.4 },
  arid: { temp: 0.32, precip: -0.4 },
  frozen: { temp: -0.55, precip: -0.04 },
};

// 64 * 0.95 was the original wavelength for a 64-wide default volume. Fixing
// it in world units keeps the same world continuous when the selected volume
// moves or grows.
const BASE_WAVELENGTH = 64 * 0.95;
const FIELD_SIGMA_FBM4 = 0.19;
const FIELD_SIGMA_FBM2 = 0.21;

function erfApprox(x) {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t
    - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
  return sign * y;
}

// Rank-normalising a bounded grid behaved like a normal CDF of the fBm field.
// The analytic CDF gives the same quantile shape at any world coordinate, so
// previews and generated chunks line up.
function quantileFromFbm(value, sigma) {
  const q = 0.5 * (1 + erfApprox(value / (sigma * Math.SQRT2)));
  return q < 0.0005 ? 0.0005 : (q > 0.9995 ? 0.9995 : q);
}

const STRATA_BLOCKS = [
  'minecraft:white_terracotta',
  'minecraft:yellow_terracotta',
  'minecraft:orange_terracotta',
  'minecraft:terracotta',
  'minecraft:red_terracotta',
  'minecraft:brown_terracotta',
  'minecraft:light_gray_terracotta',
];

function positiveMod(value, modulus) {
  return ((value % modulus) + modulus) % modulus;
}

function buildConfig(height, params, math) {
  const { clamp } = math;
  const preset = PRESETS[params.biomePreset] || PRESETS.balanced;
  const baseY = -Math.floor(height / 2);
  const waterLocal = height <= 2
    ? 0
    : clamp(Math.round((height - 1) * (0.2 + params.seaLevel * 0.5)), 1, height - 2);
  const waterWorld = baseY + waterLocal;
  const topWorld = baseY + height - 1;
  const landStartWorld = Math.min(topWorld, waterWorld + 1);
  const effectiveSea = clamp(params.seaLevel - params.landBias * 0.5, 0.03, 0.85);
  return {
    wavelength: Math.max(24, BASE_WAVELENGTH * params.featureScale),
    tempShift: params.temperature + preset.temp,
    precipShift: params.moisture + preset.precip,
    baseY,
    waterWorld,
    landStartWorld,
    landSpan: Math.max(1, topWorld - landStartWorld),
    topWorld,
    oceanDepth: Math.max(1, waterLocal - 1),
    seaCutoff: 2 * effectiveSea - 1,
    relief: clamp(params.relief, 0.05, 1),
  };
}

function rawElevation(ctx, wx, wz, config) {
  const { math, noise } = ctx;
  const value = noise.fbm2(wx, wz, {
    frequency: 1 / config.wavelength,
    octaves: 4,
    gain: 0.5,
    salt: 'elevation',
  });
  const t = 2 * quantileFromFbm(value, FIELD_SIGMA_FBM4) - 1;
  if (t < config.seaCutoff) {
    return -((config.seaCutoff - t) / Math.max(0.05, config.seaCutoff + 1));
  }
  return (t - config.seaCutoff) / Math.max(0.05, 1 - config.seaCutoff);
}

function diffusedElevation(ctx, wx, wz, config) {
  const { math, params } = ctx;
  const center = rawElevation(ctx, wx, wz, config);
  const steps = Math.max(0, Math.round(Number(params.diffusionSteps) || 0));
  if (steps <= 0) return center;
  // Fixed-support cross kernel: diffusionSteps widens and strengthens the
  // blend without changing the field's world-space alignment.
  const radius = 1 + steps * 0.45;
  const smooth = (
    center * 2
    + rawElevation(ctx, wx + radius, wz, config)
    + rawElevation(ctx, wx - radius, wz, config)
    + rawElevation(ctx, wx, wz + radius, config)
    + rawElevation(ctx, wx, wz - radius, config)
  ) / 6;
  return math.lerp(center, smooth, Math.min(0.75, steps * 0.075));
}

function profileAt(ctx, wx, wz, config) {
  const { math, noise, params } = ctx;
  const { clamp, lerp, saturate } = math;
  const wavelength = config.wavelength;
  const diffused = diffusedElevation(ctx, wx, wz, config);
  const detailCoarse = noise.fbm2(wx, wz, {
    frequency: 1 / Math.max(8, 22 * params.featureScale),
    octaves: 3,
    gain: 0.5,
    salt: 'detail-coarse',
  });
  const detailFine = noise.fbm2(wx, wz, {
    frequency: 1 / Math.max(3, 6 * params.featureScale),
    octaves: 2,
    gain: 0.6,
    salt: 'detail-fine',
  });
  const left = rawElevation(ctx, wx - 1, wz, config);
  const right = rawElevation(ctx, wx + 1, wz, config);
  const up = rawElevation(ctx, wx, wz - 1, config);
  const down = rawElevation(ctx, wx, wz + 1, config);
  const slope = Math.hypot(right - left, down - up) * 0.5;
  const slopeFactor = Math.pow(saturate(slope * 7.5), 1.35);
  let elevation = diffused
    + (detailCoarse * 0.72 + detailFine * 0.48) * params.detail * slopeFactor * 0.46;
  if (elevation > 0 && params.terraces) {
    const stepped = Math.round(saturate(elevation) * 7) / 7;
    elevation = lerp(elevation, stepped, 0.78);
  }
  const qTemp = quantileFromFbm(
    noise.fbm2(wx, wz, { frequency: 1 / (wavelength * 0.8), octaves: 2, gain: 0.5, salt: 'temperature' }),
    FIELD_SIGMA_FBM2,
  );
  const qTempSpread = quantileFromFbm(
    noise.fbm2(wx, wz, { frequency: 1 / wavelength, octaves: 4, gain: 0.5, salt: 'temperature-spread' }),
    FIELD_SIGMA_FBM4,
  );
  const qPrecip = quantileFromFbm(
    noise.fbm2(wx, wz, { frequency: 1 / (wavelength * 0.9), octaves: 4, gain: 0.5, salt: 'precipitation' }),
    FIELD_SIGMA_FBM4,
  );
  const qPrecipSpread = quantileFromFbm(
    noise.fbm2(wx, wz, { frequency: 1 / wavelength, octaves: 4, gain: 0.5, salt: 'precipitation-spread' }),
    FIELD_SIGMA_FBM4,
  );
  const temperature = clamp(
    Math.pow(qTemp, 0.72) * 2 - 1 + config.tempShift - Math.max(0, elevation) * 0.28,
    -1,
    1,
  );
  const precip = clamp(Math.pow(qPrecip, 0.82) * 2 - 1 + config.precipShift, -1, 1);
  const snowBias = (2 * qTempSpread - 1) * 0.14 - (2 * qPrecipSpread - 1) * 0.08;
  let top;
  if (elevation < 0) {
    top = Math.round(config.waterWorld - 1 + elevation * config.oceanDepth * 0.85);
    top = clamp(top, config.baseY, Math.max(config.baseY, config.waterWorld - 1));
  } else {
    top = config.waterWorld + 1
      + Math.round(saturate(elevation) * config.landSpan * config.relief);
    top = clamp(top, config.landStartWorld, config.topWorld);
  }
  return { elevation, temperature, precip, snowBias, topWorld: top };
}

function classifySurface(profile, slope, config, blocks, math) {
  const { elevation, temperature, precip, snowBias, topWorld } = profile;
  const cold = temperature < -0.46 + snowBias;
  const frozen = temperature < -0.68 + snowBias;
  const hotDry = temperature > 0.28 && precip < -0.05;
  const dry = precip < -0.28 && temperature > -0.25;
  const lush = precip > 0.24 && temperature > -0.2;
  const summit = elevation > 0.84 && config.landSpan > 5;
  const steep = slope >= Math.max(2, Math.round((config.landSpan + 1) * 0.32));
  let surface;
  let subsurface;
  if (elevation < 0) {
    const waterDepth = config.waterWorld - topWorld;
    if (frozen && precip > -0.2) {
      surface = blocks.gravel;
      subsurface = blocks.stone;
    } else if (waterDepth <= 2) {
      surface = precip > 0.2 ? blocks.clay : (cold ? blocks.gravel : blocks.sand);
      subsurface = cold ? blocks.gravel : blocks.sand;
    } else {
      surface = cold ? blocks.gravel : blocks.sand;
      subsurface = blocks.stone;
    }
  } else if (frozen || summit) {
    surface = blocks.snow;
    subsurface = temperature < -0.2 ? blocks.snow : blocks.stone;
  } else if (cold) {
    surface = steep ? blocks.stone : (lush ? blocks.grass : blocks.snow);
    subsurface = steep ? blocks.stone : blocks.dirt;
  } else if (steep && elevation > 0.28) {
    surface = temperature < -0.12 ? blocks.stone : blocks.gravel;
    subsurface = blocks.stone;
  } else if (topWorld <= config.waterWorld + 2 + (config.relief > 0.7 ? 1 : 0) && elevation < 0.16) {
    surface = hotDry ? blocks.redSand : (precip > 0.35 ? blocks.clay : (config.tempShift < -0.2 ? blocks.gravel : blocks.sand));
    subsurface = surface;
  } else if (hotDry) {
    surface = precip < -0.45 ? blocks.redSand : blocks.sand;
    subsurface = precip < -0.58 ? blocks.redSand : blocks.sand;
  } else if (dry) {
    surface = precip < -0.52 ? blocks.coarseDirt : blocks.grass;
    subsurface = precip < -0.52 ? blocks.coarseDirt : blocks.dirt;
  } else if (lush) {
    surface = precip > 0.62 && temperature > 0.22 ? blocks.moss : blocks.grass;
    subsurface = blocks.dirt;
  } else {
    surface = blocks.grass;
    subsurface = blocks.dirt;
  }
  const previewBlock = elevation < 0
    ? (temperature < -0.68 ? blocks.ice : blocks.water)
    : surface;
  return { surface, subsurface, previewBlock };
}

function columnSlope(tops, x, z, width, depth, stepX = 1, stepZ = 1) {
  const index = z * width + x;
  const top = tops[index];
  const left = tops[z * width + Math.max(0, x - 1)];
  const right = tops[z * width + Math.min(width - 1, x + 1)];
  const up = tops[Math.max(0, z - 1) * width + x];
  const down = tops[Math.min(depth - 1, z + 1) * width + x];
  return Math.max(
    Math.abs(top - left) / stepX,
    Math.abs(top - right) / stepX,
    Math.abs(top - up) / stepZ,
    Math.abs(top - down) / stepZ,
  );
}

export default {
  apiVersion: 1,
  id: 'terrain-diffusion',
  name: 'Terrain Diffusion',
  author: 'Setpiece',
  version: '1.0.0',
  description: 'Quantile-mapped climate fields and coarse-to-fine diffusion refinement, adapted from the procedural stage of xandergos/terrain-diffusion.',
  parameters: [
    {
      key: 'featureScale',
      label: 'Feature scale',
      type: 'range',
      min: 0.25,
      max: 4,
      step: 0.05,
      default: 1,
      help: 'Scales the continental wavelength. Smaller values pack more mountain ranges into the grid.',
    },
    {
      key: 'relief',
      label: 'Relief',
      type: 'range',
      min: 0.2,
      max: 1,
      step: 0.02,
      default: 0.72,
      help: 'Vertical amplitude of land above sea level.',
    },
    {
      key: 'seaLevel',
      label: 'Sea level',
      type: 'range',
      min: 0,
      max: 0.75,
      step: 0.01,
      default: 0.34,
      help: 'Fraction of columns below the water line.',
    },
    {
      key: 'detail',
      label: 'Detail',
      type: 'range',
      min: 0,
      max: 1,
      step: 0.05,
      default: 0.55,
      help: 'Slope-weighted fine noise restored after diffusion smoothing.',
    },
    {
      key: 'diffusionSteps',
      label: 'Diffusion steps',
      type: 'range',
      min: 0,
      max: 12,
      step: 1,
      default: 4,
      help: 'Coarse-to-fine refinement passes. More steps smooth the macro shape before detail is restored.',
    },
    {
      key: 'temperature',
      label: 'Temperature',
      type: 'range',
      min: -1,
      max: 1,
      step: 0.05,
      default: 0,
    },
    {
      key: 'moisture',
      label: 'Moisture',
      type: 'range',
      min: -1,
      max: 1,
      step: 0.05,
      default: 0,
    },
    {
      key: 'landBias',
      label: 'Land bias',
      type: 'range',
      min: -0.4,
      max: 0.4,
      step: 0.02,
      default: 0.04,
      help: 'Positive values favour land over ocean without changing the noise frequency.',
    },
    {
      key: 'biomePreset',
      label: 'Climate',
      type: 'select',
      options: [
        { value: 'balanced', label: 'Balanced' },
        { value: 'verdant', label: 'Verdant' },
        { value: 'arid', label: 'Arid' },
        { value: 'frozen', label: 'Frozen' },
      ],
      default: 'balanced',
    },
    {
      key: 'terraces',
      label: 'Terrace land',
      type: 'checkbox',
      default: false,
      help: 'Quantise land heights into stepped bands for mesa-like slopes.',
    },
  ],

  generate(ctx) {
    const { width, height, depth, params, blocks, math, noise } = ctx;
    const config = buildConfig(height, params, math);
    const columns = width * depth;
    const profiles = new Array(columns);
    const tops = new Int32Array(columns);
    for (let z = 0; z < depth; z += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = z * width + x;
        const profile = profileAt(ctx, ctx.worldX(x), ctx.worldZ(z), config);
        profiles[index] = profile;
        tops[index] = profile.topWorld;
      }
    }
    const surfaces = new Array(columns);
    const subsurfaces = new Array(columns);
    for (let z = 0; z < depth; z += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = z * width + x;
        // Surface slope uses the final neighbour tops, matching the original
        // second pass.
        const top = tops[index];
        const left = tops[z * width + Math.max(0, x - 1)];
        const right = tops[z * width + Math.min(width - 1, x + 1)];
        const up = tops[Math.max(0, z - 1) * width + x];
        const down = tops[Math.min(depth - 1, z + 1) * width + x];
        const slope = Math.max(Math.abs(top - left), Math.abs(top - right), Math.abs(top - up), Math.abs(top - down));
        const classified = classifySurface(profiles[index], slope, config, blocks, math);
        surfaces[index] = classified.surface;
        subsurfaces[index] = classified.subsurface;
      }
    }
    const minWorldY = ctx.minOrigin[1];
    const maxWorldY = minWorldY + height - 1;
    const cells = [];
    for (let z = 0; z < depth; z += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = z * width + x;
        const wx = ctx.worldX(x);
        const wz = ctx.worldZ(z);
        const profile = profiles[index];
        const top = tops[index];
        const surface = surfaces[index];
        const subsurface = subsurfaces[index];
        const dryStrata = profile.elevation >= 0 && profile.temperature > 0.1 && profile.precip < -0.15;
        const bandOffset = Math.round(noise.value2(wx * 0.11, wz * 0.11, 'strata-offset') * 2);
        const fillStart = Math.max(config.baseY, minWorldY);
        const fillEnd = Math.min(top, maxWorldY);
        for (let wy = fillStart; wy <= fillEnd; wy += 1) {
          const depthFromTop = top - wy;
          let block;
          if (wy === config.baseY) {
            block = blocks.bedrock;
          } else if (depthFromTop === 0) {
            block = surface;
          } else if (depthFromTop <= 3) {
            block = subsurface;
          } else if (dryStrata && depthFromTop <= 10) {
            block = STRATA_BLOCKS[positiveMod(Math.floor((wy + bandOffset) / 2), STRATA_BLOCKS.length)];
          } else {
            const band = positiveMod(Math.floor((wy + bandOffset) / 3), 9);
            block = band === 0 ? blocks.andesite
              : (band === 2 ? blocks.granite : (band === 4 ? blocks.diorite : blocks.stone));
          }
          cells.push({ x, y: wy - minWorldY, z, block });
        }
        if (profile.elevation < 0) {
          const freezing = profile.temperature < -0.68;
          const waterStart = Math.max(top + 1, minWorldY);
          const waterEnd = Math.min(config.waterWorld, maxWorldY);
          for (let wy = waterStart; wy <= waterEnd; wy += 1) {
            const block = freezing && wy === config.waterWorld ? blocks.ice : blocks.water;
            cells.push({ x, y: wy - minWorldY, z, block });
          }
        }
      }
    }
    return { dimensions: [width, height, depth], cells };
  },

  preview(ctx) {
    const { width, depth, height, params, blocks, math } = ctx;
    const config = buildConfig(height, params, math);
    const columns = width * depth;
    const profiles = new Array(columns);
    const tops = new Float32Array(columns);
    for (let z = 0; z < depth; z += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = z * width + x;
        const profile = profileAt(ctx, ctx.worldX(x), ctx.worldZ(z), config);
        profiles[index] = profile;
        tops[index] = profile.topWorld;
      }
    }
    const stepX = Math.max(1e-6, Number(ctx.stepX) || 1);
    const stepZ = Math.max(1e-6, Number(ctx.stepZ) || 1);
    const outTops = new Float32Array(columns);
    const outBlocks = new Array(columns);
    for (let z = 0; z < depth; z += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = z * width + x;
        const profile = profiles[index];
        const slope = columnSlope(tops, x, z, width, depth, stepX, stepZ);
        const classified = classifySurface(profile, slope, config, blocks, math);
        outBlocks[index] = classified.previewBlock;
        outTops[index] = profile.elevation < 0
          ? Math.max(profile.topWorld, config.waterWorld)
          : profile.topWorld;
      }
    }
    return { width, depth, tops: outTops, blocks: outBlocks };
  },
};
