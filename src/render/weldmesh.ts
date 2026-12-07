import * as THREE from 'three';

/** Floats of one vertex that decide whether two vertices are the same: position, colour, normal. */
const WORDS = 9;

/**
 * The same triangles as a non-indexed geometry with position, colour and
 * normal, drawn from an index buffer: a vertex equal in every attribute (bit
 * for bit) to an earlier one is stored once and referenced. Nothing is merged
 * that differs in any attribute, so the picture is unchanged.
 */
export function weldGeometry(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const position = source.getAttribute('position') as THREE.BufferAttribute;
  const color = source.getAttribute('color') as THREE.BufferAttribute;
  const normal = source.getAttribute('normal') as THREE.BufferAttribute;
  const count = position.count;
  // Compared as bits, with a negative zero taken as zero (adding +0 turns -0 into +0), so equal numbers are never kept apart.
  const floats = new Float32Array(count * WORDS);
  const words = new Uint32Array(floats.buffer);
  const copy = (a: THREE.BufferAttribute, at: number): void => {
    for (let i = 0; i < count; i++) {
      floats[i * WORDS + at] = a.array[i * 3]! + 0;
      floats[i * WORDS + at + 1] = a.array[i * 3 + 1]! + 0;
      floats[i * WORDS + at + 2] = a.array[i * 3 + 2]! + 0;
    }
  };
  copy(position, 0);
  copy(color, 3);
  copy(normal, 6);

  let size = 16;
  while (size < count * 2) size *= 2;
  const table = new Int32Array(size).fill(-1);
  const slotOf = new Uint32Array(count);
  const first: number[] = [];
  for (let i = 0; i < count; i++) {
    const base = i * WORDS;
    let h = 0x811c9dc5;
    for (let w = 0; w < WORDS; w++) h = Math.imul(h ^ words[base + w]!, 0x01000193);
    h ^= h >>> 15;
    let slot = h & (size - 1);
    for (;;) {
      const held = table[slot]!;
      if (held < 0) {
        table[slot] = first.length;
        slotOf[i] = first.length;
        first.push(i);
        break;
      }
      const other = first[held]! * WORDS;
      let same = true;
      for (let w = 0; w < WORDS; w++) {
        if (words[other + w] !== words[base + w]) {
          same = false;
          break;
        }
      }
      if (same) {
        slotOf[i] = held;
        break;
      }
      slot = (slot + 1) & (size - 1);
    }
  }

  const unique = first.length;
  const pick = (a: THREE.BufferAttribute): Float32Array => {
    const out = new Float32Array(unique * 3);
    for (let u = 0; u < unique; u++) {
      const from = first[u]! * 3;
      out[u * 3] = a.array[from]!;
      out[u * 3 + 1] = a.array[from + 1]!;
      out[u * 3 + 2] = a.array[from + 2]!;
    }
    return out;
  };
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pick(position), 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(pick(color), 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(pick(normal), 3));
  geometry.setIndex(
    new THREE.BufferAttribute(
      unique > 65535 ? new Uint32Array(slotOf) : new Uint16Array(slotOf),
      1,
    ),
  );
  return geometry;
}
