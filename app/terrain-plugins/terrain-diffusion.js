// Terrain Diffusion plugin (built-in).
//
// Adapts the procedural pipeline from xandergos/terrain-diffusion
// (https://github.com/xandergos/terrain-diffusion, MIT) to a zero-dependency
// browser plugin: five Perlin fBm fields (elevation, temperature, temperature
// spread, precipitation, precipitation spread) are empirical-quantile mapped to
// physical-looking targets, combined through the same lapse-rate and aridity
// shaping, then refined from a coarse grid with diffusion iterations and
// slope-weighted detail noise. The repository's learned checkpoints are Python
// weights and are not bundled; this keeps the synthetic-map stage deterministic
// and offline while exercising the same outputs and controls.

const PRESETS = {
  balanced: { temp: 0, precip: 0 },
  verdant: { temp: 0.06, precip: 0.4 },
  arid: { temp: 0.32, precip: -0.4 },
  frozen: { temp: -0.55, precip: -0.04 },
};

function rankNormalize(values) {
  const count = values.length;
  const order = Array.from({ length: count }, (_, index) => index);
  order.sort((a, b) => (values[a] - values[b]) || (a - b));
  const out = new Float64Array(count);
  const divisor = Math.max(1, count - 1);
  for (let rank = 0; rank < count; rank += 1) out[order[rank]] = rank / divisor;
  return out;
}

function bilinearUpsample(coarse, cw, cd, width, depth) {
  const out = new Float64Array(width * depth);
  for (let z = 0; z < depth; z += 1) {
    const gz = Math.max(0, Math.min(cd - 1, ((z + 0.5) / depth) * cd - 0.5));
    const z0 = Math.floor(gz);
    const z1 = Math.min(cd - 1, z0 + 1);
    const tz = gz - z0;
    for (let x = 0; x < width; x += 1) {
      const gx = Math.max(0, Math.min(cw - 1, ((x + 0.5) / width) * cw - 0.5));
      const x0 = Math.floor(gx);
      const x1 = Math.min(cw - 1, x0 + 1);
      const tx = gx - x0;
      const a = coarse[z0 * cw + x0] * (1 - tx) + coarse[z0 * cw + x1] * tx;
      const b = coarse[z1 * cw + x0] * (1 - tx) + coarse[z1 * cw + x1] * tx;
      out[z * width + x] = a * (1 - tz) + b * tz;
    }
  }
  return out;
}

function diffuseHeightField(source, width, depth, passes) {
  let current = source;
  let next = new Float64Array(source.length);
  const strength = passes > 0 ? 0.72 : 0;
  for (let pass = 0; pass < passes; pass += 1) {
    for (let z = 0; z < depth; z += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = z * width + x;
        let sum = 0;
        let weight = 0;
        for (let dz = -1; dz <= 1; dz += 1) {
          const nz = Math.max(0, Math.min(depth - 1, z + dz));
          for (let dx = -1; dx <= 1; dx += 1) {
            const nx = Math.max(0, Math.min(width - 1, x + dx));
            const w = dx === 0 && dz === 0 ? 4 : (dx === 0 || dz === 0 ? 2 : 1);
            sum += current[nz * width + nx] * w;
            weight += w;
          }
        }
        const average = sum / weight;
        next[index] = current[index] + (average - current[index]) * strength;
      }
    }
    const swap = current;
    current = next;
    next = swap;
  }
  return current;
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
    const { clamp, lerp, smoothstep, saturate } = math;
    const preset = PRESETS[params.biomePreset] || PRESETS.balanced;
    const tempShift = params.temperature + preset.temp;
    const precipShift = params.moisture + preset.precip;
    const wavelength = Math.max(24, Math.max(width, depth) * 0.95 * params.featureScale);
    const coarseStep = clamp(Math.round(Math.max(width, depth) / 20), 2, 8);
    const cw = Math.max(2, Math.ceil(width / coarseStep));
    const cd = Math.max(2, Math.ceil(depth / coarseStep));
    const coarseCount = cw * cd;
    const cellWidth = width / cw;
    const cellDepth = depth / cd;
    const rawElev = new Float64Array(coarseCount);
    const rawTemp = new Float64Array(coarseCount);
    const rawTempSpread = new Float64Array(coarseCount);
    const rawPrecip = new Float64Array(coarseCount);
    const rawPrecipSpread = new Float64Array(coarseCount);

    for (let cz = 0; cz < cd; cz += 1) {
      const z = (cz + 0.5) * cellDepth;
      for (let cx = 0; cx < cw; cx += 1) {
        const x = (cx + 0.5) * cellWidth;
        const index = cz * cw + cx;
        rawElev[index] = noise.fbm2(x, z, { frequency: 1 / wavelength, octaves: 4, gain: 0.5, salt: 'elevation' });
        rawTemp[index] = noise.fbm2(x, z, { frequency: 1 / (wavelength * 0.8), octaves: 2, gain: 0.5, salt: 'temperature' });
        rawTempSpread[index] = noise.fbm2(x, z, { frequency: 1 / wavelength, octaves: 4, gain: 0.5, salt: 'temperature-spread' });
        rawPrecip[index] = noise.fbm2(x, z, { frequency: 1 / (wavelength * 0.9), octaves: 4, gain: 0.5, salt: 'precipitation' });
        rawPrecipSpread[index] = noise.fbm2(x, z, { frequency: 1 / wavelength, octaves: 4, gain: 0.5, salt: 'precipitation-spread' });
      }
    }

    // Empirical quantile mapping is the browser-side analogue of
    // transform_perlin(source_quantiles, target_quantiles): Perlin's bell
    // distribution becomes a controlled uniform target before physical units
    // and climate limits are applied.
    const qElev = rankNormalize(rawElev);
    const qTemp = rankNormalize(rawTemp);
    const qTempSpread = rankNormalize(rawTempSpread);
    const qPrecip = rankNormalize(rawPrecip);
    const qPrecipSpread = rankNormalize(rawPrecipSpread);
    const effectiveSea = clamp(params.seaLevel - params.landBias * 0.5, 0.03, 0.85);
    const seaCutoff = 2 * effectiveSea - 1;
    const coarseElev = new Float64Array(coarseCount);
    const coarseTemp = new Float64Array(coarseCount);
    const coarseTempSpread = new Float64Array(coarseCount);
    const coarsePrecip = new Float64Array(coarseCount);
    const coarsePrecipSpread = new Float64Array(coarseCount);
    for (let i = 0; i < coarseCount; i += 1) {
      const t = 2 * qElev[i] - 1;
      coarseElev[i] = t < seaCutoff
        ? -((seaCutoff - t) / Math.max(0.05, seaCutoff + 1))
        : (t - seaCutoff) / Math.max(0.05, 1 - seaCutoff);
      coarseTemp[i] = Math.pow(qTemp[i], 0.72) * 2 - 1;
      coarseTempSpread[i] = 2 * qTempSpread[i] - 1;
      coarsePrecip[i] = Math.pow(qPrecip[i], 0.82) * 2 - 1;
      coarsePrecipSpread[i] = 2 * qPrecipSpread[i] - 1;
    }

    const baseElev = bilinearUpsample(coarseElev, cw, cd, width, depth);
    const baseTemp = bilinearUpsample(coarseTemp, cw, cd, width, depth);
    const baseTempSpread = bilinearUpsample(coarseTempSpread, cw, cd, width, depth);
    const basePrecip = bilinearUpsample(coarsePrecip, cw, cd, width, depth);
    const basePrecipSpread = bilinearUpsample(coarsePrecipSpread, cw, cd, width, depth);
    const diffusedElev = diffuseHeightField(baseElev, width, depth, Math.round(params.diffusionSteps));

    const waterLevelY = height <= 2
      ? 0
      : clamp(Math.round((height - 1) * (0.2 + params.seaLevel * 0.5)), 1, height - 2);
    const landStartY = Math.min(height - 1, waterLevelY + 1);
    const landSpan = Math.max(1, height - 1 - landStartY);
    const oceanDepth = Math.max(1, waterLevelY - 1);
    const columnTops = new Int32Array(width * depth);
    const columnElevations = new Float64Array(width * depth);
    const columnTemperatures = new Float64Array(width * depth);
    const columnPrecips = new Float64Array(width * depth);
    const columnSnow = new Float64Array(width * depth);
    const columnSurface = new Array(width * depth);
    const columnSubsurface = new Array(width * depth);

    for (let z = 0; z < depth; z += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = z * width + x;
        const detailCoarse = noise.fbm2(x, z, {
          frequency: 1 / Math.max(8, 22 * params.featureScale),
          octaves: 3,
          gain: 0.5,
          salt: 'detail-coarse',
        });
        const detailFine = noise.fbm2(x, z, {
          frequency: 1 / Math.max(3, 6 * params.featureScale),
          octaves: 2,
          gain: 0.6,
          salt: 'detail-fine',
        });
        const left = baseElev[z * width + Math.max(0, x - 1)];
        const right = baseElev[z * width + Math.min(width - 1, x + 1)];
        const up = baseElev[Math.max(0, z - 1) * width + x];
        const down = baseElev[Math.min(depth - 1, z + 1) * width + x];
        const slope = Math.hypot(right - left, down - up) * 0.5;
        const slopeFactor = Math.pow(saturate(slope * 7.5), 1.35);
        let elevation = diffusedElev[index]
          + (detailCoarse * 0.72 + detailFine * 0.48) * params.detail * slopeFactor * 0.46;
        if (elevation > 0 && params.terraces) {
          const stepped = Math.round(saturate(elevation) * 7) / 7;
          elevation = lerp(elevation, stepped, 0.78);
        }
        columnElevations[index] = elevation;
        let temperature = baseTemp[index] + tempShift - Math.max(0, elevation) * 0.28;
        let precip = basePrecip[index] + precipShift;
        const tempSpread = baseTempSpread[index];
        const precipSpread = basePrecipSpread[index];
        temperature = clamp(temperature, -1, 1);
        precip = clamp(precip, -1, 1);
        columnTemperatures[index] = temperature;
        columnPrecips[index] = precip;
        columnSnow[index] = (tempSpread * 0.14) - (precipSpread * 0.08);

        let top;
        if (elevation < 0) {
          top = Math.round(waterLevelY - 1 + elevation * oceanDepth * 0.85);
          top = clamp(top, 0, Math.max(0, waterLevelY - 1));
        } else {
          top = waterLevelY + 1 + Math.round(saturate(elevation) * landSpan * clamp(params.relief, 0.05, 1));
          top = clamp(top, landStartY, height - 1);
        }
        columnTops[index] = top;
      }
    }

    // Surface classification runs after every column height is known so slope
    // and beach tests use final neighbours rather than the coarse field.
    for (let z = 0; z < depth; z += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = z * width + x;
        const top = columnTops[index];
        const elevation = columnElevations[index];
        const temperature = columnTemperatures[index];
        const precip = columnPrecips[index];
        const snowBias = columnSnow[index];
        const left = columnTops[z * width + Math.max(0, x - 1)];
        const right = columnTops[z * width + Math.min(width - 1, x + 1)];
        const up = columnTops[Math.max(0, z - 1) * width + x];
        const down = columnTops[Math.min(depth - 1, z + 1) * width + x];
        const slope = Math.max(
          Math.abs(top - left), Math.abs(top - right),
          Math.abs(top - up), Math.abs(top - down),
        );
        const cold = temperature < -0.46 + snowBias;
        const frozen = temperature < -0.68 + snowBias;
        const hotDry = temperature > 0.28 && precip < -0.05;
        const dry = precip < -0.28 && temperature > -0.25;
        const lush = precip > 0.24 && temperature > -0.2;
        const summit = elevation > 0.84 && (height - landStartY) > 5;
        const steep = slope >= Math.max(2, Math.round((height - landStartY) * 0.32));
        let surface;
        let subsurface;
        if (elevation < 0) {
          const oceanDepthHere = waterLevelY - top;
          if (frozen && precip > -0.2) {
            surface = blocks.gravel;
            subsurface = blocks.stone;
          } else if (oceanDepthHere <= 2) {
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
        } else if (top <= waterLevelY + 2 + (params.relief > 0.7 ? 1 : 0) && elevation < 0.16) {
          surface = hotDry ? blocks.redSand : (precip > 0.35 ? blocks.clay : (tempShift < -0.2 ? blocks.gravel : blocks.sand));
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
        columnSurface[index] = surface;
        columnSubsurface[index] = subsurface;
      }
    }

    const cells = [];
    for (let z = 0; z < depth; z += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = z * width + x;
        const top = columnTops[index];
        const elevation = columnElevations[index];
        const temperature = columnTemperatures[index];
        const precip = columnPrecips[index];
        const surface = columnSurface[index];
        const subsurface = columnSubsurface[index];
        const dryStrata = elevation >= 0 && temperature > 0.1 && precip < -0.15;
        const bandOffset = Math.round(noise.value2(x * 0.11, z * 0.11, 'strata-offset') * 2);
        cells.push({ x, y: 0, z, block: blocks.bedrock });
        for (let y = 1; y <= top; y += 1) {
          const depthFromTop = top - y;
          let block;
          if (depthFromTop === 0) block = surface;
          else if (depthFromTop <= 3) block = subsurface;
          else if (dryStrata && depthFromTop <= 10) {
            block = STRATA_BLOCKS[((Math.floor((y + bandOffset) / 2) % STRATA_BLOCKS.length) + STRATA_BLOCKS.length) % STRATA_BLOCKS.length];
          } else {
            const band = Math.floor((y + bandOffset) / 3) % 9;
            block = band === 0 ? blocks.andesite
              : (band === 2 ? blocks.granite : (band === 4 ? blocks.diorite : blocks.stone));
          }
          cells.push({ x, y, z, block });
        }
        if (elevation < 0) {
          const freezing = temperature < -0.68;
          for (let y = top + 1; y <= waterLevelY; y += 1) {
            const block = freezing && y === waterLevelY ? blocks.ice : blocks.water;
            cells.push({ x, y, z, block });
          }
        }
      }
    }
    return { dimensions: [width, height, depth], cells };
  },
};
