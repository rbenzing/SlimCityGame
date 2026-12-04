import type * as THREE from 'three';

/**
 * Marks an object that never moves once placed: its local matrix is composed
 * once, here, and three then skips composing it on every frame's scene update.
 * Call it after the object's position, rotation and scale are final, and never
 * on anything that moves (vehicles, pedestrians, camera-attached or animated
 * parts): a frozen object ignores later changes to them.
 */
export function holdStill<T extends THREE.Object3D>(object: T): T {
  object.updateMatrix();
  object.matrixAutoUpdate = false;
  return object;
}
