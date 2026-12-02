import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ClientGridMirror } from '../../src/app/clientgrid';
import { BuildingInstancer } from '../../src/render/buildings';
import { UtilityKitRenderer } from '../../src/render/utilitykits';
import { MAP_SIZE, TILE_METERS } from '../../src/shared/constants';
import { toWorld } from '../../src/shared/lotframe';
import {
  RoadTier,
  type BuildingInstance,
  type Command,
  type MapData,
} from '../../src/shared/types';
import { kerbFrameAt } from '../../src/world/kerbframe';
import { platSourceOf } from '../../src/world/plat';
import { entryFor } from '../support/angledrig';
import {
  catalog,
  feedMirror,
  flatMap,
  latestSaveGrid,
  makeHarness,
  run,
  standingBuildings,
} from '../support/sim';

/*
 * A road climbing a slope of about 1 m in 20 m, a police station, a school and a park beside it:
 * how the pad, the body base and the drive's kerb end stand against the terrain the footway
 * conforms to, at the front line's two corners and its middle.
 */

const DEG = Math.PI / 180;
const ANGLE = 30;
const P0 = { x: 1003, z: 1007 };
const SLOPE = 1 / 20;
const KINDS = [
  { id: 'police-station', along: 70, grounds: 'stationYard' },
  { id: 'school', along: 190, grounds: 'schoolGrounds' },
  { id: 'small-park', along: 290, grounds: 'parkGround' },
] as const;

function slopedMap(): MapData {
  const map = flatMap();
  const c = Math.cos(ANGLE * DEG);
  const s = Math.sin(ANGLE * DEG);
  for (let z = 0; z < MAP_SIZE; z++) {
    for (let x = 0; x < MAP_SIZE; x++) {
      map.height[z * MAP_SIZE + x] =
        10 + SLOPE * (((x + 0.5) * TILE_METERS - P0.x) * c + ((z + 0.5) * TILE_METERS - P0.z) * s);
    }
  }
  return map;
}

describe('a placed building beside a road climbing a slope', () => {
  it('seats the body on its kit pad, never below the footway at its front', () => {
    const map = slopedMap();
    const mirror = new ClientGridMirror(map);
    const h = makeHarness(feedMirror(mirror));
    h.sim.handleMessage({ type: 'init', seed: 1337, map });
    let seq = 1;
    run(h, seq++, [
      { kind: 'setSandbox', on: true },
      { kind: 'setUnlimitedMoney', on: true },
    ]);
    const t = ANGLE * DEG;
    const cm = (p: { x: number; z: number }) => ({
      x: Math.round(p.x * 100),
      z: Math.round(p.z * 100),
    });
    run(h, seq++, [
      {
        kind: 'buildSegment',
        tier: RoadTier.TwoLane,
        a: cm(P0),
        b: cm({ x: P0.x + 400 * Math.cos(t), z: P0.z + 400 * Math.sin(t) }),
      },
    ]);
    const kerbs = platSourceOf(mirror, null, undefined, (p) => mirror.profileById(p)).kerbs!;
    for (const k of KINDS) {
      let frame;
      for (let step = 0; step < 12 && !frame; step++) {
        const along = k.along + step * 3;
        const r = kerbFrameAt(
          { grid: mirror, kerbs },
          entryFor(k.id),
          {
            x: P0.x + along * Math.cos(t) + Math.sin(t) * 12,
            z: P0.z + along * Math.sin(t) - Math.cos(t) * 12,
          },
          [],
        );
        if (r.ok) frame = r;
      }
      expect(frame, k.id).toBeDefined();
      const cmd: Command = {
        kind: 'placeBuilding',
        catalogId: k.id,
        x: frame!.tiles[0]!.x,
        z: frame!.tiles[0]!.z,
        rotation: 0,
        frame: frame!.frame,
      };
      expect(run(h, seq++, [cmd]).ok).toBe(true);
    }
    h.ticks(4);
    h.sim.handleMessage({ type: 'requestSave' });
    const grid = latestSaveGrid(h);
    const corner = (ix: number, iz: number): number => {
      const c = (v: number): number => Math.min(MAP_SIZE - 1, Math.max(0, v));
      const at = (x: number, z: number): number => grid.height[c(z) * MAP_SIZE + c(x)]!;
      return 0.25 * (at(ix - 1, iz - 1) + at(ix, iz - 1) + at(ix - 1, iz) + at(ix, iz));
    };
    const heightAt = (x: number, z: number): number => {
      const gx = x / TILE_METERS;
      const gz = z / TILE_METERS;
      const ix = Math.floor(gx);
      const iz = Math.floor(gz);
      const u = gx - ix;
      const v = gz - iz;
      if (u + v <= 1) {
        const h00 = corner(ix, iz);
        return h00 + u * (corner(ix + 1, iz) - h00) + v * (corner(ix, iz + 1) - h00);
      }
      const h11 = corner(ix + 1, iz + 1);
      return h11 + (1 - u) * (corner(ix, iz + 1) - h11) + (1 - v) * (corner(ix + 1, iz) - h11);
    };
    const buildings: BuildingInstance[] = [...standingBuildings(h).values()];
    const kits = new UtilityKitRenderer(new THREE.Scene(), heightAt, catalog);
    const ids = new Set(KINDS.map((k) => k.id as string));
    const plinth = new BuildingInstancer(
      new THREE.Scene(),
      catalog,
      heightAt,
      new Set(kits.kitIds()),
    );
    const delta = {
      added: buildings.filter((b) => ids.has(b.catalogId)),
      removed: [],
      updated: [],
    };
    kits.apply(delta);
    plinth.apply(delta);
    const out: string[] = [];
    const m = new THREE.Matrix4();
    const p = new THREE.Vector3();
    for (const k of KINDS) {
      const b = delta.added.find((x) => x.catalogId === k.id)!;
      const e = entryFor(k.id);
      const wM = e.footprint.w * TILE_METERS;
      const pts = [0, wM / 2, wM].map((u) => toWorld(b.frame!, u, 0));
      const ground = pts.map((q) => heightAt(q.x, q.z));
      const slot = kits.partSlotsFor(b.id, k.grounds as never)[0]!;
      kits.getPartMatrix(b.catalogId, k.grounds as never, slot, m);
      p.setFromMatrixPosition(m);
      let base = NaN;
      for (const { catalogId, mesh } of plinth.getPickables()) {
        if (catalogId !== k.id) continue;
        const sc = new THREE.Vector3();
        const q = new THREE.Quaternion();
        mesh.getMatrixAt(0, m);
        m.decompose(p.clone(), q, sc);
        base = new THREE.Vector3().setFromMatrixPosition(m).y - sc.y / 2;
      }
      kits.getPartMatrix(b.catalogId, k.grounds as never, slot, m);
      const pad = new THREE.Vector3().setFromMatrixPosition(m).y;
      // The body's base is the kit's pad, and the pad never sinks below the footway at the front line.
      // It floats above the downhill corner by the road's fall along the frontage: the world levels
      // the plot flat to the highest road-band tile.
      out.push(
        `${k.id} base-minus-pad ${(base - pad).toFixed(2)} lowest pad-minus-footway ${(pad - Math.max(...ground)).toFixed(2)}`,
      );
      expect(Math.abs(base - pad), k.id).toBeLessThan(0.02);
      expect(pad - Math.max(...ground), k.id).toBeGreaterThan(-0.15);
    }
    expect(out).toHaveLength(KINDS.length);
  });
});
