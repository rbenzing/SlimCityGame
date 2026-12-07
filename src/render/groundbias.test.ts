import { describe, expect, it } from 'vitest';
import { uniform } from 'three/tsl';
import { GROUND_DEPTH_BIAS, groundBodyMaterial, nightBodyMaterial } from './nightlook';

describe('ground depth bias', () => {
  it('pulls a ground material toward the viewer by a set bias, with no slope term', () => {
    const material = groundBodyMaterial(uniform(0), { vertexColors: true });
    expect(material.polygonOffset).toBe(true);
    expect(material.polygonOffsetUnits).toBe(GROUND_DEPTH_BIAS.units);
    expect(material.polygonOffsetUnits).toBeLessThan(0);
    expect(material.polygonOffsetFactor).toBe(0);
  });

  it('leaves every other body material unbiased', () => {
    expect(nightBodyMaterial(uniform(0)).polygonOffset).toBe(false);
  });
});
