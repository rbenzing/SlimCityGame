import { describe, expect, it } from 'vitest';
import type { TilePoint } from '../shared/types';
import { gridBridgeTiles } from './gridbridge';

const row = (z: number, x0: number, x1: number): TilePoint[] => {
  const out: TilePoint[] = [];
  for (let x = x0; x <= x1; x++) out.push({ x, z });
  return out;
};
const col = (x: number, z0: number, z1: number): TilePoint[] => {
  const out: TilePoint[] = [];
  for (let z = z0; z <= z1; z++) out.push({ x, z });
  return out;
};
const has = (tiles: TilePoint[], x: number, z: number): boolean =>
  tiles.some((t) => t.x === x && t.z === z);

describe('gridBridgeTiles', () => {
  const rows = [row(0, 0, 20), row(10, 0, 20), row(20, 0, 20)];

  it('keeps one bridge per water body: the middle street on a tie', () => {
    const river = (x: number): boolean => x >= 8 && x <= 12;
    const out = gridBridgeTiles(rows, (x) => river(x));
    expect(has(out, 10, 10)).toBe(true);
    expect(has(out, 10, 0)).toBe(false);
    expect(has(out, 10, 20)).toBe(false);
    expect(has(out, 7, 0)).toBe(true);
    expect(has(out, 13, 20)).toBe(true);
  });

  it('bridges the shortest run, not the middle one', () => {
    // The river narrows towards the top street.
    const water = (x: number, z: number): boolean => x >= 8 && x <= (z === 0 ? 9 : 12);
    const out = gridBridgeTiles(rows, water);
    expect(has(out, 9, 0)).toBe(true);
    expect(has(out, 10, 10)).toBe(false);
  });

  it('bridges two rivers once each', () => {
    const water = (x: number): boolean => (x >= 4 && x <= 6) || (x >= 14 && x <= 16);
    const out = gridBridgeTiles(rows, water);
    expect(has(out, 5, 10)).toBe(true);
    expect(has(out, 15, 10)).toBe(true);
    expect(has(out, 5, 0)).toBe(false);
    expect(has(out, 15, 20)).toBe(false);
  });

  it('drops a street lying along the shore and one with no dry land past the water', () => {
    // A street inside the river, and one that ends in the water.
    const water = (x: number, z: number): boolean => x >= 8 && x <= 12 && z < 30;
    const streets = [row(0, 0, 20), col(10, 0, 20), row(5, 0, 10)];
    const out = gridBridgeTiles(streets, water);
    expect(has(out, 10, 5)).toBe(false);
    expect(has(out, 9, 5)).toBe(false);
    expect(has(out, 7, 5)).toBe(true);
    // The row from bank to bank is the only one that bridges.
    expect(has(out, 10, 0)).toBe(true);
  });

  it('lays no bridge when no street reaches both banks', () => {
    const water = (x: number): boolean => x >= 8;
    const out = gridBridgeTiles(rows, water);
    expect(out.some((t) => t.x >= 8)).toBe(false);
    expect(has(out, 7, 10)).toBe(true);
  });

  it('leaves a grid with no water whole', () => {
    const out = gridBridgeTiles([row(0, 0, 4), col(2, 0, 4)], () => false);
    expect(out).toHaveLength(9);
  });
});
