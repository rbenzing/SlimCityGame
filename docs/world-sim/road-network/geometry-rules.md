# Geometry rules

- **Tightest curve.** A curve's radius, at its tightest point, must be at
  least its class's minimum. A curve tighter than that is refused with the
  radius it needs.

  | Class                 | Minimum radius |
  | --------------------- | -------------- |
  | dirt, alley           | 30 m           |
  | local, one-way        | 40 m           |
  | urban                 | 50 m           |
  | collector             | 60 m           |
  | rural, arterial, ramp | 80 m           |
  | divided               | 120 m          |
  | rail                  | 150 m          |
  | highway               | 200 m          |

  The radii are the game's own choice, sized so that a class's default posted
  speed is plausible on its tightest curve and so that a motorway still fits
  on a 256-tile map. They stand in for the AASHTO horizontal-curve tables,
  which are not held in [Road Guides](../../Road%20Guides/README.md), so they
  cannot be checked against the standard here.

- **A bend at a node.** Two runs of one road that meet at an angle turn on an
  arc there. Every edge and lane line sweeps about one centre, the inner kerb
  at the class's kerb return radius, so the bend takes no ground the corner
  did not; a run too short for that arc holds a tighter one. No edge of the
  bend is a corner. `[R-roads-081]`

- **Shortest segment.** A segment is at least half a tile, 10 m, long.
- **Narrowest angle.** Two roads meeting at a node are at least 30° apart,
  measured between their centre lines where they leave the node. A sharper
  angle is refused: the kerb between the two roads would have nowhere to go.
  A ramp joining or leaving a motorway is the exception, below. The 30° is
  the game's own figure, kept by choice for the freedom it gives: a diagonal
  at 45° joins a grid street directly. Real design is stricter. The
  [Iowa DOT Design Manual, 6A-8](https://iowadot.gov/design-manual/chapter-6-geometric-design/6a-8-intersection-alignment-and-realignment),
  quoting the AASHTO Green Book, accepts 60° to 120°, prefers 75° to 90°, and
  realigns a sharper approach on a curve.
- **At most six roads** meet at one node.
- **No overlap at one level.** Two segments that do not share a node may not
  overlap, kerb to kerb, at the same level; near a node they share, their
  kerbs meet, and that is the junction. A road drawn across another at the
  same level meets it: the road tool places a node where they cross,
  splitting both, and the crossing becomes a junction that obeys the class
  rules. The world refuses a crossing that is not at a node, whatever sent it.
  The same holds off the grid: a drag across a free road splits it where the
  two centre lines cross and is laid as two pieces through that node, once
  for every road it crosses, in one undo step. `[R-roads-100]`
- **No end rests against a road.** A road's end counts with its rounded cap
  and its footway. An end whose cap would come within 2 m
  (`END_CLEARANCE_M`, the game's own figure: a gap narrower than a car is no
  gap) of another road's cross-section
  is carried along its own line to that road's centre line and joins it
  there; where it cannot (the roads run too nearly side by side, or road
  snapping is off) the road is refused. It is never laid touching a road it
  has not joined. `[R-roads-101]`
- **A free road meets a grid road at a tile centre.** A segment that is not
  on the grid ends on a grid road only at the centre of one of its tiles,
  which becomes a node of both, and never crosses a grid road anywhere else.
  Its first stretch out of that tile may overlap the grid road's tiles
  beside it, since that is the junction. A free drag across a grid road is
  therefore laid as two pieces that meet at the centre of the grid tile
  nearest the crossing, a kink of at most half a tile.
- **A grid drag joins a free road by a straight piece.** A grid run never
  enters a free road's ground. Where a grid drag's line reaches a free road,
  the grid run stops at the last tile centre at least 10 m short of that
  road's centre line, and a straight piece off the grid carries the same line
  to a node split into the free road. A drag that goes on across starts its
  next grid run at the first tile centre at least 10 m past. The pieces are
  one road in one undo step, at one cost. `[R-roads-100]` A drag that starts
  on a free road joins it the same way. A drag whose line passes within 4 m
  of a node a free road already has goes through that node, with no split.
  The straight pieces are laid first and the grid runs after them, so each
  grid run ends on a node that is already there. `Straight` and `L-path`
  drags join; a `Grid` rectangle over a free road is refused, as are
  corridors and raised decks.
- **A grid drag bridges water once.** A `Grid` rectangle dragged over a
  river or a lake lays one bridge over each water body it crosses, not a
  deck for every street. Of the grid's streets that reach dry land on both
  banks, the one with the shortest run over the water carries the bridge (a
  tie goes to the street nearest the middle of the drag); the others stop at
  their last dry tile on each bank, so no deck crosses another and none run
  side by side. A street with no dry land past the water, or one lying along
  it, stops at the shore. `[R-roads-102]`
- **On the ground, at a road's slope.** Until free roads can be raised
  (stage 7), a segment off the grid lies on the ground, and its centre line
  climbs no more than `ROAD_MAX_SLOPE` over any 20 m, the slope a grid road
  may climb between two tiles. Every tile under it must be dry and free of
  buildings.
- **Crossing over.** Two segments that cross at different heights do not
  meet. The upper one must clear the lower by the clearances in
  [overpasses.md](../overpasses.md), at any angle: a skew crossing is no longer
  refused, because the two roads no longer share a tile.

