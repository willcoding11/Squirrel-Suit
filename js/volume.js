// ============================================================
//  VOLUMETRIC TERRAIN — 3D density field + naive surface nets
// ============================================================
class VolumetricTerrain {
  constructor(size, voxelSize, yMin, yMax) {
    this.size = size;
    this.voxelSize = voxelSize;
    this.yMin = yMin;
    this.yMax = yMax;

    // Grid dimensions (number of sample points per axis)
    this.gridX = Math.floor(size / voxelSize) + 1;
    this.gridZ = Math.floor(size / voxelSize) + 1;
    this.gridY = Math.floor((yMax - yMin) / voxelSize) + 1;

    // 3D density field: positive = solid, negative = air
    this.density = new Float32Array(this.gridX * this.gridY * this.gridZ);

    // GPU mesh — compatible with renderer.drawMesh / drawShadowMesh
    this.vao = null;
    this.indexCount = 0;
    this.vertexCount = 0;

    // 2D compatibility layer (scene.getHeight, tree placement, water)
    this.segments = this.gridX - 1;
    const hmLen = this.gridX * this.gridZ;
    this.heightMap = new Float32Array(hmLen);
    this.slopeMap = new Float32Array(hmLen);
    this.riverWaterLevel = new Float32Array(hmLen);
    this.riverWaterLevel.fill(-999);

    // GL buffer handles for re-upload
    this._posBuf = null;
    this._normBuf = null;
    this._colBuf = null;
    this._idxBuf = null;

    // Original high-res heightmap (stored for fast renderer)
    this._srcHeightMap = null;
    this._srcSegments = 0;
    this._srcSize = 0;
  }

  // ---- Index helpers ----
  dIdx(ix, iy, iz) {
    return ix + iy * this.gridX + iz * this.gridX * this.gridY;
  }

  // ---- Static constructors ----

  // Build from a pre-computed 2D heightmap (e.g. from erosion worker)
  static fromHeightMap(gl, heightMap, srcSize, srcSegments) {
    const voxelSize = 5;
    // Find actual max height so the density grid covers the full range
    let maxH = 0;
    for (let i = 0; i < heightMap.length; i++) {
      if (heightMap[i] > maxH) maxH = heightMap[i];
    }
    const yMax = Math.max(375, Math.ceil((maxH + 50) / voxelSize) * voxelSize);
    const vt = new VolumetricTerrain(srcSize, voxelSize, -25, yMax);
    // Store original high-res heightmap for fast renderer
    vt._srcHeightMap = new Float32Array(heightMap);
    vt._srcSegments = srcSegments;
    vt._srcSize = srcSize;
    vt._fillFromHeightMap(heightMap, srcSize, srcSegments);
    vt._flattenPeak();
    vt._updateHeightMapFull();
    vt._updateSlopeMap();
    vt.buildHeightMapMesh(gl);
    return vt;
  }

  // Build from exported map data (density field JSON)
  static fromMapData(gl, mapData) {
    const vt = new VolumetricTerrain(mapData.terrainSize, mapData.voxelSize, mapData.yMin, mapData.yMax);
    vt.density.set(new Float32Array(mapData.density));
    vt._updateHeightMapFull();
    vt._updateSlopeMap();
    vt.buildHeightMapMesh(gl);
    return vt;
  }

  // Synchronous: generate heightmap on main thread, then convert
  static fromNoise(gl, size, segments) {
    const heightMap = MeshBuilder._generateHeightMap(size, segments);
    return VolumetricTerrain.fromHeightMap(gl, heightMap, size, segments);
  }

  // ---- Density generation ----

  _fillFromHeightMap(srcHM, srcSize, srcSeg) {
    const { gridX, gridY, gridZ, density, voxelSize, yMin, size } = this;
    const half = size / 2;
    const srcHalf = srcSize / 2;
    const srcS1 = srcSeg + 1;

    for (let iz = 0; iz < gridZ; iz++) {
      for (let ix = 0; ix < gridX; ix++) {
        const wx = -half + ix * voxelSize;
        const wz = -half + iz * voxelSize;

        // Bilinear sample from source heightmap
        const gx = ((wx + srcHalf) / srcSize) * srcSeg;
        const gz = ((wz + srcHalf) / srcSize) * srcSeg;
        const sx = Math.floor(gx), sz = Math.floor(gz);
        const fx = gx - sx, fz = gz - sz;

        let surfH;
        if (sx < 0 || sx >= srcSeg || sz < 0 || sz >= srcSeg) {
          surfH = -20;
        } else {
          const i00 = sz * srcS1 + sx;
          const h00 = srcHM[i00];
          const h10 = srcHM[i00 + 1];
          const h01 = srcHM[i00 + srcS1];
          const h11 = srcHM[i00 + srcS1 + 1];
          surfH = h00 * (1 - fx) * (1 - fz) + h10 * fx * (1 - fz)
                + h01 * (1 - fx) * fz + h11 * fx * fz;
        }

        // Fill density column: positive below surface, negative above
        for (let iy = 0; iy < gridY; iy++) {
          const wy = yMin + iy * voxelSize;
          density[this.dIdx(ix, iy, iz)] = surfH - wy;
        }
      }
    }
  }

  _flattenPeak() {
    const { gridX, gridZ, gridY, density, voxelSize, yMin } = this;

    // Find highest column
    let maxH = -Infinity, peakIX = 0, peakIZ = 0;
    for (let iz = 0; iz < gridZ; iz++) {
      for (let ix = 0; ix < gridX; ix++) {
        const h = this._columnHeight(ix, iz);
        if (h > maxH) { maxH = h; peakIX = ix; peakIZ = iz; }
      }
    }

    const flatR = 0;  // no fully flat area
    const blendR = 1; // minimal blend radius
    for (let iz = peakIZ - blendR; iz <= peakIZ + blendR; iz++) {
      for (let ix = peakIX - blendR; ix <= peakIX + blendR; ix++) {
        if (ix < 0 || ix >= gridX || iz < 0 || iz >= gridZ) continue;
        const dx = ix - peakIX, dz = iz - peakIZ;
        const dist = Math.sqrt(dx * dx + dz * dz);
        if (dist > blendR) continue;

        const origH = this._columnHeight(ix, iz);
        let targetH;
        if (dist < flatR) {
          targetH = maxH;
        } else {
          const t = (dist - flatR) / (blendR - flatR);
          const s = t * t * (3 - 2 * t); // smoothstep
          targetH = maxH * (1 - s) + origH * s;
        }

        // Overwrite density column
        for (let iy = 0; iy < gridY; iy++) {
          const wy = yMin + iy * voxelSize;
          density[this.dIdx(ix, iy, iz)] = targetH - wy;
        }
      }
    }
  }

  // ---- Height queries ----

  _columnHeight(ix, iz) {
    const { gridY, density } = this;
    for (let iy = gridY - 1; iy >= 0; iy--) {
      const d = density[this.dIdx(ix, iy, iz)];
      if (d > 0) {
        if (iy < gridY - 1) {
          const dAbove = density[this.dIdx(ix, iy + 1, iz)];
          const t = d / (d - dAbove);
          return this.yMin + (iy + t) * this.voxelSize;
        }
        return this.yMin + iy * this.voxelSize;
      }
    }
    return this.yMin;
  }

  _updateHeightMapFull() {
    const { gridX, gridZ, heightMap } = this;
    for (let iz = 0; iz < gridZ; iz++) {
      for (let ix = 0; ix < gridX; ix++) {
        heightMap[iz * gridX + ix] = this._columnHeight(ix, iz);
      }
    }
  }

  _updateHeightMapRegion(minX, maxX, minZ, maxZ) {
    const { gridX, gridZ, heightMap } = this;
    for (let iz = Math.max(0, minZ); iz <= Math.min(gridZ - 1, maxZ); iz++) {
      for (let ix = Math.max(0, minX); ix <= Math.min(gridX - 1, maxX); ix++) {
        heightMap[iz * gridX + ix] = this._columnHeight(ix, iz);
      }
    }
  }

  _updateSlopeMap() {
    const { gridX, gridZ, heightMap, slopeMap, voxelSize } = this;
    const step = voxelSize;
    for (let iz = 0; iz < gridZ; iz++) {
      for (let ix = 0; ix < gridX; ix++) {
        const i = iz * gridX + ix;
        const hL = ix > 0 ? heightMap[i - 1] : heightMap[i];
        const hR = ix < gridX - 1 ? heightMap[i + 1] : heightMap[i];
        const hD = iz > 0 ? heightMap[i - gridX] : heightMap[i];
        const hU = iz < gridZ - 1 ? heightMap[i + gridX] : heightMap[i];
        const ddx = (hR - hL) / (2 * step);
        const ddz = (hU - hD) / (2 * step);
        slopeMap[i] = Math.sqrt(ddx * ddx + ddz * ddz);
      }
    }
  }

  findHighestPoint() {
    const { gridX, gridZ, heightMap, voxelSize, size } = this;
    const half = size / 2;
    let maxH = -Infinity, bestX = 0, bestZ = 0;
    for (let iz = 0; iz < gridZ; iz++) {
      for (let ix = 0; ix < gridX; ix++) {
        const h = heightMap[iz * gridX + ix];
        if (h > maxH) {
          maxH = h;
          bestX = -half + ix * voxelSize;
          bestZ = -half + iz * voxelSize;
        }
      }
    }
    return { x: bestX, y: maxH, z: bestZ };
  }

  // ---- 3D collision query ----

  // Sample density at a world position (trilinear interpolation)
  // Returns positive if inside solid, negative if in air
  sampleDensity(wx, wy, wz) {
    const { gridX, gridY, gridZ, density, voxelSize, yMin, size } = this;
    const half = size / 2;

    const gx = (wx + half) / voxelSize;
    const gy = (wy - yMin) / voxelSize;
    const gz = (wz + half) / voxelSize;

    const ix = Math.floor(gx), iy = Math.floor(gy), iz = Math.floor(gz);
    if (ix < 0 || ix >= gridX - 1 || iy < 0 || iy >= gridY - 1 || iz < 0 || iz >= gridZ - 1) {
      return wy < yMin ? 1 : -1; // below grid = solid, above = air
    }

    const fx = gx - ix, fy = gy - iy, fz = gz - iz;
    const strideY = gridX;
    const strideZ = gridX * gridY;
    const i = ix + iy * strideY + iz * strideZ;

    // Trilinear interpolation
    const d000 = density[i];
    const d100 = density[i + 1];
    const d010 = density[i + strideY];
    const d110 = density[i + strideY + 1];
    const d001 = density[i + strideZ];
    const d101 = density[i + strideZ + 1];
    const d011 = density[i + strideZ + strideY];
    const d111 = density[i + strideZ + strideY + 1];

    const c00 = d000 * (1 - fx) + d100 * fx;
    const c10 = d010 * (1 - fx) + d110 * fx;
    const c01 = d001 * (1 - fx) + d101 * fx;
    const c11 = d011 * (1 - fx) + d111 * fx;
    const c0 = c00 * (1 - fy) + c10 * fy;
    const c1 = c01 * (1 - fy) + c11 * fy;
    return c0 * (1 - fz) + c1 * fz;
  }

  // Get the ground height at (x,z) considering the player's current Y position
  // Scans downward from playerY to find the first solid surface below
  getHeightBelow(wx, wz, playerY) {
    const { gridX, gridY, gridZ, density, voxelSize, yMin, size } = this;
    const half = size / 2;

    // Convert to grid coords
    const gx = (wx + half) / voxelSize;
    const gz = (wz + half) / voxelSize;
    const ix = Math.floor(gx), iz = Math.floor(gz);
    if (ix < 0 || ix >= gridX - 1 || iz < 0 || iz >= gridZ - 1) return 0;
    const fx = gx - ix, fz = gz - iz;

    // Scan Y from player position downward
    const startIY = Math.min(gridY - 2, Math.floor((playerY - yMin) / voxelSize));
    for (let iy = startIY; iy >= 0; iy--) {
      const wy = yMin + iy * voxelSize;
      const wyNext = wy + voxelSize;

      // Sample density at 4 XZ corners at this Y and Y+1
      const s1 = gridX;
      const sZ = gridX * gridY;
      const base0 = ix + iy * s1 + iz * sZ;
      const base1 = base0 + s1; // iy+1

      // Bilinear at iy
      const d0_00 = density[base0];
      const d0_10 = density[base0 + 1];
      const d0_01 = density[base0 + sZ];
      const d0_11 = density[base0 + sZ + 1];
      const dBot = d0_00 * (1-fx)*(1-fz) + d0_10 * fx*(1-fz) + d0_01 * (1-fx)*fz + d0_11 * fx*fz;

      // Bilinear at iy+1
      const d1_00 = density[base1];
      const d1_10 = density[base1 + 1];
      const d1_01 = density[base1 + sZ];
      const d1_11 = density[base1 + sZ + 1];
      const dTop = d1_00 * (1-fx)*(1-fz) + d1_10 * fx*(1-fz) + d1_01 * (1-fx)*fz + d1_11 * fx*fz;

      // If bottom is solid and top is air (or we're inside solid going up to air)
      if (dBot > 0 && dTop <= 0) {
        // Interpolate exact crossing height
        const t = dBot / (dBot - dTop);
        return wy + t * voxelSize;
      }
      // If both are solid, keep going down to find the top of this solid region
      if (dBot > 0 && dTop > 0) {
        // Check if the cell above (iy+1 to iy+2) transitions to air
        if (iy + 2 < gridY) {
          const base2 = base1 + s1;
          const d2_00 = density[base2];
          const d2_10 = density[base2 + 1];
          const d2_01 = density[base2 + sZ];
          const d2_11 = density[base2 + sZ + 1];
          const dAbove = d2_00 * (1-fx)*(1-fz) + d2_10 * fx*(1-fz) + d2_01 * (1-fx)*fz + d2_11 * fx*fz;
          if (dAbove <= 0) {
            const t2 = dTop / (dTop - dAbove);
            return wyNext + t2 * voxelSize;
          }
        }
        // Solid extends further up — the player is inside solid, return this level
        return wyNext;
      }
    }
    return yMin;
  }

  // ---- CSG sphere editing ----

  editSphere(cx, cy, cz, radius, add) {
    const { gridX, gridY, gridZ, density, voxelSize, yMin, size } = this;
    const half = size / 2;

    // Affected grid region (with padding)
    const gr = radius / voxelSize + 2;
    const gcx = (cx + half) / voxelSize;
    const gcy = (cy - yMin) / voxelSize;
    const gcz = (cz + half) / voxelSize;

    const minX = Math.max(0, Math.floor(gcx - gr));
    const maxX = Math.min(gridX - 1, Math.ceil(gcx + gr));
    const minY = Math.max(0, Math.floor(gcy - gr));
    const maxY = Math.min(gridY - 1, Math.ceil(gcy + gr));
    const minZ = Math.max(0, Math.floor(gcz - gr));
    const maxZ = Math.min(gridZ - 1, Math.ceil(gcz + gr));

    for (let iz = minZ; iz <= maxZ; iz++) {
      for (let iy = minY; iy <= maxY; iy++) {
        for (let ix = minX; ix <= maxX; ix++) {
          const wx = -half + ix * voxelSize;
          const wy = yMin + iy * voxelSize;
          const wz = -half + iz * voxelSize;

          const dx = wx - cx, dy = wy - cy, dz = wz - cz;
          const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
          const sphereD = radius - dist; // positive inside sphere

          const idx = this.dIdx(ix, iy, iz);
          if (add) {
            density[idx] = Math.max(density[idx], sphereD);
          } else {
            density[idx] = Math.min(density[idx], -sphereD);
          }
        }
      }
    }

    this._updateHeightMapRegion(minX, maxX, minZ, maxZ);
  }

  _uploadMesh(gl, positions, normals, colors, indices, vertCount) {
    const posArr = new Float32Array(positions);
    const normArr = new Float32Array(normals);
    const colArr = new Float32Array(colors);
    const idxArr = new Uint32Array(indices);

    // Clean up previous buffers
    if (this.vao) {
      gl.deleteVertexArray(this.vao);
      if (this._posBuf) gl.deleteBuffer(this._posBuf);
      if (this._normBuf) gl.deleteBuffer(this._normBuf);
      if (this._colBuf) gl.deleteBuffer(this._colBuf);
      if (this._idxBuf) gl.deleteBuffer(this._idxBuf);
    }

    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);

    // Position — location 0
    this._posBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this._posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, posArr, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

    // Normal — location 1
    this._normBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this._normBuf);
    gl.bufferData(gl.ARRAY_BUFFER, normArr, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);

    // Color — location 2
    this._colBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this._colBuf);
    gl.bufferData(gl.ARRAY_BUFFER, colArr, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 0, 0);

    // Index buffer
    this._idxBuf = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this._idxBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idxArr, gl.DYNAMIC_DRAW);

    gl.bindVertexArray(null);

    this.vertexCount = vertCount;
    this.indexCount = idxArr.length;
  }

  // ---- Fast heightmap mesh (2D grid — no surface nets) ----

  buildHeightMapMesh(gl) {
    // Use original high-res heightmap if available, otherwise fall back to voxel grid
    const useSrc = this._srcHeightMap && this._srcSegments > 0;
    const hm = useSrc ? this._srcHeightMap : this.heightMap;
    const segs = useSrc ? this._srcSegments : (this.gridX - 1);
    const hmSize = useSrc ? this._srcSize : this.size;
    const s1 = segs + 1;
    const half = hmSize / 2;
    const step = hmSize / segs;

    const vertCount = s1 * s1;
    const positions = new Float32Array(vertCount * 3);
    const normals = new Float32Array(vertCount * 3);
    const colors = new Float32Array(vertCount * 3);

    // Compute slope map for coloring
    const slopeMap = new Float32Array(vertCount);
    for (let z = 0; z <= segs; z++) {
      for (let x = 0; x <= segs; x++) {
        const i = z * s1 + x;
        const hL = x > 0 ? hm[i - 1] : hm[i];
        const hR = x < segs ? hm[i + 1] : hm[i];
        const hD = z > 0 ? hm[i - s1] : hm[i];
        const hU = z < segs ? hm[i + s1] : hm[i];
        const ddx = (hR - hL) / (2 * step);
        const ddz = (hU - hD) / (2 * step);
        slopeMap[i] = Math.sqrt(ddx * ddx + ddz * ddz);
      }
    }

    // Vertices
    let vi = 0;
    for (let iz = 0; iz <= segs; iz++) {
      for (let ix = 0; ix <= segs; ix++) {
        const idx = iz * s1 + ix;
        const wx = -half + ix * step;
        const wz = -half + iz * step;
        const h = hm[idx];

        positions[vi] = wx;
        positions[vi + 1] = h;
        positions[vi + 2] = wz;

        // Normal from height differences
        const hL = ix > 0 ? hm[idx - 1] : h;
        const hR = ix < segs ? hm[idx + 1] : h;
        const hD = iz > 0 ? hm[idx - s1] : h;
        const hU = iz < segs ? hm[idx + s1] : h;
        const nx = hL - hR;
        const ny = 2.0 * step;
        const nz = hD - hU;
        const len = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
        normals[vi] = nx * len;
        normals[vi + 1] = ny * len;
        normals[vi + 2] = nz * len;

        // Biome color
        const col = this._getColor(wx, h, wz, nx * len, ny * len, nz * len);
        colors[vi] = col[0];
        colors[vi + 1] = col[1];
        colors[vi + 2] = col[2];

        vi += 3;
      }
    }

    // Grid indices
    const idxCount = segs * segs * 6;
    const indices = new Uint32Array(idxCount);
    let ii = 0;
    for (let iz = 0; iz < segs; iz++) {
      for (let ix = 0; ix < segs; ix++) {
        const tl = iz * s1 + ix;
        const tr = tl + 1;
        const bl = tl + s1;
        const br = bl + 1;
        indices[ii++] = tl; indices[ii++] = bl; indices[ii++] = tr;
        indices[ii++] = tr; indices[ii++] = bl; indices[ii++] = br;
      }
    }

    this._uploadMesh(gl, positions, normals, colors, indices, vertCount);
  }

  // ---- Biome coloring (matches meshbuilder palette) ----

  _getColor(wx, wy, wz, nx, ny, nz) {
    // Compute slope as gradient magnitude (tangent of angle from vertical)
    // This matches the original meshbuilder's slopeMap-based coloring
    const absNy = Math.abs(ny);
    const slope = Math.sqrt(nx * nx + nz * nz) / Math.max(0.001, absNy);
    const flatness = 1 - Math.min(slope / 1.5, 1);

    // Noise for variation
    const n1 = Noise.simplex2(wx * 0.04, wz * 0.04) * 0.5 + 0.5;
    const n2 = Noise.simplex2(wx * 0.12 + 73, wz * 0.12 - 41) * 0.5 + 0.5;
    const n3 = Noise.simplex2(wx * 0.35 - 120, wz * 0.35 + 90) * 0.5 + 0.5;

    const ss = (e0, e1, x) => {
      const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
      return t * t * (3 - 2 * t);
    };
    const lerp3 = (a, b, t) => {
      t = Math.max(0, Math.min(1, t));
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    };

    // Palette (matches meshbuilder exactly)
    const C_seabed  = [0.12, 0.18, 0.14];
    const C_wetSand = [0.38, 0.34, 0.24];
    const C_sand    = [0.62, 0.56, 0.40];
    const C_grassL  = [0.18, 0.42, 0.10];
    const C_grassD  = [0.12, 0.34, 0.07];
    const C_meadow  = [0.24, 0.50, 0.12];
    const C_forest  = [0.08, 0.22, 0.05];
    const C_moss    = [0.12, 0.30, 0.08];
    const C_alpine  = [0.14, 0.26, 0.10];
    const C_dirt    = [0.28, 0.20, 0.11];
    const C_rockW   = [0.38, 0.35, 0.30];
    const C_rockC   = [0.32, 0.32, 0.34];
    const C_cliff   = [0.26, 0.25, 0.23];
    const C_snow    = [0.85, 0.87, 0.92];

    let col;

    if (wy < -1) {
      col = lerp3(C_seabed, C_wetSand, ss(-8, -1, wy));
    } else if (wy < 1.5) {
      const t = ss(-1, 1.5, wy);
      col = lerp3(C_wetSand, C_sand, t);
      const peb = n3 * 0.05 - 0.025;
      col = [col[0] + peb, col[1] + peb, col[2] + peb * 0.5];
    } else if (wy < 35) {
      const hf = ss(2, 35, wy);

      // FLAT: lush vegetation shifting with altitude
      let flatCol;
      if (wy < 6) {
        flatCol = lerp3(C_sand, C_grassL, ss(2.5, 6, wy));
      } else if (wy < 14) {
        const grassMix = lerp3(C_grassL, C_meadow, n1 * 0.7 + n2 * 0.3);
        flatCol = lerp3(grassMix, C_grassD, ss(8, 14, wy) * 0.5);
      } else if (wy < 22) {
        const forestMix = lerp3(C_grassD, C_forest, ss(14, 22, wy));
        flatCol = lerp3(forestMix, C_moss, n1 > 0.55 ? (n1 - 0.55) * 3 : 0);
      } else {
        const alpineMix = lerp3(C_forest, C_alpine, ss(22, 30, wy));
        flatCol = lerp3(alpineMix, C_dirt, ss(28, 35, wy) * 0.4);
      }

      // STEEP: rock/cliff shifting with altitude
      let steepCol;
      if (wy < 10) {
        steepCol = lerp3(C_dirt, C_rockW, ss(3, 10, wy));
      } else {
        const rockBlend = lerp3(C_rockW, C_rockC, n1 * 0.5 + hf * 0.5);
        steepCol = lerp3(rockBlend, C_cliff, ss(0.8, 1.5, slope));
      }

      // Blend: flatness drives the mix
      const vegAmt = ss(0.2, 0.7, flatness);
      col = lerp3(steepCol, flatCol, vegAmt);
    } else {
      // High altitude: rock + snow
      const snowH = ss(35, 50, wy);
      const rockBase = lerp3(C_rockW, C_rockC, n1 * 0.5 + snowH * 0.3);
      const steepRock = lerp3(rockBase, C_cliff, ss(0.5, 1.2, slope));
      const flatHigh = snowH > 0.3 ? lerp3(C_alpine, C_snow, ss(0.3, 0.7, snowH)) : C_alpine;
      const vegAmt = ss(0.15, 0.6, flatness);
      col = lerp3(steepRock, flatHigh, vegAmt);
    }

    // Micro noise variation
    const micro = n3 * 0.035 - 0.017;
    col[0] = Math.max(0, col[0] + micro);
    col[1] = Math.max(0, col[1] + micro * 0.8);
    col[2] = Math.max(0, col[2] + micro * 0.6);

    return col;
  }
}
