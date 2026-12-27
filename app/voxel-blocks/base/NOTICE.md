# Voxel base model data

`vanilla.json` and `textures/block/` are a compact base layer of Minecraft
Java 1.21.8 blockstate/model/texture data generated for the voxel renderer.
They were derived from the machine-readable data published by
[PrismarineJS/minecraft-assets](https://github.com/PrismarineJS/minecraft-assets)
(MIT licensed tooling/data packaging; Minecraft textures and names remain the
property of Mojang Studios).

The model-format semantics implemented in `engine/src/voxel-models.js`
(blockstate variants/multipart selection, parent chains, element/model
rotations, rescale, UV rotation and `uvlock`, face culling and the entity-atlas
UV rectangles for the compressed bed, chest and head templates) were written
against the public Minecraft Java model format and cross-checked with
[ewanhowell5195/block-model-renderer](https://github.com/ewanhowell5195/block-model-renderer)
(MPL 2.0). No source code from that project is included here.

The bundled Invictus texture pack and its license files live in
`app/voxel-blocks/invictus/` (`CC BY-NC-SA 4.0`, by Shoeboxam, derived from
Soar49's public-domain Soartex textures).
