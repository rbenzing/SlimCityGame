# Truths — Rendering: what a frame submits

Back to [the index](../GROUND-TRUTHS.md).

- [R-render-055] A mesh uses at most 8 vertex buffers, WebGPU's limit: pack scalars into
  `vec4` attributes. WebGL2 allows 16, so only a WebGPU run shows the fault.
  — [water-surface.md](../specs/water-surface.md)
- [R-render-056] An instanced pool draws its live instances only: `count` is the live
  number and only that range is uploaded. A pool never draws its capacity
  with the unused slots hidden. — [frame-cost.md](../specs/frame-cost.md)
- [R-render-057] A layer of instances that spans the map is one InstancedMesh a kind a
  map cell, so the view and the sun's shadow square skip the cells they
  cannot show. A freed slot is hidden inside its own cell, never at the
  origin, or the cell's bounds reach across the map. A layer is cut only
  where the probe shows the frame fall on both cards: cells trade triangles
  for draws, so kit parts, 0.28 million triangles, stay whole.
  — [frame-cost.md](../specs/frame-cost.md)
- [R-render-060] Instances that share a geometry and a material share one pool: a pool is
  keyed by what it draws, never by the name of the part it holds. Each pool
  is a draw in each pass, about 15 µs of the page's render call, and 95 part
  pools once drew twelve shapes on two materials.
  — [frame-cost.md](../specs/frame-cost.md#slice-2-how-it-is-built)
- [R-render-061] An InstancedMesh that stays in the scene holds more than 1,024 slots
  (`CELL_MESH_FLOOR`). Three reads a smaller one's matrices as a uniform
  array and writes it on every draw of every pass: 117 body meshes of 64
  slots were 117 buffer writes and 1 MB a frame, and 9 vehicle meshes of
  exactly 1,024 were 1.1 MB a frame with the sim paused.
  — [frame-cost.md](../specs/frame-cost.md#slice-2-how-it-is-built)
- [R-render-062] No face of a kit part lies in the plane of a body face it covers: it
  stands off by `RIBBON_BAND_HIDDEN_M` (0.02 m) or more. Where the depth
  buffer cannot tell two faces apart (about 0.27 m at 3 km) a set
  `renderOrder` decides, never the order meshes were made in: three sorts
  equal depths by `renderOrder`, then mesh id, and the last drawn wins. Kit
  and house parts on the body material draw before building bodies, each
  pool at its own set order, and lit parts after. A band's top once lay in its roof, and each roof showed the roof or
  the band by which mesh was made later.
  — [frame-cost.md](../specs/frame-cost.md#slice-2-how-it-is-built)
- [R-render-058] A renderer keeps its meshes while what they are drawn from is unchanged;
  it never takes them down and lays them again on each snapshot. Every mesh
  made again costs a new render pipeline, about 14.5 ms each in the GPU
  process: three renderers did so and that was 120 ms of a running town's
  128 ms frame. — [change-cost.md](../specs/change-cost.md)
- [R-render-059] The page's work for one change is sized by the change, never by the
  city: it walks the tiles, the chunk or the map cell the change touches. A
  value kept for each tile is dropped within its stated reach of a change,
  and a layer that is hidden is marked stale and laid when it shows. One
  house in a city of 5,023 cost frames of 359 to 1,250 ms.
  — [change-cost.md](../specs/change-cost.md)
- [R-render-063] A surface laid on the ground (a lot's pad and paint, a road) never ties in
  depth with the terrain under it: it wins by a set depth bias
  (`GROUND_DEPTH_BIAS`, 3 units, no slope term), not by its
  centimetres of height, which the depth buffer cannot tell apart past a few
  hundred metres. A lawn pad 0.08 m over the terrain once striped every lot
  in the overview, and the stripes moved with how the ground was cut. Its
  triangles follow the terrain's planes, one piece a tile where it is flat.
  — [frame-cost-overview.md](../specs/frame-cost-overview.md#lot-surfaces-and-roads)
- [R-render-064] The whole-city sweeps a snapshot marks (wild trees off roads and
  buildings; lamps, signs and poles where a drive moved) run on the first
  frame after the one the snapshot landed in, or once the mark has waited
  `SWEEP_INTERVAL_MS` (500 ms) for such a frame, and no more often than that
  interval. It is counted from the last sweep that did work, never from an
  idle frame. A road laid in a city at rest once stood half a second with
  trees on it. — [change-cost.md](../specs/change-cost.md#one-placement);
  `sweepDue` in `src/app/sweeppace.ts`
- [R-render-065] A roof's vents, AC units and antennas, a parked car and low road
  furniture (covers, boxes, pedestals, meters, signs, signal heads) cast no
  shadow; a smokestack, a silo, a signal's mast, a tram pole, building kit and
  house parts, trees and lamps do. The three changed under 40 pixels at an
  18° sun; the rest changed thousands, the player kept them. —
  [frame-cost-overview.md](../specs/frame-cost-overview.md#small-casters)
