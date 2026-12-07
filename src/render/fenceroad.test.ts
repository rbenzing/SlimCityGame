import { describe, expect, it } from 'vitest';
import { trimFence, type FenceLot } from './fencelines';

/** A 20 m by 30 m lot with identity framing in metres and one back fence along its far line. */
const lot: FenceLot = {
  id: 1,
  draws: true,
  outline: [
    { x: 0, z: 0 },
    { x: 20, z: 0 },
    { x: 20, z: 30 },
    { x: 0, z: 30 },
  ],
  blocks: [],
  own: [],
  runs: [{ u0: 0, v0: 28, u1: 20, v1: 28 }],
  toWorld: (u, v) => ({ x: u, z: v }),
  bounds: { x0: 0, z0: 0, x1: 20, z1: 30 },
};

describe('a fence beside a road', () => {
  it('stands whole where no road is', () => {
    expect(trimFence(lot, [], () => false)).toEqual([{ u0: 0, v0: 28, u1: 20, v1: 28 }]);
  });

  it('stops where a road is read by its metres, not its tile', () => {
    const roadFrom12 = (x: number): boolean => x >= 12;
    const runs = trimFence(lot, [], roadFrom12);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.u0).toBe(0);
    expect(runs[0]!.u1).toBeLessThanOrEqual(12);
    expect(runs[0]!.u1).toBeGreaterThan(11);
  });

  it('has no fence where a road lies under the whole run', () => {
    expect(trimFence(lot, [], (_x, z) => z > 27)).toEqual([]);
  });
});
