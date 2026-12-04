/**
 * The shared part kit an archetype is assembled from (render/archetypes.ts
 * picks the recipe; this builds it).
 *
 * Every part is a box (a tank, a bollard, an awning), placed in the building's
 * own UNROTATED footprint frame and rotated with it — the same convention
 * props.ts uses for roof clutter. The placements are pure functions of the
 * building's boxes, its road-facing side and, where it parks a lot, that lot,
 * so a warehouse's dock or a strip's pylon is testable without a scene.
 *
 * Budget: a part is one box, twelve triangles. A commercial block with all its
 * parts is a few hundred, which is why the reference's 65,536-vertex mesh cap
 * is never the binding constraint on a building — merged ground geometry is.
 */
import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import type { UniformNode } from 'three/webgpu';
import { uniform, varyingProperty, vec3 } from 'three/tsl';
import {
  BuildingCatalogEntry,
  BuildingDelta,
  BuildingInstance,
  BuildingState,
} from '../shared/types';
import { nightBodyMaterial } from './nightlook';
import { computeSetbacks, InstancedSlotPool, type SetbackBox } from './massing';
import { frontageSetbackFor, type FrontageSetback } from './frontagesetback';
import { TILE_METERS } from '../shared/constants';
import { footprintForRotation } from '../shared/footprint';
import { frontSideOf, NO_SENSORS } from '../shared/kitfront';
import { isPlacedEntry } from './placedpose';
import { isModernTall } from '../shared/modernlook';
import { REPAIR_OFFICE_M, WALL_LOCKER_ZONE_M, YARD_FENCE_HEIGHT_M } from '../shared/lotgrounds';
import { carwashBays, lubeBays, REPAIR_BAY_M, repairBays } from '../shared/parkingcode';
import { maxHeightUnderBody } from './footprint';
import {
  edgeFrameOfParcel,
  findRoadFacingEdge,
  localSideOf,
  NO_STREETS,
  type Side,
} from './frontage';
import { garageFor, garageTopM } from '../shared/garage';
import { framedBodyGround, framedBodyPlacement } from './houselot';
import type { ParcelFrame } from '../shared/types';
import {
  litHex,
  materialHex,
  materialUnit,
  saturatedHex,
  saturatedUnit,
  type MaterialName,
  type SaturatedName,
} from './palette';
import {
  hasMansard,
  isApartmentEntry,
  isOfficeTower,
  isWalkUpEntry,
  partsFor,
  type BuildingPart,
} from './archetypes';
import { computeCornerOffset, hasSmokestack, smokestackCorner } from './props';
import {
  bodyPaletteFor,
  deriveFacadeParams,
  FLOOR_HEIGHT_METERS,
  residentialBodyMaterial,
  STOREFRONT_BULKHEAD_M,
  windowGrid,
  type RGB,
} from './facade';
import { hipRoofGeometry } from './hiproof';
import { buildGableRoofGeometry, roofColorHex, trimColor } from './houses';
import {
  BUND_MARGIN_M,
  BUND_THICKNESS_M,
  FUEL_CANOPY_DEPTH_M,
  FUEL_CANOPY_GAP_M,
  framedLotPlanFor,
  lotPlanFor,
  lotPointToWorld,
  TANK_DIAMETER_M,
  TANK_GAP_M,
  type KerbCreditOf,
  type LotPlan,
} from './lotplan';
import {
  DRIVE_THROUGH_LANE_M,
  DRIVE_THROUGH_STACK_M,
  DRIVE_THROUGH_STACK_SPACE_M,
  type LotRect,
} from '../shared/lotlayout';
import type { KerbSurroundings } from '../shared/kerblayout';

const INITIAL_PART_CAPACITY = 32;

/**
 * Where the kit's pools draw among the opaque meshes, whose own order is 0. Faces in one plane
 * go to the mesh drawn last, and beyond a few hundred metres the depth buffer cannot tell a
 * band's face from the roof it lies under: parts of the body material draw first so a body's
 * roof or wall wins, and lit parts draw after so a window or a sign is never lost in a wall.
 */
export const BODY_PART_RENDER_ORDER = -1;
export const LIT_PART_RENDER_ORDER = 1;

/**
 * New galvanised sheet. Not a chart swatch: the kit's lambert lighting takes
 * most of a chart colour's value, and a unit at the chart's brightest read
 * black from above against the roof's own lit shader.
 */
const GALVANISED = 0xe2e0da;
const RUST = 0x7a4430;
/** The kit's dark: reveals, shelter frames, bumpers and the bund. */
const KIT_DARK = materialHex('darkBitumen');

/** Colours, all from the calibrated chart. */
const PART_COLOR: Readonly<Record<BuildingPart, number>> = {
  loadingDock: materialHex('stainedConcrete'),
  rollUpDoors: materialHex('metalPlates'),
  monitorRoof: materialHex('metalPlates'),
  roofArray: materialHex('bluePlaster'), // photovoltaic dark blue
  canopy: materialHex('redPlaster'),
  signageBand: litHex('whiteBrick'),
  fuelCanopy: materialHex('whiteBrick'),
  tanks: materialHex('whitePlaster'),
  awning: materialHex('redPlaster'),
  bulkhead: materialHex('stainedConcrete'),
  cornice: materialHex('whiteBrick'),
  stripCanopy: materialHex('canopyBronze'),
  stripColumn: materialHex('canopyBronze'),
  anchorParapet: materialHex('whitePlaster'),
  pylon: litHex('whiteBrick'),
  entryTower: materialHex('whitePlaster'),
  towerGlazing: litHex('whiteBrick'),
  brickBase: materialHex('redBrick'),
  cartCorral: materialHex('metalPlates'),
  menuBoard: materialHex('stainedConcrete'),
  clearanceBar: materialHex('redPlaster'),
  pickupCanopy: materialHex('whiteBrick'),
  dumpsterEnclosure: materialHex('cleanConcrete'),
  fuelFascia: materialHex('redPlaster'),
  fuelIsland: materialHex('cleanConcrete'),
  dispenser: materialHex('redPlaster'),
  bollard: materialHex('metalPlates'),
  priceSign: litHex('whiteBrick'),
  signPole: materialHex('metalPlates'),
  lobbyPortal: litHex('whiteBrick'),
  lobbyDoor: materialHex('metalPlates'),
  lobbyCanopy: materialHex('metalPlates'),
  lobbyFrame: materialHex('metalPlates'),
  roofScreen: materialHex('metalPlates'),
  coolingTower: materialHex('metalPlates'),
  porteCochere: materialHex('whiteBrick'),
  rooftopUnit: GALVANISED,
  roofHatch: materialHex('metalPlates'),
  // The industrial kit: the wainscot is the industrial roof plate's own grey.
  wainscot: materialHex('metalPlates'),
  walkDoor: materialHex('stainedConcrete'),
  gutter: GALVANISED,
  downspout: GALVANISED,
  ridgeVent: GALVANISED,
  dockShelter: KIT_DARK,
  dockBumper: KIT_DARK,
  dockLight: litHex('whiteBrick'), // the wall-pack over a door: lit, so its day colour is its glow's
  officeCorner: materialHex('whiteBrick'),
  officeCanopy: materialHex('whiteBrick'),
  panelReveal: KIT_DARK,
  parapetBand: KIT_DARK,
  clerestory: litHex('whiteBrick'),
  entryCanopy: materialHex('whiteBrick'),
  condenser: GALVANISED,
  bundWall: materialHex('concreteDike'),
  bullet: materialHex('whitePlaster'),
  pipeRack: materialHex('rackSteel'),
  processColumn: materialHex('whitePlaster'),
  // A dark rust: the chart's rusted metal read black at the lit side's own value, so it is lifted.
  furnace: RUST,
  stove: RUST,
  skipBridge: materialHex('metalPlates'),
  duct: materialHex('metalPlates'),
  chipPile: materialHex('woodChip'),
  stacker: materialHex('metalPlates'),
  // The second pass's industrial parts: the yard plant in the chart's galvanised and clad steels.
  tiltBand: saturatedHex('tiltBandBlue'),
  dockTrailer: materialHex('insulatedWhite'),
  trailerAxle: KIT_DARK,
  guardBooth: materialHex('whitePlaster'),
  glassFront: litHex('tintedGlass'),
  baghouse: materialHex('galvanised'),
  stack: materialHex('galvanised'),
  silo: materialHex('aluminiumClad'),
  yardFence: materialHex('galvanised'),
  flare: materialHex('galvanised'),
  flareTip: litHex('yellow'), // lit: a warm flame at the tip
  coolingFan: materialHex('galvanised'),
  scrapYard: materialHex('rustedMetal'),
  gantry: materialHex('rackSteel'),
  recoveryStack: materialHex('stainedConcrete'),
  stackBand: materialHex('darkPanel'),
  stackRing: materialHex('rackSteel'),
  stackPlinth: materialHex('concreteDike'),
  // The apartment kit: the hip and the hood take the building's own roof colour, the box bay a panel field's.
  hipRoofBlock: KIT_DARK,
  mailKiosk: materialHex('metalPlates'),
  stoop: materialHex('stainedConcrete'),
  entryHood: KIT_DARK,
  breezeway: KIT_DARK,
  // Slabs, landings and the flight are the walks' concrete; a guard takes the house kit's trim colour, so it reads against the wall.
  landing: materialHex('cleanConcrete'),
  landingGuard: KIT_DARK,
  stairFlight: materialHex('cleanConcrete'),
  balconySlab: materialHex('cleanConcrete'),
  balconyGuard: KIT_DARK,
  patio: materialHex('cleanConcrete'),
  storefrontBand: litHex('whiteBrick'),
  brickPier: materialHex('redBrick'),
  boxBay: materialHex('whitePlaster'),
  elevatorBulkhead: materialHex('cleanConcrete'),
  penthouse: materialHex('metalPlates'),
  // The second pass's identifying parts: the colours a placement does not override.
  parapetStep: materialHex('whitePlaster'),
  baseBand: materialHex('splitFaceGrey'),
  dockScreen: materialHex('splitFaceGrey'),
  featureWall: materialHex('darkFeatureWall'),
  accentBand: saturatedHex('red'),
  mansardBand: materialHex('clayRoof'),
  ribbonBand: materialHex('precastGrey'),
  // The repair shop's rack of tyres is black rubber; the store's ice locker is white and its propane cage galvanised mesh.
  tyreRack: KIT_DARK,
  oilTank: materialHex('galvanised'),
  bayGlass: litHex('tintedGlass'),
  iceLocker: materialHex('whitePlaster'),
  propaneCage: materialHex('galvanised'),
  // Self-storage: a row's wall and roof, a door in the operator's livery, a steel gate; a machine shop's fan and scrap bin.
  storageRow: materialHex('ribbedWhite'),
  storageRoof: GALVANISED,
  storageDoor: materialHex('ribbedBlue'),
  storageGate: materialHex('rackSteel'),
  exhaustFan: GALVANISED,
  scrapBin: RUST,
};

/**
 * A tenant's accent, by building id: what its sign band and pylon glow in and
 * its entry tower or canopy fascia is painted. No source gives a palette by
 * tenant class, so the accents are the game's own, except fast food's red.
 */
const TENANT_ACCENTS: readonly SaturatedName[] = [
  'red',
  'green',
  'blue',
  'navyAccent',
  'greenAccent',
];
/** A medical office's sign panel is blue or green, never red. */
const MEDICAL_ACCENTS: readonly SaturatedName[] = ['blue', 'greenAccent'];
/** A hotel's sign band is navy or green. */
const HOTEL_ACCENTS: readonly SaturatedName[] = ['navyAccent', 'greenAccent'];
/** A shop's awnings: dark green, burgundy or black, by building id. */
const AWNING_LIVERIES: readonly MaterialName[] = ['greenPlaster', 'redPlaster', 'darkWood'];
/** An office's ribbon bands: grey or buff precast, by building id. */
const PRECAST: readonly MaterialName[] = ['precastGrey', 'precastBuff'];
/** A metal building's two-tone wainscot: rustic red, burnished slate or evergreen, by building id. */
const WAINSCOT_LIVERIES: readonly MaterialName[] = ['ribbedRed', 'ribbedSlate', 'ribbedGreen'];
/** A tilt-up warehouse's colour band: blue or red, by building id. */
const TILT_BAND_LIVERIES: readonly SaturatedName[] = ['tiltBandBlue', 'tiltBandRed'];

/** One of `names` by building id, salted so a strip's tenants differ from each other. */
function pick<T>(names: readonly T[], buildingId: number, salt = 0): T {
  return names[Math.abs(buildingId + salt) % names.length]!;
}

/** The tower's glass guard: the kit's glazing blue, a solid slab on the kit's own material. */
const GLAZING_BLUE: RGB = (() => {
  const c = new THREE.Color(materialHex('bluePlaster'));
  return [c.r, c.g, c.b];
})();

/**
 * The parts that glow: sign bands, the pylon and price-sign faces, the
 * supermarket tower's glazing, the office lobby portal, a metal building's
 * glazed office front, a factory's clerestory and the flare's tip. They share the kit's emissive
 * material, which follows the night factor as a window does.
 */
export const LIT_PARTS: ReadonlySet<BuildingPart> = new Set<BuildingPart>([
  'signageBand',
  'pylon',
  'priceSign',
  'towerGlazing',
  'lobbyPortal',
  'clerestory',
  'storefrontBand',
  'dockLight',
  'glassFront',
  'bayGlass',
  'flareTip',
]);

/** A lit cabinet is white by day on whichever side the sun is: its glow never falls below this share. */
export const LIT_DAY_FLOOR = 0.45;

/**
 * A lit part glows in its own livery colour, warm-shifted — a white band
 * reads cream, a red one red — never flat white: its emissive is the
 * instance colour times this shift, scaled by the lit intensity.
 */
export const LIT_WARM_SHIFT: RGB = [1, 0.88, 0.7];

/** The lit parts' material: its glow the instance's own colour, warm-shifted (the standard node material is the one that carries an emissive node). */
function litPartMaterial(intensity: UniformNode<'float', number>): MeshStandardNodeMaterial {
  const material = new MeshStandardNodeMaterial({ roughness: 1, metalness: 0, vertexColors: true });
  material.emissiveNode = varyingProperty('vec3', 'vInstanceColor')
    .mul(vec3(...LIT_WARM_SHIFT))
    .mul(intensity);
  return material;
}

/** A sloped awning: its top falls from the wall to a short valance at the front; +z is out from the wall. */
function awningGeometry(): THREE.BufferGeometry {
  // The side profile in (z, y): wall top, front top, front bottom, wall bottom.
  const profile: readonly (readonly [number, number])[] = [
    [-0.5, 0.5],
    [0.5, -0.1],
    [0.5, -0.5],
    [-0.5, -0.5],
  ];
  const positions: number[] = [];
  const quad = (a: number[], b: number[], c: number[], d: number[]): void => {
    positions.push(...a, ...b, ...c, ...a, ...c, ...d);
  };
  const at = (i: number, x: number): number[] => [x, profile[i]![1], profile[i]![0]];
  // Each side of the profile is a quad across the awning's width, wound outward.
  for (let i = 0; i < profile.length; i += 1) {
    const j = (i + 1) % profile.length;
    quad(at(i, 0.5), at(i, -0.5), at(j, -0.5), at(j, 0.5));
  }
  // The two ends close the profile.
  quad(at(0, 0.5), at(1, 0.5), at(2, 0.5), at(3, 0.5));
  quad(at(3, -0.5), at(2, -0.5), at(1, -0.5), at(0, -0.5));
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  return geometry;
}

/**
 * A horizontal pressure vessel along Z: a cylinder closed by shallow domes, in
 * the proportion of a 3 m bullet 15 m long, scaled per instance to that.
 */
function bulletGeometry(): THREE.BufferGeometry {
  const radius = 0.5;
  const capDepth = BULLET_DIAMETER_M / BULLET_LENGTH_M / 2;
  const half = 0.5 - capDepth;
  const profile: THREE.Vector2[] = [];
  const steps = 4;
  for (let i = 0; i <= steps; i += 1) {
    const a = (i / steps) * (Math.PI / 2);
    profile.push(new THREE.Vector2(radius * Math.sin(a), -half - capDepth * Math.cos(a)));
  }
  for (let i = steps; i >= 0; i -= 1) {
    const a = (i / steps) * (Math.PI / 2);
    profile.push(new THREE.Vector2(radius * Math.sin(a), half + capDepth * Math.cos(a)));
  }
  return new THREE.LatheGeometry(profile, 14).rotateX(Math.PI / 2);
}

/** The unit shapes a part is drawn as; parts that name the same shape share one pool. */
const PART_SHAPES = {
  box: () => new THREE.BoxGeometry(1, 1, 1),
  cylinder8: () => new THREE.CylinderGeometry(0.5, 0.5, 1, 8),
  cylinder10: () => new THREE.CylinderGeometry(0.5, 0.5, 1, 10),
  cylinder12: () => new THREE.CylinderGeometry(0.5, 0.5, 1, 12),
  cylinder14: () => new THREE.CylinderGeometry(0.5, 0.5, 1, 14),
  cylinder16: () => new THREE.CylinderGeometry(0.5, 0.5, 1, 16),
  // A roll-up door is one quad on its wall: a row has a door every 3 m on both long walls, and a box each would swamp the triangle budget.
  plane: () => new THREE.PlaneGeometry(1, 1),
  cone16: () => new THREE.ConeGeometry(0.5, 1, 16),
  // The shaft narrows to its mouth: scaled by the foot's diameter, its top is that ratio of it.
  taperedStack: () => new THREE.CylinderGeometry(0.5 * RECOVERY_STACK_TOP_RATIO, 0.5, 1, 16),
  // An axle lies across the trailer: the cylinder's length runs along X, scaled by the part's width.
  axle: () => new THREE.CylinderGeometry(0.5, 0.5, 1, 8).rotateZ(Math.PI / 2),
  awning: awningGeometry,
  bullet: bulletGeometry,
  hipRoofBlock: hipRoofBlockGeometry,
  entryHood: entryHoodGeometry,
} as const;

type PartShape = keyof typeof PART_SHAPES;

/** The shape a part is drawn as: a box unless the part is round or sloped. */
const PART_SHAPE: Partial<Record<BuildingPart, PartShape>> = {
  tanks: 'cylinder14',
  oilTank: 'cylinder12',
  exhaustFan: 'cylinder10',
  storageDoor: 'plane',
  bollard: 'cylinder8',
  awning: 'awning',
  processColumn: 'cylinder14',
  furnace: 'cylinder16',
  stove: 'cylinder14',
  bullet: 'bullet',
  chipPile: 'cone16',
  hipRoofBlock: 'hipRoofBlock',
  entryHood: 'entryHood',
  stack: 'cylinder12',
  silo: 'cylinder14',
  flare: 'cylinder10',
  flareTip: 'cylinder10',
  coolingFan: 'cylinder10',
  recoveryStack: 'taperedStack',
  stackBand: 'cylinder16',
  stackRing: 'cylinder16',
  trailerAxle: 'axle',
};

/** What a part draws, by shape and material: parts that draw the same share one pool. */
function poolKeyOf(part: BuildingPart): string {
  return `${PART_SHAPE[part] ?? 'box'}|${LIT_PARTS.has(part) ? 'lit' : 'body'}`;
}

/**
 * A walk-up's hip, centred like every other part. Every walk-up body in the
 * catalog is square, so its four pitches meet at a point: the one pool draws
 * that, and a longer body would want a ridge of its own.
 */
function hipRoofBlockGeometry(): THREE.BufferGeometry {
  const geometry = hipRoofGeometry(0);
  geometry.translate(0, -0.5, 0);
  return geometry;
}

/** The gabled hood over a multiplex's stoop: the house kit's gable with its ridge running out from the wall, +z. */
function entryHoodGeometry(): THREE.BufferGeometry {
  const geometry = buildGableRoofGeometry();
  geometry.rotateY(Math.PI / 2);
  geometry.translate(0, -0.5, 0);
  return geometry;
}

// --- part dimensions, world meters -----------------------------------------

const DOCK_DEPTH_M = 2.6;
const DOCK_HEIGHT_M = 1.2;
/** Share of the frontage the dock platform runs along. */
const DOCK_FRONTAGE_FRACTION = 0.65;

const DOOR_WIDTH_M = 3;
const DOOR_HEIGHT_M = 3.6;
const DOOR_THICKNESS_M = 0.18;
export const DOOR_COUNT = 3;

/** The monitor roof is a raised lantern running down the roof's long axis. */
const MONITOR_HEIGHT_M = 1.9;
const MONITOR_WIDTH_FRACTION = 0.34;
const MONITOR_LENGTH_FRACTION = 0.78;

const ARRAY_HEIGHT_M = 0.25;
const ARRAY_INSET_FRACTION = 0.72;

/** The flat canopy of a storefront of no kind. */
export const CANOPY_DEPTH_M = 1.9;
const CANOPY_THICKNESS_M = 0.22;
const CANOPY_HEIGHT_M = 3.1;
const CANOPY_FRONTAGE_FRACTION = 0.82;

/** A lit sign band: 1.2 m tall, 60% of its tenant's frontage, sized to read at 40 m. */
export const SIGN_HEIGHT_M = 1.2;
/** A built-in form's sign band: the 0.9 m the ground floor leaves between the awning and the first upper windows' sills. */
const BUILT_IN_SIGN_HEIGHT_M = 0.8;
const SIGN_THICKNESS_M = 0.16;
export const SIGN_FRONTAGE_FRACTION = 0.6;
/** The band sits just above the shopfront, under the cornice. */
const SIGN_ABOVE_CANOPY_M = 0.4;
export const SIGN_CENTRE_Y_M = CANOPY_HEIGHT_M + SIGN_ABOVE_CANOPY_M;

/** A shop: a dark base band, an awning a storefront bay, a cornice across the parapet. */
export const BULKHEAD_HEIGHT_M = STOREFRONT_BULKHEAD_M;
const BULKHEAD_PROUD_M = 0.1;
/** A shop's storefront is cut into 1.5 m bays, an awning each; a restaurant's awnings keep a wider bay. */
export const SHOP_BAY_M = 1.5;
const RESTAURANT_BAY_M = 6;
export const AWNING_OUT_M = 1.5;
export const AWNING_UNDERSIDE_M = 2.45;
const AWNING_HEIGHT_M = 0.55;
const AWNING_GAP_M = 0.4;
export const CORNICE_DEPTH_M = 0.5;
export const CORNICE_HEIGHT_M = 0.5;

/** A strip: one canopy the length of its frontage, tenants in bays, an anchor, a pylon. */
export const STRIP_CANOPY_DEPTH_M = 2.1;
export const STRIP_CANOPY_UNDERSIDE_M = 2.75;
/** The canopy's fascia, the canopy's whole depth in bronze: the strip's read at 40 m. */
export const STRIP_CANOPY_FASCIA_M = 0.9;
export const STRIP_COLUMN_M = 0.3;
export const STRIP_COLUMN_SPACING_M = 6;
export const STRIP_BAY_M = 8;
export const ANCHOR_BAYS = 2;
/** The parapet steps up this much over the anchor and over every tenant's entry; the tenant's sign band sits in the step. */
export const PARAPET_STEP_M = 1.2;
export const ANCHOR_STEP_M = PARAPET_STEP_M;
/** A tenant's step is this share of its bay, so the steps read as separate blocks. */
export const PARAPET_STEP_SHARE = 0.8;
const PARAPET_THICKNESS_M = 0.4;
/** The base band along the frontage: split-face block under a strip and a supermarket, stone veneer under a hotel. */
export const BASE_BAND_M: Readonly<Record<'strip' | 'supermarket' | 'hotel', number>> = {
  strip: 1.2,
  supermarket: 2.4,
  hotel: 1.2,
};
export const BASE_BAND_PROUD_M = 0.1;
export const PYLON_HEIGHT_M = 6.1;
export const PYLON_WIDTH_M = 3.66;
export const PYLON_CABINET_M = 1.8;
export const PYLON_POLE_M = 0.4;
export const PYLON_SETBACK_M = 1.5;
const SIGN_STAND_GAP_M = 0.5;

/** A supermarket: an entry tower, stepped parapets either side, a block base, cart corrals, a dock screen. */
export const TOWER_WIDTH_M = 6;
export const TOWER_DEPTH_M = 4;
/** The entry tower rises a full storey over the parapet, in the tenant's accent. */
export const TOWER_OVER_PARAPET_M = FLOOR_HEIGHT_METERS;
export const ENTRY_PARAPET_RISE = 1.17;
export const ENTRY_WING_M = 12;
const TOWER_PROJECT_M = 1.5;
const GLAZING_WIDTH_M = 4.4;
const GLAZING_HEIGHT_M = 2.9;
const GLAZING_THICKNESS_M = 0.1;
export const CORRAL_LENGTH_M = 3.66;
export const CORRAL_WIDTH_M = 1.52;
export const CORRAL_RAIL_M = 1;
const CORRAL_RAIL_THICKNESS_M = 0.08;
export const CORRAL_POST_HEIGHT_M = 2.3;
const SMALL_POST_M = 0.1;
/** The screen wall at the dock: 1.8 m of masonry running out from the loading wall beside the berths. */
export const DOCK_SCREEN_M = 1.8;
export const DOCK_SCREEN_LENGTH_M = 8;
/** A yard too tight for a screen this long gets none. */
export const DOCK_SCREEN_MIN_M = 3;
const DOCK_SCREEN_THICKNESS_M = 0.2;
/** How far from the berths the screen may stand. */
export const DOCK_SCREEN_SEARCH_M = 12;

/** A drive-through: a menu board, a clearance bar, a pickup canopy and a dumpster enclosure. */
export const MENU_BOARD_WIDTH_M = 1.8;
export const MENU_BOARD_HEIGHT_M = 2.4;
const MENU_BOARD_PANEL_M = 1.5;
const MENU_BOARD_THICKNESS_M = 0.15;
/** A restaurant's dark feature wall: the drive-through end of the body as one slab its full height. */
const FEATURE_WALL_PROUD_M = 0.1;
/** The red accent band capping the parapet, with a yellow stripe over it, on every face. */
export const ACCENT_BAND_M = 0.6;
export const ACCENT_STRIPE_M = 0.2;
/** The old form's brown mansard round the parapet: a slab 1.5 m tall leaning out at a steep pitch. */
export const MANSARD_BAND_M = 1.5;
export const MANSARD_PITCH = (70 * Math.PI) / 180;
export const MANSARD_RUN_M = MANSARD_BAND_M / Math.tan(MANSARD_PITCH);
const MANSARD_THICKNESS_M = 0.15;
export const CLEARANCE_BAR_M = 2.74;
const CLEARANCE_BAR_THICKNESS_M = 0.15;
export const PICKUP_CANOPY_WIDTH_M = 1.8;
export const PICKUP_CANOPY_DEPTH_M = 2.7;
export const PICKUP_CANOPY_HEIGHT_M = 3;
const PICKUP_CANOPY_THICKNESS_M = 0.2;
export const DUMPSTER_WIDTH_M = 3.66;
export const DUMPSTER_DEPTH_M = 3.05;
export const DUMPSTER_WALL_HEIGHT_M = 1.83;
const DUMPSTER_WALL_THICKNESS_M = 0.2;
const DUMPSTER_REAR_GAP_M = 0.8;
/** How near the lot's paving an enclosure must stand: its slab joins the paving. */
const DUMPSTER_PAVING_REACH_M = 0.3;

/** The forecourt canopy's and the tank farm's ground, which the lot plan keeps clear for them. */
export { FUEL_CANOPY_GAP_M, FUEL_CANOPY_DEPTH_M, TANK_DIAMETER_M, TANK_GAP_M };
/** A filling station's canopy stands off the kiosk over the forecourt, on posts, its underside 14 ft up. */
export const FUEL_CANOPY_THICKNESS_M = 0.5;
export const FUEL_CANOPY_HEIGHT_M = 4.27;
export const FUEL_CANOPY_FRONTAGE_FRACTION = 0.9;
export const FUEL_FASCIA_HEIGHT_M = 0.76;
const FUEL_FASCIA_THICKNESS_M = 0.15;
const FUEL_POST_M = 0.4;
const FUEL_POST_INSET_M = 1;
/** Two pump islands under the canopy, 25 ft apart, each with two dispensers and a bollard at each end. */
export const ISLAND_COUNT = 2;
export const ISLAND_WIDTH_M = 1.2;
export const ISLAND_LENGTH_M = 3.66;
export const ISLAND_HEIGHT_M = 0.15;
export const ISLAND_SPACING_M = 7.6;
export const DISPENSER_SIZE_M: readonly [number, number, number] = [0.5, 1.9, 1];
const DISPENSER_OFFSET_M = 0.9;
export const BOLLARD_DIAMETER_M = 0.25;
export const BOLLARD_HEIGHT_M = 0.9;
export const PRICE_SIGN_WIDTH_M = 2.4;
export const PRICE_SIGN_HEIGHT_M = 1.5;
export const PRICE_SIGN_POLE_M = 0.3;
const KIOSK_AWNING_WIDTH_M = 4;

/**
 * The lobby: a lit glazed bay 4 m wide and 4.5 m tall projecting 1.5 m, one tall
 * storey. Its glass stands 1.4 m out and the trim (a frame round the glass, a
 * pair of 0.9 m by 2.1 m door leaves at its foot, a canopy over them) reaches
 * the full 1.5 m. The canopy is the game's own: 0.3 m thick, 4.4 m wide, 0.5 m
 * deep, its underside 2.6 m up, with glass above it to the bay's head.
 */
export const LOBBY_WIDTH_M = 4;
export const LOBBY_HEIGHT_M = 4.5;
export const LOBBY_PROJECT_M = 1.5;
export const LOBBY_TRIM_M = 0.1;
export const LOBBY_GLASS_DEPTH_M = LOBBY_PROJECT_M - LOBBY_TRIM_M;
export const LOBBY_FRAME_M = 0.15;
export const LOBBY_LEAF_WIDTH_M = 0.9;
export const LOBBY_LEAF_HEIGHT_M = 2.1;
/** Without a lobby bay (a shopfront) a leaf stands this far off the wall. */
export const LOBBY_LEAF_PROUD_M = 0.3;
export const LOBBY_CANOPY_WIDTH_M = 4.4;
export const LOBBY_CANOPY_DEPTH_M = 0.5;
export const LOBBY_CANOPY_THICKNESS_M = 0.3;
export const LOBBY_CANOPY_UNDERSIDE_M = 2.6;
/** An office's ribbon bands, a hotel's porte-cochere, and what stands on a roof. */
/** A precast band at every floor line round an office; the tower's are dark spandrel, 1.0 m. */
export const RIBBON_BAND_M = 1.2;
export const SPANDREL_BAND_M = 1;
export const RIBBON_BAND_PROUD_M = 0.1;
/**
 * How far inside a surface a ribbon band's face stands so that surface hides it: inside a wall on
 * the lot line, and under the roof for the band at a tier's top, whose top face would else lie in
 * the roof's plane and win or lose that roof by draw order.
 */
export const RIBBON_BAND_HIDDEN_M = 0.02;
export const PORTE_COCHERE_WIDTH_M = 6.1;
export const PORTE_COCHERE_DEPTH_M = 6;
export const PORTE_COCHERE_THICKNESS_M = 0.6;
export const PORTE_COCHERE_UNDERSIDE_M = 4.27;
const PORTE_COLUMN_M = 0.4;
export const UNIT_PLATE_M2 = 232;
export const UNIT_CAP = 8;
/** A 3-5 ton packaged unit, 1.95 × 1.22 × 1.07 m on a 0.36 m curb. */
export const UNIT_LENGTH_M = 1.95;
export const UNIT_WIDTH_M = 1.22;
export const UNIT_HEIGHT_M = 1.07 + 0.36;
export const ROOF_INSET_M = 2;
const HATCH_SIZE_M: readonly [number, number, number] = [0.9, 0.3, 0.76];
const HATCH_CLEAR_M = 0.5;
export const SCREEN_HEIGHT_M = 3;
export const SCREEN_THICKNESS_M = 0.3;
export const COOLING_TOWER_SIZE_M: readonly [number, number, number] = [6, 3, 3];

/** A tank farm: three tanks in a row off the wall opposite the street, in the yard behind the plant. */
export const TANK_COUNT = 3;
export const TANK_HEIGHT_M = 5;
export const TANK_SPACING_M = 7.5;

// The industrial kit's parts, absolute metres.

/** A metal building: a two-tone wainscot 2.4 m round every face, gutters along both eaves, downspouts, a ridge vent. */
export const WAINSCOT_HEIGHT_M = 2.4;
const WAINSCOT_PROUD_M = 0.08;
/**
 * The glazed office front of a metal building: a flex building's takes this
 * share of the street face two storeys tall; a workshop's takes the end of the
 * face its door row leaves free, one storey, where that end is at least the
 * minimum wide.
 */
export const GLASS_FRONT_SHARE = 0.6;
export const GLASS_FRONT_MIN_M = 3;
const GLASS_FRONT_PROUD_M = 0.15;
/** A flex building's grade doors at the back: two from this span of back wall, else one. */
export const FLEX_TWO_DOOR_SPAN_M = 24;
export const GUTTER_M = 0.2;
export const DOWNSPOUT_M = 0.13;
export const DOWNSPOUT_SPACING_M = 6;
export const RIDGE_VENT_THROAT_M = 0.23;
const RIDGE_VENT_CAP_M = 0.18;
const RIDGE_VENT_HEIGHT_M = 0.3;
/** A service bay's door is 10 × 10 ft, a factory's 12 × 12 ft, a walk door 3070. */
export const SHOP_DOOR_M = 3.05;
export const SHOP_DOOR_SPACING_M = 6;
export const SHOP_DOOR_MAX = 4;
export const FACTORY_DOOR_M = 3.66;
export const FACTORY_DOOR_COUNT = 2;
export const WALK_DOOR_WIDTH_M = 0.9;
export const WALK_DOOR_HEIGHT_M = 2.1;
const WALK_DOOR_GAP_M = 1.5;
/**
 * A repair shop's service bay doors: one for each 3.7 m of street face, 3.7 m
 * wide at most, 10 ft tall, with a pier of at least this much between
 * neighbours; the sign band sits above them. Its office is a glazed front 3 m
 * wide and a 0.9 m door in one end wall at the street corner, 0.6 m in from it;
 * its tyre rack and waste-oil tank stand against the far end wall.
 */
export { REPAIR_BAY_M };
export const REPAIR_DOOR_HEIGHT_M = SHOP_DOOR_M;
const REPAIR_PIER_M = 0.3;
export const REPAIR_SIGN_CENTRE_Y_M = REPAIR_DOOR_HEIGHT_M + 0.5 + SIGN_HEIGHT_M / 2;
export const REPAIR_OFFICE_GLASS_M = REPAIR_OFFICE_M.glass;
export const REPAIR_OFFICE_CORNER_M = REPAIR_OFFICE_M.corner;
const REPAIR_OFFICE_GLASS_HEIGHT_M = 2.1;
const REPAIR_OFFICE_SILL_M = 0.6;
const REPAIR_OFFICE_DOOR_GAP_M = REPAIR_OFFICE_M.doorGap;
/** A bay door is a pale sectional door with one dark glazed strip across it at two thirds of its height, over a dark pier row. */
const BAY_GLASS_HEIGHT_M = 0.45;
const BAY_GLASS_AT = 2 / 3;
const BAY_GLASS_INSET_M = 0.3;
const BAY_GLASS_PROUD_M = 0.04;
const BAY_PIER_DEPTH_M = 0.06;
export const TYRE_RACK_SIZE_M: readonly [number, number, number] = [2.4, 1.8, 0.9];
/** A 1,000 gallon waste-oil tank: 1.2 m across and 2.4 m tall. */
export const OIL_TANK_SIZE_M: readonly [number, number, number] = [1.2, 2.4, 1.2];
const REPAIR_YARD_GAP_M = 0.3;
/**
 * A convenience store's front: a glazed band across the street face between the
 * end zones its lockers stand in, an ice locker and a propane cage against the
 * wall, a row of bollards on the walk, and refrigeration condensers on the roof.
 */
export const STORE_GLASS_HEIGHT_M = 2.7;
const GLASS_SILL_M = 0.15;
export const ICE_LOCKER_SIZE_M: readonly [number, number, number] = [1.5, 2.1, 0.9];
export const PROPANE_CAGE_SIZE_M: readonly [number, number, number] = [1.2, 1.8, 0.9];
export const STORE_BOLLARD_SPACING_M = 6;
/** A bollard stands this far out from the wall, in the front walk. */
const STORE_BOLLARD_OUT_M = 1.3;
export const STORE_CONDENSER_SIZE_M: readonly [number, number, number] = [2.4, 1.4, 1.2];
const STORE_CONDENSER_GAP_M = 1;
/**
 * A pharmacy's glazed front beside its tower (12 m at most), the sign band on its
 * street face and on the tower's end wall, and its drive-up window: 1.2 m square,
 * its sill 1 m up.
 */
export const PHARMACY_GLASS_M = 12;
export const PHARMACY_STREET_SIGN_M = 10;
export const PHARMACY_END_SIGN_M = 8;
export const PHARMACY_WINDOW_M = { w: 1.2, h: 1.2, sill: 1, proud: 0.12 } as const;
/** A pharmacy's drive-up canopy: 3.7 m out over the lane, 6 m along the wall, on two 0.15 m posts at the outer edge, with a 0.4 m pale fascia. */
export const PHARMACY_CANOPY_M = {
  out: 3.7,
  along: 6,
  post: 0.15,
  /** The posts stand this far in from the outer edge, inside the lane's 3.66 m. */
  postInset: 0.1,
  fascia: 0.4,
} as const;
/**
 * A bank branch: a glazed entrance 4.8 m wide with its sign band 8 m wide over
 * it, and over its two drive-up lanes one canopy 12.2 m (two stacking spaces
 * of a car) along the lanes at their head, 3 m clear, on two 0.2 m posts on the
 * island; a teller kiosk 1.2 by 2.4 m and a cash machine 0.8 m square on the
 * island at the heads of their lanes.
 */
export const BANK_GLASS_M = 4.8;
export const BANK_SIGN_M = 8;
export const BANK_CANOPY_M = { clear: 3, thick: 0.25, post: 0.2, edge: 0.4 } as const;
export const BANK_KIOSK_M = { across: 1.2, along: 2.4, height: 2.4 } as const;
export const BANK_CASH_MACHINE_M = { size: 0.8, height: 1.4 } as const;
/** A medical office's entrance: a glazed front 3.4 m wide, a canopy 3.4 m wide and 2.4 m out on two 0.15 m posts, and a sign panel 1.6 m square with a white cross. */
export const MEDICAL_GLASS_M = 3.4;
export const MEDICAL_CANOPY_M = { across: 3.4, out: 2.4, clear: 2.8, post: 0.15 } as const;
/** How far out the canopy reaches, tried in turn: its posts stand past the 2.44 m front walk; with none clear the canopy is hung from the wall at `out`, without posts. */
export const MEDICAL_CANOPY_REACHES_M: readonly number[] = [3.2, 4, 5];
export const MEDICAL_SIGN_M = { size: 1.6, bar: 0.3, centreY: 3.6 } as const;
/** A quick lube: a roll-up door 3.4 m wide and 3.05 m tall in each 6.8 m module of both long faces; a waiting room glazed on the face and on the end wall away from the lane; a sign band over the doors. */
export const LUBE_DOOR_M = { w: 3.4, h: 3.05 } as const;
export const LUBE_SIGN_M = 10;
export const LUBE_DOOR_RGB: RGB = [0.07, 0.08, 0.1];
export const LUBE_WAITING_GLASS_M = { across: 3.2, height: 2.4 } as const;
/** A car wash: an open portal 3.6 m wide and 3.2 m tall at each end of a bay or tunnel, under a 5 m sign band; a pay kiosk beside the lane; a canopy 3 m clear over a run of up to four vacuum stalls, on posts this far beyond the stalls' heads. */
export const CARWASH_PORTAL_M = { w: 3.6, h: 3.2 } as const;
export const CARWASH_SIGN_M = 5;
export const CARWASH_KIOSK_M = { across: 1.2, along: 1.6, height: 2.4 } as const;
export const CARWASH_CANOPY_M = { clear: 3, thick: 0.25, post: 0.25 } as const;
const CARWASH_CANOPY_STALLS = 4;
const CANOPY_POST_GAP_M = 0.05;
const KIOSK_LANE_GAP_M = 0.3;
/** A machine shop's short sign, its exhaust fan on the roof (1.2 m across, this far in from the back edge) and its scrap bin, a roll-off of 3.7 by 1.8 m, 1.5 m tall. */
export const MACHINE_SIGN_M = 4;
export const EXHAUST_FAN_M = 1.2;
export const EXHAUST_FAN_HEIGHT_M = 0.8;
const EXHAUST_FAN_INSET_M = 3;
export const SCRAP_BIN_SIZE_M: readonly [number, number, number] = [3.7, 1.5, 1.8];
/**
 * Self-storage: rows about 9 m wide (never under 4 m), 7.3 m drives between
 * them, a roll-up door 2.4 by 2.1 m every 3 m down both long walls with a
 * metre of blank wall at each end, a roof slab on each row, an office front of
 * glass and a door at the street end of one row, and a fence 2.4 m tall (a gate
 * 1.8 m) across each drive.
 */
export const STORAGE_ROW_M = 9;
const STORAGE_ROW_MIN_M = 4;
export const STORAGE_DRIVE_M = 7.3;
export const STORAGE_DOOR_PITCH_M = 3;
export const STORAGE_DOOR_M = { w: 2.4, h: 2.1 } as const;
const STORAGE_DOOR_PROUD_M = 0.03;
const STORAGE_END_MARGIN_M = 1;
const STORAGE_ROOF_M = 0.2;
const STORAGE_OFFICE_MARGIN_M = 0.4;
const STORAGE_OFFICE_DOOR_M = 1.2;
const STORAGE_OFFICE_GLASS_M = 2.4;
const STORAGE_SIGN_M = 0.5;
const STORAGE_FENCE_M = 0.1;
/** The fence stands a centimetre inside the plate's street edge, clear of the drive the layout lays right up to it. */
const STORAGE_FENCE_SETBACK_M = 0.01;
export const STORAGE_GATE_HEIGHT_M = 1.8;
/** A storage operator's door livery: blue, red, green or navy, by building id. */
const STORAGE_DOOR_LIVERIES: readonly SaturatedName[] = [
  'tiltBandBlue',
  'tiltBandRed',
  'greenAccent',
  'navyAccent',
];
/** A dock door is 9 × 10 ft at 14 ft centres, with a shelter frame 0.3 m proud, two bumpers and a light. */
export const DOCK_DOOR_WIDTH_M = 2.74;
export const DOCK_DOOR_HEIGHT_M = 3.05;
export const DOCK_DOOR_CENTRES_M = 4.3;
export const SHELTER_PROUD_M = 0.3;
const SHELTER_FRAME_M = 0.3;
export const BUMPER_SIZE_M: readonly [number, number, number] = [0.3, 0.25, 0.11];
const BUMPER_OFFSET_M = 0.9;
const DOCK_LIGHT_SIZE_M: readonly [number, number, number] = [0.25, 0.2, 0.4];
const DOCK_LIGHT_ABOVE_M = 0.45;
/** The office corner of a distribution centre: a wall block, two storeys, 8 × 8 m, standing half out of the street face. */
export const OFFICE_CORNER_M = 8;
export const OFFICE_CORNER_HEIGHT_M = 7.3;
export const OFFICE_CORNER_PROUD_M = 4;
export const OFFICE_CANOPY_SIZE_M: readonly [number, number, number] = [3, 0.2, 1.5];
export const OFFICE_CANOPY_HEIGHT_M = 3;
export const PANEL_REVEAL_SPACING_M = 8;
const PANEL_REVEAL_WIDTH_M = 0.1;
const PANEL_REVEAL_PROUD_M = 0.05;
export const PARAPET_BAND_HEIGHT_M = 1;
const PARAPET_BAND_PROUD_M = 0.1;
/** A tilt-up warehouse's colour band, under the parapet band, in the top third of every face. */
export const TILT_BAND_M = 2.4;
const TILT_BAND_PROUD_M = 0.1;
/**
 * A dry van backed onto one dock door in three: across, tall and long, its
 * body on a chassis over two axles. It stands only where the lot stripes a
 * trailer row before the dock, which is the truck court.
 */
export const TRAILER_SIZE_M: readonly [number, number, number] = [2.6, 4.1, 16];
export const TRAILER_DOOR_STEP = 3;
const TRAILER_WHEEL_M = 1;
const TRAILER_CHASSIS_M = 0.4;
const TRAILER_AXLE_LENGTH_M = 2.4;
/** Where the two axles stand from the trailer's rear. */
const TRAILER_AXLES_M: readonly [number, number] = [2.5, 3.8];
/** A guard booth at the lot's drive mouth: wide, tall, deep. */
export const GUARD_BOOTH_SIZE_M: readonly [number, number, number] = [1.2, 2.6, 1.8];
/** A factory's clerestory: a lit band along both sides of the monitor. */
export const CLERESTORY_HEIGHT_M = 0.6;
const CLERESTORY_PROUD_M = 0.1;
export const ENTRY_CANOPY_SIZE_M: readonly [number, number, number] = [3, 0.2, 1.5];
export const ENTRY_CANOPY_HEIGHT_M = 3;
/** A food plant's evaporative condensers, a 700-ton unit's plan 2.4 m tall, two to four by level. */
export const CONDENSER_SIZE_M: readonly [number, number, number] = [6, 2.4, 3.6];
export const CONDENSER_MAX = 4;
/** The condensers a food plant of `level` carries: two, three or four. */
export const condenserCount = (level: number): number => Math.min(CONDENSER_MAX, level + 1);
/** A food plant's roof penthouse: wide, tall, deep. */
export const FOOD_PENTHOUSE_SIZE_M: readonly [number, number, number] = [4, 3, 4];
/** A silo is 4 m across: a factory's 12 m tall at the rear, a food plant's pair 15 m beside the body. */
export const SILO_DIAMETER_M = 4;
export const FACTORY_SILO_HEIGHT_M = 12;
export const FOOD_SILO_HEIGHT_M = 15;
export const FOOD_SILO_COUNT = 2;
/** A factory's baghouse: a box on a frame of four posts, 6 m in all, with a 12 m stack beside it. */
export const BAGHOUSE_SIZE_M: readonly [number, number, number] = [3, 4, 3];
export const BAGHOUSE_FRAME_M = 2;
export const BAGHOUSE_HEIGHT_M = BAGHOUSE_SIZE_M[1] + BAGHOUSE_FRAME_M;
const BAGHOUSE_POST_M = 0.2;
export const STACK_HEIGHT_M = 12;
export const STACK_DIAMETER_M = 1.2;
/** A factory's material yard, fenced behind the body: posts every 3 m under a top rail. */
export const YARD_FENCE_M = 1.8;
export const YARD_FENCE_POST_M = 0.1;
export const YARD_FENCE_SPACING_M = 3;
/** The chemical plant's bund, bullet, pipe rack, process column, flare and cooling tower. */
export const BUND_HEIGHT_M = 1;
export const BULLET_DIAMETER_M = 3;
export const BULLET_LENGTH_M = 15;
const BULLET_SADDLE_M = 0.8;
export const RACK_WIDTH_M = 6;
export const RACK_BENT_SPACING_M = 6;
export const RACK_CLEAR_M = 5;
const RACK_TIER_GAP_M = 1.5;
const RACK_BEAM_M = 0.4;
const RACK_COLUMN_M = 0.3;
export const COLUMN_DIAMETER_M = 3;
export const COLUMN_RISE = 1.6;
export const FLARE_HEIGHT_M = 30;
export const FLARE_DIAMETER_M = 0.6;
export const FLARE_TIP_M = 1.5;
/** A chemical plant's cooling tower: wide, tall, deep, with two fan shrouds on top. */
export const CHEM_COOLING_TOWER_SIZE_M: readonly [number, number, number] = [11, 5.6, 7];
export const COOLING_FAN_M = 2;
const COOLING_FAN_HEIGHT_M = 1;
/** The steelworks' ridge vent, a raised strip the length of the melt shop's ridge, its baghouse stack, and the scrap yard under its gantry. */
export const MELT_RIDGE_VENT_M = 1.5;
const MELT_RIDGE_VENT_WIDTH_M = 2;
export const MELT_STACK_HEIGHT_M = 36;
export const MELT_STACK_DIAMETER_M = 1.8;
export const SCRAP_YARD_SIZE_M: readonly [number, number] = [20, 12];
/** The pile's three tiers, each as its share of the yard's plan and its height. */
const SCRAP_TIERS: readonly (readonly [number, number])[] = [
  [1, 1.5],
  [0.7, 1.5],
  [0.4, 1.2],
];
export const GANTRY_HEIGHT_M = 10;
export const GANTRY_LEG_M = 0.6;
const GANTRY_BEAM_M = 0.8;
/**
 * The paper mill's recovery boiler stack, the kit's tallest part: a concrete
 * shaft a fifteenth as wide at its foot as it is tall (the game's own
 * proportion), narrowing to this share of that at the mouth, on a low plinth,
 * with a dark band at the mouth and a steel platform ring partway up. The
 * plinth stands 0.5 m proud of the foot on every side.
 */
export const RECOVERY_STACK_HEIGHT_M = 90;
export const RECOVERY_STACK_DIAMETER_M = RECOVERY_STACK_HEIGHT_M / 15;
export const RECOVERY_STACK_TOP_RATIO = 0.75;
export const RECOVERY_PLINTH_M = RECOVERY_STACK_DIAMETER_M + 1;
export const RECOVERY_PLINTH_HEIGHT_M = 1.2;
export const RECOVERY_BAND_M = 4;
const RECOVERY_BAND_PROUD_M = 0.1;
const RECOVERY_RING_AT = 0.7;
const RECOVERY_RING_THICKNESS_M = 0.3;
const RECOVERY_RING_PROUD_M = 0.9;
/** The steelworks' blast furnace, stoves, skip bridge and duct. */
export const FURNACE_DIAMETER_M = 8;
export const FURNACE_RISE = 1.8;
export const STOVE_DIAMETER_M = 5;
export const STOVE_RISE = 1.4;
export const STOVE_COUNT = 3;
const STOVE_GAP_M = 1.5;
export const SKIP_BRIDGE_M = 1.5;
const SKIP_BRIDGE_PITCH = Math.PI / 3;
export const DUCT_M = 1.5;
/** The paper mill's wood chip pile and its stacker. */
export const CHIP_PILE_DIAMETER_M = 24;
export const CHIP_PILE_HEIGHT_M = 12;
export const STACKER_M = 1.2;
/** How far from the pile's crown the stacker's foot stands on the yard. */
const STACKER_REACH_M = 15.5;
/** How far up the stack's shaft the duct enters it. */
const STACK_DUCT_HEIGHT_M = 9;
/** The gap a yard plant keeps off the body and off its neighbours. */
const PLANT_GAP_M = 1;

// --- the apartment kit, world metres ----------------------------------------

/** A walk-up's hip: 5:12 over 0.45 m eaves, its rise capped as the house kit's is. */
export const HIP_PITCH = 5 / 12;
export const HIP_EAVE_M = 0.45;
export const HIP_RISE_CAP_M = 4.5;
/** A walk-up's brick base, round every face. */
export const WALK_UP_BRICK_BASE_HEIGHT_M = 0.9;
export const WALK_UP_BRICK_BASE_PROUD_M = 0.05;
/** A USPS cluster box unit on its pedestal: wide, tall, deep. */
export const MAIL_KIOSK_SIZE_M: readonly [number, number, number] = [0.77, 1.93, 0.45];
/** The kiosk stands this far off the walk, this far in from the lot's street edge, or this far off the wall beside the door. */
const MAIL_KIOSK_GAP_M = 0.5;
const MAIL_KIOSK_IN_M = 1;
const MAIL_KIOSK_OFF_WALL_M = 0.5;
/** A multiplex's shared stoop: a landing up two risers, under a gabled hood on two posts. */
export const STOOP_WIDTH_M = 2.4;
export const STOOP_DEPTH_M = 1.5;
export const STOOP_RISE_M = 0.45;
export const STOOP_RISERS = 2;
const STOOP_TREAD_M = 0.3;
export const ENTRY_HOOD_SIZE_M: readonly [number, number] = [2.4, 1.2];
export const ENTRY_HOOD_POST_M = 0.15;
/** The hood's underside is the house kit's portico height, its gable the colonial's 8:12. */
export const ENTRY_HOOD_UNDERSIDE_M = 2.45;
const ENTRY_HOOD_PITCH = 8 / 12;
const ENTRY_HOOD_POST_INSET_M = 0.05;
/** A garden walk-up's breezeway: the open slot, a landing per upper floor and the flight to the first. */
export const BREEZEWAY_WIDTH_M = 1.8;
export const BREEZEWAY_PROUD_M = 0.05;
export const LANDING_DEPTH_M = 1.2;
export const LANDING_THICKNESS_M = 0.15;
/** A guard is 42 in, drawn as one thin slab. */
export const GUARD_HEIGHT_M = 1.07;
export const GUARD_THICKNESS_M = 0.05;
export const STAIR_WIDTH_M = 1;
/** The flight's slab, stringers and treads together, so it reads as a stair and not a line. */
export const STAIR_SLAB_M = 0.3;
/** The 7 in rise over 11 in run of a stair: about 32°. */
export const STAIR_PITCH = Math.atan2(7, 11);
/** How far an upper flight reaches in over its gallery, so its foot and its head both land on one. */
const STAIR_GALLERY_OVERLAP_M = 0.2;
/** A balcony is 6 ft deep and the bay less 1 m wide; a walk-up's slab is 0.15 m, a block's 0.2 m. */
export const BALCONY_DEPTH_M = 1.8;
export const BALCONY_BAY_INSET_M = 1;
export const WALK_UP_BALCONY_SLAB_M = 0.15;
export const BLOCK_BALCONY_SLAB_M = 0.2;
/** A tower's continuous balcony stops this short of each end of the face. */
export const TOWER_BALCONY_END_M = 1;
/** A podium's storefront band: glazing over the shop's bulkhead between brick piers. */
export const STOREFRONT_GLAZING_M = 3;
export const STOREFRONT_PROUD_M = 0.05;
export const BRICK_PIER_M = 0.6;
const BRICK_PIER_PROUD_M = 0.1;
/** A band piece narrower than this, left beside the lobby portal, is not drawn. */
const MIN_BAND_PIECE_M = 0.6;
/** A box bay, 2 ft proud. A mid-rise's box bays are its colour-blocked panel fields: two or three materials by seed, the body's own only ever as the third. */
export const BOX_BAY_PROUD_M = 0.6;
export const MIDRISE_PANEL_MATERIALS: readonly MaterialName[] = [
  'sidingLightGrey',
  'sidingOffWhite',
  'darkPanel',
];
/** A garden walk-up is colour-blocked by stack: the body in one of its two materials, every other stack panelled 0.1 m proud in the other, from the brick base to the eave. */
export const GARDEN_STACK_MATERIALS: readonly MaterialName[] = ['sidingLightGrey', 'redBrick'];
export const GARDEN_STACK_PANEL_PROUD_M = 0.1;
/** An apartment block's parapet band, 30 in. */
export const BLOCK_PARAPET_M = 0.76;
/** The elevator bulkhead (along the street, tall, deep) and the mechanical penthouse, each this far back from the street face. */
export const ELEVATOR_BULKHEAD_SIZE_M: readonly [number, number, number] = [3, 4.1, 4];
export const PENTHOUSE_HEIGHT_M = 4.1;
export const PENTHOUSE_PLATE_SHARE = 0.3;
export const ROOF_SETBACK_FROM_STREET_M = 3;

export interface PartPlacement {
  readonly part: BuildingPart;
  /** Box size in world meters (w along X, h along Y, d along Z), unrotated, before any yaw. */
  readonly size: readonly [number, number, number];
  /** Center offset from the building's footprint center, unrotated, meters. */
  readonly offset: readonly [number, number, number];
  /** Turn about the vertical, radians, in the unrotated frame, for a part with a front such as an awning. */
  readonly yaw?: number;
  /** Elevation of the part's +Z end above its -Z end, radians, for a bridge or a duct that runs on the slant. */
  readonly pitch?: number;
  /** The instance colour, 0..1 a channel, for a part in its building's own colour; the part's chart colour otherwise. */
  readonly color?: RGB;
}

/** A rectangle in the building's unrotated frame, metres from its footprint centre. */
export interface LocalRect {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

/** A point in the building's unrotated frame, metres from its footprint centre. */
export interface LocalPoint {
  x: number;
  z: number;
}

/** A drive-through lane in the building's frame. */
export interface KitLane {
  /** The centre line from the drive to the lane's end. */
  path: LocalPoint[];
  rects: LocalRect[];
  length: number;
  /** The pickup window on the body's wall, and the way the wall faces. */
  pickup: LocalPoint;
  pickupFacing: LocalPoint;
}

/**
 * The lot a building stands on, as the parts that stand on it read it, in the
 * building's own frame. Only a building that parks a lot to code has one.
 */
export interface KitLot {
  lot: LocalRect;
  /** The drive's mouth at the street edge. */
  curbCut: LocalRect;
  /** The walk from the street to the body's entrance, where the layout has one. */
  walk: LocalRect | null;
  /** The walk along the body's street face, which a kiosk may stand on; the same rectangle as in `taken`. */
  frontWalk: LocalRect | null;
  /** Planted islands nearest the entrance first, none holding a tree. */
  islands: LocalRect[];
  /** Where the loading berths are, when there are any. */
  dock: LocalPoint | null;
  /** The way the wall the berths lie beside faces, as a unit step out of the body; null without berths. */
  loadingFacing: LocalPoint | null;
  /** Trailer stalls striped in the truck court before the loading wall. */
  trailers: LocalRect[];
  /** The car park's stalls, each its own rectangle. */
  stalls: LocalRect[];
  /** Ground a car, a truck or a trailer stands on: stalls, aisles, berths, trailer stalls and the planted islands, but no walk. */
  hard: LocalRect[];
  lane: KitLane | null;
  /** The island between two drive-up lanes, where the service points stand; null where the lot has one lane or none. */
  laneIsland?: LocalRect | null;
  /** A drive-through service bay's apron, lane and court; null for any other building. */
  lube?: { apron: LocalRect; lane: LocalRect | null; court: LocalRect | null } | null;
  /** Ground a stall, aisle, berth, walk, yard or the lane is laid on, which a part on the ground must not stand on; planted islands are left to them. */
  taken: LocalRect[];
  /** A plant's tank-farm ground behind the body, also in `taken`: the one taken ground the farm's own parts stand on. */
  farm: LocalRect | null;
}

/** The side across the footprint from `side`: the back of a building that fronts `side`. */
function oppositeSide(side: Side): Side {
  switch (side) {
    case 'N':
      return 'S';
    case 'S':
      return 'N';
    case 'E':
      return 'W';
    default:
      return 'E';
  }
}

/** Outward unit normal of a footprint side, in the unrotated frame. */
function sideNormal(side: Side): { nx: number; nz: number } {
  switch (side) {
    case 'N':
      return { nx: 0, nz: -1 };
    case 'S':
      return { nx: 0, nz: 1 };
    case 'E':
      return { nx: 1, nz: 0 };
    default:
      return { nx: -1, nz: 0 };
  }
}

/** The turn that carries a part's front, +z, out of a side of the footprint. */
function sideYaw(side: Side): number {
  switch (side) {
    case 'S':
      return 0;
    case 'E':
      return Math.PI / 2;
    case 'N':
      return Math.PI;
    default:
      return -Math.PI / 2;
  }
}

const isAlongX = (side: Side): boolean => side === 'N' || side === 'S';

/** Span of the facade on a side: the box's X extent for N/S, its Z extent for E/W. */
function facadeSpan(box: SetbackBox, side: Side): number {
  return isAlongX(side) ? box.w : box.d;
}

/** Half-depth from the box center out to the given face. */
function halfDepthTo(box: SetbackBox, side: Side): number {
  return (isAlongX(side) ? box.d : box.w) / 2;
}

/**
 * A box on a side of the footprint: `span` wide along the wall at `along` from
 * the wall's middle, `depth` thick across a line `out` from the footprint
 * centre, `height` tall with its middle at `centerY`. A part with a front is
 * built facing +z and turned out of the side.
 */
function onSide(
  part: BuildingPart,
  side: Side,
  along: number,
  out: number,
  span: number,
  depth: number,
  height: number,
  centerY: number,
  faced = false,
): PartPlacement {
  const { nx, nz } = sideNormal(side);
  const alongX = isAlongX(side);
  const offset: [number, number, number] = alongX
    ? [along, centerY, nz * out]
    : [nx * out, centerY, along];
  if (faced) return { part, size: [span, height, depth], offset, yaw: sideYaw(side) };
  return { part, size: alongX ? [span, height, depth] : [depth, height, span], offset };
}

/**
 * A box laid flat against one facade: `span` wide along the wall, `depth` out
 * from it, `height` tall, its inner face flush with the wall.
 */
function againstFacade(
  part: BuildingPart,
  base: SetbackBox,
  side: Side,
  span: number,
  depth: number,
  height: number,
  centerY: number,
  along = 0,
): PartPlacement {
  return onSide(
    part,
    side,
    along,
    halfDepthTo(base, side) + depth / 2,
    span,
    depth,
    height,
    centerY,
  );
}

/** A box stood anywhere on the plan, `w` along X and `d` along Z. */
function atPoint(
  part: BuildingPart,
  x: number,
  z: number,
  w: number,
  d: number,
  height: number,
  centerY: number,
): PartPlacement {
  return { part, size: [w, height, d], offset: [x, centerY, z] };
}

/** The plan extent of a placement in the unrotated frame, its yaw taken into account. */
export function placementBounds(p: PartPlacement): LocalRect {
  const quarter = Math.abs(Math.round((p.yaw ?? 0) / (Math.PI / 2))) % 2 === 1;
  const pitch = p.pitch ?? 0;
  // A part on the slant runs its length along the plan by the cosine of its pitch, and its height adds the sine.
  const length = p.size[2] * Math.cos(pitch) + p.size[1] * Math.sin(Math.abs(pitch));
  const yaw = p.yaw ?? 0;
  const square = Math.abs(yaw / (Math.PI / 2) - Math.round(yaw / (Math.PI / 2))) < 1e-9;
  let w = quarter ? length : p.size[0];
  let d = quarter ? p.size[0] : length;
  if (!square) {
    // A part on the diagonal covers the box that holds it.
    w = Math.abs(Math.cos(yaw)) * p.size[0] + Math.abs(Math.sin(yaw)) * length;
    d = Math.abs(Math.sin(yaw)) * p.size[0] + Math.abs(Math.cos(yaw)) * length;
  }
  return {
    x0: p.offset[0] - w / 2,
    x1: p.offset[0] + w / 2,
    z0: p.offset[2] - d / 2,
    z1: p.offset[2] + d / 2,
  };
}

const rectsOverlap = (a: LocalRect, b: LocalRect): boolean =>
  a.x0 < b.x1 - 1e-6 && b.x0 < a.x1 - 1e-6 && a.z0 < b.z1 - 1e-6 && b.z0 < a.z1 - 1e-6;

const rectInside = (r: LocalRect, lot: LocalRect): boolean =>
  r.x0 >= lot.x0 - 1e-6 && r.x1 <= lot.x1 + 1e-6 && r.z0 >= lot.z0 - 1e-6 && r.z1 <= lot.z1 + 1e-6;

/** The bays a frontage is cut into: whole bays near `bay` metres wide, at least one. */
function baysOf(span: number, bay: number): { count: number; width: number } {
  const count = Math.max(1, Math.round(span / bay));
  return { count, width: span / count };
}

/** The middle of bay `i` along a frontage of `span` cut into `count`. */
const bayCentre = (span: number, count: number, i: number): number =>
  -span / 2 + ((i + 0.5) * span) / count;

/** Rooftop units for a roof plate: one per 232 m², at least one, at most eight. */
export function rooftopUnitCount(topBox: SetbackBox): number {
  return Math.min(UNIT_CAP, Math.max(1, Math.ceil((topBox.w * topBox.d) / UNIT_PLATE_M2)));
}

/**
 * The units on a roof, spaced down its long axis 2 m inside the parapet
 * (confined to the half nearest the dock when the dock is on one end), and a
 * hatch by the back parapet.
 */
export function roofEquipment(
  topBox: SetbackBox,
  roofY: number,
  side: Side | null,
  dock: LocalPoint | null,
  withUnits: boolean,
): PartPlacement[] {
  const out: PartPlacement[] = [];
  const alongZ = topBox.d > topBox.w;
  const long = alongZ ? topBox.d : topBox.w;
  if (withUnits) {
    const count = rooftopUnitCount(topBox);
    const reach = Math.max(0, long / 2 - ROOF_INSET_M - UNIT_LENGTH_M / 2);
    const dockOn = dock ? (alongZ ? dock.z : dock.x) : 0;
    const bias = Math.abs(dockOn) > 1 ? Math.sign(dockOn) : 0;
    const lo = bias > 0 ? 0 : -reach;
    const hi = bias < 0 ? 0 : reach;
    for (let i = 0; i < count; i += 1) {
      const at = count === 1 ? (lo + hi) / 2 : lo + (i * (hi - lo)) / (count - 1);
      out.push({
        part: 'rooftopUnit',
        size: alongZ
          ? [UNIT_WIDTH_M, UNIT_HEIGHT_M, UNIT_LENGTH_M]
          : [UNIT_LENGTH_M, UNIT_HEIGHT_M, UNIT_WIDTH_M],
        offset: [alongZ ? 0 : at, roofY + UNIT_HEIGHT_M / 2, alongZ ? at : 0],
      });
    }
  }
  const back = sideNormal(oppositeSide(side ?? 'S'));
  const [hw, hh, hd] = HATCH_SIZE_M;
  // Off to one side of the line the units stand on, so a long roof's last unit never meets it.
  const aside = (UNIT_WIDTH_M + hw) / 2 + HATCH_CLEAR_M;
  const backX = back.nx * (topBox.w / 2 - ROOF_INSET_M - hw / 2) + back.nz * aside;
  const backZ = back.nz * (topBox.d / 2 - ROOF_INSET_M - hd / 2) + back.nx * aside;
  out.push({ part: 'roofHatch', size: [hw, hh, hd], offset: [backX, roofY + hh / 2, backZ] });
  return out;
}

/** What stands on a roof that a crown screens, by the part. */
const CROWNED_PLANT = new Set<BuildingPart>([
  'rooftopUnit',
  'roofHatch',
  'coolingTower',
  'penthouse',
  'elevatorBulkhead',
]);

/**
 * The screen round a modern roof's plant: four walls of SCREEN_THICKNESS_M
 * whose inner faces stand ROOF_INSET_M in from the roof edge, so every unit,
 * tower and penthouse stands inside. It is SCREEN_HEIGHT_M tall, or as tall
 * as the tallest plant in `placed` where that is higher. Nothing where
 * there is no plant, or the roof is too small to hold the ring.
 */
function crownScreen(
  topBox: SetbackBox,
  roofY: number,
  placed: readonly PartPlacement[],
): PartPlacement[] {
  const hx = topBox.w / 2 - ROOF_INSET_M + SCREEN_THICKNESS_M;
  const hz = topBox.d / 2 - ROOF_INSET_M + SCREEN_THICKNESS_M;
  if (hx <= SCREEN_THICKNESS_M || hz <= SCREEN_THICKNESS_M) return [];
  const plant = placed.filter((p) => CROWNED_PLANT.has(p.part)).map((p) => p.size[1]);
  if (plant.length === 0) return [];
  const height = Math.max(SCREEN_HEIGHT_M, ...plant);
  const t = SCREEN_THICKNESS_M;
  const y = roofY + height / 2;
  const screen = (size: [number, number, number], x: number, z: number): PartPlacement => ({
    part: 'roofScreen',
    size,
    offset: [x, y, z],
  });
  return [
    screen([2 * hx, height, t], 0, hz - t / 2),
    screen([2 * hx, height, t], 0, -hz + t / 2),
    screen([t, height, 2 * hz - 2 * t], hx - t / 2, 0),
    screen([t, height, 2 * hz - 2 * t], -hx + t / 2, 0),
  ];
}

/**
 * Where a sign on a pole stands at the lot's drive mouth: beside the curb cut,
 * its street face PYLON_SETBACK_M inside the lot line, on whichever side of the
 * cut the lot has room for it. Null where the lot has no drive or no room.
 */
function signStand(
  side: Side,
  lot: KitLot,
  width: number,
  depth: number,
): { along: number; out: number } | null {
  const alongX = isAlongX(side);
  const { nx, nz } = sideNormal(side);
  const cut = lot.curbCut;
  const cutLow = alongX ? cut.x0 : cut.z0;
  const cutHigh = alongX ? cut.x1 : cut.z1;
  const lotLow = alongX ? lot.lot.x0 : lot.lot.z0;
  const lotHigh = alongX ? lot.lot.x1 : lot.lot.z1;
  const streetEdge =
    nx * (nx > 0 ? lot.lot.x1 : lot.lot.x0) + nz * (nz > 0 ? lot.lot.z1 : lot.lot.z0);
  const out = streetEdge - PYLON_SETBACK_M - depth / 2;
  const high = cutHigh + SIGN_STAND_GAP_M + width / 2;
  const low = cutLow - SIGN_STAND_GAP_M - width / 2;
  // The pole stands on ground no stall, walk or aisle takes.
  const poleClear = (along: number): boolean => {
    const x = alongX ? along : nx * out;
    const z = alongX ? nz * out : along;
    const pole = {
      x0: x - depth / 2,
      x1: x + depth / 2,
      z0: z - depth / 2,
      z1: z + depth / 2,
    };
    return rectInside(pole, lot.lot) && !lot.taken.some((t) => rectsOverlap(t, pole));
  };
  // The nearest ground to the drive mouth, either side of it.
  for (let step = 0; step <= lotHigh - lotLow; step += 1) {
    const up = high + step;
    const down = low - step;
    const upFits = up + width / 2 <= lotHigh;
    const downFits = down - width / 2 >= lotLow;
    if (!upFits && !downFits) break;
    if (upFits && poleClear(up)) return { along: up, out };
    if (downFits && poleClear(down)) return { along: down, out };
  }
  return null;
}

/** A sign on a pole: the lit face at the top of the stand, the pole under it. */
function signOnPole(
  facePart: BuildingPart,
  side: Side,
  stand: { along: number; out: number },
  faceWidth: number,
  faceHeight: number,
  poleWidth: number,
  depth: number,
): PartPlacement[] {
  const poleHeight = PYLON_HEIGHT_M - faceHeight;
  return [
    onSide(
      facePart,
      side,
      stand.along,
      stand.out,
      faceWidth,
      depth,
      faceHeight,
      PYLON_HEIGHT_M - faceHeight / 2,
    ),
    onSide(
      'signPole',
      side,
      stand.along,
      stand.out,
      poleWidth,
      poleWidth,
      poleHeight,
      poleHeight / 2,
    ),
  ];
}

/** A point `distance` along a polyline, and the unit direction there. */
export function alongPath(
  path: readonly LocalPoint[],
  distance: number,
): { at: LocalPoint; dir: LocalPoint } {
  let left = Math.max(0, distance);
  for (let i = 0; i + 1 < path.length; i += 1) {
    const a = path[i]!;
    const b = path[i + 1]!;
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const dir = { x: (b.x - a.x) / len, z: (b.z - a.z) / len };
    if (left <= len || i + 2 === path.length) {
      const t = Math.min(left, len);
      return { at: { x: a.x + dir.x * t, z: a.z + dir.z * t }, dir };
    }
    left -= len;
  }
  return { at: path[0]!, dir: { x: 0, z: 1 } };
}

/** The menu board, clearance bar and pickup canopy on a drive-through lane, with the posts they stand on. */
function laneParts(lane: KitLane): PartPlacement[] {
  const out: PartPlacement[] = [];
  const half = DRIVE_THROUGH_LANE_M / 2;
  /** Across the lane, away from the body. */
  const outward = (at: LocalPoint, dir: LocalPoint): LocalPoint => {
    const s = { x: -dir.z, z: dir.x };
    return s.x * at.x + s.z * at.z >= 0 ? s : { x: -s.x, z: -s.z };
  };
  const across = (d: LocalPoint): boolean => Math.abs(d.x) > Math.abs(d.z);

  // The board stands at the head of a six-car stack back from the window.
  const board = alongPath(
    lane.path,
    Math.max(MENU_BOARD_WIDTH_M, lane.length - DRIVE_THROUGH_STACK_M),
  );
  const bs = outward(board.at, board.dir);
  const bx = board.at.x + bs.x * (half - 0.2);
  const bz = board.at.z + bs.z * (half - 0.2);
  const boardAcross = across(bs);
  out.push({
    part: 'menuBoard',
    size: boardAcross
      ? [MENU_BOARD_THICKNESS_M, MENU_BOARD_PANEL_M, MENU_BOARD_WIDTH_M]
      : [MENU_BOARD_WIDTH_M, MENU_BOARD_PANEL_M, MENU_BOARD_THICKNESS_M],
    offset: [bx, MENU_BOARD_HEIGHT_M - MENU_BOARD_PANEL_M / 2, bz],
  });
  const postHeight = MENU_BOARD_HEIGHT_M - MENU_BOARD_PANEL_M;
  for (const a of [-1, 1]) {
    const px = bx + (boardAcross ? 0 : a * (MENU_BOARD_WIDTH_M / 2 - SMALL_POST_M));
    const pz = bz + (boardAcross ? a * (MENU_BOARD_WIDTH_M / 2 - SMALL_POST_M) : 0);
    out.push(atPoint('signPole', px, pz, SMALL_POST_M, SMALL_POST_M, postHeight, postHeight / 2));
  }

  // The bar spans the lane just inside its entry, on a post at either edge.
  const entry = alongPath(lane.path, 2);
  const es = outward(entry.at, entry.dir);
  const barAcross = across(es);
  out.push({
    part: 'clearanceBar',
    size: barAcross
      ? [CLEARANCE_BAR_THICKNESS_M, CLEARANCE_BAR_THICKNESS_M, DRIVE_THROUGH_LANE_M]
      : [DRIVE_THROUGH_LANE_M, CLEARANCE_BAR_THICKNESS_M, CLEARANCE_BAR_THICKNESS_M],
    offset: [entry.at.x, CLEARANCE_BAR_M + CLEARANCE_BAR_THICKNESS_M / 2, entry.at.z],
  });
  for (const a of [-1, 1]) {
    const reach = a * (half - SMALL_POST_M);
    out.push(
      atPoint(
        'signPole',
        entry.at.x + es.x * reach,
        entry.at.z + es.z * reach,
        SMALL_POST_M,
        SMALL_POST_M,
        CLEARANCE_BAR_M,
        CLEARANCE_BAR_M / 2,
      ),
    );
  }

  // The canopy reaches out from the pickup wall over the lane.
  const f = lane.pickupFacing;
  const canopyAcross = across(f);
  const cx = lane.pickup.x + f.x * (PICKUP_CANOPY_DEPTH_M / 2);
  const cz = lane.pickup.z + f.z * (PICKUP_CANOPY_DEPTH_M / 2);
  out.push({
    part: 'pickupCanopy',
    size: canopyAcross
      ? [PICKUP_CANOPY_DEPTH_M, PICKUP_CANOPY_THICKNESS_M, PICKUP_CANOPY_WIDTH_M]
      : [PICKUP_CANOPY_WIDTH_M, PICKUP_CANOPY_THICKNESS_M, PICKUP_CANOPY_DEPTH_M],
    offset: [cx, PICKUP_CANOPY_HEIGHT_M + PICKUP_CANOPY_THICKNESS_M / 2, cz],
  });
  return out;
}

/** The dumpster enclosure's three masonry walls, open toward the building: `away` is the axis direction the back wall faces. */
function dumpsterWalls(centre: LocalPoint, away: LocalPoint): PartPlacement[] {
  const alongX = away.z !== 0;
  const [w, d] = alongX
    ? [DUMPSTER_WIDTH_M, DUMPSTER_DEPTH_M]
    : [DUMPSTER_DEPTH_M, DUMPSTER_WIDTH_M];
  const t = DUMPSTER_WALL_THICKNESS_M;
  const y = DUMPSTER_WALL_HEIGHT_M / 2;
  const wall = (x: number, z: number, ww: number, dd: number): PartPlacement =>
    atPoint('dumpsterEnclosure', centre.x + x, centre.z + z, ww, dd, DUMPSTER_WALL_HEIGHT_M, y);
  return [
    // The back wall, away from the building.
    wall((away.x * (w - t)) / 2, (away.z * (d - t)) / 2, alongX ? w : t, alongX ? t : d),
    // The two side walls, from the back wall toward the building.
    ...[-1, 1].map((k) =>
      alongX
        ? wall((k * (w - t)) / 2, (-away.z * t) / 2, t, d - t)
        : wall((-away.x * t) / 2, (k * (d - t)) / 2, w - t, t),
    ),
  ];
}

/**
 * Where the dumpster enclosure stands: the clear ground nearest the middle of
 * the body's back wall, a metre's lattice over the lot, on ground the lot
 * leaves free and clear of the body. Its back wall faces away from the body.
 */
function dumpsterSpot(
  baseBox: SetbackBox,
  side: Side,
  lot: KitLot,
  avoid: readonly LocalRect[],
): { centre: LocalPoint; away: LocalPoint } | null {
  // The enclosure's slab joins the lot's paving: it stands within this reach of a
  // stall, aisle or lane, never alone in the grass.
  const paving = [...lot.hard, ...(lot.lane?.rects ?? [])];
  const back = sideNormal(oppositeSide(side));
  const halfBack = halfDepthTo(baseBox, oppositeSide(side));
  const target = {
    x: back.nx * (halfBack + DUMPSTER_REAR_GAP_M + DUMPSTER_DEPTH_M / 2),
    z: back.nz * (halfBack + DUMPSTER_REAR_GAP_M + DUMPSTER_DEPTH_M / 2),
  };
  const body = {
    x0: -baseBox.w / 2 - DUMPSTER_REAR_GAP_M,
    x1: baseBox.w / 2 + DUMPSTER_REAR_GAP_M,
    z0: -baseBox.d / 2 - DUMPSTER_REAR_GAP_M,
    z1: baseBox.d / 2 + DUMPSTER_REAR_GAP_M,
  };
  let best: { centre: LocalPoint; away: LocalPoint; cost: number } | null = null;
  for (let x = Math.ceil(lot.lot.x0); x <= lot.lot.x1; x += 1) {
    for (let z = Math.ceil(lot.lot.z0); z <= lot.lot.z1; z += 1) {
      const cost = Math.hypot(x - target.x, z - target.z);
      if (best && cost >= best.cost) continue;
      const away =
        Math.abs(x) > Math.abs(z) ? { x: Math.sign(x), z: 0 } : { x: 0, z: Math.sign(z) || 1 };
      const [w, d] =
        away.z !== 0 ? [DUMPSTER_WIDTH_M, DUMPSTER_DEPTH_M] : [DUMPSTER_DEPTH_M, DUMPSTER_WIDTH_M];
      const rect = { x0: x - w / 2, x1: x + w / 2, z0: z - d / 2, z1: z + d / 2 };
      if (!rectInside(rect, lot.lot) || rectsOverlap(rect, body)) continue;
      if (lot.taken.some((t) => rectsOverlap(t, rect))) continue;
      if (avoid.some((a) => rectsOverlap(a, rect))) continue;
      const reach = {
        x0: rect.x0 - DUMPSTER_PAVING_REACH_M,
        x1: rect.x1 + DUMPSTER_PAVING_REACH_M,
        z0: rect.z0 - DUMPSTER_PAVING_REACH_M,
        z1: rect.z1 + DUMPSTER_PAVING_REACH_M,
      };
      if (!paving.some((p) => rectsOverlap(p, reach))) continue;
      best = { centre: { x, z }, away, cost };
    }
  }
  return best ? { centre: best.centre, away: best.away } : null;
}

/**
 * Where a supermarket's dock screen stands: a free-standing wall on the
 * metre's lattice nearest the berths, either way round, on ground the lot
 * leaves free and clear of the body, as long as the yard there allows. Null
 * for a lot with no berths or no room beside them.
 */
function dockScreen(baseBox: SetbackBox, lot: KitLot): PartPlacement | null {
  const dock = lot.dock;
  if (!dock) return null;
  const body = {
    x0: -baseBox.w / 2,
    x1: baseBox.w / 2,
    z0: -baseBox.d / 2,
    z1: baseBox.d / 2,
  };
  const fits = (p: PartPlacement): boolean => {
    const b = placementBounds(p);
    return (
      rectInside(b, lot.lot) && !rectsOverlap(b, body) && !lot.taken.some((t) => rectsOverlap(t, b))
    );
  };
  const t = DOCK_SCREEN_THICKNESS_M;
  let best: { screen: PartPlacement; cost: number } | null = null;
  const x0 = Math.ceil(Math.max(lot.lot.x0, dock.x - DOCK_SCREEN_SEARCH_M));
  const x1 = Math.min(lot.lot.x1, dock.x + DOCK_SCREEN_SEARCH_M);
  const z0 = Math.ceil(Math.max(lot.lot.z0, dock.z - DOCK_SCREEN_SEARCH_M));
  const z1 = Math.min(lot.lot.z1, dock.z + DOCK_SCREEN_SEARCH_M);
  for (let x = x0; x <= x1; x += 1) {
    for (let z = z0; z <= z1; z += 1) {
      const distance = Math.hypot(x - dock.x, z - dock.z);
      if (best && distance >= best.cost) continue;
      for (const alongX of [true, false]) {
        // The longest run that fits here; a metre of shortfall costs as much as a metre of distance.
        for (let length = DOCK_SCREEN_LENGTH_M; length >= DOCK_SCREEN_MIN_M; length -= 1) {
          const cost = distance + (DOCK_SCREEN_LENGTH_M - length);
          if (best && cost >= best.cost) break;
          const screen = atPoint(
            'dockScreen',
            x,
            z,
            alongX ? length : t,
            alongX ? t : length,
            DOCK_SCREEN_M,
            DOCK_SCREEN_M / 2,
          );
          if (fits(screen)) {
            best = { screen, cost };
            break;
          }
        }
      }
    }
  }
  return best?.screen ?? null;
}

/** The end wall of a body fronting `side` away from the lot's drive: where a drive-through lane would run. */
function farEnd(side: Side, lot: KitLot | null): Side {
  const end = -officeEnd(side, lot, null);
  if (isAlongX(side)) return end > 0 ? 'E' : 'W';
  return end > 0 ? 'S' : 'N';
}

/** The wall a vector out of the body faces, in the unrotated frame. */
function sideOfFacing(f: LocalPoint): Side {
  if (Math.abs(f.x) > Math.abs(f.z)) return f.x > 0 ? 'E' : 'W';
  return f.z > 0 ? 'S' : 'N';
}

/** Whether `p` stands inside the lot and clear of the ground a car, truck or trailer stands on; true without a lot. */
function standsFree(p: PartPlacement | readonly PartPlacement[], lot: KitLot | null): boolean {
  if (!lot) return true;
  const list = 'part' in p ? [p] : p;
  return list.every((q) => {
    const b = placementBounds(q);
    return rectInside(b, lot.lot) && !lot.hard.some((h) => rectsOverlap(h, b));
  });
}

/** A dock bank: where along which wall it stands, and how many doors it holds. */
interface DockBank {
  wall: Side;
  /** The middle of the dock along its wall. */
  along: number;
  /** The platform's length. */
  length: number;
  doors: number;
  /** Whether the bank stands on the lot's loading side rather than the street face. */
  loading: boolean;
}

/** The doors a dock of `length` holds at 14 ft centres. */
const dockDoors = (length: number): number =>
  Math.max(1, Math.floor((length + 1e-9) / DOCK_DOOR_CENTRES_M));

/** The end of the street face a distribution centre's office stands at: the one beside the drive, away from a loading wall on a side. */
function officeEnd(side: Side, lot: KitLot | null, loadingWall: Side | null): 1 | -1 {
  const alongX = isAlongX(side);
  if (loadingWall && isAlongX(loadingWall) !== alongX) {
    const n = sideNormal(loadingWall);
    return (alongX ? n.nx : n.nz) > 0 ? -1 : 1;
  }
  const cut = lot?.curbCut;
  const drive = cut ? (alongX ? cut.x0 + cut.x1 : cut.z0 + cut.z1) / 2 : 0;
  return drive < 0 ? -1 : 1;
}

/**
 * Where a warehouse's or food plant's dock bank stands: on the wall the lot's
 * berths lie beside when the platform stands inside the lot, else on the
 * street face, clear of the office corner at its end.
 */
function dockBankOf(baseBox: SetbackBox, side: Side, lot: KitLot | null): DockBank {
  if (lot?.loadingFacing && lot.dock) {
    const wall = sideOfFacing(lot.loadingFacing);
    const span = facadeSpan(baseBox, wall);
    const doors = dockDoors(span * DOCK_FRONTAGE_FRACTION);
    const length = doors * DOCK_DOOR_CENTRES_M;
    const reach = Math.max(0, (span - length) / 2);
    const want = isAlongX(wall) ? lot.dock.x : lot.dock.z;
    const along = Math.max(-reach, Math.min(reach, want));
    const platform = againstFacade(
      'loadingDock',
      baseBox,
      wall,
      length,
      DOCK_DEPTH_M,
      DOCK_HEIGHT_M,
      DOCK_HEIGHT_M / 2,
      along,
    );
    if (rectInside(placementBounds(platform), lot.lot)) {
      return { wall, along, length, doors, loading: true };
    }
  }
  const span = facadeSpan(baseBox, side);
  const room = span - OFFICE_CORNER_M - 1;
  const doors = dockDoors(Math.min(span * DOCK_FRONTAGE_FRACTION, room));
  const length = doors * DOCK_DOOR_CENTRES_M;
  const end = officeEnd(side, lot, null);
  return { wall: side, along: (-end * OFFICE_CORNER_M) / 2, length, doors, loading: false };
}

/**
 * A distribution centre's glazed office corner at one end of the street face,
 * half out of the wall so it reads as a block, with its canopy at the door;
 * the block shortens its projection where the car park is in the way, and
 * stands nowhere where even that does not clear.
 */
function officeCorner(
  baseBox: SetbackBox,
  side: Side,
  lot: KitLot | null,
  bank: DockBank,
  roofY: number,
): { corner: PartPlacement; canopy: PartPlacement } | null {
  const span = facadeSpan(baseBox, side);
  if (span < OFFICE_CORNER_M * 2) return null;
  const end = officeEnd(side, lot, bank.loading ? bank.wall : null);
  const along = end * (span / 2 - OFFICE_CORNER_M / 2);
  const height = Math.min(OFFICE_CORNER_HEIGHT_M, roofY - 0.4);
  const half = halfDepthTo(baseBox, side);
  for (const proud of [OFFICE_CORNER_PROUD_M, OFFICE_CORNER_PROUD_M / 2]) {
    const corner = onSide(
      'officeCorner',
      side,
      along,
      half + proud - OFFICE_CORNER_M / 2,
      OFFICE_CORNER_M,
      OFFICE_CORNER_M,
      height,
      height / 2,
    );
    const [cw, ch, cd] = OFFICE_CANOPY_SIZE_M;
    const canopy = onSide(
      'officeCanopy',
      side,
      along,
      half + proud + cd / 2,
      cw,
      cd,
      ch,
      OFFICE_CANOPY_HEIGHT_M + ch / 2,
    );
    // Only what stands out of the wall must be clear: the part inside it is the body's.
    const outside = onSide(
      'officeCorner',
      side,
      along,
      half + proud / 2,
      OFFICE_CORNER_M,
      proud,
      height,
      height / 2,
    );
    if (standsFree([outside, canopy], lot)) return { corner, canopy };
  }
  return null;
}

/** The faces of a body, each as the side it stands on and the span it runs. */
function facesOf(baseBox: SetbackBox): readonly { side: Side; span: number }[] {
  return (['N', 'S', 'E', 'W'] as const).map((s) => ({ side: s, span: facadeSpan(baseBox, s) }));
}

/** The two faces a metal building's eaves run along: the long walls. */
function eaveFaces(baseBox: SetbackBox): readonly Side[] {
  return baseBox.d > baseBox.w ? ['E', 'W'] : ['N', 'S'];
}

/** The service doors across a frontage of `span`: a workshop's one per 6 m, at most four, and a factory's two. */
export function serviceDoorCount(kind: 'workshop' | 'factory', span: number): number {
  if (kind === 'factory') return FACTORY_DOOR_COUNT;
  const fitting = Math.floor((span - 2 * WALK_DOOR_GAP_M) / SHOP_DOOR_SPACING_M);
  return Math.max(1, Math.min(SHOP_DOOR_MAX, Math.floor(span / SHOP_DOOR_SPACING_M), fitting));
}

/** A row of service doors across a frontage, centred, with a walk door at its end: the doors' centres, the walk door's, and the row's whole width. */
function doorRow(span: number, count: number): { doors: number[]; walk: number; total: number } {
  const pitch = SHOP_DOOR_SPACING_M;
  const total = count * pitch + 2 * WALK_DOOR_GAP_M;
  const start = -total / 2;
  return {
    doors: Array.from({ length: count }, (_, i) => start + pitch / 2 + i * pitch),
    walk: Math.min(span / 2 - WALK_DOOR_WIDTH_M, start + count * pitch + WALK_DOOR_GAP_M),
    total,
  };
}

/** The positions of a metal building's downspouts along an eave: at each corner and every 6 m between. */
export function downspoutPositions(length: number): number[] {
  const inset = DOWNSPOUT_M;
  const ends = length / 2 - inset;
  const out: number[] = [];
  for (let at = -ends; at < ends - 1; at += DOWNSPOUT_SPACING_M) out.push(at);
  out.push(ends);
  return out;
}

/** Where the stack's shaft stands on the roof in the building's frame, which the duct runs to; null for a building with none. */
function stackBase(
  entry: BuildingCatalogEntry,
  topBox: SetbackBox,
  buildingId: number,
): { x: number; z: number } | null {
  return hasSmokestack(entry) ? computeCornerOffset(topBox, smokestackCorner(buildingId)) : null;
}

/** The ground a plant's parts stand on, in the frame of the wall at the back of the building. */
interface Rear {
  baseBox: SetbackBox;
  side: Side;
  back: Side;
  lot: KitLot | null;
  roofY: number;
}

/** A box at the back of the building: `along` its back wall from the middle, `out` from the wall to its middle. */
function atRear(
  r: Rear,
  part: BuildingPart,
  along: number,
  out: number,
  span: number,
  depth: number,
  height: number,
  centerY: number,
): PartPlacement {
  return onSide(
    part,
    r.back,
    along,
    halfDepthTo(r.baseBox, r.back) + out,
    span,
    depth,
    height,
    centerY,
  );
}

/** How far the lot runs behind the back wall, and how far to either side along it, from the middle of the wall; unbounded without a lot. */
function rearRoom(r: Rear): { out: number; low: number; high: number } {
  if (!r.lot) return { out: Infinity, low: Infinity, high: Infinity };
  const { nx, nz } = sideNormal(r.back);
  const { lot } = r.lot;
  const alongX = isAlongX(r.back);
  const edge = alongX ? (nz > 0 ? lot.z1 : -lot.z0) : nx > 0 ? lot.x1 : -lot.x0;
  return {
    out: edge - halfDepthTo(r.baseBox, r.back),
    low: alongX ? -lot.x0 : -lot.z0,
    high: alongX ? lot.x1 : lot.z1,
  };
}

/**
 * A chemical plant's yard: a bund wall round the tank farm, a pipe rack over
 * the middle tank to the body, a bullet on saddles and a process column
 * beside the farm, each where the lot has room for it.
 */
function chemicalYard(r: Rear): PartPlacement[] {
  const out: PartPlacement[] = [];
  const room = rearRoom(r);
  const farmHalf = ((TANK_COUNT - 1) / 2) * TANK_SPACING_M + TANK_DIAMETER_M / 2;
  const farmDepth = TANK_GAP_M + TANK_DIAMETER_M;

  // The bund stands BUND_MARGIN_M outside the tanks, or as near as the lot lets it.
  const margin = Math.min(
    BUND_MARGIN_M,
    room.out - farmDepth - BUND_THICKNESS_M / 2,
    Math.min(room.low, room.high) - farmHalf - BUND_THICKNESS_M / 2,
  );
  const half = farmHalf + margin;
  if (margin >= 0.5) {
    out.push(
      atRear(
        r,
        'bundWall',
        0,
        farmDepth + margin,
        2 * half + BUND_THICKNESS_M,
        BUND_THICKNESS_M,
        BUND_HEIGHT_M,
        BUND_HEIGHT_M / 2,
      ),
    );
    for (const k of [-1, 1]) {
      out.push(
        atRear(
          r,
          'bundWall',
          k * half,
          (farmDepth + margin) / 2,
          BUND_THICKNESS_M,
          farmDepth + margin,
          BUND_HEIGHT_M,
          BUND_HEIGHT_M / 2,
        ),
      );
    }
  }

  // Two tiers over the middle tank, from the far edge of the farm to the body.
  const rackY = RACK_CLEAR_M + RACK_BEAM_M / 2;
  const topTier = rackY + RACK_TIER_GAP_M;
  for (const y of [rackY, topTier]) {
    out.push(atRear(r, 'pipeRack', 0, farmDepth / 2, RACK_WIDTH_M, farmDepth, RACK_BEAM_M, y));
  }
  const columnTop = topTier + RACK_BEAM_M / 2;
  for (let bent = RACK_COLUMN_M * 1.2; bent < farmDepth; bent += RACK_BENT_SPACING_M) {
    // Each bent is a portal: a cross beam at each tier between its two columns.
    for (const y of [rackY, topTier]) {
      out.push(
        atRear(r, 'pipeRack', 0, bent, RACK_WIDTH_M + RACK_COLUMN_M, RACK_COLUMN_M, RACK_BEAM_M, y),
      );
    }
    for (const k of [-1, 1]) {
      out.push(
        atRear(
          r,
          'pipeRack',
          (k * (RACK_WIDTH_M + RACK_COLUMN_M)) / 2,
          bent,
          RACK_COLUMN_M,
          RACK_COLUMN_M,
          columnTop,
          columnTop / 2,
        ),
      );
    }
  }

  // The flare stands on the farm's paving at its far corner from the drive, piped to the nearest tank by a
  // run on a rack over the tank's top. A lot with no farm, or none at all, keeps it at the lot's rear corner,
  // or past the bund's corner where the lot is unbounded.
  const span = facadeSpan(r.baseBox, r.back);
  const sides = room.high >= room.low ? [1, -1] : [-1, 1];
  const flareIn = PLANT_GAP_M + FLARE_DIAMETER_M / 2;
  const flareAt = (a: number, o: number): PartPlacement[] => [
    atRear(
      r,
      'flare',
      a,
      o,
      FLARE_DIAMETER_M,
      FLARE_DIAMETER_M,
      FLARE_HEIGHT_M,
      FLARE_HEIGHT_M / 2,
    ),
    atRear(
      r,
      'flareTip',
      a,
      o,
      FLARE_DIAMETER_M,
      FLARE_DIAMETER_M,
      FLARE_TIP_M,
      FLARE_HEIGHT_M + FLARE_TIP_M / 2,
    ),
  ];
  const onFarm = r.lot?.farm != null;
  const farmOut = Math.min(farmDepth, room.out);
  const flareSites: (readonly [number, number])[] = onFarm
    ? sides.map((k) => [k * (span / 2 - flareIn), farmOut - flareIn])
    : Number.isFinite(room.out)
      ? sides.map((k) => [k * ((k > 0 ? room.high : room.low) - flareIn), room.out - flareIn])
      : [[half + flareIn, farmDepth + margin + BUND_THICKNESS_M + flareIn]];
  const awayFromDrive = (site: readonly [number, number]): number => {
    if (!r.lot) return 0;
    const at = atRear(r, 'flare', site[0], site[1], 0, 0, 0, 0).offset;
    const cut = r.lot.curbCut;
    return -Math.hypot(at[0] - (cut.x0 + cut.x1) / 2, at[2] - (cut.z0 + cut.z1) / 2);
  };
  const flareOrder = onFarm
    ? [...flareSites].sort((a, b) => awayFromDrive(a) - awayFromDrive(b))
    : flareSites;
  firstClear(
    out,
    r.lot,
    flareOrder.map(([a, o]) => flareAt(a, o)),
  );
  const flare = out.find((p) => p.part === 'flare');
  const flareSite = flare
    ? flareOrder.find(([a, o]) => {
        const at = flareAt(a, o)[0]!.offset;
        return at[0] === flare.offset[0] && at[2] === flare.offset[2];
      })
    : undefined;
  if (onFarm && flareSite) {
    // The run leaves the flare's foot along the wall and ends over the middle of the end tank.
    const k = Math.sign(flareSite[0]);
    const tankAt = k * TANK_SPACING_M * ((TANK_COUNT - 1) / 2);
    out.push(
      atRear(
        r,
        'pipeRack',
        (flareSite[0] + tankAt) / 2,
        flareSite[1],
        Math.abs(flareSite[0] - tankAt),
        RACK_BEAM_M,
        RACK_BEAM_M,
        RACK_CLEAR_M + RACK_BEAM_M / 2,
      ),
    );
  }
  const flareClear = (p: PartPlacement | readonly PartPlacement[]): boolean => {
    const list = 'part' in p ? [p] : p;
    return !flare || !list.some((q) => rectsOverlap(placementBounds(q), placementBounds(flare)));
  };
  /** The distances along the wall a piece may stand at on side `k`: its own, or past the flare where the flare stands on that side. */
  const alongsOf = (k: number, own: number, size: number): number[] => {
    const at = flareSite ? Math.abs(flareSite[0]) : 0;
    const past = at + FLARE_DIAMETER_M / 2 + PLANT_GAP_M + size / 2;
    return [own, ...(flareSite && k === Math.sign(flareSite[0]) && past > own ? [past] : [])].map(
      (a) => k * a,
    );
  };

  // A bullet and a process column take the ground either side of the farm, on whichever side the lot leaves room.
  const clearOf = (p: PartPlacement | readonly PartPlacement[]): boolean =>
    standsFree(p, r.lot) && flareClear(p);
  const bulletPieces = (along: number): PartPlacement[] => {
    const centre = BULLET_DIAMETER_M / 2 + BULLET_SADDLE_M + PLANT_GAP_M;
    const alongX = isAlongX(r.back);
    const bullet = atRear(
      r,
      'bullet',
      along,
      BULLET_DIAMETER_M / 2 + PLANT_GAP_M,
      BULLET_LENGTH_M,
      BULLET_DIAMETER_M,
      BULLET_DIAMETER_M,
      centre,
    );
    // The vessel's length runs along the wall, which is X on a back wall that faces N or S.
    const placed: PartPlacement[] = [
      {
        ...bullet,
        size: [BULLET_DIAMETER_M, BULLET_DIAMETER_M, BULLET_LENGTH_M],
        yaw: alongX ? Math.PI / 2 : 0,
      },
    ];
    for (const k of [-1, 1]) {
      placed.push(
        atRear(
          r,
          'pipeRack',
          along + k * (BULLET_LENGTH_M / 2 - 3),
          BULLET_DIAMETER_M / 2 + PLANT_GAP_M,
          0.6,
          BULLET_DIAMETER_M * 0.7,
          BULLET_SADDLE_M,
          BULLET_SADDLE_M / 2,
        ),
      );
    }
    return placed;
  };
  const columnHeight = r.roofY * COLUMN_RISE;
  const columnAt = (along: number): PartPlacement =>
    atRear(
      r,
      'processColumn',
      along,
      COLUMN_DIAMETER_M / 2 + PLANT_GAP_M,
      COLUMN_DIAMETER_M,
      COLUMN_DIAMETER_M,
      columnHeight,
      columnHeight / 2,
    );
  const bulletAlong = half + PLANT_GAP_M + BULLET_LENGTH_M / 2;
  const columnAlong = half + PLANT_GAP_M + COLUMN_DIAMETER_M / 2;
  const bulletAt = sides
    .flatMap((k) => alongsOf(k, bulletAlong, BULLET_LENGTH_M))
    .find((a) => clearOf(bulletPieces(a)));
  if (bulletAt !== undefined) out.push(...bulletPieces(bulletAt));
  const bulletSide = bulletAt === undefined ? undefined : Math.sign(bulletAt);
  const columnStands = [-(bulletSide ?? -1), bulletSide ?? 1]
    .flatMap((k) => alongsOf(k, columnAlong, COLUMN_DIAMETER_M))
    .find((a) => clearOf(columnAt(a)));
  if (columnStands !== undefined) out.push(columnAt(columnStands));

  // The cooling tower: beyond the column along the back wall, or beside either end wall astride the back wall's plane.
  const [ctw, cth, ctd] = CHEM_COOLING_TOWER_SIZE_M;
  const towerAt = (a: number, o: number, alongWall: boolean): PartPlacement[] => {
    const box = atRear(
      r,
      'coolingTower',
      a,
      o,
      alongWall ? ctw : ctd,
      alongWall ? ctd : ctw,
      cth,
      cth / 2,
    );
    const fans = [-1, 1].map((k) =>
      atRear(
        r,
        'coolingFan',
        a + (alongWall ? (k * ctw) / 4 : 0),
        o + (alongWall ? 0 : (k * ctw) / 4),
        COOLING_FAN_M,
        COOLING_FAN_M,
        COOLING_FAN_HEIGHT_M,
        cth + COOLING_FAN_HEIGHT_M / 2,
      ),
    );
    return [{ ...box, color: materialUnit('concreteBlock') }, ...fans];
  };
  const behindBund = farmDepth + margin + BUND_THICKNESS_M + PLANT_GAP_M + ctd / 2;
  const towerSites: (readonly [number, number, boolean])[] = [
    ...sides.flatMap((k): (readonly [number, number, boolean])[] => [
      [k * (half + 2 * PLANT_GAP_M + COLUMN_DIAMETER_M + ctw / 2), PLANT_GAP_M + ctd / 2, true],
      [k * (span / 2 + PLANT_GAP_M + ctd / 2), 0, false],
    ]),
    // Behind the bund, at the middle or toward either side of the farm.
    [0, behindBund, true],
    ...sides.map((k): readonly [number, number, boolean] => [
      k * (half - ctw / 2),
      behindBund,
      true,
    ]),
  ];
  firstClear(
    out,
    r.lot,
    towerSites.map(([a, o, alongWall]) => towerAt(a, o, alongWall)),
  );
  return out;
}

/** Whether every part of a group stands within the lot's paved plant yard. */
function onYard(ps: readonly PartPlacement[], lot: KitLot | null): boolean {
  const farm = lot?.farm;
  return !!farm && ps.every((p) => rectInside(placementBounds(p), farm));
}

/**
 * Pushes the first group of parts that stands inside the lot, clear of its
 * hard ground and of everything already in `out` on the ground; the duct and
 * the stacker, up on the slant, block nothing. A plant that keeps a paved yard
 * (`paved`) takes the first group that stands on it before any that stands
 * on the lawn. True when one was placed.
 */
function firstClear(
  out: PartPlacement[],
  lot: KitLot | null,
  candidates: readonly (readonly PartPlacement[])[],
  paved = false,
): boolean {
  const ground = out.filter((o) => o.part !== 'duct' && o.part !== 'stacker');
  const clear = (ps: readonly PartPlacement[]): boolean =>
    standsFree(ps, lot) &&
    !ps.some((p) => ground.some((o) => rectsOverlap(placementBounds(o), placementBounds(p))));
  const found =
    (paved ? candidates.find((ps) => clear(ps) && onYard(ps, lot)) : undefined) ??
    candidates.find(clear);
  if (!found) return false;
  out.push(...found);
  return true;
}

/** A round plant stood behind the back wall: `along` it from the middle, `out` from it to the middle of the plant. */
function roundAtRear(
  r: Rear,
  part: BuildingPart,
  along: number,
  out: number,
  diameter: number,
  height: number,
): PartPlacement {
  return atRear(r, part, along, out, diameter, diameter, height, height / 2);
}

/** A factory's material yard: the ground behind the back wall as deep as the lot allows, up to this, fenced on three sides. */
const YARD_DEPTH_MAX_M = 20;
const YARD_DEPTH_MIN_M = 4;
const YARD_FENCE_INSET_M = 0.5;

/**
 * A factory's yard: the baghouse on its frame with the stack beside it, behind
 * the back wall at either end or beside either end wall; a silo behind the
 * wall where there is room; and the fence round the yard, each post and rail
 * only where the ground is free.
 */
function factoryYard(r: Rear): PartPlacement[] {
  const out: PartPlacement[] = [];
  const span = facadeSpan(r.baseBox, r.back);
  const [bw, bh, bd] = BAGHOUSE_SIZE_M;
  const baghouseAt = (a: number, o: number, stackEnd: 1 | -1): PartPlacement[] => {
    const pieces = [atRear(r, 'baghouse', a, o, bw, bd, bh, BAGHOUSE_FRAME_M + bh / 2)];
    for (const i of [-1, 1]) {
      for (const j of [-1, 1]) {
        pieces.push(
          atRear(
            r,
            'baghouse',
            a + (i * (bw - BAGHOUSE_POST_M)) / 2,
            o + (j * (bd - BAGHOUSE_POST_M)) / 2,
            BAGHOUSE_POST_M,
            BAGHOUSE_POST_M,
            BAGHOUSE_FRAME_M,
            BAGHOUSE_FRAME_M / 2,
          ),
        );
      }
    }
    pieces.push(
      roundAtRear(
        r,
        'stack',
        a + stackEnd * (bw / 2 + STACK_DIAMETER_M / 2),
        o,
        STACK_DIAMETER_M,
        STACK_HEIGHT_M,
      ),
    );
    return pieces;
  };
  const o = PLANT_GAP_M + bd / 2;
  const baghouseSites: (readonly [number, number, 1 | -1])[] = [];
  for (const e of [1, -1] as const) {
    baghouseSites.push([e * (span / 2 - bw / 2), o, -e as 1 | -1]);
    baghouseSites.push([e * (span / 2 + PLANT_GAP_M + bw / 2), -o, e]);
  }
  firstClear(
    out,
    r.lot,
    baghouseSites.map(([a, so, end]) => baghouseAt(a, so, end)),
  );

  // The silo behind the back wall, or beside either end wall, level with the back or further toward the street.
  const siloR = SILO_DIAMETER_M / 2;
  const siloOut = PLANT_GAP_M + siloR;
  const siloSites: (readonly [number, number])[] = [
    ...[0, span / 4, -span / 4, span / 2 - siloR, siloR - span / 2].map(
      (a): readonly [number, number] => [a, siloOut],
    ),
    ...[1, -1].flatMap((e): (readonly [number, number])[] => [
      [e * (span / 2 + siloOut), -siloOut],
      [e * (span / 2 + siloOut), -siloOut - bd - 2 * PLANT_GAP_M],
    ]),
  ];
  firstClear(
    out,
    r.lot,
    siloSites.map(([a, so]) => [
      roundAtRear(r, 'silo', a, so, SILO_DIAMETER_M, FACTORY_SILO_HEIGHT_M),
    ]),
  );

  out.push(...yardFence(r, out));
  return out;
}

/** The fence round a factory's yard: a rail at the top of posts every 3 m along the far side and the two returns from the body's corners. */
function yardFence(r: Rear, standing: readonly PartPlacement[]): PartPlacement[] {
  const span = facadeSpan(r.baseBox, r.back);
  const depth = Math.min(YARD_DEPTH_MAX_M, rearRoom(r).out - YARD_FENCE_INSET_M);
  if (depth < YARD_DEPTH_MIN_M) return [];
  const out: PartPlacement[] = [];
  const t = YARD_FENCE_POST_M;
  // The returns run inside the body's corner lines, so the fence never reaches past the body into a drive aisle beside it.
  const edge = span / 2 - t / 2;
  const runs: {
    from: readonly [number, number];
    to: readonly [number, number];
    closed: boolean;
  }[] = [
    { from: [-edge, depth], to: [edge, depth], closed: true },
    { from: [-edge, YARD_FENCE_INSET_M], to: [-edge, depth], closed: false },
    { from: [edge, YARD_FENCE_INSET_M], to: [edge, depth], closed: false },
  ];
  for (const run of runs) {
    const da = run.to[0] - run.from[0];
    const dout = run.to[1] - run.from[1];
    const length = Math.hypot(da, dout);
    const alongWall = Math.abs(dout) < 1e-9;
    const rail = atRear(
      r,
      'yardFence',
      (run.from[0] + run.to[0]) / 2,
      (run.from[1] + run.to[1]) / 2,
      alongWall ? length + t : t,
      alongWall ? t : length,
      t,
      YARD_FENCE_M - t / 2,
    );
    if (standsFree(rail, r.lot)) out.push(rail);
    // A return stops short of the far corner, which the far side's own end post takes.
    const end = run.closed ? length + 1e-9 : length - 1e-9;
    for (let at = 0; at <= end; at += YARD_FENCE_SPACING_M) {
      const post = atRear(
        r,
        'yardFence',
        run.from[0] + (da * at) / length,
        run.from[1] + (dout * at) / length,
        t,
        t,
        YARD_FENCE_M,
        YARD_FENCE_M / 2,
      );
      if (
        standsFree(post, r.lot) &&
        !standing.some((s) => rectsOverlap(placementBounds(s), placementBounds(post)))
      ) {
        out.push(post);
      }
    }
  }
  return out;
}

/**
 * A food plant's silos: a pair beside the body against a wall that is neither
 * the street face nor the dock's, at the middle of that wall or toward
 * either end, where the lot has room.
 */
function foodYard(r: Rear, bank: DockBank | null): PartPlacement[] {
  const out: PartPlacement[] = [];
  const walls = (['N', 'S', 'E', 'W'] as const).filter((w) => w !== r.side && w !== bank?.wall);
  const siloR = SILO_DIAMETER_M / 2;
  const pitch = SILO_DIAMETER_M + PLANT_GAP_M;
  const sites: (readonly PartPlacement[])[] = [];
  for (const wall of walls) {
    const span = facadeSpan(r.baseBox, wall);
    const outDist = halfDepthTo(r.baseBox, wall) + PLANT_GAP_M + siloR;
    for (const centre of [0, span / 4, -span / 4]) {
      sites.push(
        [-1, 1].map((k) =>
          onSide(
            'silo',
            wall,
            centre + (k * pitch) / 2,
            outDist,
            SILO_DIAMETER_M,
            SILO_DIAMETER_M,
            FOOD_SILO_HEIGHT_M,
            FOOD_SILO_HEIGHT_M / 2,
          ),
        ),
      );
    }
  }
  firstClear(out, r.lot, sites, true);
  return out;
}

/** Where a steelworks' furnace may stand, in the frame of its back wall: along it and out from it, and where each stove stands. */
interface YardSite {
  end: 1 | -1;
  furnace: readonly [number, number];
  stove: (i: number) => readonly [number, number];
}

/**
 * A steelworks' yard: the furnace at one end of the back wall, three stoves
 * in a row beside it, the skip bridge up its far side and the duct to the
 * stack, each where the lot has room; without the furnace, none of the rest
 * that hangs on it.
 */
function steelworksYard(r: Rear, stack: { x: number; z: number } | null): PartPlacement[] {
  const out: PartPlacement[] = [];
  const span = facadeSpan(r.baseBox, r.back);
  const alongX = isAlongX(r.back);
  const furnaceH = r.roofY * FURNACE_RISE;
  const stoveH = r.roofY * STOVE_RISE;
  const furnaceR = FURNACE_DIAMETER_M / 2;
  const stoveR = STOVE_DIAMETER_M / 2;
  const round = (
    part: 'furnace' | 'stove',
    a: number,
    o: number,
    diameter: number,
    height: number,
  ): PartPlacement => atRear(r, part, a, o, diameter, diameter, height, height / 2);
  /**
   * The furnace stands at one end of the hall: behind its back wall at either
   * end, or failing that beside either end wall level with the back; the stoves
   * march from it toward the middle of the wall, or toward the street.
   */
  const marched = (i: number): number =>
    furnaceR + STOVE_GAP_M + stoveR + i * (STOVE_DIAMETER_M + STOVE_GAP_M);
  const sites: YardSite[] = [];
  for (const e of [1, -1] as const) {
    const a = e * (span / 2 - furnaceR - PLANT_GAP_M);
    sites.push({
      end: e,
      furnace: [a, furnaceR + PLANT_GAP_M],
      stove: (i) => [a - e * marched(i), stoveR + PLANT_GAP_M],
    });
  }
  for (const e of [1, -1] as const) {
    const o = -(furnaceR + PLANT_GAP_M);
    sites.push({
      end: e,
      furnace: [e * (span / 2 + furnaceR + PLANT_GAP_M), o],
      stove: (i) => [e * (span / 2 + stoveR + PLANT_GAP_M), o - marched(i)],
    });
  }
  const furnaceStands = (s: YardSite): PartPlacement[] => [
    round('furnace', ...s.furnace, FURNACE_DIAMETER_M, furnaceH),
  ];
  const site =
    sites.find((s) => standsFree(furnaceStands(s), r.lot) && onYard(furnaceStands(s), r.lot)) ??
    sites.find((s) => standsFree(furnaceStands(s), r.lot));
  if (!site) return out;
  const end = site.end;
  const furnace = round('furnace', ...site.furnace, FURNACE_DIAMETER_M, furnaceH);
  out.push(furnace);
  /** How far the furnace and its stoves reach from the back wall's plane, toward the street, when they stand beside the body. */
  let plantFront = site.furnace[1] - furnaceR;
  for (let i = 0; i < STOVE_COUNT; i += 1) {
    const stove = round('stove', ...site.stove(i), STOVE_DIAMETER_M, stoveH);
    if (standsFree(stove, r.lot)) {
      out.push(stove);
      plantFront = Math.min(plantFront, site.stove(i)[1] - stoveR);
    }
  }

  // The skip bridge rises to the furnace's far rim from the yard, steeper where the lot is short of room.
  const { nx, nz } = sideNormal(r.back);
  const bridgeDirs = [
    { x: alongX ? 0 : nx, z: alongX ? nz : 0 },
    { x: alongX ? end : 0, z: alongX ? 0 : end },
  ];
  const bridge = (dir: LocalPoint, pitch: number): PartPlacement => {
    const length = furnaceH / Math.sin(pitch);
    const run = furnaceH / Math.tan(pitch);
    // The top lands on the furnace's rim on the side the bridge comes from.
    const top = {
      x: furnace.offset[0] + dir.x * furnaceR,
      z: furnace.offset[2] + dir.z * furnaceR,
    };
    const mid = { x: top.x + (dir.x * run) / 2, z: top.z + (dir.z * run) / 2 };
    return {
      part: 'skipBridge',
      size: [SKIP_BRIDGE_M, SKIP_BRIDGE_M, length],
      offset: [mid.x, furnaceH / 2 + (SKIP_BRIDGE_M / 2) * Math.cos(pitch), mid.z],
      // The +Z end is the high one: turned so +Z points back at the furnace.
      yaw: Math.atan2(-dir.x, -dir.z),
      pitch,
    };
  };
  for (const dir of bridgeDirs) {
    const found = [SKIP_BRIDGE_PITCH, (70 * Math.PI) / 180, (80 * Math.PI) / 180]
      .map((p) => bridge(dir, p))
      .find(
        (b) =>
          standsFree(b, r.lot) &&
          !out.some((o) => o !== furnace && rectsOverlap(placementBounds(o), placementBounds(b))),
      );
    if (found) {
      out.push(found);
      break;
    }
  }

  // The duct runs from the furnace's flank to the stack's shaft, on the slant.
  if (stack) {
    const from = { x: furnace.offset[0], y: furnaceH - furnaceR / 2, z: furnace.offset[2] };
    const to = { x: stack.x, y: r.roofY + STACK_DUCT_HEIGHT_M, z: stack.z };
    const dx = to.x - from.x;
    const dz = to.z - from.z;
    const run = Math.hypot(dx, dz);
    const dy = to.y - from.y;
    out.push({
      part: 'duct',
      size: [DUCT_M, DUCT_M, Math.hypot(run, dy)],
      offset: [(from.x + to.x) / 2, (from.y + to.y) / 2, (from.z + to.z) / 2],
      yaw: Math.atan2(dx, dz),
      pitch: Math.atan2(dy, run),
    });
  }

  // The scrap yard under its gantry: toward the far end of the back wall from the furnace, along it or out from it, or beside that end wall.
  const [sl, sw] = SCRAP_YARD_SIZE_M;
  const legOut = sl / 2 + GANTRY_LEG_M;
  const scrapAt = (a: number, o: number, alongWall: boolean): PartPlacement[] => {
    const pieces: PartPlacement[] = [];
    let y = 0;
    for (const [share, h] of SCRAP_TIERS) {
      const l = sl * share;
      const w = sw * share;
      pieces.push(atRear(r, 'scrapYard', a, o, alongWall ? l : w, alongWall ? w : l, h, y + h / 2));
      y += h;
    }
    for (const k of [-1, 1]) {
      pieces.push(
        atRear(
          r,
          'gantry',
          a + (alongWall ? k * legOut : 0),
          o + (alongWall ? 0 : k * legOut),
          GANTRY_LEG_M,
          GANTRY_LEG_M,
          GANTRY_HEIGHT_M,
          GANTRY_HEIGHT_M / 2,
        ),
      );
    }
    const beam = 2 * legOut + GANTRY_LEG_M;
    pieces.push(
      atRear(
        r,
        'gantry',
        a,
        o,
        alongWall ? beam : GANTRY_BEAM_M,
        alongWall ? GANTRY_BEAM_M : beam,
        GANTRY_BEAM_M,
        GANTRY_HEIGHT_M + GANTRY_BEAM_M / 2,
      ),
    );
    return pieces;
  };
  const reach = legOut + GANTRY_LEG_M / 2 + PLANT_GAP_M;
  const beside = (e: number): number => e * (span / 2 + PLANT_GAP_M + sw / 2);
  // Alongside the body, the yard runs toward the street from as far back as the lot's rear edge allows.
  const alongside = Math.min(rearRoom(r).out - PLANT_GAP_M, reach) - reach;
  const scrapSites: (readonly [number, number, boolean])[] = [
    [-end * (span / 2 - reach), PLANT_GAP_M + sw / 2, true],
    [0, PLANT_GAP_M + sw / 2, true],
    [-end * (span / 2 - sw / 2 - PLANT_GAP_M), PLANT_GAP_M + reach, false],
    [0, PLANT_GAP_M + reach, false],
    [beside(-end), alongside, false],
    [beside(end), plantFront - PLANT_GAP_M - reach, false],
  ];
  firstClear(
    out,
    r.lot,
    scrapSites.map(([a, o, alongWall]) => scrapAt(a, o, alongWall)),
    true,
  );

  // The baghouse stack: at the far end of the back wall from the furnace, beside either end wall, outside the furnace, or behind the middle.
  const stackR = MELT_STACK_DIAMETER_M / 2;
  const stackSites: (readonly [number, number])[] = [
    [-end * (span / 2 - stackR - PLANT_GAP_M), stackR + PLANT_GAP_M],
    [-end * (span / 2 + stackR + PLANT_GAP_M), -(stackR + PLANT_GAP_M)],
    [end * (span / 2 + 2 * PLANT_GAP_M + FURNACE_DIAMETER_M + stackR), site.furnace[1]],
    [end * (span / 2 + stackR + PLANT_GAP_M), -(stackR + PLANT_GAP_M)],
    [0, stackR + PLANT_GAP_M],
    // Beside the end wall, past the last stove toward the street.
    [end * (span / 2 + stackR + PLANT_GAP_M), plantFront - PLANT_GAP_M - stackR],
  ];
  firstClear(
    out,
    r.lot,
    stackSites.map(([a, o]) => [
      roundAtRear(r, 'stack', a, o, MELT_STACK_DIAMETER_M, MELT_STACK_HEIGHT_M),
    ]),
    true,
  );
  return out;
}

/**
 * A paper mill's chip pile and the stacker over it, on the clear ground
 * nearest the middle of the back wall that holds the pile and the boom
 * inside the lot, clear of the body, the tank farm and the car park;
 * nothing where the lot has no such ground.
 */
function chipYard(r: Rear): PartPlacement[] {
  const radius = CHIP_PILE_DIAMETER_M / 2;
  const reach = STACKER_REACH_M;
  const back = sideNormal(r.back);
  const tanks = [...Array(TANK_COUNT).keys()].map((i) =>
    atRear(
      r,
      'tanks',
      (i - (TANK_COUNT - 1) / 2) * TANK_SPACING_M,
      TANK_GAP_M + TANK_DIAMETER_M / 2,
      TANK_DIAMETER_M,
      TANK_DIAMETER_M,
      TANK_HEIGHT_M,
      TANK_HEIGHT_M / 2,
    ),
  );
  const body = {
    x0: -r.baseBox.w / 2 - PLANT_GAP_M,
    x1: r.baseBox.w / 2 + PLANT_GAP_M,
    z0: -r.baseBox.d / 2 - PLANT_GAP_M,
    z1: r.baseBox.d / 2 + PLANT_GAP_M,
  };
  const pieces = (x: number, z: number): PartPlacement[] => {
    const pile: PartPlacement = {
      part: 'chipPile',
      size: [CHIP_PILE_DIAMETER_M, CHIP_PILE_HEIGHT_M, CHIP_PILE_DIAMETER_M],
      offset: [x, CHIP_PILE_HEIGHT_M / 2, z],
    };
    // The boom runs from the crown down to the yard on the side toward the body.
    const top = CHIP_PILE_HEIGHT_M + STACKER_M / 2;
    const length = Math.hypot(reach, top);
    const toward = { x: -back.nx, z: -back.nz };
    return [
      pile,
      {
        part: 'stacker',
        size: [STACKER_M, STACKER_M, length],
        offset: [x + (toward.x * reach) / 2, top / 2, z + (toward.z * reach) / 2],
        yaw: Math.atan2(-toward.x, -toward.z),
        pitch: Math.atan2(top, reach),
      },
    ];
  };
  const half = halfDepthTo(r.baseBox, r.back);
  const target = {
    x: back.nx * (half + reach + PLANT_GAP_M),
    z: back.nz * (half + reach + PLANT_GAP_M),
  };
  // The recovery boiler's stack behind the body beside the tank farm, on whichever side the lot leaves room.
  const stack: PartPlacement[] = [];
  const farmHalf = ((TANK_COUNT - 1) / 2) * TANK_SPACING_M + TANK_DIAMETER_M / 2;
  const foot = RECOVERY_STACK_DIAMETER_M / 2;
  /** The shaft's radius `y` metres up: it narrows evenly to the mouth. */
  const shaftRadius = (y: number): number =>
    foot * (1 - ((1 - RECOVERY_STACK_TOP_RATIO) * y) / RECOVERY_STACK_HEIGHT_M);
  const stackAt = (a: number, o: number): PartPlacement[] => {
    const bandBase = RECOVERY_STACK_HEIGHT_M - RECOVERY_BAND_M;
    const bandD = 2 * (shaftRadius(bandBase) + RECOVERY_BAND_PROUD_M);
    const ringAt = RECOVERY_STACK_HEIGHT_M * RECOVERY_RING_AT;
    const ringD = 2 * (shaftRadius(ringAt) + RECOVERY_RING_PROUD_M);
    return [
      atRear(
        r,
        'stackPlinth',
        a,
        o,
        RECOVERY_PLINTH_M,
        RECOVERY_PLINTH_M,
        RECOVERY_PLINTH_HEIGHT_M,
        RECOVERY_PLINTH_HEIGHT_M / 2,
      ),
      roundAtRear(r, 'recoveryStack', a, o, RECOVERY_STACK_DIAMETER_M, RECOVERY_STACK_HEIGHT_M),
      atRear(
        r,
        'stackBand',
        a,
        o,
        bandD,
        bandD,
        RECOVERY_BAND_M,
        RECOVERY_STACK_HEIGHT_M - RECOVERY_BAND_M / 2,
      ),
      atRear(r, 'stackRing', a, o, ringD, ringD, RECOVERY_RING_THICKNESS_M, ringAt),
    ];
  };
  firstClear(
    stack,
    r.lot,
    [1, -1].map((k) =>
      stackAt(
        k * (farmHalf + PLANT_GAP_M + RECOVERY_PLINTH_M / 2),
        TANK_GAP_M + RECOVERY_PLINTH_M / 2,
      ),
    ),
    true,
  );
  const lot = r.lot;
  if (!lot) return [...stack, ...pieces(target.x, target.z)];
  const standing = [...tanks, ...stack].map(placementBounds);
  let best: { at: PartPlacement[]; cost: number } | null = null;
  for (let x = Math.ceil(lot.lot.x0 + radius); x <= lot.lot.x1 - radius; x += 1) {
    for (let z = Math.ceil(lot.lot.z0 + radius); z <= lot.lot.z1 - radius; z += 1) {
      const cost = Math.hypot(x - target.x, z - target.z);
      if (best && cost >= best.cost) continue;
      const at = pieces(x, z);
      const bounds = at.map(placementBounds);
      const pileBounds = bounds[0]!;
      if (bounds.some((b) => rectsOverlap(b, body))) continue;
      if (standing.some((s) => rectsOverlap(s, pileBounds))) continue;
      if (!standsFree(at, lot)) continue;
      best = { at, cost };
    }
  }
  return [...stack, ...(best?.at ?? [])];
}

/** The monitor on a roof: along the body's long axis, a share of its width and length. */
function monitorPlan(topBox: SetbackBox): { w: number; d: number; alongZ: boolean } {
  const alongZ = topBox.d >= topBox.w;
  return {
    alongZ,
    w: alongZ ? topBox.w * MONITOR_WIDTH_FRACTION : topBox.w * MONITOR_LENGTH_FRACTION,
    d: alongZ ? topBox.d * MONITOR_LENGTH_FRACTION : topBox.d * MONITOR_WIDTH_FRACTION,
  };
}

/**
 * A metal building's glazed office front on the street face: a flex
 * building's across the middle, two storeys; a workshop's at the end its door
 * row leaves free, one storey, and none where that end is too narrow.
 */
function glassFrontOf(
  entry: BuildingCatalogEntry,
  baseBox: SetbackBox,
  side: Side,
  roofY: number,
): PartPlacement | null {
  const span = facadeSpan(baseBox, side);
  const storeys = entry.kind === 'flex' ? 2 : 1;
  const height = Math.min(storeys * FLOOR_HEIGHT_METERS, roofY - 0.4);
  let along = 0;
  let width = Math.max(GLASS_FRONT_MIN_M, span * GLASS_FRONT_SHARE);
  if (entry.kind !== 'flex') {
    const row = doorRow(span, serviceDoorCount('workshop', span)).total;
    width = (span - row) / 2 - 2 * PLANT_GAP_M;
    if (width < GLASS_FRONT_MIN_M) return null;
    along = -(span / 2 + row / 2) / 2;
  }
  return againstFacade(
    'glassFront',
    baseBox,
    side,
    width,
    GLASS_FRONT_PROUD_M,
    height,
    height / 2,
    along,
  );
}

/** The metres along an end wall of `end`, from its middle, of a point `fromCorner` in from the corner at the street face. */
function alongEndWall(box: SetbackBox, end: Side, street: Side, fromCorner: number): number {
  const n = sideNormal(street);
  const towardStreet = isAlongX(end) ? n.nx : n.nz;
  return towardStreet * (facadeSpan(box, end) / 2 - fromCorner);
}

/** The service bay doors across a repair shop's street face: as many as `repairBays` counts, each in its share of the face. */
function repairBayDoors(box: SetbackBox, side: Side): PartPlacement[] {
  const span = facadeSpan(box, side);
  const count = repairBays(span);
  const width = Math.min(REPAIR_BAY_M, span / Math.max(1, count) - REPAIR_PIER_M);
  const door = materialUnit('ribbedWhite');
  const out: PartPlacement[] = [
    // A dark pier row behind the doors, so the pale doors read apart.
    againstFacade(
      'panelReveal',
      box,
      side,
      span,
      BAY_PIER_DEPTH_M,
      REPAIR_DOOR_HEIGHT_M,
      REPAIR_DOOR_HEIGHT_M / 2,
    ),
  ];
  for (let i = 0; i < count; i += 1) {
    const along = bayCentre(span, count, i);
    out.push(
      {
        ...againstFacade(
          'rollUpDoors',
          box,
          side,
          width,
          DOOR_THICKNESS_M,
          REPAIR_DOOR_HEIGHT_M,
          REPAIR_DOOR_HEIGHT_M / 2,
          along,
        ),
        color: door,
      },
      againstFacade(
        'bayGlass',
        box,
        side,
        width - 2 * BAY_GLASS_INSET_M,
        DOOR_THICKNESS_M + BAY_GLASS_PROUD_M,
        BAY_GLASS_HEIGHT_M,
        REPAIR_DOOR_HEIGHT_M * BAY_GLASS_AT,
        along,
      ),
    );
  }
  return out;
}

/**
 * The end wall a repair shop's office stands in: the one its walk to the door
 * lands at, else the one beside the lot's drive.
 */
function repairOfficeWall(side: Side, lot: KitLot | null): Side {
  if (lot?.walk) {
    const c = isAlongX(side) ? (lot.walk.x0 + lot.walk.x1) / 2 : (lot.walk.z0 + lot.walk.z1) / 2;
    if (isAlongX(side)) return c < 0 ? 'W' : 'E';
    return c < 0 ? 'N' : 'S';
  }
  return oppositeSide(farEnd(side, lot));
}

/** A repair shop's glazed office and its door, in the end wall its walk lands at, at the street corner. */
function repairOffice(
  box: SetbackBox,
  side: Side,
  lot: KitLot | null,
): { glass: PartPlacement; door: PartPlacement; light: PartPlacement } {
  const wall = repairOfficeWall(side, lot);
  const glassIn = REPAIR_OFFICE_CORNER_M + REPAIR_OFFICE_GLASS_M / 2;
  const doorIn =
    REPAIR_OFFICE_CORNER_M +
    REPAIR_OFFICE_GLASS_M +
    REPAIR_OFFICE_DOOR_GAP_M +
    WALK_DOOR_WIDTH_M / 2;
  const doorAlong = alongEndWall(box, wall, side, doorIn);
  const [lw, lh, ld] = DOCK_LIGHT_SIZE_M;
  return {
    glass: againstFacade(
      'glassFront',
      box,
      wall,
      REPAIR_OFFICE_GLASS_M,
      GLASS_FRONT_PROUD_M,
      REPAIR_OFFICE_GLASS_HEIGHT_M,
      REPAIR_OFFICE_SILL_M + REPAIR_OFFICE_GLASS_HEIGHT_M / 2,
      alongEndWall(box, wall, side, glassIn),
    ),
    door: againstFacade(
      'walkDoor',
      box,
      wall,
      WALK_DOOR_WIDTH_M,
      DOOR_THICKNESS_M,
      WALK_DOOR_HEIGHT_M,
      WALK_DOOR_HEIGHT_M / 2,
      doorAlong,
    ),
    light: againstFacade(
      'dockLight',
      box,
      wall,
      lw,
      ld,
      lh,
      WALK_DOOR_HEIGHT_M + DOCK_LIGHT_ABOVE_M + lh / 2,
      doorAlong,
    ),
  };
}

/** A repair shop's tyre rack and waste-oil tank against the end wall away from the drive, each where the lot leaves the ground free. */
function repairYard(box: SetbackBox, side: Side, lot: KitLot | null): PartPlacement[] {
  const wall = oppositeSide(repairOfficeWall(side, lot));
  const [rw, rh, rd] = TYRE_RACK_SIZE_M;
  const [tw, th, td] = OIL_TANK_SIZE_M;
  const rackIn = 1.5 + rw / 2;
  const tankIn = 1.5 + rw + REPAIR_YARD_GAP_M + tw / 2;
  return [
    againstFacade('tyreRack', box, wall, rw, rd, rh, rh / 2, alongEndWall(box, wall, side, rackIn)),
    againstFacade('oilTank', box, wall, tw, td, th, th / 2, alongEndWall(box, wall, side, tankIn)),
  ].filter((p) => standsFree(p, lot));
}

/** Whether `p` stands on the body's front walk, or anywhere free of the car park where the lot lays no walk. */
function standsOnFrontWalk(p: PartPlacement, lot: KitLot | null): boolean {
  if (!lot) return true;
  if (!lot.frontWalk) return standsFree(p, lot);
  return rectInside(placementBounds(p), lot.frontWalk);
}

/** A convenience store's glazed front, between the end zones its lockers stand in. */
function storeGlass(box: SetbackBox, side: Side): PartPlacement {
  const width = facadeSpan(box, side) - 2 * WALL_LOCKER_ZONE_M.along;
  return againstFacade(
    'glassFront',
    box,
    side,
    width,
    GLASS_FRONT_PROUD_M,
    STORE_GLASS_HEIGHT_M,
    GLASS_SILL_M + STORE_GLASS_HEIGHT_M / 2,
  );
}

/** The ice locker and the propane cage, one in each end zone of the front wall. */
function storeLockers(box: SetbackBox, side: Side, lot: KitLot | null): PartPlacement[] {
  const span = facadeSpan(box, side);
  const zone = WALL_LOCKER_ZONE_M.along;
  const [iw, ih, id] = ICE_LOCKER_SIZE_M;
  const [pw, ph, pd] = PROPANE_CAGE_SIZE_M;
  return [
    againstFacade('iceLocker', box, side, iw, id, ih, ih / 2, -span / 2 + zone / 2),
    againstFacade('propaneCage', box, side, pw, pd, ph, ph / 2, span / 2 - zone / 2),
  ].filter((p) => standsOnFrontWalk(p, lot));
}

/** Bollards along the front walk, clear of the walk to the door; none where the lot lays no walk. */
function storeBollards(box: SetbackBox, side: Side, lot: KitLot | null): PartPlacement[] {
  if (!lot?.frontWalk) return [];
  const span = facadeSpan(box, side) - 2 * WALL_LOCKER_ZONE_M.along;
  const count = Math.floor(span / STORE_BOLLARD_SPACING_M) + 1;
  const keepOff = lot.walk
    ? {
        x0: lot.walk.x0 - BOLLARD_DIAMETER_M,
        x1: lot.walk.x1 + BOLLARD_DIAMETER_M,
        z0: lot.walk.z0 - BOLLARD_DIAMETER_M,
        z1: lot.walk.z1 + BOLLARD_DIAMETER_M,
      }
    : null;
  const out: PartPlacement[] = [];
  for (let i = 0; i < count; i += 1) {
    const p = onSide(
      'bollard',
      side,
      (i - (count - 1) / 2) * STORE_BOLLARD_SPACING_M,
      halfDepthTo(box, side) + STORE_BOLLARD_OUT_M,
      BOLLARD_DIAMETER_M,
      BOLLARD_DIAMETER_M,
      BOLLARD_HEIGHT_M,
      BOLLARD_HEIGHT_M / 2,
    );
    const bounds = placementBounds(p);
    if (!rectInside(bounds, lot.frontWalk)) continue;
    if (keepOff && rectsOverlap(bounds, keepOff)) continue;
    out.push(p);
  }
  return out;
}

/** A convenience store's refrigeration condensers along its back roof edge, two to four by level, clear of the other roof equipment. */
function storeCondensers(
  entry: BuildingCatalogEntry,
  topBox: SetbackBox,
  roofY: number,
  side: Side,
): PartPlacement[] {
  const back = oppositeSide(side);
  const [cw, ch, cd] = STORE_CONDENSER_SIZE_M;
  const reach = (facadeSpan(topBox, back) - 2 * ROOF_INSET_M - cw) / 2;
  const wanted = (entry.level ?? 1) + 1;
  const taken = roofEquipment(topBox, roofY, side, null, true).map(placementBounds);
  const out: PartPlacement[] = [];
  // Along the back edge from one end, each at the first spot clear of the roof's other equipment and of the last.
  for (let along = -reach; along <= reach + 1e-9 && out.length < wanted; along += 0.5) {
    const p = onSide(
      'condenser',
      back,
      along,
      halfDepthTo(topBox, back) - ROOF_INSET_M - cd / 2,
      cw,
      cd,
      ch,
      roofY + ch / 2,
    );
    const bounds = placementBounds(p);
    const gapped = {
      x0: bounds.x0 - STORE_CONDENSER_GAP_M,
      x1: bounds.x1 + STORE_CONDENSER_GAP_M,
      z0: bounds.z0 - STORE_CONDENSER_GAP_M,
      z1: bounds.z1 + STORE_CONDENSER_GAP_M,
    };
    const blocked =
      taken.some((t) => rectsOverlap(t, bounds)) ||
      out.some((o) => rectsOverlap(placementBounds(o), gapped));
    if (!blocked) out.push(p);
  }
  return out;
}

/**
 * A pharmacy's dressing: the entrance in a corner tower at the end of the street
 * face away from the drive-through wall, a glazed front beside it, a sign band
 * on the street face and another on the tower's end wall, and on the wall the
 * lane runs along a window under a small canopy at the lane's head.
 */
function pharmacyKit(
  entry: BuildingCatalogEntry,
  box: SetbackBox,
  side: Side,
  lot: KitLot | null,
  accent: RGB,
): PartPlacement[] {
  const span = facadeSpan(box, side);
  const half = halfDepthTo(box, side);
  const laneWall = lot?.lane ? sideOfFacing(lot.lane.pickupFacing) : null;
  const end = officeEnd(side, lot, laneWall);
  const towerAlong = end * (span / 2 - TOWER_WIDTH_M / 2);
  const towerHeight = entry.height + TOWER_OVER_PARAPET_M;
  const towerFront = half + TOWER_PROJECT_M;
  const out: PartPlacement[] = [
    {
      ...onSide(
        'entryTower',
        side,
        towerAlong,
        towerFront - TOWER_DEPTH_M / 2,
        TOWER_WIDTH_M,
        TOWER_DEPTH_M,
        towerHeight,
        towerHeight / 2,
      ),
      color: accent,
    },
    onSide(
      'towerGlazing',
      side,
      towerAlong,
      towerFront + GLAZING_THICKNESS_M / 2,
      GLAZING_WIDTH_M,
      GLAZING_THICKNESS_M,
      GLAZING_HEIGHT_M,
      0.2 + GLAZING_HEIGHT_M / 2,
    ),
    onSide(
      'walkDoor',
      side,
      towerAlong,
      towerFront + GLAZING_THICKNESS_M + DOOR_THICKNESS_M / 2,
      2 * WALK_DOOR_WIDTH_M,
      DOOR_THICKNESS_M,
      WALK_DOOR_HEIGHT_M,
      WALK_DOOR_HEIGHT_M / 2,
    ),
  ];

  // The glazed front beside the tower, on the stretch of face it leaves.
  const room = span - TOWER_WIDTH_M - 1;
  const glassWidth = Math.min(PHARMACY_GLASS_M, room);
  if (glassWidth >= GLASS_FRONT_MIN_M) {
    out.push(
      againstFacade(
        'glassFront',
        box,
        side,
        glassWidth,
        GLASS_FRONT_PROUD_M,
        STORE_GLASS_HEIGHT_M,
        GLASS_SILL_M + STORE_GLASS_HEIGHT_M / 2,
        end * (span / 2 - TOWER_WIDTH_M - 0.5 - glassWidth / 2),
      ),
    );
  }

  // The sign bands, on the street face over the stretch the tower leaves and on the tower's end wall.
  const streetSign = Math.min(PHARMACY_STREET_SIGN_M, room);
  out.push({
    ...againstFacade(
      'signageBand',
      box,
      side,
      streetSign,
      SIGN_THICKNESS_M,
      SIGN_HEIGHT_M,
      SIGN_CENTRE_Y_M,
      (-end * TOWER_WIDTH_M) / 2,
    ),
    color: accent,
  });
  const endWall = endWallOf(side, end);
  out.push({
    ...againstFacade(
      'signageBand',
      box,
      endWall,
      PHARMACY_END_SIGN_M,
      SIGN_THICKNESS_M,
      SIGN_HEIGHT_M,
      SIGN_CENTRE_Y_M,
      alongEndWall(box, endWall, side, PHARMACY_END_SIGN_M),
    ),
    color: accent,
  });

  // The drive-up window and its canopy, on the wall the lane runs beside.
  if (lot?.lane) {
    const { pickup } = lot.lane;
    const wall = sideOfFacing(lot.lane.pickupFacing);
    const along = isAlongX(wall) ? pickup.x : pickup.z;
    out.push(
      againstFacade(
        'bayGlass',
        box,
        wall,
        PHARMACY_WINDOW_M.w,
        PHARMACY_WINDOW_M.proud,
        PHARMACY_WINDOW_M.h,
        PHARMACY_WINDOW_M.sill + PHARMACY_WINDOW_M.h / 2,
        along,
      ),
      // The canopy slab over the lane, and a pale fascia along its outer edge.
      againstFacade(
        'pickupCanopy',
        box,
        wall,
        PHARMACY_CANOPY_M.along,
        PHARMACY_CANOPY_M.out,
        PICKUP_CANOPY_THICKNESS_M,
        PICKUP_CANOPY_HEIGHT_M + PICKUP_CANOPY_THICKNESS_M / 2,
        along,
      ),
      onSide(
        'pickupCanopy',
        wall,
        along,
        halfDepthTo(box, wall) + PHARMACY_CANOPY_M.out - PHARMACY_CANOPY_M.fascia / 4,
        PHARMACY_CANOPY_M.along,
        PHARMACY_CANOPY_M.fascia / 2,
        PHARMACY_CANOPY_M.fascia,
        PICKUP_CANOPY_HEIGHT_M + PICKUP_CANOPY_THICKNESS_M - PHARMACY_CANOPY_M.fascia / 2,
      ),
    );
    // Two posts at the outer edge, at either end.
    for (const k of [-1, 1]) {
      out.push(
        onSide(
          'signPole',
          wall,
          along + (k * (PHARMACY_CANOPY_M.along - PHARMACY_CANOPY_M.post)) / 2,
          halfDepthTo(box, wall) +
            PHARMACY_CANOPY_M.out -
            PHARMACY_CANOPY_M.postInset -
            PHARMACY_CANOPY_M.post / 2,
          PHARMACY_CANOPY_M.post,
          PHARMACY_CANOPY_M.post,
          PICKUP_CANOPY_HEIGHT_M,
          PICKUP_CANOPY_HEIGHT_M / 2,
        ),
      );
    }
  }
  return out;
}

/** The end wall at `end` (+1 high, -1 low) of the street face on `side`. */
function endWallOf(side: Side, end: 1 | -1): Side {
  if (isAlongX(side)) return end > 0 ? 'E' : 'W';
  return end > 0 ? 'S' : 'N';
}

/**
 * A machine shop's dressing: one grade door and an office door on the street
 * face under a short sign, an exhaust fan on the roof, and a scrap bin in the
 * yard behind the body where the lot leaves the ground free.
 */
function machineShopKit(
  box: SetbackBox,
  side: Side,
  lot: KitLot | null,
  roofY: number,
  accent: RGB,
): PartPlacement[] {
  const span = facadeSpan(box, side);
  const row = doorRow(span, 1);
  const out: PartPlacement[] = [];
  for (const along of row.doors) {
    out.push(
      againstFacade(
        'rollUpDoors',
        box,
        side,
        SHOP_DOOR_M,
        DOOR_THICKNESS_M,
        SHOP_DOOR_M,
        SHOP_DOOR_M / 2,
        along,
      ),
    );
  }
  out.push(
    againstFacade(
      'walkDoor',
      box,
      side,
      WALK_DOOR_WIDTH_M,
      DOOR_THICKNESS_M,
      WALK_DOOR_HEIGHT_M,
      WALK_DOOR_HEIGHT_M / 2,
      row.walk,
    ),
  );
  // A wall-pack over the office door, as over a workshop's.
  const [lw, lh, ld] = DOCK_LIGHT_SIZE_M;
  out.push(
    againstFacade(
      'dockLight',
      box,
      side,
      lw,
      ld,
      lh,
      WALK_DOOR_HEIGHT_M + DOCK_LIGHT_ABOVE_M + lh / 2,
      row.walk,
    ),
  );
  out.push({
    ...againstFacade(
      'signageBand',
      box,
      side,
      Math.min(MACHINE_SIGN_M, span - 2),
      SIGN_THICKNESS_M,
      SIGN_HEIGHT_M,
      SHOP_DOOR_M + 0.5 + SIGN_HEIGHT_M / 2,
    ),
    color: accent,
  });
  const back = oppositeSide(side);
  out.push(
    onSide(
      'exhaustFan',
      back,
      0,
      halfDepthTo(box, back) - EXHAUST_FAN_INSET_M,
      EXHAUST_FAN_M,
      EXHAUST_FAN_M,
      EXHAUST_FAN_HEIGHT_M,
      roofY + EXHAUST_FAN_HEIGHT_M / 2,
    ),
  );
  // The bin stands behind the back wall, at the middle or toward either end, else beside an end wall.
  const rear: Rear = { baseBox: box, side, back, lot, roofY };
  const [bw, bh, bd] = SCRAP_BIN_SIZE_M;
  const behind = (a: number): PartPlacement[] => [
    atRear(rear, 'scrapBin', a, PLANT_GAP_M + bd / 2, bw, bd, bh, bh / 2),
  ];
  const reach = span / 2 - bw / 2;
  firstClear(out, lot, [0, reach, -reach].map(behind));
  return out;
}

/** The rows self-storage's plate holds across `span`: as many 7.3 m drives and rows as put the row nearest the 9 m the type runs to. */
export function storageRows(span: number): { count: number; width: number } {
  let best = { count: 1, width: span };
  for (let n = 2; ; n += 1) {
    const width = (span - (n - 1) * STORAGE_DRIVE_M) / n;
    if (width < STORAGE_ROW_MIN_M) break;
    if (Math.abs(width - STORAGE_ROW_M) < Math.abs(best.width - STORAGE_ROW_M)) {
      best = { count: n, width };
    }
  }
  return best;
}

/** The roll-up doors a row's wall of `length` holds at a 3 m pitch, with a metre of blank wall at each end. */
export function storageDoorsPerWall(length: number): number {
  return Math.max(0, Math.floor((length - 2 * STORAGE_END_MARGIN_M) / STORAGE_DOOR_PITCH_M));
}

/**
 * Self-storage's plate drawn as rows: ranges about 9 m wide running into the
 * plate, each with a roll-up door every 3 m down both long walls and a roof of
 * its own, 7.3 m drives between them and a 7.3 m cross drive along the street
 * end that every row drive opens onto. A small glazed office and its door stand
 * at the cross drive's end of the row beside the lot's drive; one fence runs
 * along the plate's street face with one gate where the lot's drive meets the
 * cross drive. Every part stands inside the plate, so no row reaches a drive, a
 * stall or the lot line.
 */
function storageKit(
  entry: BuildingCatalogEntry,
  box: SetbackBox,
  side: Side,
  lot: KitLot | null,
  id: number,
  accent: RGB,
): PartPlacement[] {
  const span = facadeSpan(box, side);
  const depth = isAlongX(side) ? box.d : box.w;
  const half = depth / 2;
  const { count, width } = storageRows(span);
  const height = box.h;
  const wall = materialUnit(pick(bodyPaletteFor('storage', entry.level) ?? ['ribbedWhite'], id));
  const door = saturatedUnit(pick(STORAGE_DOOR_LIVERIES, id));
  const alongOf = (i: number): number => -span / 2 + width / 2 + i * (width + STORAGE_DRIVE_M);
  const plus: Side = isAlongX(side) ? 'E' : 'S';
  const minus: Side = isAlongX(side) ? 'W' : 'N';
  const out: PartPlacement[] = [];

  // The rows start behind a cross drive along the street end of the plate.
  const rowLength = depth - STORAGE_DRIVE_M;
  const rowOut = -STORAGE_DRIVE_M / 2;
  const rowFront = half - STORAGE_DRIVE_M;
  const doors = storageDoorsPerWall(rowLength);
  for (let i = 0; i < count; i += 1) {
    out.push(
      {
        ...onSide('storageRow', side, alongOf(i), rowOut, width, rowLength, height, height / 2),
        color: wall,
      },
      onSide(
        'storageRoof',
        side,
        alongOf(i),
        rowOut,
        width,
        rowLength,
        STORAGE_ROOF_M,
        height + STORAGE_ROOF_M / 2,
      ),
    );
    for (const face of [plus, minus]) {
      const n = sideNormal(face);
      const sign = face === plus ? 1 : -1;
      for (let j = 0; j < doors; j += 1) {
        const at = streetFramePoint(
          side,
          alongOf(i) + (sign * width) / 2,
          rowOut + (j + 0.5 - doors / 2) * STORAGE_DOOR_PITCH_M,
        );
        out.push({
          part: 'storageDoor',
          size: [STORAGE_DOOR_M.w, STORAGE_DOOR_M.h, STORAGE_DOOR_PROUD_M],
          offset: [
            at.x + n.nx * STORAGE_DOOR_PROUD_M,
            STORAGE_DOOR_M.h / 2,
            at.z + n.nz * STORAGE_DOOR_PROUD_M,
          ],
          yaw: sideYaw(face),
          color: door,
        });
      }
    }
  }

  // The office at the street end of the row beside the lot's drive.
  const officeRow = officeEnd(side, lot, null) > 0 ? count - 1 : 0;
  const oa = alongOf(officeRow);
  const glass = Math.max(0, width - 2 * STORAGE_OFFICE_MARGIN_M - STORAGE_OFFICE_DOOR_M);
  const glassAlong = oa - width / 2 + STORAGE_OFFICE_MARGIN_M + glass / 2;
  const doorAlong = oa + width / 2 - STORAGE_OFFICE_MARGIN_M - STORAGE_OFFICE_DOOR_M / 2;
  if (glass >= GLASS_FRONT_MIN_M) {
    out.push(
      onSide(
        'glassFront',
        side,
        glassAlong,
        rowFront + GLASS_FRONT_PROUD_M / 2,
        glass,
        GLASS_FRONT_PROUD_M,
        STORAGE_OFFICE_GLASS_M,
        GLASS_SILL_M + STORAGE_OFFICE_GLASS_M / 2,
      ),
      {
        ...onSide(
          'signageBand',
          side,
          oa,
          rowFront + SIGN_THICKNESS_M / 2,
          width - 2 * STORAGE_OFFICE_MARGIN_M,
          SIGN_THICKNESS_M,
          STORAGE_SIGN_M,
          height - STORAGE_SIGN_M / 2 - 0.1,
        ),
        color: accent,
      },
    );
  }
  out.push(
    onSide(
      'walkDoor',
      side,
      doorAlong,
      rowFront + DOOR_THICKNESS_M / 2,
      STORAGE_OFFICE_DOOR_M,
      DOOR_THICKNESS_M,
      WALK_DOOR_HEIGHT_M,
      WALK_DOOR_HEIGHT_M / 2,
    ),
  );

  // One fence along the plate's street face, with one gate where the cross drive meets the lot's drive, at the end beside the office.
  const gateEnd = officeRow === 0 ? -1 : 1;
  const gateAlong = gateEnd * (span / 2 - STORAGE_DRIVE_M / 2);
  const fenceOut = half - STORAGE_FENCE_M / 2 - STORAGE_FENCE_SETBACK_M;
  const gateLow = gateAlong - STORAGE_DRIVE_M / 2;
  const gateHigh = gateAlong + STORAGE_DRIVE_M / 2;
  for (const [from, to] of [
    [-span / 2, gateLow],
    [gateHigh, span / 2],
  ] as const) {
    if (to - from < 0.1) continue;
    out.push(
      onSide(
        'yardFence',
        side,
        (from + to) / 2,
        fenceOut,
        to - from,
        STORAGE_FENCE_M,
        YARD_FENCE_HEIGHT_M,
        YARD_FENCE_HEIGHT_M / 2,
      ),
    );
  }
  out.push(
    onSide(
      'storageGate',
      side,
      gateAlong,
      fenceOut,
      STORAGE_DRIVE_M,
      STORAGE_FENCE_M,
      STORAGE_GATE_HEIGHT_M,
      STORAGE_GATE_HEIGHT_M / 2,
    ),
  );
  return out;
}

/**
 * A bank branch's dressing: a glazed entrance with its door under a sign band
 * on the street face, and over the two drive-up lanes beside the building one
 * canopy at the lanes' head on two posts on the island, with a teller kiosk at
 * the head of the teller lane and a cash machine at the head of the other.
 */
function bankKit(box: SetbackBox, side: Side, lot: KitLot | null, sign: RGB): PartPlacement[] {
  const span = facadeSpan(box, side);
  const half = halfDepthTo(box, side);
  const out: PartPlacement[] = [
    againstFacade(
      'glassFront',
      box,
      side,
      Math.min(BANK_GLASS_M, span - 1),
      GLASS_FRONT_PROUD_M,
      STORE_GLASS_HEIGHT_M,
      GLASS_SILL_M + STORE_GLASS_HEIGHT_M / 2,
    ),
    onSide(
      'walkDoor',
      side,
      0,
      half + GLASS_FRONT_PROUD_M + DOOR_THICKNESS_M / 2,
      2 * WALK_DOOR_WIDTH_M,
      DOOR_THICKNESS_M,
      WALK_DOOR_HEIGHT_M,
      WALK_DOOR_HEIGHT_M / 2,
    ),
    {
      ...againstFacade(
        'signageBand',
        box,
        side,
        Math.min(BANK_SIGN_M, span - 2),
        SIGN_THICKNESS_M,
        SIGN_HEIGHT_M,
        STORE_GLASS_HEIGHT_M + 0.3 + SIGN_HEIGHT_M / 2,
      ),
      color: sign,
    },
  ];
  const lane = lot?.lane;
  const island = lot?.laneIsland;
  if (!lane || !island || lane.rects.length !== 2) return out;

  // The lanes run along one axis of the plan; the canopy covers their width over their last two car lengths.
  const first = lane.path[0]!;
  const last = lane.path[lane.path.length - 1]!;
  const alongX = Math.abs(last.x - first.x) > Math.abs(last.z - first.z);
  const dir = Math.sign(alongX ? last.x - first.x : last.z - first.z);
  const lo = (r: LocalRect): number => (alongX ? r.x0 : r.z0);
  const hi = (r: LocalRect): number => (alongX ? r.x1 : r.z1);
  const headOf = (r: LocalRect): number => (dir > 0 ? hi(r) : lo(r));
  const across = boundsUnion([...lane.rects, island]);
  const acrossMid = alongX ? (across.z0 + across.z1) / 2 : (across.x0 + across.x1) / 2;
  const acrossWidth = alongX ? across.z1 - across.z0 : across.x1 - across.x0;
  const islandMid = alongX ? (island.z0 + island.z1) / 2 : (island.x0 + island.x1) / 2;
  const stack = DRIVE_THROUGH_STACK_SPACE_M;
  const head = headOf(lane.rects[0]!);
  /** A box at `along` on the lanes' axis and `across` the lanes, `a` by `c` metres along and across. */
  const box2 = (
    part: BuildingPart,
    along: number,
    acrossAt: number,
    a: number,
    c: number,
    height: number,
    centreY: number,
  ): PartPlacement =>
    alongX
      ? atPoint(part, along, acrossAt, a, c, height, centreY)
      : atPoint(part, acrossAt, along, c, a, height, centreY);

  const length = 2 * stack;
  const { clear, thick, post } = BANK_CANOPY_M;
  out.push(
    box2(
      'pickupCanopy',
      head - (dir * length) / 2,
      acrossMid,
      length,
      acrossWidth,
      thick,
      clear + thick / 2,
    ),
  );
  for (const at of [BANK_CANOPY_M.edge, length - BANK_CANOPY_M.edge]) {
    out.push(box2('signPole', head - dir * at, islandMid, post, post, clear, clear / 2));
  }
  const [teller, cash] = lane.rects as [LocalRect, LocalRect];
  out.push(
    box2(
      'guardBooth',
      headOf(teller) - (dir * stack) / 2,
      islandMid,
      BANK_KIOSK_M.along,
      BANK_KIOSK_M.across,
      BANK_KIOSK_M.height,
      BANK_KIOSK_M.height / 2,
    ),
    box2(
      'mailKiosk',
      headOf(cash) - (dir * stack) / 2,
      islandMid,
      BANK_CASH_MACHINE_M.size,
      BANK_CASH_MACHINE_M.size,
      BANK_CASH_MACHINE_M.height,
      BANK_CASH_MACHINE_M.height / 2,
    ),
  );
  return out;
}

/**
 * A medical office's dressing: a hip roof over the body, a glazed entrance with
 * its door under a canopy on two posts that stand either side of the walk, and
 * over the canopy a sign panel in blue or green with a white cross.
 */
function medicalOfficeKit(
  box: SetbackBox,
  side: Side,
  lot: KitLot | null,
  id: number,
  baseTop: number,
  sign: RGB,
): PartPlacement[] {
  const half = halfDepthTo(box, side);
  const { across, out: reach, clear, post } = MEDICAL_CANOPY_M;
  const { size, bar, centreY } = MEDICAL_SIGN_M;
  const out: PartPlacement[] = [
    hipRoofOf(box, side, baseTop, rgbOf(roofColorHex(id))),
    againstFacade(
      'glassFront',
      box,
      side,
      MEDICAL_GLASS_M,
      GLASS_FRONT_PROUD_M,
      STORE_GLASS_HEIGHT_M,
      GLASS_SILL_M + STORE_GLASS_HEIGHT_M / 2,
    ),
    onSide(
      'walkDoor',
      side,
      0,
      half + GLASS_FRONT_PROUD_M + DOOR_THICKNESS_M / 2,
      2 * WALK_DOOR_WIDTH_M,
      DOOR_THICKNESS_M,
      WALK_DOOR_HEIGHT_M,
      WALK_DOOR_HEIGHT_M / 2,
    ),
  ];
  // The posts stand past the front walk, beside the walk in; the first reach that puts both clear of every walk, stall and aisle is the canopy's.
  const postsAt = (r: number): PartPlacement[] =>
    [-1, 1].map((k) =>
      onSide(
        'signPole',
        side,
        (k * (across - post)) / 2,
        half + r - post / 2,
        post,
        post,
        clear,
        clear / 2,
      ),
    );
  const free = (ps: readonly PartPlacement[]): boolean =>
    !lot ||
    ps.every((p) => {
      const b = placementBounds(p);
      return rectInside(b, lot.lot) && !lot.taken.some((t) => rectsOverlap(t, b));
    });
  const reachOf = MEDICAL_CANOPY_REACHES_M.find((r) => free(postsAt(r)));
  // With no ground for posts the canopy is hung from the wall, as far out as clears the cars' ground.
  const canopyAt = (r: number): PartPlacement =>
    againstFacade('entryCanopy', box, side, across, r, 0.2, clear + 0.1);
  const hung = [reach, 1.5, 0.7].find(
    (r) => !lot || !lot.hard.some((h) => rectsOverlap(h, placementBounds(canopyAt(r)))),
  );
  out.push(canopyAt(reachOf ?? hung ?? 0.7));
  if (reachOf !== undefined) out.push(...postsAt(reachOf));
  out.push(
    {
      ...againstFacade('signageBand', box, side, size, SIGN_THICKNESS_M, size, centreY),
      color: sign,
    },
    // The cross: two white bars standing a little proud of the panel.
    againstFacade('signageBand', box, side, bar, SIGN_THICKNESS_M + 0.06, size * 0.7, centreY),
    againstFacade('signageBand', box, side, size * 0.7, SIGN_THICKNESS_M + 0.06, bar, centreY),
  );
  return out;
}

/**
 * A quick lube's dressing: a roll-up door in the middle of each 6.8 m module of
 * both long faces, so a car drives through, a glazed waiting room with its door
 * on the street face between two bays and glazing on the end wall away from the
 * lane, and a sign band over the doors.
 */
function quickLubeKit(box: SetbackBox, side: Side, lot: KitLot | null, sign: RGB): PartPlacement[] {
  const span = facadeSpan(box, side);
  const half = halfDepthTo(box, side);
  const bays = lubeBays(span);
  const out: PartPlacement[] = [];
  for (const face of [side, oppositeSide(side)]) {
    for (let i = 0; i < bays; i += 1) {
      // Dark steel doors on pale walls, so a bay reads as an opening.
      out.push({
        ...againstFacade(
          'rollUpDoors',
          box,
          face,
          LUBE_DOOR_M.w,
          DOOR_THICKNESS_M,
          LUBE_DOOR_M.h,
          LUBE_DOOR_M.h / 2,
          bayCentre(span, bays, i),
        ),
        color: LUBE_DOOR_RGB,
      });
    }
  }
  const { across, height } = LUBE_WAITING_GLASS_M;
  out.push(
    againstFacade(
      'glassFront',
      box,
      side,
      across,
      GLASS_FRONT_PROUD_M,
      height,
      GLASS_SILL_M + height / 2,
    ),
    onSide(
      'walkDoor',
      side,
      0,
      half + GLASS_FRONT_PROUD_M + DOOR_THICKNESS_M / 2,
      2 * WALK_DOOR_WIDTH_M,
      DOOR_THICKNESS_M,
      WALK_DOOR_HEIGHT_M,
      WALK_DOOR_HEIGHT_M / 2,
    ),
    {
      ...againstFacade(
        'signageBand',
        box,
        side,
        Math.min(LUBE_SIGN_M, span - 2),
        SIGN_THICKNESS_M,
        SIGN_HEIGHT_M,
        LUBE_DOOR_M.h + 0.4 + SIGN_HEIGHT_M / 2,
      ),
      color: sign,
    },
  );
  // The waiting room's end glazing, on the end wall away from the lane.
  const lane = lot?.lube?.lane;
  const laneAlong = lane ? (isAlongX(side) ? (lane.x0 + lane.x1) / 2 : (lane.z0 + lane.z1) / 2) : 0;
  const endWall = endWallOf(side, laneAlong > 0 ? -1 : 1);
  out.push(
    againstFacade(
      'glassFront',
      box,
      endWall,
      across,
      GLASS_FRONT_PROUD_M,
      height,
      GLASS_SILL_M + height / 2,
      alongEndWall(box, endWall, side, across / 2 + 0.6),
    ),
  );
  return out;
}

/**
 * A car wash's dressing: an open portal, a dark opening with no door leaf, at
 * each end of every bay or tunnel under a bright sign band; a pay kiosk on the
 * ground beside the lane; and a canopy on posts over a run of the vacuum
 * stalls, its posts on ground that is neither stall, aisle nor walk.
 */
function carWashKit(
  entry: BuildingCatalogEntry,
  box: SetbackBox,
  side: Side,
  lot: KitLot | null,
  sign: RGB,
): PartPlacement[] {
  const span = facadeSpan(box, side);
  const bays = carwashBays(entry.level);
  const out: PartPlacement[] = [];
  for (const face of [side, oppositeSide(side)]) {
    for (let i = 0; i < bays; i += 1) {
      const along = bayCentre(span, bays, i);
      out.push(
        {
          ...againstFacade(
            'rollUpDoors',
            box,
            face,
            CARWASH_PORTAL_M.w,
            DOOR_THICKNESS_M,
            CARWASH_PORTAL_M.h,
            CARWASH_PORTAL_M.h / 2,
            along,
          ),
          color: LUBE_DOOR_RGB,
        },
        {
          ...againstFacade(
            'signageBand',
            box,
            face,
            CARWASH_SIGN_M,
            SIGN_THICKNESS_M,
            SIGN_HEIGHT_M,
            CARWASH_PORTAL_M.h + 0.4 + SIGN_HEIGHT_M / 2,
            along,
          ),
          color: sign,
        },
      );
    }
  }
  if (!lot) return out;
  const free = (b: LocalRect): boolean =>
    rectInside(b, lot.lot) && !lot.taken.some((t) => rectsOverlap(t, b));

  // The kiosk stands past the lane's outer edge, the first place along the lane where the ground is clear.
  const lane = lot.lube?.lane;
  if (lane) {
    const long = lane.z1 - lane.z0 > lane.x1 - lane.x0 ? 'z' : 'x';
    const { across, along: length, height } = CARWASH_KIOSK_M;
    const [lo, hi] = long === 'z' ? [lane.z0, lane.z1] : [lane.x0, lane.x1];
    const outward = Math.sign(long === 'z' ? lane.x0 + lane.x1 : lane.z0 + lane.z1) || 1;
    const edge = long === 'z' ? (outward > 0 ? lane.x1 : lane.x0) : outward > 0 ? lane.z1 : lane.z0;
    const standAt = outward * (across / 2 + KIOSK_LANE_GAP_M) + edge;
    for (let k = 1; k <= 9; k += 1) {
      const at = lo + ((hi - lo) * k) / 10;
      const [w, d] = long === 'z' ? [across, length] : [length, across];
      const [x, z] = long === 'z' ? [standAt, at] : [at, standAt];
      const b = { x0: x - w / 2, x1: x + w / 2, z0: z - d / 2, z1: z + d / 2 };
      if (!free(b)) continue;
      out.push(atPoint('guardBooth', x, z, w, d, height, height / 2));
      break;
    }
  }

  // The canopy covers a run of stalls from posts beyond their heads, so no post stands on a stall or an aisle.
  const { clear, thick, post } = CARWASH_CANOPY_M;
  const runs = new Map<string, LocalRect[]>();
  for (const s of lot.stalls) {
    const longX = s.x1 - s.x0 > s.z1 - s.z0;
    const key = longX
      ? `x:${s.x0.toFixed(2)}:${s.x1.toFixed(2)}`
      : `z:${s.z0.toFixed(2)}:${s.z1.toFixed(2)}`;
    runs.set(key, [...(runs.get(key) ?? []), s]);
  }
  for (let count = CARWASH_CANOPY_STALLS; count >= 2; count -= 1) {
    for (const [key, row] of runs) {
      const longX = key.startsWith('x');
      const sorted = [...row].sort((a, b) => (longX ? a.z0 - b.z0 : a.x0 - b.x0));
      for (let start = 0; start + count <= sorted.length; start += 1) {
        const run = sorted.slice(start, start + count);
        const touching = run.every(
          (s, i) =>
            i === 0 || Math.abs(longX ? s.z0 - run[i - 1]!.z1 : s.x0 - run[i - 1]!.x1) < 0.05,
        );
        if (!touching) continue;
        const cover = boundsUnion(run);
        // In the row's own frame: `h` runs along the stalls' length, `r` along the row.
        const [h0, h1, r0, r1] = longX
          ? [cover.x0, cover.x1, cover.z0, cover.z1]
          : [cover.z0, cover.z1, cover.x0, cover.x1];
        const rectOf = (ha: number, hb: number, ra: number, rb: number): LocalRect =>
          longX ? { x0: ha, x1: hb, z0: ra, z1: rb } : { x0: ra, x1: rb, z0: ha, z1: hb };
        for (const head of [-1, 1] as const) {
          const postH: [number, number] =
            head > 0
              ? [h1 + CANOPY_POST_GAP_M, h1 + CANOPY_POST_GAP_M + post]
              : [h0 - CANOPY_POST_GAP_M - post, h0 - CANOPY_POST_GAP_M];
          const posts = [
            rectOf(postH[0], postH[1], r0, r0 + post),
            rectOf(postH[0], postH[1], r1 - post, r1),
          ];
          if (!posts.every(free)) continue;
          const roof = rectOf(Math.min(h0, postH[0]), Math.max(h1, postH[1]), r0, r1);
          out.push(
            atPoint(
              'pickupCanopy',
              (roof.x0 + roof.x1) / 2,
              (roof.z0 + roof.z1) / 2,
              roof.x1 - roof.x0,
              roof.z1 - roof.z0,
              thick,
              clear + thick / 2,
            ),
            ...posts.map((b) =>
              atPoint(
                'signPole',
                (b.x0 + b.x1) / 2,
                (b.z0 + b.z1) / 2,
                post,
                post,
                clear,
                clear / 2,
              ),
            ),
          );
          return out;
        }
      }
    }
  }
  return out;
}

/** A point in the street frame as the footprint's x and z: `along` the street face from its middle, `out` toward the street from the footprint's centre. */
function streetFramePoint(side: Side, along: number, out: number): { x: number; z: number } {
  const { nx, nz } = sideNormal(side);
  return isAlongX(side) ? { x: along, z: nz * out } : { x: nx * out, z: along };
}

/** The parts each of these kits places itself, instead of the general cases. */
const OWN_PARTS: Readonly<Record<string, ReadonlySet<BuildingPart>>> = {
  pharmacy: new Set<BuildingPart>([
    'entryTower',
    'towerGlazing',
    'glassFront',
    'walkDoor',
    'signageBand',
    'pickupCanopy',
    'bayGlass',
    'signPole',
  ]),
  machineshop: new Set<BuildingPart>([
    'rollUpDoors',
    'walkDoor',
    'signageBand',
    'exhaustFan',
    'scrapBin',
  ]),
  bank: new Set<BuildingPart>([
    'glassFront',
    'walkDoor',
    'signageBand',
    'pickupCanopy',
    'signPole',
    'guardBooth',
    'mailKiosk',
  ]),
  medicaloffice: new Set<BuildingPart>([
    'hipRoofBlock',
    'glassFront',
    'walkDoor',
    'entryCanopy',
    'signPole',
    'signageBand',
  ]),
  quicklube: new Set<BuildingPart>(['rollUpDoors', 'glassFront', 'walkDoor', 'signageBand']),
  carwash: new Set<BuildingPart>([
    'rollUpDoors',
    'signageBand',
    'guardBooth',
    'pickupCanopy',
    'signPole',
  ]),
  storage: new Set<BuildingPart>([
    'storageRow',
    'storageRoof',
    'storageDoor',
    'glassFront',
    'walkDoor',
    'signageBand',
    'yardFence',
    'storageGate',
  ]),
};

/** The plan extent that holds every rectangle in `rects`. */
function boundsUnion(rects: readonly LocalRect[]): LocalRect {
  return {
    x0: Math.min(...rects.map((r) => r.x0)),
    x1: Math.max(...rects.map((r) => r.x1)),
    z0: Math.min(...rects.map((r) => r.z0)),
    z1: Math.max(...rects.map((r) => r.z1)),
  };
}

/**
 * A dry van with its middle at (cx, cz), its length along X or along Z: the
 * body on a chassis over two axles at the rear end, which `rearSign` points
 * to along the van's length.
 */
function trailerPieces(cx: number, cz: number, alongX: boolean, rearSign: 1 | -1): PartPlacement[] {
  const [tw, th, tl] = TRAILER_SIZE_M;
  const bodyBottom = TRAILER_WHEEL_M + TRAILER_CHASSIS_M - 0.1;
  const box = (across: number, height: number, length: number, centerY: number): PartPlacement => ({
    part: 'dockTrailer',
    size: alongX ? [length, height, across] : [across, height, length],
    offset: [cx, centerY, cz],
  });
  const pieces = [
    box(tw, th - bodyBottom, tl, (th + bodyBottom) / 2),
    box(tw - 0.4, TRAILER_CHASSIS_M, tl - 2, bodyBottom - TRAILER_CHASSIS_M / 2),
  ];
  for (const at of TRAILER_AXLES_M) {
    const shift = rearSign * (tl / 2 - at);
    pieces.push({
      part: 'trailerAxle',
      size: [TRAILER_AXLE_LENGTH_M, TRAILER_WHEEL_M, TRAILER_WHEEL_M],
      offset: [cx + (alongX ? shift : 0), TRAILER_WHEEL_M / 2, cz + (alongX ? 0 : shift)],
      // The axle's length runs along X unturned; a van along X carries it across, turned a quarter.
      yaw: alongX ? Math.PI / 2 : 0,
    });
  }
  return pieces;
}

/**
 * The dry vans in a distribution centre's truck court: one backed onto every
 * third dock door, square to the dock, where the trailer row the lot stripes
 * is deep enough to hold it; else one parked in every third striped stall,
 * the stall's own way, which is along the wall on a lot too shallow for a
 * van to back in. None where the lot stripes no row.
 */
function dockTrailers(baseBox: SetbackBox, bank: DockBank, lot: KitLot): PartPlacement[] {
  if (lot.trailers.length === 0) return [];
  const row = boundsUnion(lot.trailers);
  const [tw, , tl] = TRAILER_SIZE_M;
  const { nx, nz } = sideNormal(bank.wall);
  const wallAlongX = isAlongX(bank.wall);
  const rear = halfDepthTo(baseBox, bank.wall) + DOCK_DEPTH_M + BUMPER_SIZE_M[2];
  const out: PartPlacement[] = [];
  for (let i = 1; i < bank.doors; i += TRAILER_DOOR_STEP) {
    const along = bank.along + (i - (bank.doors - 1) / 2) * DOCK_DOOR_CENTRES_M;
    const mid = rear + tl / 2;
    const pieces = trailerPieces(
      wallAlongX ? along : nx * mid,
      wallAlongX ? nz * mid : along,
      !wallAlongX,
      (wallAlongX ? -nz : -nx) as 1 | -1,
    );
    if (rectInside(placementBounds(pieces[0]!), row)) out.push(...pieces);
  }
  if (out.length > 0) return out;
  for (let i = 0; i < lot.trailers.length; i += TRAILER_DOOR_STEP) {
    const stall = lot.trailers[i]!;
    const w = stall.x1 - stall.x0;
    const d = stall.z1 - stall.z0;
    const alongX = w >= d;
    if (Math.max(w, d) < tl || Math.min(w, d) < tw) continue;
    out.push(...trailerPieces((stall.x0 + stall.x1) / 2, (stall.z0 + stall.z1) / 2, alongX, -1));
  }
  return out;
}

// --- the apartment kit --------------------------------------------------------

/** What the apartment kit lays its parts from: the body, the podium under it where there is one, the frontage, the lot and the seed. */
interface Block {
  entry: BuildingCatalogEntry;
  baseBox: SetbackBox;
  topBox: SetbackBox;
  side: Side | null;
  lot: KitLot | null;
  buildingId: number;
  podium: SetbackBox | null;
}

/** The storeys the facade cuts a body into and each one's height: 3.2 m, but for a body that does not divide by it. */
export function storeysOf(
  entry: BuildingCatalogEntry,
  baseBox: SetbackBox,
): { rows: number; pitch: number } {
  const { rows } = windowGrid(entry, baseBox.h);
  return { rows, pitch: baseBox.h / rows };
}

/** The window bays across a face of `span`: the facade's columns, each this wide. */
export function windowBays(
  entry: BuildingCatalogEntry,
  span: number,
): { count: number; width: number } {
  const { cols } = windowGrid(entry, FLOOR_HEIGHT_METERS);
  return { count: cols, width: span / cols };
}

/** A hex colour as the 0..1 channels an instance takes. */
function rgbOf(hex: number): RGB {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
}

/** The material a garden walk-up's alternate stacks are panelled in: the one of its two its body is not. */
export function gardenStackPanelMaterial(buildingId: number): MaterialName {
  const body = residentialBodyMaterial('garden', buildingId);
  return GARDEN_STACK_MATERIALS.find((m) => m !== body) ?? GARDEN_STACK_MATERIALS[0]!;
}

/** A mid-rise's panel fields by seed: the two materials its body is not, or those two and its own as a third. */
export function midrisePanelFields(buildingId: number): readonly MaterialName[] {
  const body = residentialBodyMaterial('midrise', buildingId);
  const others = MIDRISE_PANEL_MATERIALS.filter((m) => m !== body);
  return pick([2, 3], buildingId) === 2 || body === null ? others : [...others, body];
}

/** The two faces a tower's balconies run along: the longer pair, or the street's and its back on a square plan. */
function longFaces(box: SetbackBox, side: Side): readonly Side[] {
  if (box.w > box.d + 1e-9) return ['N', 'S'];
  if (box.d > box.w + 1e-9) return ['E', 'W'];
  return [side, oppositeSide(side)];
}

/**
 * A balcony on `face`: a slab `width` wide at `along` with its floor at `y`,
 * a guard across its front and, for a bay's balcony, along its sides, every
 * guard in `guardColor`: the trim colour of a painted rail, or the glazing
 * blue of a tower's glass.
 */
function balcony(
  box: SetbackBox,
  face: Side,
  along: number,
  width: number,
  y: number,
  slab: number,
  sides: boolean,
  guardColor: RGB,
): PartPlacement[] {
  const half = halfDepthTo(box, face);
  const top = y + slab;
  const out: PartPlacement[] = [
    onSide(
      'balconySlab',
      face,
      along,
      half + BALCONY_DEPTH_M / 2,
      width,
      BALCONY_DEPTH_M,
      slab,
      y + slab / 2,
    ),
    {
      ...onSide(
        'balconyGuard',
        face,
        along,
        half + BALCONY_DEPTH_M - GUARD_THICKNESS_M / 2,
        width,
        GUARD_THICKNESS_M,
        GUARD_HEIGHT_M,
        top + GUARD_HEIGHT_M / 2,
      ),
      color: guardColor,
    },
  ];
  if (!sides) return out;
  for (const s of [-1, 1]) {
    out.push({
      ...onSide(
        'balconyGuard',
        face,
        along + (s * (width - GUARD_THICKNESS_M)) / 2,
        half + BALCONY_DEPTH_M / 2,
        GUARD_THICKNESS_M,
        BALCONY_DEPTH_M,
        GUARD_HEIGHT_M,
        top + GUARD_HEIGHT_M / 2,
      ),
      color: guardColor,
    });
  }
  return out;
}

/**
 * The mail kiosk beside the walk, as near the street as the car park leaves
 * ground for it, on whichever side of the walk is free; or beside the door
 * where the lot has no walk. `prefer` says which side to try first and
 * `doorHalf` how wide the door's own parts are.
 */
function mailKiosk(b: Block, doorHalf: number, prefer: 1 | -1): PartPlacement[] {
  const { baseBox, side, lot } = b;
  if (!side) return [];
  const [w, h, d] = MAIL_KIOSK_SIZE_M;
  const alongX = isAlongX(side);
  const walk = lot?.walk ?? null;
  const half = halfDepthTo(baseBox, side);
  const candidates: PartPlacement[] = [];
  if (lot && walk) {
    const { nx, nz } = sideNormal(side);
    const edge = alongX ? (nz > 0 ? lot.lot.z1 : -lot.lot.z0) : nx > 0 ? lot.lot.x1 : -lot.lot.x0;
    const [lo, hi] = alongX ? [walk.x0, walk.x1] : [walk.z0, walk.z1];
    for (let out = edge - MAIL_KIOSK_IN_M - d / 2; out > half + d / 2; out -= MAIL_KIOSK_IN_M) {
      for (const k of [prefer, -prefer]) {
        const along = (k > 0 ? hi : lo) + k * (MAIL_KIOSK_GAP_M + w / 2);
        candidates.push(onSide('mailKiosk', side, along, out, w, d, h, h / 2, true));
      }
    }
  }
  const out = half + MAIL_KIOSK_OFF_WALL_M + d / 2;
  for (const k of [prefer, -prefer]) {
    const along = k * (doorHalf + MAIL_KIOSK_GAP_M + w / 2);
    candidates.push(onSide('mailKiosk', side, along, out, w, d, h, h / 2, true));
  }
  // A kiosk out on the lot stands on nothing that is laid, the walk along the face included. Only the one
  // at the wall may stand on that walk, being beside the door it serves.
  const taken = lot?.taken ?? [];
  const wallCandidates = candidates.length - 2;
  const free = candidates.find((p, i) => {
    const blocked = i < wallCandidates ? taken : taken.filter((t) => t !== lot?.frontWalk);
    return standsFree(p, lot) && !blocked.some((t) => rectsOverlap(t, placementBounds(p)));
  });
  return free ? [free] : [];
}

/** The lit glazed bay of a lobby: 4 m wide, 4.5 m tall, its glass LOBBY_GLASS_DEPTH_M out from the wall. */
function lobbyGlazing(box: SetbackBox, side: Side): PartPlacement {
  return againstFacade(
    'lobbyPortal',
    box,
    side,
    LOBBY_WIDTH_M,
    LOBBY_GLASS_DEPTH_M,
    LOBBY_HEIGHT_M,
    LOBBY_HEIGHT_M / 2,
  );
}

/** A part of the lobby's front trim: LOBBY_TRIM_M thick, its face at the lobby's full projection. */
function lobbyTrim(
  part: BuildingPart,
  box: SetbackBox,
  side: Side,
  along: number,
  span: number,
  height: number,
  centreY: number,
  depth = LOBBY_TRIM_M,
): PartPlacement {
  return onSide(
    part,
    side,
    along,
    halfDepthTo(box, side) + LOBBY_PROJECT_M - depth / 2,
    span,
    depth,
    height,
    centreY,
  );
}

/**
 * The pair of door leaves, side by side about the face's middle: at the lobby's
 * front, or against the wall where there is no lobby bay (a mixed-use shopfront).
 */
function lobbyLeaves(box: SetbackBox, side: Side, bay: boolean): PartPlacement[] {
  return [-1, 1].map((k) =>
    bay
      ? lobbyTrim(
          'lobbyDoor',
          box,
          side,
          (k * LOBBY_LEAF_WIDTH_M) / 2,
          LOBBY_LEAF_WIDTH_M,
          LOBBY_LEAF_HEIGHT_M,
          LOBBY_LEAF_HEIGHT_M / 2,
        )
      : againstFacade(
          'lobbyDoor',
          box,
          side,
          LOBBY_LEAF_WIDTH_M,
          LOBBY_LEAF_PROUD_M,
          LOBBY_LEAF_HEIGHT_M,
          LOBBY_LEAF_HEIGHT_M / 2,
          (k * LOBBY_LEAF_WIDTH_M) / 2,
        ),
  );
}

/** The canopy over the doors: a slab across the lobby's front, or one reaching the full projection from the wall. */
function lobbyCanopy(box: SetbackBox, side: Side, bay: boolean): PartPlacement {
  const centreY = LOBBY_CANOPY_UNDERSIDE_M + LOBBY_CANOPY_THICKNESS_M / 2;
  return bay
    ? lobbyTrim(
        'lobbyCanopy',
        box,
        side,
        0,
        LOBBY_CANOPY_WIDTH_M,
        LOBBY_CANOPY_THICKNESS_M,
        centreY,
        LOBBY_CANOPY_DEPTH_M,
      )
    : againstFacade(
        'lobbyCanopy',
        box,
        side,
        LOBBY_CANOPY_WIDTH_M,
        LOBBY_PROJECT_M,
        LOBBY_CANOPY_THICKNESS_M,
        centreY,
      );
}

/** The frame round the lobby's glazing: a jamb each side and a head. */
function lobbyFrame(box: SetbackBox, side: Side): PartPlacement[] {
  const jamb = (k: number): PartPlacement =>
    lobbyTrim(
      'lobbyFrame',
      box,
      side,
      (k * (LOBBY_WIDTH_M - LOBBY_FRAME_M)) / 2,
      LOBBY_FRAME_M,
      LOBBY_HEIGHT_M,
      LOBBY_HEIGHT_M / 2,
    );
  return [
    jamb(-1),
    jamb(1),
    lobbyTrim(
      'lobbyFrame',
      box,
      side,
      0,
      LOBBY_WIDTH_M - 2 * LOBBY_FRAME_M,
      LOBBY_FRAME_M,
      LOBBY_HEIGHT_M - LOBBY_FRAME_M / 2,
    ),
  ];
}

/**
 * The storefront band across a podium's street face: a brick pier at each end
 * and every bay, the shop's bulkhead and lit glazing between them, and the
 * middle left clear for a lobby portal `portal` wide.
 */
function podiumBand(
  entry: BuildingCatalogEntry,
  podium: SetbackBox,
  side: Side,
  portal: number,
): PartPlacement[] {
  const span = facadeSpan(podium, side);
  const { count, width } = windowBays(entry, span);
  const piers: number[] = [];
  for (let i = 0; i <= count; i += 1) {
    if (i === 0) piers.push(-span / 2 + BRICK_PIER_M / 2);
    else if (i === count) piers.push(span / 2 - BRICK_PIER_M / 2);
    else piers.push(-span / 2 + i * width);
  }
  const blocked: readonly [number, number] | null = portal > 0 ? [-portal / 2, portal / 2] : null;
  const clear = (a: number, b: number): boolean => !blocked || b <= blocked[0] || a >= blocked[1];
  const out: PartPlacement[] = [];
  for (const at of piers) {
    if (!clear(at - BRICK_PIER_M / 2, at + BRICK_PIER_M / 2)) continue;
    out.push(
      againstFacade(
        'brickPier',
        podium,
        side,
        BRICK_PIER_M,
        BRICK_PIER_PROUD_M,
        podium.h,
        podium.h / 2,
        at,
      ),
    );
  }
  for (let i = 0; i < count; i += 1) {
    const a = piers[i]! + BRICK_PIER_M / 2;
    const b = piers[i + 1]! - BRICK_PIER_M / 2;
    const pieces: (readonly [number, number])[] =
      blocked && !clear(a, b)
        ? [
            [a, Math.min(b, blocked[0])],
            [Math.max(a, blocked[1]), b],
          ]
        : [[a, b]];
    for (const [p0, p1] of pieces) {
      if (p1 - p0 < MIN_BAND_PIECE_M) continue;
      const w = p1 - p0;
      const c = (p0 + p1) / 2;
      out.push(
        againstFacade(
          'bulkhead',
          podium,
          side,
          w,
          BULKHEAD_PROUD_M,
          BULKHEAD_HEIGHT_M,
          BULKHEAD_HEIGHT_M / 2,
          c,
        ),
        againstFacade(
          'storefrontBand',
          podium,
          side,
          w,
          STOREFRONT_PROUD_M,
          STOREFRONT_GLAZING_M,
          BULKHEAD_HEIGHT_M + STOREFRONT_GLAZING_M / 2,
          c,
        ),
      );
    }
  }
  return out;
}

/** A walk-up's hip over its eaves, the ridge along the frontage, its rise capped. */
function hipRoofOf(
  baseBox: SetbackBox,
  side: Side | null,
  baseTop: number,
  color: RGB,
): PartPlacement {
  const w = baseBox.w + 2 * HIP_EAVE_M;
  const d = baseBox.d + 2 * HIP_EAVE_M;
  const rise = Math.min(HIP_RISE_CAP_M, (HIP_PITCH * Math.min(w, d)) / 2);
  const turned = side !== null && !isAlongX(side);
  return {
    part: 'hipRoofBlock',
    size: turned ? [d, rise, w] : [w, rise, d],
    offset: [0, baseTop + rise / 2, 0],
    ...(turned ? { yaw: Math.PI / 2 } : {}),
    color,
  };
}

/** A band round every face of `box`, `height` tall with its top at `top`, `proud` of the wall, the end walls over the corners. */
function wrapFaces(
  part: BuildingPart,
  box: SetbackBox,
  proud: number,
  height: number,
  top: number,
): PartPlacement[] {
  return facesOf(box).map((face) =>
    againstFacade(
      part,
      box,
      face.side,
      face.span + (isAlongX(face.side) ? 2 * proud : 0),
      proud,
      height,
      top - height / 2,
    ),
  );
}

/**
 * The apartment kit, placed: a walk-up's hip, base and kiosk with the
 * multiplex's stoop and hood or the garden's breezeways, stairs, balconies,
 * patios and stack panels; a mid-rise's storefront podium, panel-field box
 * bays, balconies, parapet, bulkhead and units; a tower's lobby, storefront podium, continuous
 * balconies, parapet and penthouse. Everything on the street face is skipped
 * where the block fronts no street. Pure.
 */
function apartmentParts(b: Block): PartPlacement[] {
  const { entry, baseBox, topBox, side, lot, buildingId } = b;
  const out: PartPlacement[] = [];
  const baseTop = baseBox.yOffset + baseBox.h;
  const roofY = topBox.yOffset + topBox.h;
  const { rows, pitch } = storeysOf(entry, baseBox);
  const roofRgb = rgbOf(roofColorHex(buildingId));
  const { wallColor } = deriveFacadeParams(entry, buildingId);
  // A rail is painted as a house's trim is: white on a dark wall, dark only on a light one.
  const railRgb = rgbOf(trimColor(buildingId, wallColor));

  if (isWalkUpEntry(entry)) {
    out.push(hipRoofOf(baseBox, side, baseTop, roofRgb));
    out.push(
      ...wrapFaces(
        'brickBase',
        baseBox,
        WALK_UP_BRICK_BASE_PROUD_M,
        WALK_UP_BRICK_BASE_HEIGHT_M,
        WALK_UP_BRICK_BASE_HEIGHT_M,
      ),
    );
  }
  if (!side) return out;
  const half = halfDepthTo(baseBox, side);

  if (entry.kind === 'multiplex') {
    out.push(
      againstFacade(
        'stoop',
        baseBox,
        side,
        STOOP_WIDTH_M,
        STOOP_DEPTH_M,
        STOOP_RISE_M,
        STOOP_RISE_M / 2,
      ),
    );
    const riser = STOOP_RISE_M / STOOP_RISERS;
    out.push(
      onSide(
        'stoop',
        side,
        0,
        half + STOOP_DEPTH_M + STOOP_TREAD_M / 2,
        STOOP_WIDTH_M,
        STOOP_TREAD_M,
        riser,
        riser / 2,
      ),
    );
    const [hw, hd] = ENTRY_HOOD_SIZE_M;
    const rise = (hw / 2) * ENTRY_HOOD_PITCH;
    out.push({
      ...onSide(
        'entryHood',
        side,
        0,
        half + hd / 2,
        hw,
        hd,
        rise,
        ENTRY_HOOD_UNDERSIDE_M + rise / 2,
        true,
      ),
      color: roofRgb,
    });
    const postH = ENTRY_HOOD_UNDERSIDE_M - STOOP_RISE_M;
    const inset = ENTRY_HOOD_POST_M / 2 + ENTRY_HOOD_POST_INSET_M;
    for (const k of [-1, 1]) {
      out.push(
        onSide(
          'signPole',
          side,
          k * (hw / 2 - inset),
          half + hd - inset,
          ENTRY_HOOD_POST_M,
          ENTRY_HOOD_POST_M,
          postH,
          STOOP_RISE_M + postH / 2,
        ),
      );
    }
    out.push(...mailKiosk(b, STOOP_WIDTH_M / 2, 1));
  }

  if (entry.kind === 'garden') {
    const panelRgb: RGB = materialUnit(gardenStackPanelMaterial(buildingId));
    // The flight stands on one side of the street slot by seed, and on the other side of the rear one.
    const seedSide: 1 | -1 = buildingId % 2 === 0 ? 1 : -1;
    const faces: { face: Side; flight: 1 | -1 }[] = [
      { face: side, flight: seedSide },
      { face: oppositeSide(side), flight: seedSide === 1 ? -1 : 1 },
    ];
    for (const { face, flight } of faces) {
      const h = halfDepthTo(baseBox, face);
      const span = facadeSpan(baseBox, face);
      const alongX = isAlongX(face);
      const { nx, nz } = sideNormal(face);
      out.push(
        againstFacade(
          'breezeway',
          baseBox,
          face,
          BREEZEWAY_WIDTH_M,
          BREEZEWAY_PROUD_M,
          baseTop,
          baseTop / 2,
        ),
      );
      for (let f = 1; f < rows; f += 1) {
        const y = f * pitch;
        out.push(
          onSide(
            'landing',
            face,
            0,
            h + BREEZEWAY_PROUD_M + LANDING_DEPTH_M / 2,
            BREEZEWAY_WIDTH_M,
            LANDING_DEPTH_M,
            LANDING_THICKNESS_M,
            y + LANDING_THICKNESS_M / 2,
          ),
          {
            ...onSide(
              'landingGuard',
              face,
              0,
              h + BREEZEWAY_PROUD_M + LANDING_DEPTH_M - GUARD_THICKNESS_M / 2,
              BREEZEWAY_WIDTH_M,
              GUARD_THICKNESS_M,
              GUARD_HEIGHT_M,
              y + LANDING_THICKNESS_M + GUARD_HEIGHT_M / 2,
            ),
            color: railRgb,
          },
        );
      }
      // The ground flight runs beside the slot, its top at the slot's edge on the first landing.
      // Each flight above it starts on a gallery along the wall at its own floor, on the other side of the slot
      // from the flight below, and climbs back toward the slot beside the gallery to the next landing.
      const stairs: PartPlacement[] = [];
      const guards: PartPlacement[] = [];
      const run = pitch / Math.tan(STAIR_PITCH);
      const length = pitch / Math.sin(STAIR_PITCH);
      for (let f = 0; f < rows - 1; f += 1) {
        const side: 1 | -1 = f % 2 === 0 ? flight : flight === 1 ? -1 : 1;
        // Every flight stands off the wall by a gallery's depth, so none lies across a window.
        const along = side * (BREEZEWAY_WIDTH_M / 2 + run / 2);
        const outFromWall =
          h + BREEZEWAY_PROUD_M + LANDING_DEPTH_M - STAIR_GALLERY_OVERLAP_M + STAIR_WIDTH_M / 2;
        const toward = alongX ? { x: -side, z: 0 } : { x: 0, z: -side };
        const centreY = f * pitch + pitch / 2;
        stairs.push({
          part: 'stairFlight',
          size: [STAIR_WIDTH_M, STAIR_SLAB_M, length],
          offset: alongX ? [along, centreY, nz * outFromWall] : [nx * outFromWall, centreY, along],
          yaw: Math.atan2(toward.x, toward.z),
          pitch: STAIR_PITCH,
        });
        // A guard along each open side, standing square to the slope on the slab's top face.
        const lift = (STAIR_SLAB_M + GUARD_HEIGHT_M) / 2;
        const back = -lift * Math.sin(STAIR_PITCH);
        const [px, pz] = [-toward.z, toward.x];
        for (const edge of [-1, 1]) {
          const lateral = (edge * (STAIR_WIDTH_M - GUARD_THICKNESS_M)) / 2;
          const [fx, fz] = alongX ? [along, nz * outFromWall] : [nx * outFromWall, along];
          guards.push({
            part: 'landingGuard',
            size: [GUARD_THICKNESS_M, GUARD_HEIGHT_M, length],
            offset: [
              fx + lateral * px + back * toward.x,
              centreY + lift * Math.cos(STAIR_PITCH),
              fz + lateral * pz + back * toward.z,
            ],
            yaw: Math.atan2(toward.x, toward.z),
            pitch: STAIR_PITCH,
            color: railRgb,
          });
        }
        if (f > 0) {
          stairs.push(
            onSide(
              'landing',
              face,
              along,
              h + BREEZEWAY_PROUD_M + LANDING_DEPTH_M / 2,
              run,
              LANDING_DEPTH_M,
              LANDING_THICKNESS_M,
              f * pitch + LANDING_THICKNESS_M / 2,
            ),
          );
        }
      }
      out.push(...stairs, ...guards);
      // A patio and a balcony per upper floor in every bay clear of the slot and the flights.
      const { count, width } = windowBays(entry, span);
      const stairBounds = stairs.map(placementBounds);
      let stack = 0;
      for (let i = 0; i < count; i += 1) {
        const c = bayCentre(span, count, i);
        if (Math.abs(c) - width / 2 < BREEZEWAY_WIDTH_M / 2) continue;
        // Every other stack clear of the slot is panelled in the material the body is not, from the brick base to the eave.
        if (stack % 2 === 0) {
          out.push({
            ...againstFacade(
              'boxBay',
              baseBox,
              face,
              width,
              GARDEN_STACK_PANEL_PROUD_M,
              baseTop - WALK_UP_BRICK_BASE_HEIGHT_M,
              (baseTop + WALK_UP_BRICK_BASE_HEIGHT_M) / 2,
              c,
            ),
            color: panelRgb,
          });
        }
        stack += 1;
        const bay = width - BALCONY_BAY_INSET_M;
        const patio = onSide(
          'patio',
          face,
          c,
          h + BALCONY_DEPTH_M / 2,
          bay,
          BALCONY_DEPTH_M,
          WALK_UP_BALCONY_SLAB_M,
          WALK_UP_BALCONY_SLAB_M / 2,
        );
        const patioBounds = placementBounds(patio);
        if (stairBounds.some((s) => rectsOverlap(patioBounds, s))) continue;
        // A patio opens onto the walk along the face, so it may stand on it, and on nothing else that is laid.
        const laid = (lot?.taken ?? []).filter((t) => t !== lot?.frontWalk);
        if (!laid.some((t) => rectsOverlap(t, patioBounds))) out.push(patio);
        for (let f = 1; f < rows; f += 1) {
          out.push(
            ...balcony(baseBox, face, c, bay, f * pitch, WALK_UP_BALCONY_SLAB_M, true, railRgb),
          );
        }
      }
    }
    out.push(...mailKiosk(b, BREEZEWAY_WIDTH_M / 2, seedSide === 1 ? -1 : 1));
  }

  if (entry.kind !== 'midrise' && entry.kind !== 'tower') return out;
  const podiumBox = b.podium ?? baseBox;
  const podiumTop = b.podium ? b.podium.yOffset + b.podium.h : 0;
  // The garage stands against the rear face: nothing of the body's rear face stands in it below its top.
  const garage = garageFor(entry);
  const deckTop = garage ? garageTopM(garage) : 0;
  out.push(...podiumBand(entry, podiumBox, side, LOBBY_WIDTH_M));
  out.push(
    lobbyGlazing(podiumBox, side),
    ...lobbyLeaves(podiumBox, side, true),
    lobbyCanopy(podiumBox, side, true),
    ...lobbyFrame(podiumBox, side),
  );
  out.push(...wrapFaces('parapetBand', baseBox, PARAPET_BAND_PROUD_M, BLOCK_PARAPET_M, baseTop));
  /** The floors above the podium: the row whose floor is the podium's top is the first. */
  const upperFloors = (): number[] => {
    const ys: number[] = [];
    for (let f = 1; f < rows; f += 1) if (f * pitch >= podiumTop - 1e-9) ys.push(f * pitch);
    return ys;
  };

  if (entry.kind === 'midrise') {
    // The box bays along a face cycle through the panel fields, so the storeys read as two or three colour blocks.
    const fields = midrisePanelFields(buildingId).map((m): RGB => materialUnit(m));
    const bayTop = baseTop - BLOCK_PARAPET_M;
    for (const face of [side, oppositeSide(side)]) {
      const bayBottom = face === side ? podiumTop : Math.max(podiumTop, deckTop);
      const span = facadeSpan(baseBox, face);
      const { count, width } = windowBays(entry, span);
      const bay = width - BALCONY_BAY_INSET_M;
      let field = 0;
      for (let i = 0; i < count; i += 1) {
        const c = bayCentre(span, count, i);
        if (i % 2 === 0) {
          out.push({
            ...againstFacade(
              'boxBay',
              baseBox,
              face,
              bay,
              BOX_BAY_PROUD_M,
              bayTop - bayBottom,
              (bayBottom + bayTop) / 2,
              c,
            ),
            color: fields[field % fields.length]!,
          });
          field += 1;
        } else {
          for (const y of upperFloors()) {
            if (face !== side && y < deckTop) continue;
            out.push(...balcony(baseBox, face, c, bay, y, BLOCK_BALCONY_SLAB_M, true, railRgb));
          }
        }
      }
    }
    const [bw, bh, bd] = ELEVATOR_BULKHEAD_SIZE_M;
    const bulkhead = onSide(
      'elevatorBulkhead',
      side,
      0,
      halfDepthTo(topBox, side) - ROOF_SETBACK_FROM_STREET_M - bd / 2,
      bw,
      bd,
      bh,
      roofY + bh / 2,
    );
    out.push(bulkhead);
    const bulk = placementBounds(bulkhead);
    out.push(
      ...roofEquipment(topBox, roofY, side, null, true).filter(
        (p) => !rectsOverlap(placementBounds(p), bulk),
      ),
    );
  }

  if (entry.kind === 'tower') {
    for (const face of longFaces(baseBox, side)) {
      const span = facadeSpan(baseBox, face) - 2 * TOWER_BALCONY_END_M;
      for (const y of upperFloors()) {
        if (face !== side && y < deckTop) continue;
        out.push(...balcony(baseBox, face, 0, span, y, BLOCK_BALCONY_SLAB_M, false, GLAZING_BLUE));
      }
    }
    const share = Math.sqrt(PENTHOUSE_PLATE_SHARE);
    const pw = topBox.w * share;
    const pd = topBox.d * share;
    const across = isAlongX(side) ? pd : pw;
    out.push(
      onSide(
        'penthouse',
        side,
        0,
        halfDepthTo(topBox, side) - ROOF_SETBACK_FROM_STREET_M - across / 2,
        isAlongX(side) ? pw : pd,
        across,
        PENTHOUSE_HEIGHT_M,
        roofY + PENTHOUSE_HEIGHT_M / 2,
      ),
    );
  }
  return out;
}

/**
 * Every part this building's archetype calls for, placed. `topBox` carries the
 * roof parts, `baseBox` the facade ones; `side` is the frontage, without which
 * a dock or a canopy would face nothing and is skipped. `lot` is the building's
 * car park where it parks one to code: the parts that stand on the lot (a
 * pylon at the drive, cart corrals, a drive-through) need it, and stand
 * nowhere without it. `buildingId` finds the stack a steelworks' duct runs to
 * and seeds the apartment kit; `podium` is the tier under a block's slab,
 * which its storefront band and lobby stand against.
 */
export function computePartPlacements(
  entry: BuildingCatalogEntry,
  baseBox: SetbackBox,
  topBox: SetbackBox,
  side: Side | null,
  lot: KitLot | null = null,
  buildingId: number | null = null,
  podium: SetbackBox | null = null,
  tiers: readonly SetbackBox[] | null = null,
): PartPlacement[] {
  const out: PartPlacement[] = [];
  const roofY = topBox.yOffset + topBox.h;
  const baseTop = baseBox.yOffset + baseBox.h;
  const parts = partsFor(entry);
  const id = buildingId ?? 0;
  /** The tenant's accent: fast food is red; a hotel navy or green; anyone else their own by id. */
  const accent = (salt = 0): RGB =>
    entry.kind === 'restaurant'
      ? saturatedUnit('red')
      : saturatedUnit(pick(entry.kind === 'hotel' ? HOTEL_ACCENTS : TENANT_ACCENTS, id, salt));
  const tierBoxes = tiers ?? (baseBox === topBox ? [baseBox] : [baseBox, topBox]);
  let block: PartPlacement[] | null = null;
  const blockOf = (part: BuildingPart): PartPlacement[] => {
    if (!block) {
      block = isApartmentEntry(entry)
        ? apartmentParts({ entry, baseBox, topBox, side, lot, buildingId: buildingId ?? 0, podium })
        : [];
    }
    return block.filter((p) => p.part === part);
  };
  if (isApartmentEntry(entry)) {
    for (const part of parts) out.push(...blockOf(part));
    if (parts.includes('roofScreen')) out.push(...crownScreen(topBox, roofY, out));
    return lot
      ? out.filter((p) => !LOT_BOUND_PARTS.has(p.part) || rectInside(placementBounds(p), lot.lot))
      : out;
  }
  // Doors stand on the dock where there is one, and on the ground where not.
  const doorSill = parts.includes('loadingDock') ? DOCK_HEIGHT_M : 0;
  const span = side ? facadeSpan(baseBox, side) : 0;
  // A kind's dock bank stands on the lot's loading side; a kindless one keeps the old dock on the street face.
  const bank =
    side && entry.kind && parts.includes('loadingDock') ? dockBankOf(baseBox, side, lot) : null;
  const office = bank && side ? officeCorner(baseBox, side, lot, bank, roofY) : null;
  const rear: Rear | null = side ? { baseBox, side, back: oppositeSide(side), lot, roofY } : null;
  let yard: PartPlacement[] | null = null;
  const yardOf = (part: BuildingPart): PartPlacement[] => {
    if (!rear) return [];
    if (!yard) {
      if (entry.kind === 'chemical') yard = chemicalYard(rear);
      else if (entry.kind === 'metals') {
        const stack = buildingId === null ? null : stackBase(entry, topBox, buildingId);
        yard = steelworksYard(rear, stack);
      } else if (entry.kind === 'paper') yard = chipYard(rear);
      else if (entry.kind === 'factory') yard = factoryYard(rear);
      else if (entry.kind === 'foodplant') yard = foodYard(rear, bank);
      else yard = [];
    }
    return yard.filter((p) => p.part === part);
  };

  // The kinds whose street face is theirs alone place their own parts, once.
  const own = OWN_PARTS[entry.kind ?? ''];
  let ownParts: PartPlacement[] | null = null;
  const ownOf = (part: BuildingPart): PartPlacement[] => {
    if (!side) return [];
    if (!ownParts) {
      if (entry.kind === 'pharmacy') ownParts = pharmacyKit(entry, baseBox, side, lot, accent(0));
      else if (entry.kind === 'machineshop') {
        ownParts = machineShopKit(baseBox, side, lot, roofY, accent(0));
      } else if (entry.kind === 'bank') {
        ownParts = bankKit(baseBox, side, lot, saturatedUnit(pick(HOTEL_ACCENTS, id)));
      } else if (entry.kind === 'medicaloffice') {
        ownParts = medicalOfficeKit(
          baseBox,
          side,
          lot,
          id,
          baseTop,
          saturatedUnit(pick(MEDICAL_ACCENTS, id)),
        );
      } else if (entry.kind === 'quicklube') {
        ownParts = quickLubeKit(baseBox, side, lot, accent(0));
      } else if (entry.kind === 'carwash') {
        ownParts = carWashKit(entry, baseBox, side, lot, accent(0));
      } else ownParts = storageKit(entry, baseBox, side, lot, id, accent(0));
    }
    return ownParts.filter((p) => p.part === part);
  };

  for (const part of parts) {
    if (own?.has(part)) {
      out.push(...ownOf(part));
      continue;
    }
    switch (part) {
      case 'monitorRoof': {
        const { w, d } = monitorPlan(topBox);
        out.push({
          part,
          size: [w, MONITOR_HEIGHT_M, d],
          offset: [0, roofY + MONITOR_HEIGHT_M / 2, 0],
        });
        break;
      }
      case 'roofArray': {
        out.push({
          part,
          size: [topBox.w * ARRAY_INSET_FRACTION, ARRAY_HEIGHT_M, topBox.d * ARRAY_INSET_FRACTION],
          offset: [0, roofY + ARRAY_HEIGHT_M / 2, 0],
        });
        break;
      }
      case 'loadingDock': {
        if (!side) break;
        if (bank) {
          out.push(
            againstFacade(
              part,
              baseBox,
              bank.wall,
              bank.length,
              DOCK_DEPTH_M,
              DOCK_HEIGHT_M,
              DOCK_HEIGHT_M / 2,
              bank.along,
            ),
          );
          break;
        }
        out.push(
          againstFacade(
            part,
            baseBox,
            side,
            span * DOCK_FRONTAGE_FRACTION,
            DOCK_DEPTH_M,
            DOCK_HEIGHT_M,
            DOCK_HEIGHT_M / 2,
          ),
        );
        break;
      }
      case 'rollUpDoors': {
        if (!side) break;
        if (bank) {
          // The dock bank's doors, 9 × 10 ft at 14 ft centres along the platform.
          for (let i = 0; i < bank.doors; i += 1) {
            const along = bank.along + (i - (bank.doors - 1) / 2) * DOCK_DOOR_CENTRES_M;
            out.push(
              againstFacade(
                part,
                baseBox,
                bank.wall,
                DOCK_DOOR_WIDTH_M,
                DOOR_THICKNESS_M,
                DOCK_DOOR_HEIGHT_M,
                DOCK_HEIGHT_M + DOCK_DOOR_HEIGHT_M / 2,
                along,
              ),
            );
          }
          break;
        }
        if (entry.kind === 'autorepair') {
          out.push(...repairBayDoors(baseBox, side));
          break;
        }
        if (entry.kind === 'flex') {
          // Grade doors at the back: two from FLEX_TWO_DOOR_SPAN_M of back wall, else one.
          const back = oppositeSide(side);
          const backSpan = facadeSpan(baseBox, back);
          const alongs = backSpan >= FLEX_TWO_DOOR_SPAN_M ? [-backSpan / 4, backSpan / 4] : [0];
          for (const along of alongs) {
            out.push(
              againstFacade(
                part,
                baseBox,
                back,
                SHOP_DOOR_M,
                DOOR_THICKNESS_M,
                SHOP_DOOR_M,
                SHOP_DOOR_M / 2,
                along,
              ),
            );
          }
          break;
        }
        if (entry.kind === 'workshop' || entry.kind === 'factory') {
          // Service bays on the ground: a workshop's one 10 ft door per 6 m of frontage, a factory's two 12 ft.
          const door = entry.kind === 'factory' ? FACTORY_DOOR_M : SHOP_DOOR_M;
          const count = serviceDoorCount(entry.kind, span);
          for (const along of doorRow(span, count).doors) {
            out.push(
              againstFacade(part, baseBox, side, door, DOOR_THICKNESS_M, door, door / 2, along),
            );
          }
          break;
        }
        const { nx, nz } = sideNormal(side);
        const outDist = halfDepthTo(baseBox, side) + DOOR_THICKNESS_M / 2;
        const alongX = isAlongX(side);
        // Doors sit on their sill, evenly spaced across the frontage.
        const usable = span * DOCK_FRONTAGE_FRACTION;
        const pitch = usable / DOOR_COUNT;
        for (let i = 0; i < DOOR_COUNT; i += 1) {
          const along = -usable / 2 + (i + 0.5) * pitch;
          const width = Math.min(DOOR_WIDTH_M, pitch * 0.8);
          out.push({
            part,
            size: alongX
              ? [width, DOOR_HEIGHT_M, DOOR_THICKNESS_M]
              : [DOOR_THICKNESS_M, DOOR_HEIGHT_M, width],
            offset: [
              alongX ? along : nx * outDist,
              doorSill + DOOR_HEIGHT_M / 2,
              alongX ? nz * outDist : along,
            ],
          });
        }
        break;
      }
      case 'tanks': {
        if (!side) break;
        const back = oppositeSide(side);
        const { nx, nz } = sideNormal(back);
        const alongX = back === 'N' || back === 'S';
        const outDist = halfDepthTo(baseBox, back) + TANK_GAP_M + TANK_DIAMETER_M / 2;
        for (let i = 0; i < TANK_COUNT; i += 1) {
          const along = (i - (TANK_COUNT - 1) / 2) * TANK_SPACING_M;
          out.push({
            part,
            size: [TANK_DIAMETER_M, TANK_HEIGHT_M, TANK_DIAMETER_M],
            offset: [
              alongX ? along : nx * outDist,
              TANK_HEIGHT_M / 2,
              alongX ? nz * outDist : along,
            ],
          });
        }
        break;
      }
      case 'canopy': {
        if (!side) break;
        // A convenience store's canopy is its brand's bright band.
        out.push({
          ...againstFacade(
            part,
            baseBox,
            side,
            span * CANOPY_FRONTAGE_FRACTION,
            CANOPY_DEPTH_M,
            CANOPY_THICKNESS_M,
            CANOPY_HEIGHT_M,
          ),
          ...(entry.kind === 'convenience' ? { color: accent() } : {}),
        });
        break;
      }
      case 'tyreRack':
      case 'oilTank': {
        if (!side) break;
        out.push(...repairYard(baseBox, side, lot).filter((p) => p.part === part));
        break;
      }
      case 'iceLocker':
      case 'propaneCage': {
        if (!side) break;
        out.push(...storeLockers(baseBox, side, lot).filter((p) => p.part === part));
        break;
      }
      case 'signageBand': {
        if (!side) break;
        // A strip signs each tenant: a band a bay, and one two bays wide for the anchor,
        // each in the parapet step over its entry. A supermarket's runs along either
        // side of its entry tower. A hotel's sits on the top floor of its top tier.
        // A restaurant's hangs on the mansard where it wears one.
        const hotel = entry.kind === 'hotel';
        const strip = entry.kind === 'strip';
        const box = hotel ? topBox : baseBox;
        const tenants = strip
          ? stripTenants(span, lot, side)
          : entry.kind === 'supermarket'
            ? towerWings(span)
            : [{ along: 0, width: facadeSpan(box, side) }];
        const centreY = strip
          ? baseTop + PARAPET_STEP_M / 2
          : hotel
            ? roofY - storeysOf(entry, topBox).pitch / 2
            : entry.kind === 'autorepair'
              ? REPAIR_SIGN_CENTRE_Y_M
              : SIGN_CENTRE_Y_M;
        if (hasMansard(entry)) {
          // The sign lies on the mansard's slope, its back on the slab's outer face.
          const lean = (MANSARD_THICKNESS_M + SIGN_THICKNESS_M) / 2;
          const plan = MANSARD_RUN_M + MANSARD_THICKNESS_M * Math.sin(MANSARD_PITCH);
          for (const t of tenants) {
            out.push({
              ...onSide(
                part,
                side,
                t.along,
                halfDepthTo(box, side) + plan / 2 + lean * Math.sin(MANSARD_PITCH),
                t.width * SIGN_FRONTAGE_FRACTION,
                SIGN_HEIGHT_M,
                SIGN_THICKNESS_M,
                baseTop - MANSARD_BAND_M / 2 + lean * Math.cos(MANSARD_PITCH),
                true,
              ),
              pitch: -MANSARD_PITCH,
              color: accent(0),
            });
          }
          break;
        }
        // On a built-in form the band is shorter, its foot where it was, so it stays under the first upper windows' sills.
        const built = entry.stacked !== undefined && !strip && !hotel;
        const signHeight = built ? BUILT_IN_SIGN_HEIGHT_M : SIGN_HEIGHT_M;
        const signCentre = centreY - (SIGN_HEIGHT_M - signHeight) / 2;
        tenants.forEach((t, i) => {
          out.push({
            ...onSide(
              part,
              side,
              t.along,
              halfDepthTo(box, side) + SIGN_THICKNESS_M / 2,
              t.width * SIGN_FRONTAGE_FRACTION,
              SIGN_THICKNESS_M,
              signHeight,
              signCentre,
            ),
            color: accent(strip ? i : 0),
          });
        });
        break;
      }
      case 'bulkhead': {
        if (!side) break;
        out.push(
          againstFacade(
            part,
            baseBox,
            side,
            span,
            BULKHEAD_PROUD_M,
            BULKHEAD_HEIGHT_M,
            BULKHEAD_HEIGHT_M / 2,
          ),
        );
        break;
      }
      case 'awning': {
        if (!side) break;
        // A shop has an awning every storefront bay, a restaurant one a wider bay, each
        // in the building's livery; a filling station one over the kiosk door.
        const fuel = entry.kind === 'fuel';
        const bays = fuel
          ? { count: 1, width: KIOSK_AWNING_WIDTH_M + AWNING_GAP_M }
          : baysOf(
              span,
              entry.kind === 'shop' || entry.kind === 'mixed' ? SHOP_BAY_M : RESTAURANT_BAY_M,
            );
        const livery = fuel ? undefined : materialUnit(pick(AWNING_LIVERIES, id));
        for (let i = 0; i < bays.count; i += 1) {
          // A mixed-use block's door bay is the canopy's: no awning crosses it.
          if (
            entry.kind === 'mixed' &&
            Math.abs(bayCentre(span, bays.count, i)) < (LOBBY_CANOPY_WIDTH_M + bays.width) / 2
          )
            continue;
          out.push({
            ...onSide(
              part,
              side,
              fuel ? 0 : bayCentre(span, bays.count, i),
              halfDepthTo(baseBox, side) + AWNING_OUT_M / 2,
              bays.width - AWNING_GAP_M,
              AWNING_OUT_M,
              AWNING_HEIGHT_M,
              AWNING_UNDERSIDE_M + AWNING_HEIGHT_M / 2,
              true,
            ),
            ...(livery ? { color: livery } : {}),
          });
        }
        break;
      }
      case 'cornice': {
        if (!side) break;
        out.push(
          againstFacade(
            part,
            baseBox,
            side,
            span,
            CORNICE_DEPTH_M,
            CORNICE_HEIGHT_M,
            baseTop - CORNICE_HEIGHT_M / 2,
          ),
        );
        break;
      }
      case 'stripCanopy': {
        if (!side) break;
        out.push(
          againstFacade(
            part,
            baseBox,
            side,
            span,
            STRIP_CANOPY_DEPTH_M,
            STRIP_CANOPY_FASCIA_M,
            STRIP_CANOPY_UNDERSIDE_M + STRIP_CANOPY_FASCIA_M / 2,
          ),
        );
        break;
      }
      case 'stripColumn': {
        if (!side) break;
        const count = Math.ceil(span / STRIP_COLUMN_SPACING_M) + 1;
        const reach = span - STRIP_COLUMN_M;
        for (let i = 0; i < count; i += 1) {
          out.push(
            onSide(
              part,
              side,
              -reach / 2 + (i * reach) / (count - 1),
              halfDepthTo(baseBox, side) + STRIP_CANOPY_DEPTH_M - STRIP_COLUMN_M / 2,
              STRIP_COLUMN_M,
              STRIP_COLUMN_M,
              STRIP_CANOPY_UNDERSIDE_M,
              STRIP_CANOPY_UNDERSIDE_M / 2,
            ),
          );
        }
        break;
      }
      case 'anchorParapet': {
        if (!side) break;
        // A stepped parapet is a wall on the roof's edge, flush with the street face.
        const wallOut = halfDepthTo(baseBox, side) - PARAPET_THICKNESS_M / 2;
        if (entry.kind === 'strip') {
          const anchor = stripTenants(span, lot, side)[0]!;
          out.push(
            onSide(
              part,
              side,
              anchor.along,
              wallOut,
              anchor.width,
              PARAPET_THICKNESS_M,
              ANCHOR_STEP_M,
              baseTop + ANCHOR_STEP_M / 2,
            ),
          );
        } else {
          // A supermarket's parapet steps up either side of its tower.
          const step = (ENTRY_PARAPET_RISE - 1) * entry.height;
          for (const dir of [-1, 1]) {
            const from = TOWER_WIDTH_M / 2;
            const to = Math.min(from + ENTRY_WING_M, span / 2);
            if (to <= from) continue;
            out.push(
              onSide(
                part,
                side,
                (dir * (from + to)) / 2,
                wallOut,
                to - from,
                PARAPET_THICKNESS_M,
                step,
                baseTop + step / 2,
              ),
            );
          }
        }
        break;
      }
      case 'pylon': {
        if (!side || !lot) break;
        const stand = signStand(side, lot, PYLON_WIDTH_M, PYLON_POLE_M);
        if (!stand) break;
        // The cabinet glows in the tenant's accent; the pole under it is the kit's steel.
        const [cabinet, pole] = signOnPole(
          part,
          side,
          stand,
          PYLON_WIDTH_M,
          PYLON_CABINET_M,
          PYLON_POLE_M,
          PYLON_POLE_M,
        );
        out.push({ ...cabinet!, color: accent() }, pole!);
        break;
      }
      case 'parapetStep': {
        if (!side) break;
        // The parapet steps up over every tenant's entry; the anchor's own step is its parapet.
        const wallOut = halfDepthTo(baseBox, side) - PARAPET_THICKNESS_M / 2;
        for (const t of stripTenants(span, lot, side).slice(1)) {
          out.push(
            onSide(
              part,
              side,
              t.along,
              wallOut,
              t.width * PARAPET_STEP_SHARE,
              PARAPET_THICKNESS_M,
              PARAPET_STEP_M,
              baseTop + PARAPET_STEP_M / 2,
            ),
          );
        }
        break;
      }
      case 'entryTower': {
        if (!side) break;
        const height = entry.height + TOWER_OVER_PARAPET_M;
        out.push({
          ...onSide(
            part,
            side,
            0,
            halfDepthTo(baseBox, side) + TOWER_PROJECT_M - TOWER_DEPTH_M / 2,
            TOWER_WIDTH_M,
            TOWER_DEPTH_M,
            height,
            height / 2,
          ),
          color: accent(),
        });
        break;
      }
      case 'towerGlazing': {
        if (!side) break;
        // On the tower's front face, which stands TOWER_PROJECT_M proud of the wall.
        out.push(
          onSide(
            part,
            side,
            0,
            halfDepthTo(baseBox, side) + TOWER_PROJECT_M + GLAZING_THICKNESS_M / 2,
            GLAZING_WIDTH_M,
            GLAZING_THICKNESS_M,
            GLAZING_HEIGHT_M,
            0.2 + GLAZING_HEIGHT_M / 2,
          ),
        );
        break;
      }
      case 'baseBand': {
        if (!side) break;
        // Along the street face: a supermarket's on either side of the entry tower, which stands in front of it.
        const kind = entry.kind as keyof typeof BASE_BAND_M;
        const height = BASE_BAND_M[kind] ?? BASE_BAND_M.strip;
        const runs = entry.kind === 'supermarket' ? towerWings(span) : [{ along: 0, width: span }];
        for (const run of runs) {
          out.push({
            ...againstFacade(
              part,
              baseBox,
              side,
              run.width,
              BASE_BAND_PROUD_M,
              height,
              height / 2,
              run.along,
            ),
            ...(entry.kind === 'hotel' ? { color: materialUnit('stoneVeneer') } : {}),
          });
        }
        break;
      }
      case 'cartCorral': {
        if (!side || !lot) break;
        // The two islands nearest the entrance whose corral clears the entry tower and the base band.
        const wall = {
          x0: -baseBox.w / 2 - BASE_BAND_PROUD_M,
          x1: baseBox.w / 2 + BASE_BAND_PROUD_M,
          z0: -baseBox.d / 2 - BASE_BAND_PROUD_M,
          z1: baseBox.d / 2 + BASE_BAND_PROUD_M,
        };
        const tower = placementBounds(
          onSide(
            'entryTower',
            side,
            0,
            halfDepthTo(baseBox, side) + TOWER_PROJECT_M - TOWER_DEPTH_M / 2,
            TOWER_WIDTH_M,
            TOWER_DEPTH_M,
            1,
            0,
          ),
        );
        const corrals = lot.islands
          .map(corralIn)
          .filter((c) =>
            c.every(
              (p) =>
                !rectsOverlap(placementBounds(p), tower) && !rectsOverlap(placementBounds(p), wall),
            ),
          );
        for (const corral of corrals.slice(0, 2)) out.push(...corral);
        break;
      }
      case 'dockScreen': {
        if (!side || !lot) break;
        const screen = dockScreen(baseBox, lot);
        if (screen) out.push(screen);
        break;
      }
      case 'featureWall': {
        // A built-in form has no drive-through end: its walls keep their windows.
        if (!side || entry.stacked) break;
        // The drive-through end of the body, the whole body's height, as one dark
        // slab a tier, each on its own tier's wall so a stepped body's upper tiers
        // are not left with a slab standing clear of them; the other end where
        // that one stands on the lot line, and neither where the body fills its
        // lot's width.
        const end = lot?.lane ? sideOfFacing(lot.lane.pickupFacing) : farEnd(side, lot);
        for (const wall of [end, oppositeSide(end)]) {
          const slabs = tierBoxes.map((box) =>
            againstFacade(
              part,
              box,
              wall,
              facadeSpan(box, wall),
              FEATURE_WALL_PROUD_M,
              box.h,
              box.yOffset + box.h / 2,
            ),
          );
          if (lot && !rectInside(placementBounds(slabs[0]!), lot.lot)) continue;
          out.push(...slabs);
          break;
        }
        break;
      }
      case 'accentBand': {
        if (!side) break;
        // A red band capping the parapet on every face, a yellow stripe over it.
        for (const face of facesOf(topBox)) {
          const corner = isAlongX(face.side) ? 0 : 2 * PARAPET_THICKNESS_M;
          const wallOut = halfDepthTo(topBox, face.side) - PARAPET_THICKNESS_M / 2;
          const band = (height: number, bottom: number, color: RGB): PartPlacement => ({
            ...onSide(
              part,
              face.side,
              0,
              wallOut,
              face.span - corner,
              PARAPET_THICKNESS_M,
              height,
              bottom + height / 2,
            ),
            color,
          });
          out.push(
            band(ACCENT_BAND_M, roofY, saturatedUnit('red')),
            band(ACCENT_STRIPE_M, roofY + ACCENT_BAND_M, saturatedUnit('yellow')),
          );
        }
        break;
      }
      case 'mansardBand': {
        if (!side) break;
        // A slab round the parapet on every face, its foot leaning out from the wall and its top at the roof edge.
        const length = MANSARD_BAND_M / Math.sin(MANSARD_PITCH);
        // What the leaning slab covers on the plan, from the wall out: its run and its thickness's lean.
        const plan = MANSARD_RUN_M + MANSARD_THICKNESS_M * Math.sin(MANSARD_PITCH);
        for (const face of facesOf(baseBox)) {
          out.push({
            ...onSide(
              part,
              face.side,
              0,
              halfDepthTo(baseBox, face.side) + plan / 2,
              face.span + 2 * MANSARD_RUN_M,
              length,
              MANSARD_THICKNESS_M,
              baseTop - MANSARD_BAND_M / 2,
              true,
            ),
            pitch: -MANSARD_PITCH,
          });
        }
        break;
      }
      case 'ribbonBand': {
        if (!side) break;
        // A band at every floor line of every tier, round all four faces: precast on a
        // block, dark spandrel on the tower. One box a floor wraps the body, so a
        // tower of sixteen floors stays a handful of boxes.
        const tower = isOfficeTower(entry);
        const height = tower ? SPANDREL_BAND_M : RIBBON_BAND_M;
        const color = materialUnit(tower ? 'spandrelDark' : pick(PRECAST, id));
        for (const box of tierBoxes) {
          const { rows, pitch } = storeysOf(entry, box);
          // Where a wall stands on the lot line the band stops inside the wall, so nothing of it passes the line.
          const span = (half: number, lotLo: number | undefined, lotHi: number | undefined) => {
            const lo = lotLo !== undefined && -half - RIBBON_BAND_PROUD_M < lotLo - 1e-9;
            const hi = lotHi !== undefined && half + RIBBON_BAND_PROUD_M > lotHi + 1e-9;
            const a = lo ? -half + RIBBON_BAND_HIDDEN_M : -half - RIBBON_BAND_PROUD_M;
            const b = hi ? half - RIBBON_BAND_HIDDEN_M : half + RIBBON_BAND_PROUD_M;
            return { size: b - a, mid: (a + b) / 2 };
          };
          const across = span(box.w / 2, lot?.lot.x0, lot?.lot.x1);
          const deep = span(box.d / 2, lot?.lot.z0, lot?.lot.z1);
          for (let k = 1; k <= rows; k += 1) {
            // The band at the tier's top stands just under the roof, so the roof is what shows there.
            const sink = k === rows ? RIBBON_BAND_HIDDEN_M : 0;
            out.push({
              part,
              size: [across.size, height, deep.size],
              offset: [across.mid, box.yOffset + k * pitch - height / 2 - sink, deep.mid],
              color,
            });
          }
        }
        break;
      }
      case 'menuBoard':
      case 'clearanceBar':
      case 'pickupCanopy': {
        if (!side || !lot?.lane) break;
        // The lane's parts are laid together, once, under the menu board.
        if (part === 'menuBoard') out.push(...laneParts(lot.lane));
        break;
      }
      case 'dumpsterEnclosure': {
        if (!side || !lot?.lane) break;
        // The pylon's pole and cabinet stand where the lot's front corner is clear: keep off them.
        const sign = signStand(side, lot, PYLON_WIDTH_M, PYLON_POLE_M);
        const signRects = sign
          ? signOnPole(
              'pylon',
              side,
              sign,
              PYLON_WIDTH_M,
              PYLON_CABINET_M,
              PYLON_POLE_M,
              PYLON_POLE_M,
            ).map(placementBounds)
          : [];
        const spot = dumpsterSpot(baseBox, side, lot, signRects);
        if (spot) out.push(...dumpsterWalls(spot.centre, spot.away));
        break;
      }
      case 'fuelCanopy': {
        if (!side) break;
        const { nx, nz } = sideNormal(side);
        const alongX = isAlongX(side);
        const canopySpan = span * FUEL_CANOPY_FRONTAGE_FRACTION;
        const centreOut = halfDepthTo(baseBox, side) + FUEL_CANOPY_GAP_M + FUEL_CANOPY_DEPTH_M / 2;
        const slabY = FUEL_CANOPY_HEIGHT_M + FUEL_CANOPY_THICKNESS_M / 2;
        out.push({
          part,
          size: alongX
            ? [canopySpan, FUEL_CANOPY_THICKNESS_M, FUEL_CANOPY_DEPTH_M]
            : [FUEL_CANOPY_DEPTH_M, FUEL_CANOPY_THICKNESS_M, canopySpan],
          offset: [nx * centreOut, slabY, nz * centreOut],
        });
        // Four posts, inset from the canopy's corners.
        const halfSpan = canopySpan / 2 - FUEL_POST_INSET_M;
        const halfDepth = FUEL_CANOPY_DEPTH_M / 2 - FUEL_POST_INSET_M;
        for (const a of [-1, 1]) {
          for (const d of [-1, 1]) {
            const along = a * halfSpan;
            const outDist = centreOut + d * halfDepth;
            out.push({
              part,
              size: [FUEL_POST_M, FUEL_CANOPY_HEIGHT_M, FUEL_POST_M],
              offset: [
                alongX ? along : nx * outDist,
                FUEL_CANOPY_HEIGHT_M / 2,
                alongX ? nz * outDist : along,
              ],
            });
          }
        }
        break;
      }
      case 'fuelFascia': {
        if (!side) break;
        const canopySpan = span * FUEL_CANOPY_FRONTAGE_FRACTION;
        const near = halfDepthTo(baseBox, side) + FUEL_CANOPY_GAP_M;
        const centreY = FUEL_CANOPY_HEIGHT_M + FUEL_FASCIA_HEIGHT_M / 2;
        const t = FUEL_FASCIA_THICKNESS_M;
        // The band runs round the slab's edge, outside it, in the brand's accent: kiosk end and street end, and both sides.
        const brand = accent();
        for (const edge of [near - t / 2, near + FUEL_CANOPY_DEPTH_M + t / 2]) {
          out.push({
            ...onSide(part, side, 0, edge, canopySpan + 2 * t, t, FUEL_FASCIA_HEIGHT_M, centreY),
            color: brand,
          });
        }
        for (const a of [-1, 1]) {
          out.push({
            ...onSide(
              part,
              side,
              (a * (canopySpan + t)) / 2,
              near + FUEL_CANOPY_DEPTH_M / 2,
              t,
              FUEL_CANOPY_DEPTH_M,
              FUEL_FASCIA_HEIGHT_M,
              centreY,
            ),
            color: brand,
          });
        }
        break;
      }
      case 'fuelIsland':
      case 'dispenser':
      case 'bollard': {
        if (!side) break;
        out.push(
          ...(entry.kind === 'convenience'
            ? storeBollards(baseBox, side, lot)
            : islandPart(part, baseBox, side)),
        );
        break;
      }
      case 'priceSign': {
        if (!side || !lot) break;
        const stand = signStand(side, lot, PRICE_SIGN_WIDTH_M, PRICE_SIGN_POLE_M);
        if (!stand) break;
        out.push(
          ...signOnPole(
            part,
            side,
            stand,
            PRICE_SIGN_WIDTH_M,
            PRICE_SIGN_HEIGHT_M,
            PRICE_SIGN_POLE_M,
            PRICE_SIGN_POLE_M,
          ),
        );
        break;
      }
      case 'lobbyPortal': {
        if (side) out.push(lobbyGlazing(baseBox, side));
        break;
      }
      case 'lobbyDoor': {
        if (side) out.push(...lobbyLeaves(baseBox, side, entry.kind !== 'mixed'));
        break;
      }
      case 'lobbyCanopy': {
        if (side) out.push(lobbyCanopy(baseBox, side, entry.kind !== 'mixed'));
        break;
      }
      case 'lobbyFrame': {
        if (side) out.push(...lobbyFrame(baseBox, side));
        break;
      }
      case 'porteCochere': {
        if (!side) break;
        out.push(
          againstFacade(
            part,
            baseBox,
            side,
            PORTE_COCHERE_WIDTH_M,
            PORTE_COCHERE_DEPTH_M,
            PORTE_COCHERE_THICKNESS_M,
            PORTE_COCHERE_UNDERSIDE_M + PORTE_COCHERE_THICKNESS_M / 2,
          ),
        );
        const inset = PORTE_COLUMN_M;
        for (const a of [-1, 1]) {
          for (const d of [0, 1]) {
            out.push(
              onSide(
                part,
                side,
                (a * (PORTE_COCHERE_WIDTH_M - PORTE_COLUMN_M)) / 2,
                halfDepthTo(baseBox, side) +
                  inset +
                  PORTE_COLUMN_M / 2 +
                  d * (PORTE_COCHERE_DEPTH_M - 2 * inset - PORTE_COLUMN_M),
                PORTE_COLUMN_M,
                PORTE_COLUMN_M,
                PORTE_COCHERE_UNDERSIDE_M,
                PORTE_COCHERE_UNDERSIDE_M / 2,
              ),
            );
          }
        }
        break;
      }
      case 'roofScreen':
      case 'coolingTower': {
        if (entry.kind === 'chemical') {
          // A chemical plant's cooling tower stands in the yard, not on the roof.
          out.push(...yardOf(part));
          break;
        }
        // A modern building's screen is the crown round its plant, placed once the plant is.
        if (part === 'roofScreen' && isModernTall(entry)) break;
        // The mechanical screen stands 2 m in from the street edge of the top tier, the cooling tower behind it.
        const roofSide = side ?? 'S';
        const halfOut = (isAlongX(roofSide) ? topBox.d : topBox.w) / 2;
        const [tw, th, td] = COOLING_TOWER_SIZE_M;
        const screenOut = halfOut - ROOF_INSET_M - SCREEN_THICKNESS_M / 2;
        out.push(
          part === 'roofScreen'
            ? onSide(
                part,
                roofSide,
                0,
                screenOut,
                tw + 2,
                SCREEN_THICKNESS_M,
                SCREEN_HEIGHT_M,
                roofY + SCREEN_HEIGHT_M / 2,
              )
            : onSide(
                part,
                roofSide,
                0,
                screenOut - SCREEN_THICKNESS_M / 2 - td / 2,
                tw,
                td,
                th,
                roofY + th / 2,
              ),
        );
        break;
      }
      case 'rooftopUnit': {
        out.push(
          ...roofEquipment(topBox, roofY, side, lot?.dock ?? null, true).filter(
            (p) => p.part === 'rooftopUnit',
          ),
        );
        break;
      }
      case 'roofHatch': {
        out.push(
          ...roofEquipment(topBox, roofY, side, null, false).filter((p) => p.part === 'roofHatch'),
        );
        break;
      }
      case 'signPole':
        // Poles are placed with the sign, board, bar or corral they hold up.
        break;
      case 'wainscot': {
        if (!side) break;
        // A metal building's wainscot runs round every face, the end walls over the corners; a workshop's or a flex building's is the shed's second tone, by building id.
        const twoTone = entry.kind === 'workshop' || entry.kind === 'flex';
        const livery = twoTone ? materialUnit(pick(WAINSCOT_LIVERIES, id)) : undefined;
        for (const face of facesOf(baseBox)) {
          const corner = isAlongX(face.side) ? 2 * WAINSCOT_PROUD_M : 0;
          const band = againstFacade(
            part,
            baseBox,
            face.side,
            face.span + corner,
            WAINSCOT_PROUD_M,
            WAINSCOT_HEIGHT_M,
            WAINSCOT_HEIGHT_M / 2,
          );
          out.push(livery ? { ...band, color: livery } : band);
        }
        break;
      }
      case 'tiltBand': {
        if (!side) break;
        // The colour band under the parapet band, in the top third of every face, blue or red by building id.
        const color = saturatedUnit(pick(TILT_BAND_LIVERIES, id));
        for (const face of facesOf(baseBox)) {
          const corner = isAlongX(face.side) ? 2 * TILT_BAND_PROUD_M : 0;
          out.push({
            ...againstFacade(
              part,
              baseBox,
              face.side,
              face.span + corner,
              TILT_BAND_PROUD_M,
              TILT_BAND_M,
              baseTop - PARAPET_BAND_HEIGHT_M - TILT_BAND_M / 2,
            ),
            color,
          });
        }
        break;
      }
      case 'glassFront': {
        if (!side) break;
        if (entry.kind === 'autorepair') {
          out.push(repairOffice(baseBox, side, lot).glass);
          break;
        }
        if (entry.kind === 'convenience') {
          out.push(storeGlass(baseBox, side));
          break;
        }
        const front = glassFrontOf(entry, baseBox, side, roofY);
        if (front) out.push(front);
        break;
      }
      case 'dockTrailer': {
        if (!bank || !lot || !bank.loading) break;
        out.push(...dockTrailers(baseBox, bank, lot));
        break;
      }
      case 'trailerAxle':
        // Axles are placed with the trailer they carry.
        break;
      case 'guardBooth': {
        if (!side || !lot) break;
        const [gw, gh, gd] = GUARD_BOOTH_SIZE_M;
        const stand = signStand(side, lot, gw, gd);
        if (stand) out.push(onSide(part, side, stand.along, stand.out, gw, gd, gh, gh / 2));
        break;
      }
      case 'penthouse': {
        // A food plant's roof penthouse at the middle of the roof.
        const [pw, ph, pd] = FOOD_PENTHOUSE_SIZE_M;
        out.push({ part, size: [pw, ph, pd], offset: [0, roofY + ph / 2, 0] });
        break;
      }
      case 'walkDoor': {
        if (!side) break;
        if (entry.kind === 'autorepair') {
          const office = repairOffice(baseBox, side, lot);
          out.push(office.door, office.light);
          break;
        }
        if (entry.kind === 'convenience') {
          out.push(
            againstFacade(
              part,
              baseBox,
              side,
              2 * WALK_DOOR_WIDTH_M,
              DOOR_THICKNESS_M,
              WALK_DOOR_HEIGHT_M,
              WALK_DOOR_HEIGHT_M / 2,
            ),
          );
          break;
        }
        if (entry.kind !== 'workshop' && entry.kind !== 'factory') break;
        const count = serviceDoorCount(entry.kind, span);
        const along = doorRow(span, count).walk;
        out.push(
          againstFacade(
            part,
            baseBox,
            side,
            WALK_DOOR_WIDTH_M,
            DOOR_THICKNESS_M,
            WALK_DOOR_HEIGHT_M,
            WALK_DOOR_HEIGHT_M / 2,
            along,
          ),
        );
        // A wall-pack over the door, as over a dock door: what a yard reads by at night.
        const [lw, lh, ld] = DOCK_LIGHT_SIZE_M;
        out.push(
          againstFacade(
            'dockLight',
            baseBox,
            side,
            lw,
            ld,
            lh,
            WALK_DOOR_HEIGHT_M + DOCK_LIGHT_ABOVE_M + lh / 2,
            along,
          ),
        );
        break;
      }
      case 'gutter': {
        if (!side) break;
        for (const eave of eaveFaces(baseBox)) {
          out.push(
            againstFacade(
              part,
              baseBox,
              eave,
              facadeSpan(baseBox, eave),
              GUTTER_M,
              GUTTER_M,
              baseTop - GUTTER_M / 2,
            ),
          );
        }
        break;
      }
      case 'downspout': {
        if (!side) break;
        for (const eave of eaveFaces(baseBox)) {
          for (const along of downspoutPositions(facadeSpan(baseBox, eave))) {
            out.push(
              againstFacade(
                part,
                baseBox,
                eave,
                DOWNSPOUT_M,
                DOWNSPOUT_M,
                baseTop - GUTTER_M,
                (baseTop - GUTTER_M) / 2,
                along,
              ),
            );
          }
        }
        break;
      }
      case 'ridgeVent': {
        if (entry.kind === 'metals') {
          // The melt shop's ridge vent: a raised strip the length of the monitor's ridge, on top of it.
          const m = monitorPlan(topBox);
          const length = (m.alongZ ? m.d : m.w) - 1;
          out.push({
            part,
            size: m.alongZ
              ? [MELT_RIDGE_VENT_WIDTH_M, MELT_RIDGE_VENT_M, length]
              : [length, MELT_RIDGE_VENT_M, MELT_RIDGE_VENT_WIDTH_M],
            offset: [0, roofY + MONITOR_HEIGHT_M + MELT_RIDGE_VENT_M / 2, 0],
            color: materialUnit('darkPanel'),
          });
          break;
        }
        const alongZ = topBox.d > topBox.w;
        const length = (alongZ ? topBox.d : topBox.w) - 1;
        const width = RIDGE_VENT_THROAT_M + 2 * RIDGE_VENT_CAP_M;
        out.push({
          part,
          size: alongZ
            ? [width, RIDGE_VENT_HEIGHT_M, length]
            : [length, RIDGE_VENT_HEIGHT_M, width],
          offset: [0, roofY + RIDGE_VENT_HEIGHT_M / 2, 0],
        });
        break;
      }
      case 'dockShelter': {
        if (!bank) break;
        const half = halfDepthTo(baseBox, bank.wall);
        const frameTop = DOCK_HEIGHT_M + DOCK_DOOR_HEIGHT_M + SHELTER_FRAME_M;
        for (let i = 0; i < bank.doors; i += 1) {
          const along = bank.along + (i - (bank.doors - 1) / 2) * DOCK_DOOR_CENTRES_M;
          const jamb = (DOCK_DOOR_WIDTH_M + SHELTER_FRAME_M) / 2;
          for (const k of [-1, 1]) {
            out.push(
              onSide(
                part,
                bank.wall,
                along + k * jamb,
                half + SHELTER_PROUD_M / 2,
                SHELTER_FRAME_M,
                SHELTER_PROUD_M,
                frameTop - DOCK_HEIGHT_M,
                (frameTop + DOCK_HEIGHT_M) / 2,
              ),
            );
          }
          out.push(
            onSide(
              part,
              bank.wall,
              along,
              half + SHELTER_PROUD_M / 2,
              DOCK_DOOR_WIDTH_M + 2 * SHELTER_FRAME_M,
              SHELTER_PROUD_M,
              SHELTER_FRAME_M,
              frameTop - SHELTER_FRAME_M / 2,
            ),
          );
        }
        break;
      }
      case 'dockBumper': {
        if (!bank) break;
        const [bw, bh, bd] = BUMPER_SIZE_M;
        const faceOut = halfDepthTo(baseBox, bank.wall) + DOCK_DEPTH_M + bd / 2;
        for (let i = 0; i < bank.doors; i += 1) {
          const along = bank.along + (i - (bank.doors - 1) / 2) * DOCK_DOOR_CENTRES_M;
          for (const k of [-1, 1]) {
            out.push(
              onSide(
                part,
                bank.wall,
                along + k * BUMPER_OFFSET_M,
                faceOut,
                bw,
                bd,
                bh,
                DOCK_HEIGHT_M - bh / 2 - 0.05,
              ),
            );
          }
        }
        break;
      }
      case 'dockLight': {
        if (!bank) break;
        const [lw, lh, ld] = DOCK_LIGHT_SIZE_M;
        const half = halfDepthTo(baseBox, bank.wall);
        const y = DOCK_HEIGHT_M + DOCK_DOOR_HEIGHT_M + SHELTER_FRAME_M + DOCK_LIGHT_ABOVE_M;
        for (let i = 0; i < bank.doors; i += 1) {
          const along = bank.along + (i - (bank.doors - 1) / 2) * DOCK_DOOR_CENTRES_M;
          out.push(onSide(part, bank.wall, along, half + ld / 2, lw, ld, lh, y));
        }
        break;
      }
      case 'officeCorner':
        if (office) out.push(office.corner);
        break;
      case 'officeCanopy':
        if (office) out.push(office.canopy);
        break;
      case 'panelReveal': {
        if (!side) break;
        // A dark strip every 25 ft panel on every face, left out behind the dock, the office and anything else standing on the wall.
        const standing = out.map(placementBounds);
        for (const face of facesOf(baseBox)) {
          for (
            let at = -face.span / 2 + PANEL_REVEAL_SPACING_M;
            at < face.span / 2 - 1;
            at += PANEL_REVEAL_SPACING_M
          ) {
            const strip = againstFacade(
              part,
              baseBox,
              face.side,
              PANEL_REVEAL_WIDTH_M,
              PANEL_REVEAL_PROUD_M,
              baseTop,
              baseTop / 2,
              at,
            );
            if (!standing.some((b) => rectsOverlap(b, placementBounds(strip)))) out.push(strip);
          }
        }
        break;
      }
      case 'parapetBand': {
        if (!side) break;
        for (const face of facesOf(baseBox)) {
          const corner = isAlongX(face.side) ? 2 * PARAPET_BAND_PROUD_M : 0;
          out.push(
            againstFacade(
              part,
              baseBox,
              face.side,
              face.span + corner,
              PARAPET_BAND_PROUD_M,
              PARAPET_BAND_HEIGHT_M,
              baseTop - PARAPET_BAND_HEIGHT_M / 2,
            ),
          );
        }
        break;
      }
      case 'clerestory': {
        if (!parts.includes('monitorRoof')) {
          if (!side) break;
          // A flat-roofed plant's clerestory: a lit strip under the eave along both long walls.
          for (const eave of eaveFaces(baseBox)) {
            out.push(
              againstFacade(
                part,
                baseBox,
                eave,
                facadeSpan(baseBox, eave) - 2 * PLANT_GAP_M,
                CLERESTORY_PROUD_M,
                CLERESTORY_HEIGHT_M,
                baseTop - GUTTER_M - CLERESTORY_HEIGHT_M,
              ),
            );
          }
          break;
        }
        // A lit band 0.6 m tall on each long side of the monitor, at the middle of its height.
        const { w, d, alongZ } = monitorPlan(topBox);
        for (const k of [-1, 1]) {
          out.push({
            part,
            size: alongZ
              ? [CLERESTORY_PROUD_M, CLERESTORY_HEIGHT_M, d]
              : [w, CLERESTORY_HEIGHT_M, CLERESTORY_PROUD_M],
            offset: [
              alongZ ? k * (w / 2 + CLERESTORY_PROUD_M / 2) : 0,
              roofY + MONITOR_HEIGHT_M / 2,
              alongZ ? 0 : k * (d / 2 + CLERESTORY_PROUD_M / 2),
            ],
          });
        }
        break;
      }
      case 'entryCanopy': {
        if (!side) break;
        const [cw, ch, cd] = ENTRY_CANOPY_SIZE_M;
        out.push(againstFacade(part, baseBox, side, cw, cd, ch, ENTRY_CANOPY_HEIGHT_M + ch / 2));
        break;
      }
      case 'condenser': {
        if (entry.kind === 'convenience') {
          if (side) out.push(...storeCondensers(entry, topBox, roofY, side));
          break;
        }
        if (!bank) break;
        // Two to four evaporative condensers in a row on the roof by the dock side, 2 m in from the parapet, as many as the roof holds.
        const [cw, ch, cd] = CONDENSER_SIZE_M;
        const alongX = isAlongX(bank.wall);
        const spanTop = alongX ? topBox.w : topBox.d;
        const pitch = cw + PLANT_GAP_M;
        let count = condenserCount(entry.level ?? 1);
        let reach = spanTop / 2 - ROOF_INSET_M - (count * pitch - PLANT_GAP_M) / 2;
        while (count > 0 && reach < 0) {
          count -= 1;
          reach += pitch / 2;
        }
        if (count === 0) break;
        const halfOut = (alongX ? topBox.d : topBox.w) / 2;
        const centre = Math.max(-reach, Math.min(reach, bank.along));
        for (let i = 0; i < count; i += 1) {
          out.push(
            onSide(
              part,
              bank.wall,
              centre + (i - (count - 1) / 2) * pitch,
              halfOut - ROOF_INSET_M - cd / 2,
              cw,
              cd,
              ch,
              roofY + ch / 2,
            ),
          );
        }
        break;
      }
      case 'bundWall':
      case 'bullet':
      case 'pipeRack':
      case 'processColumn':
      case 'furnace':
      case 'stove':
      case 'skipBridge':
      case 'duct':
      case 'chipPile':
      case 'stacker':
      case 'flare':
      case 'flareTip':
      case 'coolingFan':
      case 'baghouse':
      case 'stack':
      case 'silo':
      case 'yardFence':
      case 'scrapYard':
      case 'gantry':
      case 'recoveryStack':
      case 'stackBand':
      case 'stackRing':
      case 'stackPlinth':
        out.push(...yardOf(part));
        break;
    }
  }
  if (parts.includes('roofScreen') && isModernTall(entry)) {
    out.push(...crownScreen(topBox, roofY, out));
  }
  // What wraps the walls is proud of them, so a wall on the lot line leaves it off.
  if (!lot) return out;
  return out.filter((p) => !WALL_WRAP_PARTS.has(p.part) || rectInside(placementBounds(p), lot.lot));
}

/** The parts that stand proud on every face of the body, where the lot is as wide as the body. */
const WALL_WRAP_PARTS: ReadonlySet<BuildingPart> = new Set<BuildingPart>([
  'wainscot',
  'gutter',
  'downspout',
  'panelReveal',
  'parapetBand',
  'tiltBand',
  'glassFront',
  'clerestory',
]);

/**
 * The apartment kit's parts that hang off a wall or stand on the ground, which
 * a body on its lot line leaves off that side rather than reach over it. The
 * hip and its eaves, the roof parts and the podium's band stay: they are the
 * building's silhouette.
 */
const LOT_BOUND_PARTS: ReadonlySet<BuildingPart> = new Set<BuildingPart>([
  'breezeway',
  'landing',
  'landingGuard',
  'stairFlight',
  'balconySlab',
  'balconyGuard',
  'patio',
  'boxBay',
  'stoop',
  'entryHood',
  'signPole',
  'mailKiosk',
  'brickBase',
  'parapetBand',
]);

/** The two stretches of a supermarket's frontage either side of its entry tower. */
function towerWings(span: number): { along: number; width: number }[] {
  const width = (span - TOWER_WIDTH_M) / 2;
  if (width <= 0) return [];
  return [-1, 1].map((k) => ({ along: (k * (TOWER_WIDTH_M + width)) / 2, width }));
}

/** The tenants of a strip along its frontage, anchor first: where each stands and how wide. */
export function stripTenants(
  span: number,
  lot: KitLot | null,
  side: Side,
): { along: number; width: number }[] {
  const { count, width } = baysOf(span, STRIP_BAY_M);
  const anchorBays = Math.min(ANCHOR_BAYS, count);
  // The anchor takes the end away from the drive.
  const alongX = isAlongX(side);
  const cut = lot?.curbCut;
  const driveAlong = cut ? (alongX ? cut.x0 + cut.x1 : cut.z0 + cut.z1) / 2 : 0;
  const anchorLow = driveAlong > 0;
  const tenants = [
    {
      along: (anchorLow ? -1 : 1) * (span / 2 - (anchorBays * width) / 2),
      width: anchorBays * width,
    },
  ];
  const first = anchorLow ? anchorBays : 0;
  for (let i = 0; i < count - anchorBays; i += 1) {
    tenants.push({ along: bayCentre(span, count, first + i), width });
  }
  return tenants;
}

/** A cart corral standing in a planted island: two long rails and an end rail, a sign post at the other end. */
function corralIn(island: LocalRect): PartPlacement[] {
  const cx = (island.x0 + island.x1) / 2;
  const cz = (island.z0 + island.z1) / 2;
  const alongX = island.x1 - island.x0 >= island.z1 - island.z0;
  const long = CORRAL_LENGTH_M;
  const wide = CORRAL_WIDTH_M;
  const t = CORRAL_RAIL_THICKNESS_M;
  const rail = (along: number, across: number, l: number, w: number): PartPlacement =>
    atPoint(
      'cartCorral',
      cx + (alongX ? along : across),
      cz + (alongX ? across : along),
      alongX ? l : w,
      alongX ? w : l,
      CORRAL_RAIL_M,
      CORRAL_RAIL_M / 2,
    );
  return [
    rail(0, (wide - t) / 2, long, t),
    rail(0, -(wide - t) / 2, long, t),
    rail((long - t) / 2, 0, t, wide - 2 * t),
    atPoint(
      'signPole',
      cx + (alongX ? -(long - SMALL_POST_M) / 2 : 0),
      cz + (alongX ? 0 : -(long - SMALL_POST_M) / 2),
      SMALL_POST_M,
      SMALL_POST_M,
      CORRAL_POST_HEIGHT_M,
      CORRAL_POST_HEIGHT_M / 2,
    ),
  ];
}

/**
 * One of the filling station's island parts, for both islands: the island
 * itself, its two dispensers, or the bollard at each of its ends. The islands
 * run out from the kiosk under the canopy, 25 ft apart either side of its middle.
 */
function islandPart(
  part: 'fuelIsland' | 'dispenser' | 'bollard',
  baseBox: SetbackBox,
  side: Side,
): PartPlacement[] {
  const out: PartPlacement[] = [];
  const centreOut = halfDepthTo(baseBox, side) + FUEL_CANOPY_GAP_M + FUEL_CANOPY_DEPTH_M / 2;
  for (let i = 0; i < ISLAND_COUNT; i += 1) {
    const along = (i - (ISLAND_COUNT - 1) / 2) * ISLAND_SPACING_M;
    const place = (
      outOffset: number,
      w: number,
      length: number,
      height: number,
      centreY: number,
    ): PartPlacement =>
      onSide(part, side, along, centreOut + outOffset, w, length, height, centreY);
    if (part === 'fuelIsland') {
      out.push(place(0, ISLAND_WIDTH_M, ISLAND_LENGTH_M, ISLAND_HEIGHT_M, ISLAND_HEIGHT_M / 2));
    } else if (part === 'dispenser') {
      const [w, h, l] = DISPENSER_SIZE_M;
      for (const k of [-1, 1]) {
        out.push(place(k * DISPENSER_OFFSET_M, w, l, h, ISLAND_HEIGHT_M + h / 2));
      }
    } else {
      for (const k of [-1, 1]) {
        out.push(
          place(
            (k * (ISLAND_LENGTH_M - BOLLARD_DIAMETER_M)) / 2,
            BOLLARD_DIAMETER_M,
            BOLLARD_DIAMETER_M,
            BOLLARD_HEIGHT_M,
            ISLAND_HEIGHT_M + BOLLARD_HEIGHT_M / 2,
          ),
        );
      }
    }
  }
  return out;
}

/** Rotates a local footprint-frame offset by rotation*90°, matching props.ts. */
function rotateLocal(x: number, z: number, rotation: 0 | 1 | 2 | 3): { x: number; z: number } {
  return rotateByYaw(x, z, rotation * (Math.PI / 2));
}

/** Rotates a local footprint-frame offset by a yaw about +Y, as the instance quaternion turns the part. */
function rotateByYaw(x: number, z: number, theta: number): { x: number; z: number } {
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  return { x: x * cos + z * sin, z: -x * sin + z * cos };
}

/**
 * Carries a world offset back into a body's own frame, undoing the yaw the
 * instance turns it by: the exact quarter turn for a body on the grid, so a
 * grid lot's parts land where they always have, the inverse yaw for one on
 * a curve.
 */
function unturn(x: number, z: number, yaw: number): LocalPoint {
  const quarters = yaw / (Math.PI / 2);
  const q = Math.round(quarters);
  if (Math.abs(quarters - q) < 1e-9) {
    return rotateLocal(x, z, ((((4 - q) % 4) + 4) % 4) as 0 | 1 | 2 | 3);
  }
  return rotateByYaw(x, z, -yaw);
}

/**
 * The lot plan carried into the building's own frame: every rectangle and
 * point on the plan as metres from `centre`, the body's middle, in the
 * building's unturned footprint frame, `yaw` being the turn the instance
 * gives it. `rearYardFree` leaves the rear yard out of the taken ground: a
 * walk-up's is the lawn its patios stand on.
 */
export function kitLotOf(
  plan: LotPlan,
  centre: LocalPoint,
  yaw: number,
  rearYardFree = false,
): KitLot {
  const toLocal = (u: number, v: number): LocalPoint => {
    const world = lotPointToWorld(plan.frame, u, v);
    return unturn(world.x - centre.x, world.z - centre.z, yaw);
  };
  const rect = (r: LotRect): LocalRect => {
    const a = toLocal(r.u0, r.v0);
    const b = toLocal(r.u1, r.v1);
    return {
      x0: Math.min(a.x, b.x),
      x1: Math.max(a.x, b.x),
      z0: Math.min(a.z, b.z),
      z1: Math.max(a.z, b.z),
    };
  };
  const { layout } = plan;
  const inRect = (p: { u: number; v: number }, r: LotRect): boolean =>
    p.u >= r.u0 && p.u <= r.u1 && p.v >= r.v0 && p.v <= r.v1;
  const dist = (r: LotRect): number =>
    Math.hypot((r.u0 + r.u1) / 2 - layout.entrance.u, (r.v0 + r.v1) / 2 - layout.entrance.v);
  const islands = layout.islands
    .filter((r) => !layout.trees.some((t) => inRect(t, r)))
    .sort((a, b) => dist(a) - dist(b))
    .map(rect);

  const berths = layout.berths.map(rect);
  const dock =
    berths.length > 0
      ? {
          x: berths.reduce((s, r) => s + (r.x0 + r.x1) / 2, 0) / berths.length,
          z: berths.reduce((s, r) => s + (r.z0 + r.z1) / 2, 0) / berths.length,
        }
      : null;

  const trailers = layout.trailerStalls.map(rect);
  const wallStep = (du: number, dv: number): LocalPoint => {
    const a = toLocal(0, 0);
    const b = toLocal(du, dv);
    return { x: b.x - a.x, z: b.z - a.z };
  };
  const loadingFacing = layout.loadingWall
    ? layout.loadingWall === 'v+'
      ? wallStep(0, 1)
      : wallStep(layout.loadingWall === 'u+' ? 1 : -1, 0)
    : null;

  const through = layout.driveThrough;
  let lane: KitLane | null = null;
  const laneRects = through ? through.rects.map(rect) : [];
  if (through) {
    const at = through.pickup.at;
    const step = (du: number, dv: number): LocalPoint => {
      const a = toLocal(at.u, at.v);
      const b = toLocal(at.u + du, at.v + dv);
      return { x: b.x - a.x, z: b.z - a.z };
    };
    const faceStep =
      through.pickup.face === 'v+' ? step(0, 1) : step(through.pickup.face === 'u+' ? 1 : -1, 0);
    lane = {
      path: through.path.map((p) => toLocal(p.u, p.v)),
      rects: laneRects,
      length: through.length,
      pickup: toLocal(at.u, at.v),
      pickupFacing: faceStep,
    };
  }

  const frontWalk = layout.frontWalk ? rect(layout.frontWalk) : null;
  const rearYard = layout.rearYard ? rect(layout.rearYard) : null;
  // A service bay's apron, lane and court are driven ground: no part stands on them.
  const lubeGround = layout.lube
    ? [layout.lube.apron, layout.lube.lane, layout.lube.court]
        .filter((r): r is LotRect => r !== null)
        .map(rect)
    : [];
  return {
    lot: rect(layout.lot),
    curbCut: rect({ u0: layout.curbCut.u0, u1: layout.curbCut.u1, v0: 0, v1: 1 }),
    walk: layout.entranceWalk ? rect(layout.entranceWalk) : null,
    frontWalk,
    islands,
    dock,
    loadingFacing,
    trailers,
    stalls: layout.stalls.map((s) => rect(s.rect)),
    hard: [
      ...layout.stalls.map((s) => rect(s.rect)),
      ...layout.accessAisles.map(rect),
      ...layout.aisles.map(rect),
      ...(layout.throat ? [rect(layout.throat)] : []),
      ...berths,
      ...trailers,
      ...layout.islands.map(rect),
      ...lubeGround,
    ],
    lane,
    laneIsland: layout.driveThrough?.island ? rect(layout.driveThrough.island) : null,
    lube: layout.lube
      ? {
          apron: rect(layout.lube.apron),
          lane: layout.lube.lane ? rect(layout.lube.lane) : null,
          court: layout.lube.court ? rect(layout.lube.court) : null,
        }
      : null,
    taken: [
      ...layout.stalls.map((s) => rect(s.rect)),
      ...layout.accessAisles.map(rect),
      ...layout.aisles.map(rect),
      ...(layout.throat ? [rect(layout.throat)] : []),
      ...berths,
      ...trailers,
      ...(layout.forecourt ? [rect(layout.forecourt)] : []),
      ...(rearYard && !rearYardFree ? [rearYard] : []),
      ...(frontWalk ? [frontWalk] : []),
      ...(layout.entranceWalk ? [rect(layout.entranceWalk)] : []),
      ...laneRects,
      ...lubeGround,
      ...(layout.driveThrough?.links ?? []).map(rect),
    ],
    farm: rearYard && !rearYardFree ? rearYard : null,
  };
}

/** What a building stands up: its placed parts, where its body stands, and the lot's tile rectangle. */
export interface KitPlan {
  placements: PartPlacement[];
  frontage: FrontageSetback;
  baseBox: SetbackBox;
  topBox: SetbackBox;
  /** The side of the footprint that fronts the street, in the building's frame; null without one. */
  side: Side | null;
  /** The car park the parts stand on, where the building parks one to code. */
  lot: KitLot | null;
  /** The footprint's tiles in the building's frame, from the body's middle. */
  tiles: LocalRect;
}

/**
 * Everything the kit stands up for a building on the map: its massing, the
 * road-facing wall, its car park where it parks one, and the parts placed
 * against all three. Pure; null for a building with nothing to stand up.
 */
export function kitPlanFor(
  entry: BuildingCatalogEntry,
  building: Pick<BuildingInstance, 'id' | 'x' | 'z' | 'rotation' | 'frame'>,
  roadAt: (x: number, z: number) => boolean,
  kerb: KerbSurroundings | null = null,
  kerbCreditOf: KerbCreditOf | null = null,
): KitPlan | null {
  const site = building.frame
    ? framedKitSite(entry, building.frame, kerbCreditOf)
    : gridKitSite(entry, building, roadAt, kerb);
  const { boxes, podium } = computeSetbacks(entry, building.id, site.frontage);
  const baseBox = boxes[0];
  const topBox = boxes[boxes.length - 1];
  if (!baseBox || !topBox) return null;

  const kitLot = site.plan
    ? kitLotOf(site.plan, site.centre, site.yaw, isWalkUpEntry(entry))
    : null;
  const placements = computePartPlacements(
    entry,
    baseBox,
    topBox,
    site.side,
    kitLot,
    building.id,
    podium ?? null,
    boxes,
  );
  return {
    placements,
    frontage: site.frontage,
    baseBox,
    topBox,
    side: site.side,
    lot: kitLot,
    tiles: site.tiles,
  };
}

/** Where a kit is measured from: the body's centre and yaw, its street side, its lot plan and its footprint in its own frame. */
interface KitSite {
  frontage: FrontageSetback;
  centre: LocalPoint;
  yaw: number;
  side: Side | null;
  plan: LotPlan | null;
  tiles: LocalRect;
}

/** The rectangle two opposite corners span, in the body's frame. */
function localRectOf(a: LocalPoint, b: LocalPoint): LocalRect {
  return {
    x0: Math.min(a.x, b.x),
    x1: Math.max(a.x, b.x),
    z0: Math.min(a.z, b.z),
    z1: Math.max(a.z, b.z),
  };
}

/** A building on the grid: the edge is found on the map; the parts sit in the building's own frame. */
function gridKitSite(
  entry: BuildingCatalogEntry,
  building: Pick<BuildingInstance, 'x' | 'z' | 'rotation'>,
  roadAt: (x: number, z: number) => boolean,
  kerb: KerbSurroundings | null,
): KitSite {
  const frontage = frontageSetbackFor(
    entry,
    building.x,
    building.z,
    roadAt,
    NO_STREETS,
    building.rotation,
    kerb,
  );
  const lot = footprintForRotation(entry, building.rotation);
  const edge = findRoadFacingEdge(building.x, building.z, lot.w, lot.d, roadAt);
  const side = edge ? localSideOf(edge.side, building.rotation) : null;
  const plan = edge
    ? lotPlanFor(entry, building.x, building.z, roadAt, building.rotation, kerb)
    : null;
  const centre = {
    x: (building.x + lot.w / 2) * TILE_METERS + frontage.centerXM,
    z: (building.z + lot.d / 2) * TILE_METERS + frontage.centerZM,
  };
  const yaw = building.rotation * (Math.PI / 2);
  const corner = (tx: number, tz: number): LocalPoint =>
    unturn(tx * TILE_METERS - centre.x, tz * TILE_METERS - centre.z, yaw);
  const tiles = localRectOf(
    corner(building.x, building.z),
    corner(building.x + lot.w, building.z + lot.d),
  );
  return { frontage, centre, yaw, side, plan, tiles };
}

/** A body on the grid stands centred on its lot but for what its lot plan or front yard moves it; a framed body's seat is its own. */
const CENTRED_FRONTAGE: FrontageSetback = { spanXM: 0, spanZM: 0, centerXM: 0, centerZM: 0 };

/**
 * A building on a curve: its body stands where its parcel's frame puts it,
 * its street on the parcel's kerb side, and its lot plan laid in that frame,
 * so the parts and the car park turn with the road together.
 */
function framedKitSite(
  entry: BuildingCatalogEntry,
  parcel: ParcelFrame,
  kerbCreditOf: KerbCreditOf | null,
): KitSite {
  const seat = framedBodyPlacement(parcel, entry, NO_STREETS, kerbCreditOf);
  const centre = { x: seat.x, z: seat.z };
  const plan = framedLotPlanFor(entry, parcel, kerbCreditOf);
  const frame = edgeFrameOfParcel(parcel);
  const corner = (u: number, v: number): LocalPoint => {
    const p = lotPointToWorld(frame, u, v);
    return unturn(p.x - centre.x, p.z - centre.z, seat.yaw);
  };
  const tiles = localRectOf(
    corner(0, 0),
    corner(entry.footprint.w * TILE_METERS, entry.footprint.d * TILE_METERS),
  );
  // A grown body's street side is the north edge of its lot; a placed kit's is its own.
  const side = isPlacedEntry(entry) ? frontSideOf(entry, 0, 0, 0, NO_SENSORS) : 'N';
  return { frontage: CENTRED_FRONTAGE, centre, yaw: seat.yaw, side, plan, tiles };
}

const _matrix = new THREE.Matrix4();
const _position = new THREE.Vector3();
const _quaternion = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _color = new THREE.Color();
const _yAxis = new THREE.Vector3(0, 1, 0);
const _xAxis = new THREE.Vector3(1, 0, 0);
const _pitch = new THREE.Quaternion();

export class BuildingKitRenderer {
  private readonly scene: THREE.Scene;
  private readonly heightAt: (x: number, z: number) => number;
  private readonly catalogById: Map<string, BuildingCatalogEntry>;
  private readonly roadAt: (x: number, z: number) => boolean;
  /** The stalls the streets paint, which a car park counts toward its code; null credits none. */
  private readonly kerb: KerbSurroundings | null;
  /** The kerb stalls a framed lot's frontage earns from its free road; null credits none. */
  private readonly kerbCreditOf: KerbCreditOf | null;
  /** One pool for each shape and material the parts draw, keyed by `poolKeyOf`. */
  private readonly pools = new Map<string, InstancedSlotPool>();
  private readonly buildingSlots = new Map<
    number,
    { part: BuildingPart; pool: string; slot: number }[]
  >();
  private readonly nightFactorUniform = uniform(0);
  /** The body parts: their instance colour, carried toward the shared night tint. */
  private readonly material = nightBodyMaterial(this.nightFactorUniform, { vertexColors: true });
  /** LIT_DAY_FLOOR by day .. 1 at night: what the lit parts' glow is scaled by. */
  private readonly litIntensityUniform = uniform(LIT_DAY_FLOOR);
  /** The lit parts: their own colour by day, a warm glow in that colour that follows the night factor. */
  private readonly litMaterial = litPartMaterial(this.litIntensityUniform);

  constructor(
    scene: THREE.Scene,
    heightAt: (x: number, z: number) => number,
    catalog: readonly BuildingCatalogEntry[],
    roadAt: (x: number, z: number) => boolean,
    kerb: KerbSurroundings | null = null,
    kerbCreditOf: KerbCreditOf | null = null,
  ) {
    this.scene = scene;
    this.heightAt = heightAt;
    this.catalogById = new Map(catalog.map((e) => [e.id, e]));
    this.roadAt = roadAt;
    this.kerb = kerb;
    this.kerbCreditOf = kerbCreditOf;
  }

  /**
   * Removals are applied LAST, matching the order the render thread folds a
   * delta into its own building map. A building can be both updated and removed
   * within one delta — abandoned and then demolished inside a single snapshot
   * window — and freeing first would let the update re-place it, leaving parts
   * standing over a building the world no longer has.
   */
  apply(delta: BuildingDelta): void {
    for (const b of delta.updated) this.free(b.id);
    for (const b of delta.added) this.place(b);
    for (const b of delta.updated) this.place(b);
    for (const id of delta.removed) this.free(id);
    for (const pool of this.pools.values()) pool.commit();
  }

  /** 0 (day) .. 1 (night): how brightly the lit parts glow and how far the body parts shade toward the night tint. A dark building has none, since only Active buildings stand parts. */
  setNightFactor(nightFactor: number): void {
    const night = Math.min(1, Math.max(0, nightFactor));
    this.nightFactorUniform.value = night;
    this.litIntensityUniform.value = LIT_DAY_FLOOR + (1 - LIT_DAY_FLOOR) * night;
  }

  /** How brightly the lit parts glow now. */
  litIntensity(): number {
    return this.litIntensityUniform.value;
  }

  /** The material a part kind is drawn with, once a building has stood one. */
  materialOf(part: BuildingPart): THREE.Material | undefined {
    return this.pools.get(poolKeyOf(part))?.getMesh().material as THREE.Material | undefined;
  }

  /** The lit material, which only the LIT_PARTS use. */
  litMaterialOf(): THREE.Material {
    return this.litMaterial;
  }

  partCountFor(buildingId: number): number {
    return this.buildingSlots.get(buildingId)?.length ?? 0;
  }

  /** Ids the kit currently holds parts for — for reconciling against the world. */
  trackedIds(): number[] {
    return Array.from(this.buildingSlots.keys());
  }

  /**
   * Parts of this kind currently standing. Counted from the live per-building
   * records, NOT from the pool's extent: a pool keeps its high-water slot count
   * after buildings churn, so asking it would report parts that no longer exist.
   */
  instanceCount(part: BuildingPart): number {
    let live = 0;
    for (const held of this.buildingSlots.values()) {
      for (const h of held) if (h.part === part) live += 1;
    }
    return live;
  }

  dispose(): void {
    for (const id of Array.from(this.buildingSlots.keys())) this.free(id);
    for (const pool of this.pools.values()) pool.commit();
    this.pools.clear();
    this.material.dispose();
    this.litMaterial.dispose();
  }

  private poolFor(part: BuildingPart): { key: string; pool: InstancedSlotPool } {
    const key = poolKeyOf(part);
    let pool = this.pools.get(key);
    if (!pool) {
      const geometry = PART_SHAPES[PART_SHAPE[part] ?? 'box']();
      const lit = LIT_PARTS.has(part);
      pool = new InstancedSlotPool(
        this.scene,
        geometry,
        lit ? this.litMaterial : this.material,
        INITIAL_PART_CAPACITY,
        lit ? LIT_PART_RENDER_ORDER : BODY_PART_RENDER_ORDER,
      );
      this.pools.set(key, pool);
    }
    return { key, pool };
  }

  private free(id: number): void {
    const held = this.buildingSlots.get(id);
    if (!held) return;
    for (const { pool, slot } of held) this.pools.get(pool)?.free(slot);
    this.buildingSlots.delete(id);
  }

  /**
   * Where the kit's parts are measured from: the body's centre, its yaw, and
   * the ground under the base tier as the instancer seats it, so a dock or a
   * pump never hangs over the downhill side of a lot its body is level on.
   * A body on a curve stands where its parcel's frame puts it.
   */
  private kitSeat(
    entry: BuildingCatalogEntry,
    building: BuildingInstance,
    frontage: FrontageSetback,
    baseBox: SetbackBox,
  ): { x: number; z: number; yaw: number; groundY: number } {
    if (building.frame) {
      const seat = framedBodyPlacement(building.frame, entry, NO_STREETS, this.kerbCreditOf);
      const groundY = framedBodyGround(this.heightAt, seat);
      return { x: seat.x, z: seat.z, yaw: seat.yaw, groundY };
    }
    const lot = footprintForRotation(entry, building.rotation);
    const x = (building.x + lot.w / 2) * TILE_METERS + frontage.centerXM;
    const z = (building.z + lot.d / 2) * TILE_METERS + frontage.centerZM;
    const groundY = maxHeightUnderBody(
      this.heightAt,
      x,
      z,
      baseBox.w,
      baseBox.d,
      building.rotation,
    );
    return { x, z, yaw: building.rotation * (Math.PI / 2), groundY };
  }

  private place(building: BuildingInstance): void {
    const entry = this.catalogById.get(building.catalogId);
    if (!entry) return;
    if (building.state !== BuildingState.Active) return;

    const kit = kitPlanFor(entry, building, this.roadAt, this.kerb, this.kerbCreditOf);
    if (!kit || kit.placements.length === 0) return;
    const { placements, frontage, baseBox } = kit;

    const seat = this.kitSeat(entry, building, frontage, baseBox);
    // Kit only goes on finished buildings — a loading dock on a quarter-built
    // shell reads as debris — so the lifecycle tint is always the Active one.
    const held: { part: BuildingPart; pool: string; slot: number }[] = [];
    for (const p of placements) {
      const { key, pool } = this.poolFor(p.part);
      const slot = pool.allocate();

      // The offset turns with the body; the size does not, because the
      // instance quaternion already turns the box itself.
      const rotated = rotateByYaw(p.offset[0], p.offset[2], seat.yaw);
      _position.set(seat.x + rotated.x, seat.groundY + p.offset[1], seat.z + rotated.z);
      _quaternion.setFromAxisAngle(_yAxis, seat.yaw + (p.yaw ?? 0));
      if (p.pitch) _quaternion.multiply(_pitch.setFromAxisAngle(_xAxis, -p.pitch));
      _scale.set(p.size[0], p.size[1], p.size[2]);
      _matrix.compose(_position, _quaternion, _scale);
      pool.setMatrixAt(slot, _matrix);

      if (p.color) _color.setRGB(p.color[0], p.color[1], p.color[2]);
      else _color.setHex(PART_COLOR[p.part]);
      pool.setColorAt(slot, _color);

      held.push({ part: p.part, pool: key, slot });
    }
    this.buildingSlots.set(building.id, held);
  }
}
