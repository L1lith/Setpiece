// Realistic Terrain Generation plugin (built-in).
//
// An original JavaScript implementation of the terrain-shaping ideas described
// by whichonespink44/Realistic-Terrain-Generation
// (https://github.com/whichonespink44/Realistic-Terrain-Generation, GPL-3.0):
// a broad continental land/ocean field with coastal detail, regional climate,
// erosion, ridge and upland masks, a jittered-cell river network with valley
// shoulders, stepped mesas with banded terracotta strata, beaches, snow lines,
// rocky slopes and sparse surface trees. No Java source was copied; the plugin
// runs entirely through the Setpiece terrain plugin context and is intentionally
// deterministic for a given seed and parameters.
//
// All noise fields are sampled at world coordinates with fixed world
// wavelengths. Panning preview tiles, moving origin and expanding a selection
// therefore keep the same landscape.

const STRATA = [
  'minecraft:white_terracotta',
  'minecraft:yellow_terracotta',
  'minecraft:orange_terracotta',
  'minecraft:terracotta',
  'minecraft:red_terracotta',
  'minecraft:brown_terracotta',
  'minecraft:light_gray_terracotta',
];

const BASE_MAJOR = 64;
const TREE_SPACING = 6;

function positiveMod(value, modulus) {
  return ((value % modulus) + modulus) % modulus;
}

function buildConfig(height, params, math) {
  const { clamp } = math;
  const baseY = -Math.floor(height / 2);
  const waterLocal = height <= 2
    ? 0
    : clamp(Math.round((height - 1) * (0.14 + params.seaLevel * 0.56)), 1, height - 2);
  const waterWorld = baseY + waterLocal;
  const topWorld = baseY + height - 1;
  const landStartWorld = Math.min(topWorld, waterWorld + 1);
  const landSpan = Math.max(1, topWorld - landStartWorld);
  const oceanSpan = Math.max(1, waterLocal - 1);
  const landmassWavelength = BASE_MAJOR * 1.05 * params.continentalScale;
  return {
    major: BASE_MAJOR,
    landmassWavelength,
    coastWavelength: landmassWavelength * 0.125,
    regionWavelength: BASE_MAJOR * 0.72,
    erosionWavelength: BASE_MAJOR * 0.46,
    ridgeWavelength: BASE_MAJOR * 0.36,
    uplandWavelength: BASE_MAJOR * 0.58,
    plateauWavelength: BASE_MAJOR * 0.48,
    lowlandWavelength: BASE_MAJOR * 0.34,
    climateWavelength: BASE_MAJOR * 0.85,
    humidityWavelength: BASE_MAJOR * 0.64,
    baseY,
    waterWorld,
    landStartWorld,
    topWorld,
    landSpan,
    oceanSpan,
    riverSpacing: Math.max(10, BASE_MAJOR * 0.56 * params.riverSpacing),
    baseRiverWidth: Math.max(1.05, 1.25 * params.riverWidth),
  };
}

function profileAt(ctx, wx, wz, config) {
  const { noise, params, math } = ctx;
  const { clamp, lerp, smoothstep, saturate } = math;
  const landmass = noise.fbm2(wx, wz, {
    frequency: 1 / config.landmassWavelength,
    octaves: 2,
    gain: 0.5,
    salt: 'rtg-landmass',
  });
  const broad = 0.18 + 0.95 * landmass;
  const coastEdge = 1 - smoothstep(0.08, 0.38, Math.abs(broad));
  const coastDetail = noise.fbm2(wx, wz, {
    frequency: 1 / config.coastWavelength,
    octaves: 3,
    gain: 0.5,
    salt: 'rtg-coast',
  });
  const continental = broad + params.landBias + 0.085 * coastEdge * coastDetail;
  const region = noise.fbm2(wx, wz, {
    frequency: 1 / config.regionWavelength,
    octaves: 3,
    gain: 0.5,
    salt: 'rtg-region',
  });
  const erosionField = noise.fbm2(wx, wz, {
    frequency: 1 / config.erosionWavelength,
    octaves: 3,
    gain: 0.5,
    salt: 'rtg-erosion',
  });
  const erosionValue = clamp(erosionField * 0.5 + 0.5, 0, 1);
  const ridges = noise.ridged2(wx, wz, {
    frequency: 1 / config.ridgeWavelength,
    octaves: 3,
    gain: 0.5,
    salt: 'rtg-ridges',
  });
  const uplandField = noise.fbm2(wx, wz, {
    frequency: 1 / config.uplandWavelength,
    octaves: 3,
    gain: 0.5,
    salt: 'rtg-upland',
  });
  const plateauField = noise.fbm2(wx, wz, {
    frequency: 1 / config.plateauWavelength,
    octaves: 2,
    gain: 0.5,
    salt: 'rtg-plateau',
  });
  const lowlandField = noise.fbm2(wx, wz, {
    frequency: 1 / config.lowlandWavelength,
    octaves: 3,
    gain: 0.5,
    salt: 'rtg-lowland',
  });
  const weirdField = noise.fbm2(wx, wz, {
    frequency: 1 / (config.major * 0.3),
    octaves: 2,
    gain: 0.5,
    salt: 'rtg-weirdness',
  });
  const temperature = clamp(noise.fbm2(wx, wz, {
    frequency: 1 / config.climateWavelength,
    octaves: 3,
    gain: 0.5,
    salt: 'rtg-temperature',
  }) + params.temperature, -1, 1);
  const humidity = clamp(noise.fbm2(wx, wz, {
    frequency: 1 / config.humidityWavelength,
    octaves: 3,
    gain: 0.5,
    salt: 'rtg-humidity',
  }) + params.moisture, -1, 1);
  const inland = smoothstep(0.015, 0.26, continental);
  const ruggedMask = smoothstep(0.05, 0.45, uplandField * 0.55 + region * 0.3 + 0.5) * inland;
  const lowApproach = smoothstep(0.12, 0.72, erosionValue + region * 0.16);
  void lowApproach;
  const mountainMask = smoothstep(0.02, 0.47, ridges)
    * smoothstep(0.22, 0.78, 1 - erosionValue)
    * smoothstep(0.02, 0.24, continental)
    * (0.62 + 0.38 * smoothstep(-0.15, 0.4, region));
  const plateauMask = smoothstep(0.3, 0.72, plateauField * 0.5 + 0.5 + region * 0.16)
    * smoothstep(0.06, 0.28, continental)
    * (1 - smoothstep(0.4, 0.85, erosionValue))
    * (1 - mountainMask * 0.75);
  const aridMask = smoothstep(0.08, 0.62, -humidity * 0.5 + temperature * 0.38 + lowlandField * 0.26)
    * smoothstep(0.02, 0.22, continental);
  const wetlandMask = smoothstep(0.18, 0.68, humidity * 0.55 + lowlandField * 0.3 - Math.abs(continental) * 0.28)
    * smoothstep(-0.08, 0.2, continental)
    * (1 - mountainMask);
  let h;
  if (continental < 0) {
    const shelf = smoothstep(-0.28, 0.0, continental);
    h = lerp(-0.18, -1, Math.pow(saturate(-continental * 1.9), 0.72)) - shelf * 0.02;
    h = clamp(h, -1, -0.02);
  } else {
    const lowland = 0.12 + 0.07 * (lowlandField * 0.5 + 0.5) + 0.025 * weirdField;
    const upland = 0.34 + 0.16 * (uplandField * 0.5 + 0.5);
    const rugged = 0.48 + 0.19 * Math.pow(saturate(uplandField * 0.65 + region * 0.35 + 0.35), 1.35);
    const plateau = 0.37 + 0.055 * (plateauField * 0.5 + 0.5);
    const arid = 0.17 + 0.055 * (lowlandField * 0.5 + 0.5);
    const wetland = 0.075 + 0.045 * (lowlandField * 0.5 + 0.5);
    const summit = 0.46 + 0.54 * params.mountainHeight * saturate(ridges * 0.92 + weirdField * 0.08);
    h = lerp(lowland, upland, smoothstep(0.18, 0.75, 0.5 + uplandField * 0.35 + region * 0.2));
    h = lerp(h, rugged, ruggedMask * 0.82);
    h = lerp(h, plateau, plateauMask * 0.88);
    h = lerp(h, arid, aridMask * 0.84);
    h = lerp(h, wetland, wetlandMask * 0.8);
    h = lerp(h, Math.max(h, summit), mountainMask * smoothstep(0.15, 0.68, 1 - erosionValue * params.erosion) * 0.94);
    h = lerp(h, lowland + 0.015, (1 - inland) * 0.35);
    if (params.erosion > 0.01) {
      const rounded = Math.round(h * 9) / 9;
      h = lerp(h, rounded, params.erosion * 0.3);
    }
    h = clamp(h, 0, 1);
  }
  let river = 0;
  let valley = 0;
  if (continental > -0.02) {
    const ox = wx / config.riverSpacing;
    const oz = wz / config.riverSpacing;
    const warpX = 0.06 * noise.fbm2(ox * 2, oz * 2, { octaves: 1, salt: 'rtg-river-warp-x' })
      + 0.006 * noise.fbm2(ox * 9, oz * 9, { octaves: 1, salt: 'rtg-river-warp-x2' });
    const warpZ = 0.06 * noise.fbm2(ox * 2, oz * 2, { octaves: 1, salt: 'rtg-river-warp-z' })
      + 0.006 * noise.fbm2(ox * 9, oz * 9, { octaves: 1, salt: 'rtg-river-warp-z2' });
    const cell = noise.cellular2(ox + warpX, oz + warpZ, { salt: 'rtg-river-cells', jitter: 0.7 });
    const edgeBlocks = cell.edge * config.riverSpacing;
    const widthNoise = 0.72 + 0.38 * (noise.value2(wx * 0.075, wz * 0.075, 'rtg-river-width') * 0.5 + 0.5);
    const channelWidth = config.baseRiverWidth * widthNoise;
    const channel = 1 - smoothstep(channelWidth * 0.52, channelWidth * 1.34, edgeBlocks);
    const shoulder = 1 - smoothstep(channelWidth * 1.34, channelWidth * 4.6, edgeBlocks);
    const riverGate = smoothstep(0.0, 0.13, continental)
      * smoothstep(0.04, 0.3, continental)
      * (0.62 + 0.38 * smoothstep(-0.25, 0.3, region));
    river = channel * riverGate;
    valley = shoulder * riverGate;
    h = lerp(h, h * 0.58, valley * 0.62);
    h = lerp(h, -0.065, river * 0.93);
  }
  let topWorld;
  if (h < 0) {
    topWorld = clamp(
      Math.round(config.waterWorld - 1 + h * config.oceanSpan * 0.86),
      config.baseY,
      Math.max(config.baseY, config.waterWorld - 1),
    );
  } else {
    topWorld = clamp(
      config.landStartWorld + Math.round(saturate(h) * config.landSpan),
      config.landStartWorld,
      config.topWorld,
    );
  }
  return {
    h,
    continental,
    temperature,
    humidity,
    plateauMask,
    river,
    valley,
    topWorld,
  };
}

function classifySurface(profile, slope, config, params, blocks, math) {
  const { clamp } = math;
  const { h, temperature, humidity, plateauMask, river, topWorld } = profile;
  const localTemp = clamp(temperature - Math.max(0, h) * 0.32, -1, 1);
  const localHumidity = clamp(humidity - Math.max(0, h) * 0.12, -1, 1);
  const frozen = localTemp < -0.55;
  const cold = localTemp < -0.27;
  const hotDry = localTemp > 0.08 && localHumidity < -0.06;
  const dry = localHumidity < -0.25 && localTemp > -0.15;
  const wet = localHumidity > 0.22;
  const beach = h >= 0 && topWorld <= config.waterWorld + 2 && h < 0.14;
  const highPeak = h > 0.66;
  const steep = slope >= Math.max(2, Math.round(config.landSpan * 0.24));
  let surface;
  let sub;
  let mesa = false;
  if (h < 0) {
    const waterDepth = config.waterWorld - topWorld;
    if (waterDepth <= 2) {
      surface = localHumidity > 0.25 ? blocks.clay : (cold ? blocks.gravel : blocks.sand);
      sub = cold ? blocks.gravel : blocks.sand;
    } else if (waterDepth <= 4) {
      surface = cold ? blocks.gravel : blocks.sand;
      sub = blocks.stone;
    } else {
      surface = blocks.gravel;
      sub = blocks.stone;
    }
  } else if (frozen || (highPeak && localTemp < 0.18) || (cold && slope <= 1 && h > 0.42)) {
    surface = blocks.snow;
    sub = localTemp < -0.35 ? blocks.snow : blocks.stone;
  } else if (beach || (river > 0.38 && h > 0)) {
    surface = hotDry ? blocks.redSand : (wet ? blocks.clay : (cold ? blocks.gravel : blocks.sand));
    sub = surface;
  } else if (steep && (h > 0.24 || slope > 3)) {
    surface = localTemp < -0.15 ? blocks.stone : blocks.gravel;
    sub = blocks.stone;
  } else if (hotDry || dry) {
    if (params.strata && plateauMask > 0.5 && h > 0.25) {
      surface = hotDry ? blocks.redSand : blocks.sand;
      sub = blocks.terracotta;
      mesa = true;
    } else {
      surface = hotDry && localHumidity < -0.42 ? blocks.redSand : blocks.sand;
      sub = localHumidity < -0.52 ? blocks.redSand : blocks.sand;
    }
  } else if (cold) {
    surface = wet ? blocks.grass : (dry ? blocks.coarseDirt : blocks.dirt);
    sub = blocks.dirt;
  } else if (wet) {
    surface = localHumidity > 0.6 ? blocks.moss : blocks.grass;
    sub = blocks.dirt;
  } else {
    surface = blocks.grass;
    sub = blocks.dirt;
  }
  const previewBlock = h < 0
    ? (temperature < -0.54 ? blocks.ice : blocks.water)
    : surface;
  return { surface, sub, mesa, previewBlock };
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

function classifiedColumnAt(ctx, wx, wz, config) {
  const { params, blocks, math } = ctx;
  const profile = profileAt(ctx, wx, wz, config);
  const left = profileAt(ctx, wx - 1, wz, config).topWorld;
  const right = profileAt(ctx, wx + 1, wz, config).topWorld;
  const up = profileAt(ctx, wx, wz - 1, config).topWorld;
  const down = profileAt(ctx, wx, wz + 1, config).topWorld;
  const slope = Math.max(
    Math.abs(profile.topWorld - left),
    Math.abs(profile.topWorld - right),
    Math.abs(profile.topWorld - up),
    Math.abs(profile.topWorld - down),
  );
  return {
    profile,
    classified: classifySurface(profile, slope, config, params, blocks, math),
  };
}

function treeInfoAtGrid(ctx, gx, gz, config) {
  if (!ctx.params.trees) return null;
  const { noise, params, blocks, math } = ctx;
  const roll = noise.hash2(gx, gz, 'rtg-tree-roll');
  if (roll > 0.38) return null;
  const tx = Math.floor(gx * TREE_SPACING + noise.hash2(gx, gz, 'rtg-tree-x') * TREE_SPACING);
  const tz = Math.floor(gz * TREE_SPACING + noise.hash2(gx, gz, 'rtg-tree-z') * TREE_SPACING);
  const { profile, classified } = classifiedColumnAt(ctx, tx, tz, config);
  if (profile.h < 0 || profile.river > 0.15) return null;
  if (classified.mesa) return null;
  if (classified.surface !== blocks.grass && classified.surface !== blocks.moss) return null;
  if (profile.temperature < -0.3) return null;
  const trunkHeight = 3 + Math.floor(noise.hash2(gx, gz, 'rtg-tree-height') * 3);
  if (profile.topWorld + trunkHeight + 2 > config.topWorld) return null;
  void params;
  void math;
  return { tx, tz, topWorld: profile.topWorld, trunkHeight };
}

export default {
  apiVersion: 1,
  id: 'realistic-terrain',
  name: 'Realistic Terrain Generation',
  author: 'Setpiece',
  version: '1.0.0',
  description: 'Continental land/ocean balance, erosion and ridge masks, jittered-cell river valleys, plateaus, mesas, snow lines and biome surfaces inspired by Realistic Terrain Generation.',
  parameters: [
    {
      key: 'continentalScale',
      label: 'Continental scale',
      type: 'range',
      min: 0.5,
      max: 2,
      step: 0.05,
      default: 1,
      help: 'Larger values spread landmasses farther apart; smaller values fit more coastlines into the grid.',
    },
    {
      key: 'landBias',
      label: 'Land / ocean',
      type: 'range',
      min: -0.4,
      max: 0.4,
      step: 0.02,
      default: 0,
      help: 'Positive favours land, negative favours ocean.',
    },
    {
      key: 'erosion',
      label: 'Erosion',
      type: 'range',
      min: 0,
      max: 1,
      step: 0.05,
      default: 0.5,
      help: 'Higher values widen valleys and reduce sharp peak ownership; lower values expose more ridged mountains.',
    },
    {
      key: 'mountainHeight',
      label: 'Mountain height',
      type: 'range',
      min: 0.25,
      max: 1,
      step: 0.05,
      default: 0.8,
      help: 'Amplitude of mountain ridges relative to the available column height.',
    },
    {
      key: 'riverSpacing',
      label: 'River spacing',
      type: 'range',
      min: 0.5,
      max: 2,
      step: 0.05,
      default: 1,
      help: 'Multiplies the Voronoi cell spacing of the river network; valleys move when this changes.',
    },
    {
      key: 'riverWidth',
      label: 'River width',
      type: 'range',
      min: 0.5,
      max: 2,
      step: 0.05,
      default: 1,
    },
    {
      key: 'seaLevel',
      label: 'Sea level',
      type: 'range',
      min: 0.05,
      max: 0.6,
      step: 0.01,
      default: 0.3,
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
      key: 'strata',
      label: 'Mesa strata',
      type: 'checkbox',
      default: true,
      help: 'Band dry plateaus with terracotta strata.',
    },
    {
      key: 'trees',
      label: 'Surface trees',
      type: 'checkbox',
      default: true,
      help: 'Place sparse oak trees on suitable grass surfaces.',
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
    const mesaFlags = new Uint8Array(columns);
    for (let z = 0; z < depth; z += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = z * width + x;
        const slope = columnSlope(tops, x, z, width, depth, 1, 1);
        const classified = classifySurface(profiles[index], slope, config, params, blocks, math);
        surfaces[index] = classified.surface;
        subsurfaces[index] = classified.sub;
        if (classified.mesa) mesaFlags[index] = 1;
      }
    }
    const minWorldX = ctx.minOrigin[0];
    const minWorldY = ctx.minOrigin[1];
    const minWorldZ = ctx.minOrigin[2];
    const maxWorldY = minWorldY + height - 1;
    const cells = [];
    for (let z = 0; z < depth; z += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = z * width + x;
        const profile = profiles[index];
        const top = profile.topWorld;
        const wx = ctx.worldX(x);
        const wz = ctx.worldZ(z);
        const surface = surfaces[index];
        const sub = subsurfaces[index];
        const mesa = mesaFlags[index] === 1;
        const bandOffset = Math.round(noise.value2(wx * 0.13, wz * 0.13, 'rtg-strata-offset') * 2);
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
            block = sub;
          } else if (mesa && depthFromTop <= 12) {
            block = STRATA[positiveMod(Math.floor((wy + bandOffset) / 2), STRATA.length)];
          } else {
            const band = positiveMod(Math.floor((wy + bandOffset) / 3), 11);
            block = band === 1 ? blocks.andesite
              : (band === 3 ? blocks.granite : (band === 5 ? blocks.diorite : blocks.stone));
          }
          cells.push({ x, y: wy - minWorldY, z, block });
        }
        if (profile.h < 0) {
          const freezing = profile.temperature < -0.54;
          const waterStart = Math.max(top + 1, minWorldY);
          const waterEnd = Math.min(config.waterWorld, maxWorldY);
          for (let wy = waterStart; wy <= waterEnd; wy += 1) {
            const block = freezing && wy === config.waterWorld ? blocks.ice : blocks.water;
            cells.push({ x, y: wy - minWorldY, z, block });
          }
        }
      }
    }

    if (params.trees) {
      const gxStart = Math.floor((minWorldX - 2) / TREE_SPACING);
      const gxEnd = Math.floor((minWorldX + width - 1 + 2) / TREE_SPACING);
      const gzStart = Math.floor((minWorldZ - 2) / TREE_SPACING);
      const gzEnd = Math.floor((minWorldZ + depth - 1 + 2) / TREE_SPACING);
      for (let gz = gzStart; gz <= gzEnd; gz += 1) {
        for (let gx = gxStart; gx <= gxEnd; gx += 1) {
          const tree = treeInfoAtGrid(ctx, gx, gz, config);
          if (!tree) continue;
          const { tx, tz, trunkHeight } = tree;
          const top = tree.topWorld;
          const trunkLocalX = tx - minWorldX;
          const trunkLocalZ = tz - minWorldZ;
          if (trunkLocalX >= 0 && trunkLocalX < width && trunkLocalZ >= 0 && trunkLocalZ < depth) {
            for (let ty = 1; ty <= trunkHeight; ty += 1) {
              const wy = top + ty;
              if (wy < minWorldY || wy > maxWorldY) continue;
              cells.push({ x: trunkLocalX, y: wy - minWorldY, z: trunkLocalZ, block: blocks.oakLog });
            }
          }
          const canopyY = top + trunkHeight;
          for (let dy = -1; dy <= 2; dy += 1) {
            const radius = dy <= 0 ? 2 : (dy === 1 ? 2 : 1);
            const wy = canopyY + dy;
            if (wy < minWorldY || wy > maxWorldY) continue;
            for (let dz = -radius; dz <= radius; dz += 1) {
              for (let dx = -radius; dx <= radius; dx += 1) {
                if (Math.abs(dx) === radius && Math.abs(dz) === radius
                  && (dy <= 0 || noise.hash2(tx + dx, tz + dz, 'rtg-leaf-corner') > 0.4)) continue;
                const nx = tx + dx;
                const nz = tz + dz;
                const localX = nx - minWorldX;
                const localZ = nz - minWorldZ;
                if (localX < 0 || localZ < 0 || localX >= width || localZ >= depth) continue;
                if (wy <= tops[localZ * width + localX]) continue;
                cells.push({ x: localX, y: wy - minWorldY, z: localZ, block: blocks.oakLeaves });
              }
            }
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
        const classified = classifySurface(profile, slope, config, params, blocks, math);
        outBlocks[index] = classified.previewBlock;
        outTops[index] = profile.h < 0
          ? Math.max(profile.topWorld, config.waterWorld)
          : profile.topWorld;
      }
    }
    if (params.trees) {
      // Stamp tree canopies on the preview grid so forests are visible before
      // generating, matching the sparse world tree grid used by generate().
      const minX = ctx.minX;
      const minZ = ctx.minZ;
      const spanX = ctx.worldWidth;
      const spanZ = ctx.worldDepth;
      const gxStart = Math.floor((minX - 2) / TREE_SPACING);
      const gxEnd = Math.floor((minX + spanX + 2) / TREE_SPACING);
      const gzStart = Math.floor((minZ - 2) / TREE_SPACING);
      const gzEnd = Math.floor((minZ + spanZ + 2) / TREE_SPACING);
      for (let gz = gzStart; gz <= gzEnd; gz += 1) {
        for (let gx = gxStart; gx <= gxEnd; gx += 1) {
          const tree = treeInfoAtGrid(ctx, gx, gz, config);
          if (!tree) continue;
          const x0 = Math.max(0, Math.floor((tree.tx - 2 - minX) / stepX));
          const x1 = Math.min(width - 1, Math.ceil((tree.tx + 2 - minX) / stepX));
          const z0 = Math.max(0, Math.floor((tree.tz - 2 - minZ) / stepZ));
          const z1 = Math.min(depth - 1, Math.ceil((tree.tz + 2 - minZ) / stepZ));
          for (let z = z0; z <= z1; z += 1) {
            for (let x = x0; x <= x1; x += 1) {
              const wx = ctx.worldX(x);
              const wz = ctx.worldZ(z);
              const dx = wx - tree.tx;
              const dz = wz - tree.tz;
              if (dx * dx + dz * dz > 5.5) continue;
              const index = z * width + x;
              outBlocks[index] = blocks.oakLeaves;
              outTops[index] = tree.topWorld + tree.trunkHeight + 1;
            }
          }
        }
      }
    }
    return { width, depth, tops: outTops, blocks: outBlocks };
  },
};
