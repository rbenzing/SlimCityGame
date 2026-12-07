import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { weldGeometry } from './weldmesh';

function soup(positions: number[], colors: number[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  g.computeVertexNormals();
  return g;
}

/** Every drawn vertex as "position|colour|normal", in draw order. */
function drawn(g: THREE.BufferGeometry): string[] {
  const out: string[] = [];
  const index = g.getIndex();
  const count = index ? index.count : g.getAttribute('position').count;
  for (let i = 0; i < count; i++) {
    const v = index ? index.getX(i) : i;
    out.push(
      ['position', 'color', 'normal']
        .map((n) => {
          const a = g.getAttribute(n);
          return [a.getX(v), a.getY(v), a.getZ(v)].join(',');
        })
        .join('|'),
    );
  }
  return out;
}

describe('weldGeometry', () => {
  // Two coplanar triangles sharing an edge, one colour.
  const flat = [0, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 1];
  const white = Array.from({ length: 6 }, () => [1, 1, 1]).flat();

  it('draws the same vertices in the same order from fewer stored ones', () => {
    const source = soup(flat, white);
    const welded = weldGeometry(source);
    expect(drawn(welded)).toEqual(drawn(source));
    expect(welded.getAttribute('position').count).toBe(4);
    expect(welded.getIndex()!.count).toBe(6);
  });

  it('keeps apart vertices that differ in colour or normal', () => {
    const tinted = [...white];
    tinted[9] = 0.5;
    const byColour = weldGeometry(soup(flat, tinted));
    expect(byColour.getAttribute('position').count).toBe(5);

    // The second triangle stands up, so a shared corner has another normal.
    const bent = [0, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 0, 1, 1, 1, 1];
    const source = soup(bent, white);
    const byNormal = weldGeometry(source);
    expect(drawn(byNormal)).toEqual(drawn(source));
    expect(byNormal.getAttribute('position').count).toBe(6);
  });

  it('indexes with 32 bits only when 16 cannot address the vertices', () => {
    expect(weldGeometry(soup(flat, white)).getIndex()!.array).toBeInstanceOf(Uint16Array);
    const n = 70000;
    const positions: number[] = [];
    for (let i = 0; i < n; i++) positions.push(i, 0, 0, i, 0, 1, i + 1, 0, 0);
    const colors = Array.from({ length: n * 3 }, () => [1, 1, 1]).flat();
    const source = soup(positions, colors);
    const big = weldGeometry(source);
    expect(big.getIndex()!.array).toBeInstanceOf(Uint32Array);
    expect(big.getIndex()!.count).toBe(n * 3);
    expect(big.getAttribute('position').count).toBe(n * 2 + 1);
    expect(drawn(big)).toEqual(drawn(source));
  });
});
