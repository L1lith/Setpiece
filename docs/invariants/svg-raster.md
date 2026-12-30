# SVG, display list and CPU rasterizer invariants

Numbered invariants for SVG parsing, paint/pattern/gradient geometry, clipping, stroke/flatten paths, display-list emission, blur and the CPU reference rasterizer.

Original invariant numbers are preserved. Search by number, for example `rg "^103\\. " docs/invariants`.

1. **`bounds` is `[minX, minY, maxX, maxY]`**, never `[x, y, w, h]`. Derive the
   extent. This single mistake stretched every `objectBoundingBox` paint by the
   bbox origin and cost the largest parity gap we ever had.

2. **`clip-path`, `mask`, `filter` arrive as XML attributes *or* inside
   `style=`**, depending on Inkscape version and how they were set. Read the
   resolved style first, then the attribute. Style-only dropped all 8 clips in
   a real artwork.

3. **A layer must be created for any of**: alpha < 1, clip, mask, filter,
   non-normal blend. Omitting one from the gate silently bypasses the effect.
   Both the filter and the blend mode were lost this way.

4. **Groups have no bounds of their own.** `objectBoundingBox` units on a group
   need `localContentBounds()` (union of descendant geometry, inverted back into
   the group's space). The 1x1 default stamped a rectangle through an artwork.

5. **Do not allocate full-canvas layers for effects that are not executed.**
   218 filtered groups meant 218 canvas-sized buffers.

6. **Collapse single-child layer chains**, but never merge away a layer whose
   distinguishing property is clip, mask or filter. Nested opacity reached 220
   levels and 2.7 GB before this.

7. **Marker artwork may itself carry markers.** Depth alone does not bound it;
   each level fans out by vertex count. There is an instance budget.

8. **Flattening tolerance is relative.** `0.1/scale` with a huge transform
   explodes into millions of points. Bound refinement against chord length.

9. **Cairo parameterises radial gradients as interpolated circles**
   (radius 0 at the focal point), not as ray/circle intersection.

10. **`gradientTransform` composes spec-literally** (`units ∘ gradientTransform`):
    the probe suite is 1.0000 that way. OBB + `rotate` is the one known
    regression (0.9323 → 0.8219 relative to the other order) and is unresolved.

11. **Inkscape 1.2.2 had a bug** rendering `clipPathUnits="objectBoundingBox"`
    (it produced empty output). 1.4.2 agrees with us exactly. Do not "fix" our
    side to match 1.2.2 output.

12. **Delete parity outputs before measuring.** A stale image was silently
    reused across several runs and invalidated a batch of conclusions.

13. **`attribute.mjs` counts a pixel only when alpha > 0.5.** Soft, blurred
    content falls below that and is under-reported. Lower the threshold before
    trusting its ranking.

14. **A clip child's subpath list must survive compilation.** Collapsing a
    multi-contour `clipPath` child into one subpath adds closing chords between
    contours, which fills the gap between them. This was the whole of the
    upper-leg stripes leak (artwork >48 from 5.64 % to 0.14 %). `geometryOf`
    returns `subpaths` for this reason.

15. **Isolation harnesses must be verified non-empty.** `tools/extract.mjs` was
    writing documents with no content, so every isolated comparison scored a
    perfect 0 while the construct was untested. `tools/isolate.mjs` keeps the
    ancestor spine and all defs; check the reported byte count and chain.

16. **`segmentsToPath` must emit a moveto before the first drawing command** for
    every segment kind, not just lines. A path starting with `C`/`Q`/`L` is
    invalid SVG and consumers assume a current point at the origin.

17. **Blur is the whole cost of a filtered document.** A naive kernel over the
    full canvas spent 9.4 s of 10 s on the artwork. Restricting to the content
    box and to the reach of each row/column's non-empty runs made it 2.1 s with
    byte-identical output. A running sum is *not* applicable: it only slides a
    fixed kernel correctly for a box, not for a Gaussian.

18. **Coverage is sampled at `ROW_SAMPLES` heights per pixel, not at the two
    row boundaries.** Averaging the span width at y=row and y=row+1 is exact
    for a straight edge but calls the first row of a shape fully covered and
    leaves a stepped ramp on diagonals. Four interior samples fixed it and
    lifted the corpus mean from 0.8979 to 0.9194 (tiger 0.981 → 0.996), for
    about 18 % more fill time. Eight and sixteen samples measured no better.

19. **A closed subpath's stroke ring must include the offsets of the closing
    segment.** Walking the left offsets and then the reversed right offsets
    joins the last vertex's two sides with radial seams, so the segment from
    the last point back to the first is not stroked at all. Concatenating
    `left` with `reversed(right)` did exactly that: the top of the DeepSand
    shackle and one whole side of a stroked triangle vanished. The ring now
    runs left offsets forward (including the closing edge), seams across, and
    comes back round the right offsets — probe `s1-stroke-closed-edge` is
    0.9999 that way and 0.8927 without it.

20. **Pattern tiles compose three spaces, and the element transform belongs to
    exactly one of them.** `paint.matrix` is tile-local → device;
    `paint.contentMatrix` is content → tile-local. Multiplying `toPixels` onto
    a content matrix that was already in device space scaled the DeepSand
    stripes by the device scale and pushed them out of their own texture, and
    a pattern in objectBoundingBox units painted nothing at all. Tile size is
    `tileWidth ×` the scale of `paint.matrix`, never of the content matrix.

21. **Sample pattern tiles and rasters bilinearly, in premultiplied alpha.**
    Point sampling quantised every stripe edge to the tile's pixel grid
    (0.4 px and 64 levels off on the logo, >48 0.33 % → 0.00 %), and
    interpolating straight-alpha colour where alpha is zero bled white into
    the logo's soft corners. `drawImage` also has to clip to the image's
    viewport rect, because `preserveAspectRatio="... slice"` scales past it.

25. **A pattern tile is 2D and must never be compiled through a camera.** The
    tile is rasterised in its own pixel space and then sampled onto the
    projected plane; compiling its content with the camera applied dropped the
    whole stripe field on the logo (17 % of pixels). `compilePatternContent`
    clears `camera` for exactly this reason.
