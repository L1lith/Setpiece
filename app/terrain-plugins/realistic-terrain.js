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

const STRATA = [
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
    const { clamp, lerp, smoothstep, saturate } = math;
    const major = Math.max(width, depth, 24);
    const landmassWavelength = major * 1.05 * params.continentalScale;
    const coastWavelength = landmassWavelength * 0.125;
    const regionWavelength = major * 0.72;
    const erosionWavelength = major * 0.46;
    const ridgeWavelength = major * 0.36;
    const uplandWavelength = major * 0.58;
    const plateauWavelength = major * 0.48;
    const lowlandWavelength = major * 0.34;
    const climateWavelength = major * 0.85;
    const humidityWavelength = major * 0.64;
    const waterLevelY = height <= 2
      ? 0
      : clamp(Math.round((height - 1) * (0.14 + params.seaLevel * 0.56)), 1, height - 2);
    const landStart = Math.min(height - 1, waterLevelY + 1);
    const landSpan = Math.max(1, height - 1 - landStart);
    const oceanSpan = Math.max(1, waterLevelY - 1);
    const riverSpacing = Math.max(10, Math.min(width, depth) * 0.56 * params.riverSpacing);
    const baseRiverWidth = Math.max(1.05, (Math.max(width, depth) / 64) * 1.25 * params.riverWidth);
    const columns = width * depth;
    const heights = new Float64Array(columns);
    const temperatures = new Float64Array(columns);
    const humidities = new Float64Array(columns);
    const continentalField = new Float64Array(columns);
    const plateauMasks = new Float64Array(columns);
    const riverMasks = new Float64Array(columns);
    const dryMasks = new Float64Array(columns);
    const tops = new Int32Array(columns);
    const surfaces = new Array(columns);
    const subsurface = new Array(columns);
    const mesaFlags = new Uint8Array(columns);

    for (let z = 0; z < depth; z += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = z * width + x;
        // Continental field: a broad landmass offset with coast detail that
        // fades before inland/deep-basin cores, mirroring RTG's land/ocean
        // balance model.
        const landmass = noise.fbm2(x, z, {
          frequency: 1 / landmassWavelength,
          octaves: 2,
          gain: 0.5,
          salt: 'rtg-landmass',
        });
        const broad = 0.18 + 0.95 * landmass;
        const coastEdge = 1 - smoothstep(0.08, 0.38, Math.abs(broad));
        const coastDetail = noise.fbm2(x, z, {
          frequency: 1 / coastWavelength,
          octaves: 3,
          gain: 0.5,
          salt: 'rtg-coast',
        });
        const continental = broad + params.landBias + 0.085 * coastEdge * coastDetail;
        continentalField[index] = continental;

        const region = noise.fbm2(x, z, {
          frequency: 1 / regionWavelength,
          octaves: 3,
          gain: 0.5,
          salt: 'rtg-region',
        });
        const erosionField = noise.fbm2(x, z, {
          frequency: 1 / erosionWavelength,
          octaves: 3,
          gain: 0.5,
          salt: 'rtg-erosion',
        });
        const erosionValue = clamp(erosionField * 0.5 + 0.5, 0, 1);
        const ridges = noise.ridged2(x, z, {
          frequency: 1 / ridgeWavelength,
          octaves: 3,
          gain: 0.5,
          salt: 'rtg-ridges',
        });
        const uplandField = noise.fbm2(x, z, {
          frequency: 1 / uplandWavelength,
          octaves: 3,
          gain: 0.5,
          salt: 'rtg-upland',
        });
        const plateauField = noise.fbm2(x, z, {
          frequency: 1 / plateauWavelength,
          octaves: 2,
          gain: 0.5,
          salt: 'rtg-plateau',
        });
        const lowlandField = noise.fbm2(x, z, {
          frequency: 1 / lowlandWavelength,
          octaves: 3,
          gain: 0.5,
          salt: 'rtg-lowland',
        });
        const weirdField = noise.fbm2(x, z, {
          frequency: 1 / (major * 0.3),
          octaves: 2,
          gain: 0.5,
          salt: 'rtg-weirdness',
        });
        const temperature = clamp(noise.fbm2(x, z, {
          frequency: 1 / climateWavelength,
          octaves: 3,
          gain: 0.5,
          salt: 'rtg-temperature',
        }) + params.temperature, -1, 1);
        const humidity = clamp(noise.fbm2(x, z, {
          frequency: 1 / humidityWavelength,
          octaves: 3,
          gain: 0.5,
          salt: 'rtg-humidity',
        }) + params.moisture, -1, 1);
        temperatures[index] = temperature;
        humidities[index] = humidity;

        // RTG-style blended ownership masks: lowlands by default, uplands on
        // rolling fields, rugged hills on mixed fields, plateaus on low-erosion
        // shelves, arid lowlands in dry climates and mountains on ridge cores.
        const inland = smoothstep(0.015, 0.26, continental);
        const ruggedMask = smoothstep(0.05, 0.45, uplandField * 0.55 + region * 0.3 + 0.5) * inland;
        const lowApproach = smoothstep(0.12, 0.72, erosionValue + region * 0.16);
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
        plateauMasks[index] = plateauMask;
        dryMasks[index] = aridMask;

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

        // Cellular river network with a small coordinate warp and separate
        // valley-shoulder / channel signals. Centre lines carve below sea level
        // and shoulders lower the surrounding land while keeping mountain cores.
        let river = 0;
        let valley = 0;
        if (continental > -0.02) {
          const ox = x / riverSpacing;
          const oz = z / riverSpacing;
          const warpX = 0.06 * noise.fbm2(ox * 2, oz * 2, { octaves: 1, salt: 'rtg-river-warp-x' })
            + 0.006 * noise.fbm2(ox * 9, oz * 9, { octaves: 1, salt: 'rtg-river-warp-x2' });
          const warpZ = 0.06 * noise.fbm2(ox * 2, oz * 2, { octaves: 1, salt: 'rtg-river-warp-z' })
            + 0.006 * noise.fbm2(ox * 9, oz * 9, { octaves: 1, salt: 'rtg-river-warp-z2' });
          const cell = noise.cellular2(ox + warpX, oz + warpZ, { salt: 'rtg-river-cells', jitter: 0.7 });
          const edgeBlocks = cell.edge * riverSpacing;
          const widthNoise = 0.72 + 0.38 * (noise.value2(x * 0.075, z * 0.075, 'rtg-river-width') * 0.5 + 0.5);
          const channelWidth = baseRiverWidth * widthNoise;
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
        riverMasks[index] = river;
        heights[index] = h;

        let top;
        if (h < 0) {
          top = clamp(Math.round(waterLevelY - 1 + h * oceanSpan * 0.86), 0, Math.max(0, waterLevelY - 1));
        } else {
          top = clamp(landStart + Math.round(saturate(h) * landSpan), landStart, height - 1);
        }
        tops[index] = top;
      }
    }

    // Surface pass with final slopes, snow line, beaches, mesas and rock.
    for (let z = 0; z < depth; z += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = z * width + x;
        const top = tops[index];
        const h = heights[index];
        const continental = continentalField[index];
        const temperature = temperatures[index];
        const humidity = humidities[index];
        const plateauMask = plateauMasks[index];
        const dryMask = dryMasks[index];
        const left = tops[z * width + Math.max(0, x - 1)];
        const right = tops[z * width + Math.min(width - 1, x + 1)];
        const up = tops[Math.max(0, z - 1) * width + x];
        const down = tops[Math.min(depth - 1, z + 1) * width + x];
        const slope = Math.max(Math.abs(top - left), Math.abs(top - right), Math.abs(top - up), Math.abs(top - down));
        const localTemp = clamp(temperature - Math.max(0, h) * 0.32, -1, 1);
        const localHumidity = clamp(humidity - Math.max(0, h) * 0.12, -1, 1);
        const frozen = localTemp < -0.55;
        const cold = localTemp < -0.27;
        const hotDry = localTemp > 0.08 && localHumidity < -0.06;
        const dry = localHumidity < -0.25 && localTemp > -0.15;
        const wet = localHumidity > 0.22;
        const beach = h >= 0 && top <= waterLevelY + 2 && h < 0.14;
        const highPeak = h > 0.66;
        const steep = slope >= Math.max(2, Math.round(landSpan * 0.24));
        let surface;
        let sub;

        if (h < 0) {
          const waterDepth = waterLevelY - top;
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
        } else if (beach || riverMasks[index] > 0.38 && h > 0) {
          surface = hotDry ? blocks.redSand : (wet ? blocks.clay : (cold ? blocks.gravel : blocks.sand));
          sub = surface;
        } else if (steep && (h > 0.24 || slope > 3)) {
          surface = localTemp < -0.15 ? blocks.stone : blocks.gravel;
          sub = blocks.stone;
        } else if (hotDry || dry) {
          if (params.strata && plateauMask > 0.5 && h > 0.25) {
            surface = hotDry ? blocks.redSand : blocks.sand;
            sub = blocks.terracotta;
            mesaFlags[index] = 1;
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
        surfaces[index] = surface;
        subsurface[index] = sub;
      }
    }

    const cells = [];
    for (let z = 0; z < depth; z += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = z * width + x;
        const top = tops[index];
        const h = heights[index];
        const temperature = temperatures[index];
        const surface = surfaces[index];
        const sub = subsurface[index];
        const mesa = mesaFlags[index] === 1;
        const bandOffset = Math.round(noise.value2(x * 0.13, z * 0.13, 'rtg-strata-offset') * 2);
        cells.push({ x, y: 0, z, block: blocks.bedrock });
        for (let y = 1; y <= top; y += 1) {
          const depthFromTop = top - y;
          let block;
          if (depthFromTop === 0) block = surface;
          else if (depthFromTop <= 3) block = sub;
          else if (mesa && depthFromTop <= 12) {
            block = STRATA[((Math.floor((y + bandOffset) / 2) % STRATA.length) + STRATA.length) % STRATA.length];
          } else {
            const band = Math.floor((y + bandOffset) / 3) % 11;
            block = band === 1 ? blocks.andesite
              : (band === 3 ? blocks.granite : (band === 5 ? blocks.diorite : blocks.stone));
          }
          cells.push({ x, y, z, block });
        }
        if (h < 0) {
          const freezing = temperature < -0.54;
          for (let y = top + 1; y <= waterLevelY; y += 1) {
            const block = freezing && y === waterLevelY ? blocks.ice : blocks.water;
            cells.push({ x, y, z, block });
          }
        }
      }
    }

    // Sparse oak trees on suitable grass surfaces. Candidates come from
    // jittered spacing cells so canopies do not collapse into one mass and the
    // result stays deterministic for the same seed/parameters.
    if (params.trees) {
      const treeSpacing = 6;
      const gridWidth = Math.ceil(width / treeSpacing);
      const gridDepth = Math.ceil(depth / treeSpacing);
      for (let gz = 0; gz < gridDepth; gz += 1) {
        for (let gx = 0; gx < gridWidth; gx += 1) {
          const roll = noise.hash2(gx, gz, 'rtg-tree-roll');
          if (roll > 0.38) continue;
          const tx = clamp(Math.floor(gx * treeSpacing + noise.hash2(gx, gz, 'rtg-tree-x') * treeSpacing), 0, width - 1);
          const tz = clamp(Math.floor(gz * treeSpacing + noise.hash2(gx, gz, 'rtg-tree-z') * treeSpacing), 0, depth - 1);
          const index = tz * width + tx;
          if (heights[index] < 0 || riverMasks[index] > 0.15) continue;
          if (mesaFlags[index] === 1) continue;
          const surface = surfaces[index];
          if (surface !== blocks.grass && surface !== blocks.moss) continue;
          if (temperatures[index] < -0.3) continue;
          const top = tops[index];
          const trunkHeight = 3 + Math.floor(noise.hash2(gx, gz, 'rtg-tree-height') * 3);
          if (top + trunkHeight + 2 >= height) continue;
          for (let ty = 1; ty <= trunkHeight; ty += 1) {
            cells.push({ x: tx, y: top + ty, z: tz, block: blocks.oakLog });
          }
          const canopyY = top + trunkHeight;
          for (let dy = -1; dy <= 2; dy += 1) {
            const radius = dy <= 0 ? 2 : (dy === 1 ? 2 : 1);
            const y = canopyY + dy;
            if (y <= 0 || y >= height) continue;
            for (let dz = -radius; dz <= radius; dz += 1) {
              for (let dx = -radius; dx <= radius; dx += 1) {
                if (Math.abs(dx) === radius && Math.abs(dz) === radius && (dy <= 0 || noise.hash2(tx + dx, tz + dz, 'rtg-leaf-corner') > 0.4)) continue;
                const nx = tx + dx;
                const nz = tz + dz;
                if (nx < 0 || nz < 0 || nx >= width || nz >= depth) continue;
                const neighborIndex = nz * width + nx;
                if (y <= tops[neighborIndex]) continue;
                cells.push({ x: nx, y, z: nz, block: blocks.oakLeaves });
              }
            }
          }
        }
      }
    }

    return { dimensions: [width, height, depth], cells };
  },
};
