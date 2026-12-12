// Analytic-winding coverage rasterizer.
//
// Reference: vendor/ProGPU-main/src/ProGPU.Backend/Shaders/PathRasterizer.wgsl
// (`ordinary_path_coverage_byte` / `cs_main`). The reference packs four R8
// coverage bytes into one u32 so a storage buffer can be copied straight into
// an R8 texture. We keep the same winding/sample/packing math, but the host
// splits each fill into horizontal bands and uploads one PathRecord per band
// with only the segments that can cross that band. That keeps the inner loop
// bounded by local geometry instead of every segment in the artwork, which
// matters because this milestone deliberately flattens curves on the host with
// the CPU reference's own 0.12 tolerance (so both rasterizers share vertices).
//
// Coordinates are already display-list device pixels: scaleX/scaleY are 1.
// fillRule: 0 = nonzero, 1 = evenodd.

struct PathUniforms {
  xStart: f32,
  yStart: f32,
  scaleX: f32,
  scaleY: f32,
  pathIndex: u32,
  outputOffsetWords: u32,
  outputRowWords: u32,
  width: u32,
  height: u32,
  sampleGrid: u32,
  pathIndexB: u32,
  pathOpKind: u32,
};

struct PathRecord {
  startSegment: u32,
  segmentCount: u32,
  minX: f32,
  minY: f32,
  maxX: f32,
  maxY: f32,
  fillRule: u32,
  pad0: u32,
};

struct Segment {
  p0: vec2<f32>,
  p1: vec2<f32>,
  p2: vec2<f32>,
  p3: vec2<f32>,
  kind: u32,
  pad0: u32,
  pad1: u32,
  pad2: u32,
};

@group(0) @binding(0) var<storage, read> pathUniforms: array<PathUniforms>;
@group(0) @binding(1) var<storage, read> pathRecords: array<PathRecord>;
@group(0) @binding(2) var<storage, read> segments: array<Segment>;
@group(0) @binding(3) var<storage, read_write> coverageOutput: array<u32>;

fn winding_is_inside(winding: i32, fillRule: u32) -> bool {
  if (fillRule == 1u) {
    return (winding & 1) != 0;
  }
  return winding != 0;
}

// Four sample X positions, in the same phase order as row_winding in ProGPU.
fn sample_x_positions(px: f32, group: u32, step: f32) -> vec4<f32> {
  let base = f32(group) * 4.0 * step;
  return vec4<f32>(
    px + base + 0.5 * step,
    px + base + 1.5 * step,
    px + base + 2.5 * step,
    px + base + 3.5 * step);
}

// Half-open crossing test, evaluated for four X samples at once. A horizontal
// segment never satisfies it, and a vertex exactly on the sample row is
// counted by exactly one of its two edges, so a shared vertex cannot be
// double-counted.
fn winding_row(px: f32, py: f32, group: u32, step: f32, record: PathRecord) -> vec4<i32> {
  var winding = vec4<i32>(0);
  let samples = sample_x_positions(px, group, step);
  let start = record.startSegment;
  let count = record.segmentCount;
  for (var index = 0u; index < count; index = index + 1u) {
    let seg = segments[start + index];
    let a = seg.p0;
    let b = seg.p1;
    if ((a.y <= py) != (b.y <= py)) {
      let t = (py - a.y) / (b.y - a.y);
      let x = a.x + (b.x - a.x) * t;
      let direction = select(-1, 1, b.y > a.y);
      let crosses = samples < vec4<f32>(x);
      winding = winding + select(vec4<i32>(0), vec4<i32>(direction), crosses);
    }
  }
  return winding;
}

// One invocation packs four horizontal pixels into one u32. Workgroup 8x8 gives
// a 32 x 8 pixel tile.
@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) global_id: vec3<u32>) {
  let uniforms = pathUniforms[global_id.z];
  let wordX = global_id.x;
  let y = global_id.y;
  if (wordX * 4u >= uniforms.width || y >= uniforms.height) {
    return;
  }

  let record = pathRecords[uniforms.pathIndex];
  let grid = clamp(uniforms.sampleGrid, 1u, 8u);
  let step = 1.0 / f32(grid);
  let groups = (grid + 3u) / 4u;
  var coverageWord = 0u;

  for (var lane = 0u; lane < 4u; lane = lane + 1u) {
    let x = wordX * 4u + lane;
    if (x >= uniforms.width) {
      break;
    }
    let px = uniforms.xStart + f32(x);
    let py = uniforms.yStart + f32(y);
    var coveredSamples = 0u;

    // A pixel entirely left or right of every segment in the band has zero
    // winding; skip the supersample loop rather than walking the record.
    if (px + 1.0 >= record.minX && px <= record.maxX) {
      for (var sampleY = 0u; sampleY < grid; sampleY = sampleY + 1u) {
        let yPosition = py + (f32(sampleY) + 0.5) * step;
        for (var group = 0u; group < groups; group = group + 1u) {
          let winding = winding_row(px, yPosition, group, step, record);
          let laneCount = min(4u, grid - group * 4u);
          var insideMask = 0u;
          if (winding_is_inside(winding.x, record.fillRule)) {
            insideMask = insideMask | 1u;
          }
          if (laneCount > 1u && winding_is_inside(winding.y, record.fillRule)) {
            insideMask = insideMask | 2u;
          }
          if (laneCount > 2u && winding_is_inside(winding.z, record.fillRule)) {
            insideMask = insideMask | 4u;
          }
          if (laneCount > 3u && winding_is_inside(winding.w, record.fillRule)) {
            insideMask = insideMask | 8u;
          }
          coveredSamples = coveredSamples + countOneBits(insideMask);
        }
      }
    }

    var coverage = 0u;
    if (coveredSamples > 0u) {
      coverage = min(255u, u32(round(f32(coveredSamples) * (255.0 / f32(grid * grid)))));
    }
    coverageWord = coverageWord | (coverage << (lane * 8u));
  }

  coverageOutput[uniforms.outputOffsetWords + y * uniforms.outputRowWords + wordX] = coverageWord;
}
