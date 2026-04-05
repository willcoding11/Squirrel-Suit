// ============================================================
//  VOLUMETRIC TERRAIN — Fancy Surface Nets Meshing (DISABLED)
//
//  This file contains the fancy/volumetric surface nets mesh builder
//  that was removed from volume.js for performance/size reasons.
//  To re-enable: add buildMesh back to VolumetricTerrain.prototype,
//  re-add the fastMode toggle in scene.js/main.js/levels.js/index.html,
//  and include this script after volume.js.
// ============================================================

/**
 * Naive Surface Nets meshing — builds a mesh from the 3D density field.
 * Much higher quality (true volumetric overhangs/caves) but significantly
 * slower to generate and higher triangle count than buildHeightMapMesh.
 */
VolumetricTerrain.prototype.buildMeshFancy = function(gl) {
  const { gridX, gridY, gridZ, density, voxelSize, yMin, size } = this;
  const half = size / 2;
  const cellsX = gridX - 1, cellsY = gridY - 1, cellsZ = gridZ - 1;
  const cellStrideZ = cellsX * cellsY; // stride for one Z slice of cells
  const densStrideZ = gridX * gridY;  // density array stride per Z step

  // --- Pass 1: vertex generation ---
  const cellVertIdx = new Int32Array(cellsX * cellsY * cellsZ).fill(-1);
  const positions = [];
  const normals = [];
  const colors = [];
  let vertCount = 0;

  for (let cz = 0; cz < cellsZ; cz++) {
    for (let cy = 0; cy < cellsY; cy++) {
      for (let cx = 0; cx < cellsX; cx++) {
        // Read 8 corner densities
        const i000 = this.dIdx(cx, cy, cz);
        const d000 = density[i000];
        const d100 = density[i000 + 1];
        const d010 = density[i000 + gridX];
        const d110 = density[i000 + gridX + 1];
        const d001 = density[i000 + densStrideZ];
        const d101 = density[i000 + densStrideZ + 1];
        const d011 = density[i000 + densStrideZ + gridX];
        const d111 = density[i000 + densStrideZ + gridX + 1];

        // Bitmask of solid corners
        const mask = (d000 > 0 ? 1 : 0) | (d100 > 0 ? 2 : 0)
                   | (d010 > 0 ? 4 : 0) | (d110 > 0 ? 8 : 0)
                   | (d001 > 0 ? 16 : 0) | (d101 > 0 ? 32 : 0)
                   | (d011 > 0 ? 64 : 0) | (d111 > 0 ? 128 : 0);
        if (mask === 0 || mask === 255) continue;

        // Average edge-crossing points (naive surface nets)
        let vx = 0, vy = 0, vz = 0, ec = 0;

        // 4 X-edges
        if ((d000 > 0) !== (d100 > 0)) { const t = d000 / (d000 - d100); vx += t; ec++; }
        if ((d010 > 0) !== (d110 > 0)) { const t = d010 / (d010 - d110); vx += t; vy += 1; ec++; }
        if ((d001 > 0) !== (d101 > 0)) { const t = d001 / (d001 - d101); vx += t; vz += 1; ec++; }
        if ((d011 > 0) !== (d111 > 0)) { const t = d011 / (d011 - d111); vx += t; vy += 1; vz += 1; ec++; }
        // 4 Y-edges
        if ((d000 > 0) !== (d010 > 0)) { const t = d000 / (d000 - d010); vy += t; ec++; }
        if ((d100 > 0) !== (d110 > 0)) { const t = d100 / (d100 - d110); vx += 1; vy += t; ec++; }
        if ((d001 > 0) !== (d011 > 0)) { const t = d001 / (d001 - d011); vy += t; vz += 1; ec++; }
        if ((d101 > 0) !== (d111 > 0)) { const t = d101 / (d101 - d111); vx += 1; vy += t; vz += 1; ec++; }
        // 4 Z-edges
        if ((d000 > 0) !== (d001 > 0)) { const t = d000 / (d000 - d001); vz += t; ec++; }
        if ((d100 > 0) !== (d101 > 0)) { const t = d100 / (d100 - d101); vx += 1; vz += t; ec++; }
        if ((d010 > 0) !== (d011 > 0)) { const t = d010 / (d010 - d011); vy += 1; vz += t; ec++; }
        if ((d110 > 0) !== (d111 > 0)) { const t = d110 / (d110 - d111); vx += 1; vy += 1; vz += t; ec++; }

        if (ec === 0) continue;
        vx /= ec; vy /= ec; vz /= ec;

        // World position
        const wx = -half + (cx + vx) * voxelSize;
        const wy = yMin + (cy + vy) * voxelSize;
        const wz = -half + (cz + vz) * voxelSize;

        // Normal from density gradient (central differences, negated)
        const gix = Math.min(gridX - 2, Math.max(1, cx + Math.round(vx)));
        const giy = Math.min(gridY - 2, Math.max(1, cy + Math.round(vy)));
        const giz = Math.min(gridZ - 2, Math.max(1, cz + Math.round(vz)));
        const gBase = this.dIdx(gix, giy, giz);
        const gnx = density[gBase + 1] - density[gBase - 1];
        const gny = density[gBase + gridX] - density[gBase - gridX];
        const gnz = density[gBase + densStrideZ] - density[gBase - densStrideZ];
        const glen = Math.sqrt(gnx * gnx + gny * gny + gnz * gnz) || 1;
        const nx = -gnx / glen;
        const ny = -gny / glen;
        const nz = -gnz / glen;

        positions.push(wx, wy, wz);
        normals.push(nx, ny, nz);

        // Biome color
        const col = this._getColor(wx, wy, wz, nx, ny, nz);
        colors.push(col[0], col[1], col[2]);

        cellVertIdx[cx + cy * cellsX + cz * cellStrideZ] = vertCount;
        vertCount++;
      }
    }
  }

  // --- Pass 2: quad generation from surface-crossing edges ---
  const indices = [];
  const _cv = (cx, cy, cz) => {
    if (cx < 0 || cx >= cellsX || cy < 0 || cy >= cellsY || cz < 0 || cz >= cellsZ) return -1;
    return cellVertIdx[cx + cy * cellsX + cz * cellStrideZ];
  };

  for (let iz = 0; iz < gridZ; iz++) {
    for (let iy = 0; iy < gridY; iy++) {
      for (let ix = 0; ix < gridX; ix++) {
        const d0 = density[this.dIdx(ix, iy, iz)];

        // X-edge: (ix,iy,iz) → (ix+1,iy,iz)
        if (ix < gridX - 1 && iy >= 1 && iy < gridY - 1 && iz >= 1 && iz < gridZ - 1) {
          const d1 = density[this.dIdx(ix + 1, iy, iz)];
          if ((d0 > 0) !== (d1 > 0)) {
            const a = _cv(ix, iy - 1, iz - 1);
            const b = _cv(ix, iy - 1, iz);
            const c = _cv(ix, iy,     iz);
            const d = _cv(ix, iy,     iz - 1);
            if (a >= 0 && b >= 0 && c >= 0 && d >= 0) {
              if (d0 > 0) { indices.push(a, c, b, a, d, c); }
              else        { indices.push(a, b, c, a, c, d); }
            }
          }
        }

        // Y-edge: (ix,iy,iz) → (ix,iy+1,iz)
        if (iy < gridY - 1 && ix >= 1 && ix < gridX - 1 && iz >= 1 && iz < gridZ - 1) {
          const d1 = density[this.dIdx(ix, iy + 1, iz)];
          if ((d0 > 0) !== (d1 > 0)) {
            const a = _cv(ix - 1, iy, iz - 1);
            const b = _cv(ix - 1, iy, iz);
            const c = _cv(ix,     iy, iz);
            const d = _cv(ix,     iy, iz - 1);
            if (a >= 0 && b >= 0 && c >= 0 && d >= 0) {
              if (d0 > 0) { indices.push(a, b, c, a, c, d); }
              else        { indices.push(a, c, b, a, d, c); }
            }
          }
        }

        // Z-edge: (ix,iy,iz) → (ix,iy,iz+1)
        if (iz < gridZ - 1 && ix >= 1 && ix < gridX - 1 && iy >= 1 && iy < gridY - 1) {
          const d1 = density[this.dIdx(ix, iy, iz + 1)];
          if ((d0 > 0) !== (d1 > 0)) {
            const a = _cv(ix - 1, iy - 1, iz);
            const b = _cv(ix,     iy - 1, iz);
            const c = _cv(ix,     iy,     iz);
            const d = _cv(ix - 1, iy,     iz);
            if (a >= 0 && b >= 0 && c >= 0 && d >= 0) {
              if (d0 > 0) { indices.push(a, b, c, a, c, d); }
              else        { indices.push(a, c, b, a, d, c); }
            }
          }
        }
      }
    }
  }

  this._uploadMesh(gl, positions, normals, colors, indices, vertCount);
};

/**
 * Fancy checkpoint markers: cylinder + sphere beacon (vs fast mode's octagon rings).
 * To use: call this in LevelManager.spawnMarkers instead of the octring code.
 *
 * Example:
 *   for (const cp of this.checkpoints) {
 *     spawnFancyCheckpoint(scene, cp.x, cp.y, cp.z);
 *   }
 */
function spawnFancyCheckpoint(scene, cx, cy, cz) {
  const ring = new Entity('cylinder', cx, cy - 3, cz, 8, 0.6, 8, 0.2, 0.7, 1.0);
  ring.tag = 'lv-checkpoint';
  scene.entities.push(ring);
  const beacon = new Entity('sphere', cx, cy + 5, cz, 3, 3, 3, 0.2, 0.7, 1.0);
  beacon.tag = 'lv-checkpoint';
  scene.entities.push(beacon);
  const pole = new Entity('cylinder', cx, cy - 3, cz, 0.2, 8, 0.2, 0.15, 0.55, 0.85);
  pole.tag = 'lv-checkpoint';
  scene.entities.push(pole);
}
