import { defineSeries } from '../../lib/series.mjs';
import { settle } from '../../lib/session.mjs';
import { screenOf } from '../../lib/camera.mjs';
import { TIER } from '../../lib/roads.mjs';

/** A pad is nine tiles (180 m) square; every junction stands at its middle, `C` metres in. */
const SIDE = 9;
const TILE = 20;
const C = (SIDE * TILE) / 2;
/** The free-road junctions stand off every tile centre, so no free road ends exactly on the grid. */
const J = [C + 7, C + 5];
/** How far a drag starts from the junction, metres. */
const ARM = 70;
/** The free road's tilt off the grid, degrees: enough that a drag along it leaves its tile column. */
const TILT = 15;
const rad = (deg) => (deg * Math.PI) / 180;
/** The point `len` metres from the pad's middle along the heading `deg`, in pad metres. */
const away = (deg, len, from = J) => [
  from[0] + len * Math.cos(rad(deg)),
  from[1] + len * Math.sin(rad(deg)),
];
/** The box above and oblique frame: the junction and two tiles of each arm. */
const AT_JUNCTION = { x0: 2, z0: 2, length: 5, width: 5 };
const ROW = 4;

/** A pad point, metres, as the centimetres a free road is laid in. */
const cmOf = (p, [u, v]) => p.cm(u / TILE - 0.5, v / TILE - 0.5);

/** The free road A through the middle of the pad, tilted off the grid. */
const roadA = (p) => ({
  kind: 'buildSegment',
  tier: TIER.twoLane,
  a: cmOf(p, away(TILT + 180, 80)),
  b: cmOf(p, away(TILT, 80)),
});
const gridStreet = (p) => p.road(TIER.twoLane, p.row(ROW, 0, SIDE - 1));

/**
 * Drags the road tool over `points` (pad metres) as a player does: looking down
 * on the pad, pressing at the first, moving through the rest, letting go. Waits
 * for what the drag lays: more free-road triangles, or the grid tiles `wait`.
 */
async function drag(p, { page, aim }, points, wait = []) {
  const origin = p.at(0, 0);
  await aim(origin.x + (SIDE - 1) / 2, origin.z + (SIDE - 1) / 2, 240, 0, 1.45);
  await settle(page);
  const vp = page.viewportSize();
  const px = [];
  for (const [u, v] of points) {
    const s = await screenOf(page, origin.x + u / TILE - 0.5, origin.z + v / TILE - 0.5);
    px.push([s.x * vp.width, s.y * vp.height]);
  }
  const before = await page.evaluate(() => window.__slimcity.freeRoadTriangles());
  await page.evaluate((t) => window.__slimcity.setTool(t), 'road.two');
  await page.mouse.move(px[0][0], px[0][1]);
  await settle(page);
  await page.mouse.down();
  for (const [x, y] of px.slice(1)) {
    await page.mouse.move(x, y, { steps: 6 });
    await settle(page);
  }
  if (process.env.JOINS_DEBUG) await page.screenshot({ path: `.scratch/debug-${before}.png` });
  await page.mouse.up();
  await settle(page, {
    until: ([n]) => window.__slimcity.freeRoadTriangles() !== n,
    arg: [before],
  });
  await page.keyboard.press('Escape');
  return wait;
}

/** A T onto road A, dragged from `deg` to A's heading to the middle of A. */
const teeOnFree = (deg) => ({
  id: `tee-free-${deg}`,
  pad: { w: SIDE, h: SIDE },
  close: AT_JUNCTION,
  lay: (p) => [roadA(p)],
  after: (p, ctx) => drag(p, ctx, [away(TILT + deg, ARM), J]),
});
/** A road dragged across road A, its line `deg` to A's. */
const crossFree = (deg) => ({
  id: `cross-free-${deg}`,
  pad: { w: SIDE, h: SIDE },
  close: AT_JUNCTION,
  lay: (p) => [roadA(p)],
  after: (p, ctx) => drag(p, ctx, [away(TILT + deg + 180, ARM), away(TILT + deg, ARM)]),
});
/** A free road dragged onto the grid street's middle tile, `deg` to the street. */
const teeOnGrid = (deg) => ({
  id: `tee-grid-${deg}`,
  pad: { w: SIDE, h: SIDE },
  close: AT_JUNCTION,
  lay: (p) => [gridStreet(p)],
  after: (p, ctx) => drag(p, ctx, [away(deg, ARM, [C, C]), [C, C]]),
});
/** A free road dragged across the grid street, `deg` to it. */
const crossGrid = (deg, off = 0) => ({
  id: off === 0 ? `cross-grid-${deg}` : `cross-grid-${deg}-off`,
  pad: { w: SIDE, h: SIDE },
  close: AT_JUNCTION,
  lay: (p) => [gridStreet(p)],
  after: (p, ctx) =>
    drag(p, ctx, [away(deg + 180, ARM, [C + off, C]), away(deg, ARM, [C + off, C])]),
});

export default defineSeries({
  name: 'joins',
  type: 'roads',
  purpose:
    'A road dragged to or across a road off the grid, and a grid street dragged to one, joins it as the road tool plans it: a T and a crossing between two free roads at 90, 60 and 35 degrees, and from a free road to a grid street at 75, 60 and 35 (a drag at 90 to a street is a grid street), a drag that starts on a free road, a T made into a four-way, and the kink where a free road crosses a grid street. Kerbs and footways turn round every corner, no cap or footway overlaps another, and lane paint stops at the junction.',
  budgetS: 180,
  gap: 3,
  subjects: [
    teeOnFree(90),
    teeOnFree(60),
    teeOnFree(35),
    crossFree(90),
    crossFree(60),
    crossFree(35),
    teeOnGrid(75),
    teeOnGrid(60),
    teeOnGrid(35),
    crossGrid(75),
    crossGrid(60),
    crossGrid(35),
    {
      // A grid street dragged south from the middle of road A: it starts on the road.
      id: 'grid-from-free',
      pad: { w: SIDE, h: SIDE },
      close: AT_JUNCTION,
      lay: (p) => [roadA(p)],
      after: (p, ctx) => drag(p, ctx, [J, [J[0], J[1] + 65]], [p.at((SIDE - 1) / 2, SIDE - 2)]),
    },
    {
      // A T already stands at the middle of road A; a road dragged through it makes a four-way.
      id: 'four-way',
      pad: { w: SIDE, h: SIDE },
      close: AT_JUNCTION,
      lay: (p) => [
        roadA(p),
        { kind: 'splitSegment', at: cmOf(p, J) },
        {
          kind: 'buildSegment',
          tier: TIER.twoLane,
          a: cmOf(p, away(TILT + 90, ARM)),
          b: cmOf(p, J),
        },
      ],
      after: (p, ctx) =>
        drag(p, ctx, [
          away(TILT + 55 + 180, ARM, [J[0] + 1, J[1] + 2]),
          away(TILT + 55, ARM, [J[0] + 1, J[1] + 2]),
        ]),
    },
    // Its crossing is 6 m from a tile centre: the pieces meet at the centre, a kink of 6 m.
    crossGrid(75, 6),
  ],
});
