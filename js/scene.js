// ============================================================
//  SCENE
// ============================================================
class Scene {
  constructor(gl) {
    this.gl = gl;
    this.entities = [];
    this.waterLevel = -1.0;
    this.treeCullDist = 80;

    // Spatial grid for fast culling
    this._gridCellSize = 20; // each cell covers 20x20 world units
    this._grid = null;
    this._gridCols = 0;
    this._gridRows = 0;

    // Terrain (volumetric: 3D density field + surface nets)
    this.terrainSize = 800;
    this.terrainSegments = 512; // source heightmap resolution (for erosion quality)
    this.terrain = VolumetricTerrain.fromNoise(gl, this.terrainSize, this.terrainSegments);

    // Water plane (ocean + rivers)
    this.waterMesh = MeshBuilder.createWaterPlane(gl, this.terrain, this.waterLevel);

    // Instanced meshes
    this.maxCubes = 500;
    this.maxSpheres = 500;
    this.maxCylinders = 60000;
    this.maxCones = 150000;
    this.maxOctRings = 100;
    this.cubeMesh = MeshBuilder.createCube(gl, this.maxCubes);
    this.sphereMesh = MeshBuilder.createSphere(gl, 12, 16, this.maxSpheres);
    this.cylinderMesh = MeshBuilder.createCylinder(gl, 8, this.maxCylinders);
    this.coneMesh = MeshBuilder.createCone(gl, 8, this.maxCones);
    this.octRingMesh = MeshBuilder.createOctRing(gl, this.maxOctRings);

    // Pre-allocate model matrix
    this._modelMat = mat4.create();
    this._scaleMat = mat4.create();
    this._scaleVec = new Float32Array(3);

    // Track previous camera cell to detect when visible set changes
    this._prevCamCellX = -9999;
    this._prevCamCellZ = -9999;

    // Skip tree population on initial load for faster startup.
    // Trees get populated on rebuild() or loadFromMap().
    this._buildSpatialGrid();
  }

  // Load terrain from exported map data
  loadFromMap(mapData) {
    this.entities = [];
    this._prevCamCellX = -9999;
    this._prevCamCellZ = -9999;
    this.terrain = VolumetricTerrain.fromMapData(this.gl, mapData);
    this.waterMesh = MeshBuilder.createWaterPlane(this.gl, this.terrain, this.waterLevel);
    this._populateWorld();
  }

  // Rebuild terrain mesh from current density field (for dev mode editing)
  rebuildTerrainMesh() {
    const gl = this.gl;
    this.terrain.buildHeightMapMesh(gl);
    this.waterMesh = MeshBuilder.createWaterPlane(gl, this.terrain, this.waterLevel);
  }

  rebuild(noiseSeed, heightScale) {
    const gl = this.gl;
    this._rebuilding = true;

    // Worker generates the high-res heightmap (with erosion), then we convert to volumetric
    MeshBuilder.createHeightMapAsync(this.terrainSize, this.terrainSegments, noiseSeed, heightScale || 1.0)
      .then((heightMap) => {
        this.entities = [];
        this._prevCamCellX = -9999;
        this._prevCamCellZ = -9999;
        this.terrain = VolumetricTerrain.fromHeightMap(gl, heightMap, this.terrainSize, this.terrainSegments);
        this.waterMesh = MeshBuilder.createWaterPlane(gl, this.terrain, this.waterLevel);
        this._populateWorld();
        this._rebuilding = false;
        if (this._onRebuildComplete) this._onRebuildComplete();
      });
  }

  _buildSpatialGrid() {
    const half = this.terrainSize / 2;
    const cellSize = this._gridCellSize;
    const cols = Math.ceil(this.terrainSize / cellSize);
    const rows = cols;
    this._gridCols = cols;
    this._gridRows = rows;
    this._gridHalf = half;

    // Create flat array of arrays
    const grid = new Array(cols * rows);
    for (let i = 0; i < grid.length; i++) grid[i] = [];
    this._grid = grid;

    // Insert all entities into their cells
    for (let i = 0; i < this.entities.length; i++) {
      const e = this.entities[i];
      const cx = Math.floor((e.x + half) / cellSize);
      const cz = Math.floor((e.z + half) / cellSize);
      if (cx >= 0 && cx < cols && cz >= 0 && cz < rows) {
        grid[cz * cols + cx].push(e);
      }
    }
  }

  _populateWorld() {
    const half = this.terrainSize / 2 - 10;

    // Seed RNG for consistent tree placement
    let treeSeed = 777;
    function tRand() {
      treeSeed = (treeSeed * 16807 + 0) % 2147483647;
      return treeSeed / 2147483647;
    }

    // Use pre-computed slope map from terrain generation
    const t = this.terrain;
    const seg = t.segments, s1 = t.gridX || (seg + 1);

    const getSlope = (x, z) => {
      const gx = ((x + half + 10) / t.size) * seg;
      const gz = ((z + half + 10) / t.size) * seg;
      const ix = Math.floor(gx), iz = Math.floor(gz);
      if (ix < 1 || ix >= seg - 1 || iz < 1 || iz >= seg - 1) return 99;
      return t.slopeMap[iz * s1 + ix];
    };

    const clearingSeed = 12345;
    function clearingNoise(x, z) {
      let n = Math.sin(x * 0.03 + clearingSeed) * 43758.5453;
      n += Math.sin(z * 0.03 + clearingSeed * 1.7) * 22578.1459;
      n += Math.sin((x + z) * 0.02 + clearingSeed * 0.3) * 31415.9265;
      return (Math.sin(n) + 1) * 0.5;
    }

    const spacing = 0.8;
    const gridCount = Math.floor((half * 2) / spacing);

    for (let gx = 0; gx < gridCount; gx++) {
      for (let gz = 0; gz < gridCount; gz++) {
        const tx = -half + gx * spacing + (tRand() - 0.5) * spacing * 0.8;
        const tz = -half + gz * spacing + (tRand() - 0.5) * spacing * 0.8;
        const th = this.getHeight(tx, tz);

        if (th < this.waterLevel + 1.5) continue;
        if (th > 75) continue;
        if (getSlope(tx, tz) > 0.6) continue;

        const cv = clearingNoise(tx, tz);
        if (cv < 0.3) continue;

        if (tRand() < 0.1) continue;

        const sizeVar = 0.7 + tRand() * 0.5;
        const trunkW = 0.15 * sizeVar;
        const trunkH = 0.7 * sizeVar;
        const canopyW = 0.7 * sizeVar;
        const canopyH = 0.9 * sizeVar;

        const snowLine = 20;
        const snowFull = 35;
        const snowT = Math.max(0, Math.min(1, (th - snowLine) / (snowFull - snowLine)));

        const trunkR = 0.25 + tRand() * 0.06;
        const trunkG = 0.14 + tRand() * 0.04;
        const trunkB = 0.06;
        const trunk = new Entity('cylinder', tx, th, tz,
          trunkW, trunkH, trunkW,
          trunkR + (0.85 - trunkR) * snowT,
          trunkG + (0.87 - trunkG) * snowT,
          trunkB + (0.92 - trunkB) * snowT);
        trunk.tag = 'tree';
        this.entities.push(trunk);

        const numCones = tRand() < 0.4 ? 3 : 2;
        const baseCanopyY = th + trunkH;

        for (let ci = 0; ci < numCones; ci++) {
          const layerScale = 1.0 - (ci / numCones) * 0.35;
          const cw = canopyW * layerScale;
          const ch = canopyH * layerScale;
          const cy = baseCanopyY + ci * canopyH * 0.5;

          const tiltX = (tRand() - 0.5) * 0.18;
          const tiltZ = (tRand() - 0.5) * 0.18;

          const canR = 0.05 + tRand() * 0.08;
          const canG = 0.18 + tRand() * 0.12;
          const canB = 0.03 + tRand() * 0.04;
          const canopy = new Entity('cone', tx, cy, tz, cw, ch, cw,
            canR + (0.88 - canR) * snowT,
            canG + (0.90 - canG) * snowT,
            canB + (0.95 - canB) * snowT);
          canopy.rx = tiltX;
          canopy.rz = tiltZ;
          canopy.tag = 'tree';
          this.entities.push(canopy);
        }
      }
    }

    this._buildSpatialGrid();
  }

  findHighestPoint() {
    return this.terrain.findHighestPoint();
  }

  getHeight(x, z) {
    const t = this.terrain;
    const s = t.size, seg = t.segments;
    const half = s / 2;
    const s1 = t.gridX || (seg + 1);

    const gx = ((x + half) / s) * seg;
    const gz = ((z + half) / s) * seg;

    const ix = Math.floor(gx);
    const iz = Math.floor(gz);

    if (ix < 0 || ix >= seg || iz < 0 || iz >= seg) return 0;

    const fx = gx - ix;
    const fz = gz - iz;

    const h00 = t.heightMap[iz * s1 + ix];
    const h10 = t.heightMap[iz * s1 + ix + 1];
    const h01 = t.heightMap[(iz + 1) * s1 + ix];
    const h11 = t.heightMap[(iz + 1) * s1 + ix + 1];

    return h00 * (1-fx)*(1-fz) + h10 * fx*(1-fz) + h01 * (1-fx)*fz + h11 * fx*fz;
  }

  // 3D-aware height: finds the ground below the player's current Y
  getHeight3D(x, y, z) {
    if (this.terrain.getHeightBelow) {
      return this.terrain.getHeightBelow(x, z, y);
    }
    return this.getHeight(x, z);
  }

  getWaterSurface(x, z) {
    const t = this.terrain;
    const s = t.size, seg = t.segments;
    const half = s / 2;
    const s1 = t.gridX || (seg + 1);
    const gx = ((x + half) / s) * seg;
    const gz = ((z + half) / s) * seg;
    const ix = Math.floor(gx), iz = Math.floor(gz);
    if (ix < 0 || ix >= seg || iz < 0 || iz >= seg) return this.waterLevel;
    const i = iz * s1 + ix;
    const rw = t.riverWaterLevel[i];
    return rw > -999 ? Math.max(rw, this.waterLevel) : this.waterLevel;
  }

  // Extract 6 frustum planes from view-projection matrix (column-major / glMatrix)
  _extractFrustumPlanes(viewMatrix, projMatrix) {
    const m = mat4.create();
    mat4.multiply(m, projMatrix, viewMatrix);
    const p = this._frustumPlanes || (this._frustumPlanes = new Float32Array(24));
    // Column-major: row i = m[i], m[i+4], m[i+8], m[i+12]
    // Left/Right (row 3 +/- row 0), Bottom/Top (row 3 +/- row 1), Near/Far (row 3 +/- row 2)
    const rows = [0, 0, 1, 1, 2, 2];
    const signs = [1, -1, 1, -1, 1, -1];
    for (let i = 0; i < 6; i++) {
      const r = rows[i], s = signs[i];
      const off = i * 4;
      p[off]     = m[3]  + s * m[r];
      p[off + 1] = m[7]  + s * m[r + 4];
      p[off + 2] = m[11] + s * m[r + 8];
      p[off + 3] = m[15] + s * m[r + 12];
      const len = Math.sqrt(p[off] * p[off] + p[off+1] * p[off+1] + p[off+2] * p[off+2]) || 1;
      p[off] /= len; p[off+1] /= len; p[off+2] /= len; p[off+3] /= len;
    }
  }

  // Test point against frustum (with radius for bounding sphere)
  _inFrustum(x, y, z, radius) {
    const p = this._frustumPlanes;
    if (!p) return true;
    for (let i = 0; i < 6; i++) {
      const off = i * 4;
      if (p[off] * x + p[off+1] * y + p[off+2] * z + p[off+3] < -radius) return false;
    }
    return true;
  }

  updateInstances(camPos, frustumFar, viewMatrix, projMatrix) {
    if (!this._grid) return { cubeCount: 0, sphereCount: 0, cylCount: 0, coneCount: 0, octRingCount: 0 };

    // Update frustum planes if matrices provided
    if (viewMatrix && projMatrix) {
      this._extractFrustumPlanes(viewMatrix, projMatrix);
    }

    const gl = this.gl;
    let cubeCount = 0, sphereCount = 0, cylCount = 0, coneCount = 0, octRingCount = 0;
    const cd = this.cubeMesh.instanceData;
    const sd = this.sphereMesh.instanceData;
    const cyld = this.cylinderMesh.instanceData;
    const cond = this.coneMesh.instanceData;
    const ord = this.octRingMesh.instanceData;

    const cullDist2 = frustumFar * frustumFar;
    const treeCullDist2 = this.treeCullDist * this.treeCullDist;
    // Tree LOD: beyond half cull distance, show only 1 cone per tree
    const treeLodDist2 = treeCullDist2 * 0.25;
    const maxCullDist = Math.max(frustumFar, this.treeCullDist);

    // Use spatial grid: only visit cells within culling range
    const cellSize = this._gridCellSize;
    const cols = this._gridCols;
    const rows = this._gridRows;
    const half = this._gridHalf;
    const grid = this._grid;

    const camCX = Math.floor((camPos[0] + half) / cellSize);
    const camCZ = Math.floor((camPos[2] + half) / cellSize);
    const cellRadius = Math.ceil(maxCullDist / cellSize);

    const minCX = Math.max(0, camCX - cellRadius);
    const maxCX = Math.min(cols - 1, camCX + cellRadius);
    const minCZ = Math.max(0, camCZ - cellRadius);
    const maxCZ = Math.min(rows - 1, camCZ + cellRadius);

    for (let cz = minCZ; cz <= maxCZ; cz++) {
      for (let cx = minCX; cx <= maxCX; cx++) {
        // Frustum cull entire grid cell (treat as bounding sphere at cell center)
        if (viewMatrix && projMatrix) {
          const cellCX = (cx + 0.5) * cellSize - half;
          const cellCZ = (cz + 0.5) * cellSize - half;
          const cellCY = camPos[1]; // approximate Y at camera height
          if (!this._inFrustum(cellCX, cellCY, cellCZ, cellSize * 1.5)) continue;
        }

        const cell = grid[cz * cols + cx];
        for (let i = 0; i < cell.length; i++) {
          const e = cell[i];
          if (!e.active) continue;

          const dx = e.x - camPos[0], dz = e.z - camPos[2];
          const dist2 = dx * dx + dz * dz;
          const isTree = e.tag === 'tree';
          const maxDist2 = isTree ? treeCullDist2 : cullDist2;
          if (dist2 > maxDist2) continue;

          // Tree LOD: at distance, only render 1 cone per tree (skip every other cone)
          if (isTree && e.type === 'cone' && dist2 > treeLodDist2 && (coneCount & 1)) continue;

          let data, count, max;
          if (e.type === 'cube') { data = cd; count = cubeCount; max = this.maxCubes; }
          else if (e.type === 'sphere') { data = sd; count = sphereCount; max = this.maxSpheres; }
          else if (e.type === 'cylinder') { data = cyld; count = cylCount; max = this.maxCylinders; }
          else if (e.type === 'cone') { data = cond; count = coneCount; max = this.maxCones; }
          else if (e.type === 'octring') { data = ord; count = octRingCount; max = this.maxOctRings; }
          else continue;

          if (count >= max) continue;

          const off = count * 19;
          if (e.rx !== 0 || e.ry !== 0 || e.rz !== 0) {
            // R = Ry * Rz * Rx, then model = R * S
            const ca = Math.cos(e.rx), sa = Math.sin(e.rx);
            const cb = Math.cos(e.rz), sb = Math.sin(e.rz);
            const cy2 = Math.cos(e.ry), sy2 = Math.sin(e.ry);
            // Full rotation matrix Ry * Rz * Rx:
            const m00 = cy2 * cb;
            const m01 = -cy2 * sb * ca + sy2 * sa;
            const m02 = cy2 * sb * sa + sy2 * ca;
            const m10 = sb;
            const m11 = cb * ca;
            const m12 = -cb * sa;
            const m20 = -sy2 * cb;
            const m21 = sy2 * sb * ca + cy2 * sa;
            const m22 = -sy2 * sb * sa + cy2 * ca;
            // Columns = rotation * scale
            data[off]     = e.sx * m00; data[off+1]  = e.sx * m10; data[off+2]  = e.sx * m20; data[off+3]  = 0;
            data[off+4]   = e.sy * m01; data[off+5]  = e.sy * m11; data[off+6]  = e.sy * m21; data[off+7]  = 0;
            data[off+8]   = e.sz * m02; data[off+9]  = e.sz * m12; data[off+10] = e.sz * m22; data[off+11] = 0;
          } else {
            data[off]     = e.sx; data[off+1]  = 0;    data[off+2]  = 0;    data[off+3]  = 0;
            data[off+4]   = 0;    data[off+5]  = e.sy; data[off+6]  = 0;    data[off+7]  = 0;
            data[off+8]   = 0;    data[off+9]  = 0;    data[off+10] = e.sz; data[off+11] = 0;
          }
          data[off+12]  = e.x;  data[off+13] = e.y;  data[off+14] = e.z;  data[off+15] = 1;
          data[off+16]  = e.r;  data[off+17] = e.g;  data[off+18] = e.b;

          if (e.type === 'cube') cubeCount++;
          else if (e.type === 'sphere') sphereCount++;
          else if (e.type === 'cylinder') cylCount++;
          else if (e.type === 'cone') coneCount++;
          else if (e.type === 'octring') octRingCount++;
        }
      }
    }

    if (cubeCount > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.cubeMesh.instanceBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, cd, 0, cubeCount * 19);
    }
    if (sphereCount > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.sphereMesh.instanceBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, sd, 0, sphereCount * 19);
    }
    if (cylCount > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.cylinderMesh.instanceBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, cyld, 0, cylCount * 19);
    }
    if (coneCount > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.coneMesh.instanceBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, cond, 0, coneCount * 19);
    }
    if (octRingCount > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.octRingMesh.instanceBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, ord, 0, octRingCount * 19);
    }

    return { cubeCount, sphereCount, cylCount, coneCount, octRingCount };
  }
}
