// ============================================================
//  MESH BUILDER
// ============================================================
class MeshBuilder {
  // Shared worker instance (created once, reused)
  static _terrainWorker = null;

  static _getWorker() {
    if (!MeshBuilder._terrainWorker) {
      MeshBuilder._terrainWorker = new Worker('js/terrain-worker.js');
    }
    return MeshBuilder._terrainWorker;
  }

  // Async terrain creation — runs erosion in a Web Worker
  static createTerrainAsync(gl, size, segments, noiseSeed, heightScale) {
    return new Promise((resolve) => {
      const worker = MeshBuilder._getWorker();
      worker.onmessage = (e) => {
        const heightMap = new Float32Array(e.data.heightMap);
        resolve(MeshBuilder._finalizeTerrain(gl, size, segments, heightMap));
      };
      worker.postMessage({ size, segments, noiseSeed, heightScale: heightScale || 1.0 });
    });
  }

  // Async heightmap-only (for volumetric terrain pipeline)
  static createHeightMapAsync(size, segments, noiseSeed, heightScale) {
    return new Promise((resolve) => {
      const worker = MeshBuilder._getWorker();
      worker.onmessage = (e) => {
        resolve(new Float32Array(e.data.heightMap));
      };
      worker.postMessage({ size, segments, noiseSeed, heightScale: heightScale || 1.0 });
    });
  }

  // Synchronous fallback (used for initial load)
  static createTerrain(gl, size, segments) {
    const heightMap = MeshBuilder._generateHeightMap(size, segments);
    return MeshBuilder._finalizeTerrain(gl, size, segments, heightMap);
  }

  // Heightmap generation (runs on main thread for sync path)
  static _generateHeightMap(size, segments) {
    const halfSize = size / 2;
    const step = size / segments;
    const s1 = segments + 1;
    const vertCount = s1 * s1;
    const heightMap = new Float32Array(vertCount);

    // ---- PASS 1: Generate base heightmap ----
    for (let z = 0; z <= segments; z++) {
      for (let x = 0; x <= segments; x++) {
        const i = z * s1 + x;
        const wx = -halfSize + x * step;
        const wz = -halfSize + z * step;

        const distNorm = Math.sqrt(wx * wx + wz * wz) / halfSize;
        const pyramidBase = Math.max(0, 1 - distNorm) * 60;

        let h = pyramidBase + Noise.fbm(wx * 0.004, wz * 0.004, 3, 2.0, 0.5) * 40;
        h += Noise.fbm(wx * 0.012, wz * 0.012, 5, 2.0, 0.5) * 15;

        const ridge1 = 1.0 - Math.abs(Noise.fbm(wx * 0.006 + 50, wz * 0.006, 5, 2.0, 0.5));
        h += ridge1 * ridge1 * ridge1 * 35;

        const ridge2 = 1.0 - Math.abs(Noise.fbm(wx * 0.008 - 30, wz * 0.008 + 70, 4, 2.0, 0.5));
        h += ridge2 * ridge2 * 12;

        h += Noise.fbm(wx * 0.04, wz * 0.04, 3, 2.0, 0.45) * 3;

        if (h > 5 && h < 25) {
          const terraceScale = 4.0;
          const terraced = Math.round(h / terraceScale) * terraceScale;
          h = h * 0.7 + terraced * 0.3;
        }

        const distFromCenter = Math.sqrt(wx * wx + wz * wz);
        if (distFromCenter < 25) {
          const t = distFromCenter / 25;
          h = h * t + 4 * (1 - t);
        }

        const edgeX = Math.abs(wx) / halfSize;
        const edgeZ = Math.abs(wz) / halfSize;
        const edgeDist = Math.max(edgeX, edgeZ);
        if (edgeDist > 0.2) {
          const t = (edgeDist - 0.2) / 0.8;
          const falloff = t * t * t;
          h = h * (1 - falloff) + (-20) * falloff;
        }

        heightMap[i] = h;
      }
    }

    // ---- PASS 2: Hydraulic erosion ----
    let erosionSeed = 12345;
    function eRand() {
      erosionSeed = (erosionSeed * 16807 + 0) % 2147483647;
      return erosionSeed / 2147483647;
    }

    function getHG(px, pz) {
      const gx = ((px + halfSize) / size) * segments;
      const gz = ((pz + halfSize) / size) * segments;
      const ix = Math.floor(gx), iz = Math.floor(gz);
      if (ix < 1 || ix >= segments - 1 || iz < 1 || iz >= segments - 1) return null;
      const fx = gx - ix, fz = gz - iz;
      const h00 = heightMap[iz * s1 + ix], h10 = heightMap[iz * s1 + ix + 1];
      const h01 = heightMap[(iz+1) * s1 + ix], h11 = heightMap[(iz+1) * s1 + ix + 1];
      return {
        height: h00*(1-fx)*(1-fz) + h10*fx*(1-fz) + h01*(1-fx)*fz + h11*fx*fz,
        gradX: (h10-h00)*(1-fz) + (h11-h01)*fz,
        gradZ: (h01-h00)*(1-fx) + (h11-h10)*fx,
        ix, iz, fx, fz
      };
    }

    const brushR = 3, brushIdx = [], brushWt = [];
    for (let dy = -brushR; dy <= brushR; dy++)
      for (let dx = -brushR; dx <= brushR; dx++) {
        const d = Math.sqrt(dx*dx+dy*dy);
        if (d <= brushR) { brushIdx.push([dx,dy]); brushWt.push(Math.max(0, brushR-d)); }
      }
    const bSum = brushWt.reduce((a,b)=>a+b,0);
    for (let i = 0; i < brushWt.length; i++) brushWt[i] /= bSum;

    for (let iter = 0; iter < 50000; iter++) {
      let px = (eRand()-0.5)*(size-20), pz = (eRand()-0.5)*(size-20);
      let dx = 0, dz = 0, spd = 1, w = 1, sed = 0;
      for (let life = 0; life < 80; life++) {
        const info = getHG(px, pz);
        if (!info) break;
        dx = dx*0.05 - info.gradX*0.95;
        dz = dz*0.05 - info.gradZ*0.95;
        const dl = Math.sqrt(dx*dx+dz*dz);
        if (dl < 0.0001) { const a=eRand()*6.28; dx=Math.cos(a); dz=Math.sin(a); }
        else { dx/=dl; dz/=dl; }
        const nx = px+dx*step, nz = pz+dz*step;
        const ni = getHG(nx, nz);
        if (!ni) break;
        const dH = ni.height - info.height;
        const cap = Math.max(-dH, 0.01)*spd*w*8;
        if (sed > cap || dH > 0) {
          const dep = dH > 0 ? Math.min(dH, sed) : (sed-cap)*0.02;
          sed -= dep;
          const ci = info.iz*s1+info.ix;
          heightMap[ci] += dep*(1-info.fx)*(1-info.fz);
          heightMap[ci+1] += dep*info.fx*(1-info.fz);
          heightMap[ci+s1] += dep*(1-info.fx)*info.fz;
          heightMap[ci+s1+1] += dep*info.fx*info.fz;
        } else {
          const ea = Math.min((cap-sed)*0.7, -dH);
          for (let b = 0; b < brushIdx.length; b++) {
            const bx = info.ix+brushIdx[b][0], bz = info.iz+brushIdx[b][1];
            if (bx<0||bx>segments||bz<0||bz>segments) continue;
            heightMap[bz*s1+bx] -= brushWt[b]*ea;
          }
          sed += ea;
        }
        spd = Math.sqrt(Math.max(0, spd*spd+dH*4));
        w *= 0.99;
        px = nx; pz = nz;
        if (w < 0.01) break;
      }
    }

    // ---- PASS 3: Thermal erosion ----
    for (let pass = 0; pass < 4; pass++) {
      for (let z = 1; z < segments; z++) {
        for (let x = 1; x < segments; x++) {
          const i = z * s1 + x;
          const h = heightMap[i];
          const nb = [i-1,i+1,i-s1,i+s1,i-s1-1,i-s1+1,i+s1-1,i+s1+1];
          let maxD = 0, maxI = -1;
          for (const ni of nb) { const d = h-heightMap[ni]; if (d > maxD) { maxD = d; maxI = ni; } }
          if (maxD > 0.5 && maxI >= 0) {
            const mv = (maxD - 0.5) * 0.5;
            heightMap[i] -= mv;
            heightMap[maxI] += mv;
          }
        }
      }
    }

    // ---- PASS 4: Flatten peak for spawn area ----
    let peakH = -Infinity, peakIdx = 0;
    for (let i = 0; i < vertCount; i++) {
      if (heightMap[i] > peakH) { peakH = heightMap[i]; peakIdx = i; }
    }
    const peakZ = Math.floor(peakIdx / s1);
    const peakX = peakIdx % s1;
    const flatRadius = 0.5;
    for (let z = peakZ - flatRadius * 2; z <= peakZ + flatRadius * 2; z++) {
      for (let x = peakX - flatRadius * 2; x <= peakX + flatRadius * 2; x++) {
        if (x < 0 || x > segments || z < 0 || z > segments) continue;
        const dx = x - peakX, dz = z - peakZ;
        const dist = Math.sqrt(dx * dx + dz * dz);
        if (dist < flatRadius) {
          heightMap[z * s1 + x] = peakH;
        } else if (dist < flatRadius * 2) {
          const t = (dist - flatRadius) / flatRadius;
          const smooth = t * t * (3 - 2 * t);
          heightMap[z * s1 + x] = peakH * (1 - smooth) + heightMap[z * s1 + x] * smooth;
        }
      }
    }

    return heightMap;
  }

  // Finalize terrain: slope map, coloring, normals, GPU upload
  static _finalizeTerrain(gl, size, segments, heightMap) {
    const halfSize = size / 2;
    const step = size / segments;
    const s1 = segments + 1;
    const vertCount = s1 * s1;
    const idxCount = segments * segments * 6;

    const positions = new Float32Array(vertCount * 3);
    const normals = new Float32Array(vertCount * 3);
    const colors = new Float32Array(vertCount * 3);
    const indices = new Uint32Array(idxCount);

    // River water level — no rivers, just ocean
    const riverWaterLevel = new Float32Array(vertCount);
    riverWaterLevel.fill(-999);

    // ---- PASS 4: Compute slope map ----
    const slopeMap = new Float32Array(vertCount);
    for (let z = 0; z <= segments; z++) {
      for (let x = 0; x <= segments; x++) {
        const i = z * s1 + x;
        const hL = x > 0 ? heightMap[i-1] : heightMap[i];
        const hR = x < segments ? heightMap[i+1] : heightMap[i];
        const hD = z > 0 ? heightMap[i-s1] : heightMap[i];
        const hU = z < segments ? heightMap[i+s1] : heightMap[i];
        const ddx = (hR-hL) / (2*step), ddz = (hU-hD) / (2*step);
        slopeMap[i] = Math.sqrt(ddx*ddx + ddz*ddz);
      }
    }

    // ---- PASS 5: Coloring ----
    function lerp3(a, b, t) {
      t = Math.max(0, Math.min(1, t));
      return [a[0]+(b[0]-a[0])*t, a[1]+(b[1]-a[1])*t, a[2]+(b[2]-a[2])*t];
    }
    function ss(e0, e1, x) {
      const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
      return t * t * (3 - 2 * t);
    }

    // Color palette
    const C_seabed    = [0.12, 0.18, 0.14];
    const C_wetSand   = [0.38, 0.34, 0.24];
    const C_sand      = [0.62, 0.56, 0.40];
    const C_grassL    = [0.18, 0.42, 0.10];
    const C_grassD    = [0.12, 0.34, 0.07];
    const C_meadow    = [0.24, 0.50, 0.12];
    const C_forest    = [0.08, 0.22, 0.05];
    const C_moss      = [0.12, 0.30, 0.08];
    const C_dirt      = [0.28, 0.20, 0.11];
    const C_mud       = [0.22, 0.17, 0.10];
    const C_rockW     = [0.38, 0.35, 0.30];
    const C_rockC     = [0.32, 0.32, 0.34];
    const C_cliff     = [0.26, 0.25, 0.23];
    const C_alpine    = [0.14, 0.26, 0.10];
    const C_snow      = [0.85, 0.87, 0.92];
    let vi = 0;
    for (let z = 0; z <= segments; z++) {
      for (let x = 0; x <= segments; x++) {
        const idx = z * s1 + x;
        const wx = -halfSize + x * step;
        const wz = -halfSize + z * step;
        const h = heightMap[idx];
        const slope = slopeMap[idx];

        positions[vi] = wx;
        positions[vi + 1] = h;
        positions[vi + 2] = wz;

        // Noise layers
        const n1 = Noise.simplex2(wx * 0.04, wz * 0.04) * 0.5 + 0.5;
        const n2 = Noise.simplex2(wx * 0.12 + 73, wz * 0.12 - 41) * 0.5 + 0.5;
        const n3 = Noise.simplex2(wx * 0.35 - 120, wz * 0.35 + 90) * 0.5 + 0.5;

        // Flatness: 0 = cliff, 1 = perfectly flat
        const flatness = 1 - Math.min(slope / 1.5, 1);

        let col;

        // Underwater seabed
        if (h < -1) {
          col = lerp3(C_seabed, C_wetSand, ss(-8, -1, h));
        }
        // Shore (just above water)
        else if (h < 1.5) {
          const t = ss(-1, 1.5, h);
          col = lerp3(C_wetSand, C_sand, t);
          const peb = n3 * 0.05 - 0.025;
          col = [col[0]+peb, col[1]+peb, col[2]+peb*0.5];
        }
        // ---- MAIN BIOMES: flatness drives vegetation vs rock ----
        else if (h < 35) {
          const hf = ss(2, 35, h);

          // FLAT SURFACE COLOR: lush vegetation that shifts with altitude
          let flatCol;
          if (h < 6) {
            flatCol = lerp3(C_sand, C_grassL, ss(2.5, 6, h));
          } else if (h < 14) {
            const grassMix = lerp3(C_grassL, C_meadow, n1 * 0.7 + n2 * 0.3);
            flatCol = lerp3(grassMix, C_grassD, ss(8, 14, h) * 0.5);
          } else if (h < 22) {
            const forestMix = lerp3(C_grassD, C_forest, ss(14, 22, h));
            flatCol = lerp3(forestMix, C_moss, n1 > 0.55 ? (n1-0.55)*3 : 0);
          } else {
            const alpineMix = lerp3(C_forest, C_alpine, ss(22, 30, h));
            flatCol = lerp3(alpineMix, C_dirt, ss(28, 35, h) * 0.4);
          }

          // STEEP SURFACE COLOR: rock/cliff that shifts with altitude
          let steepCol;
          if (h < 10) {
            steepCol = lerp3(C_dirt, C_rockW, ss(3, 10, h));
          } else {
            const rockBlend = lerp3(C_rockW, C_rockC, n1 * 0.5 + hf * 0.5);
            steepCol = lerp3(rockBlend, C_cliff, ss(0.8, 1.5, slope));
          }

          // BLEND: flatness drives the mix
          const vegAmount = ss(0.2, 0.7, flatness);
          col = lerp3(steepCol, flatCol, vegAmount);
        }
        // High rock + snow
        else {
          const snowH = ss(35, 50, h);
          const rockBase = lerp3(C_rockW, C_rockC, n1 * 0.5 + snowH * 0.3);
          const steepRock = lerp3(rockBase, C_cliff, ss(0.5, 1.2, slope));

          const flatHigh = snowH > 0.3
            ? lerp3(C_alpine, C_snow, ss(0.3, 0.7, snowH))
            : C_alpine;

          const vegAmt = ss(0.15, 0.6, flatness);
          col = lerp3(steepRock, flatHigh, vegAmt);
        }

        // Micro noise variation
        const micro = n3 * 0.035 - 0.017;
        col[0] = Math.max(0, col[0] + micro);
        col[1] = Math.max(0, col[1] + micro * 0.8);
        col[2] = Math.max(0, col[2] + micro * 0.6);

        colors[vi]     = col[0];
        colors[vi + 1] = col[1];
        colors[vi + 2] = col[2];

        vi += 3;
      }
    }

    // Compute normals
    for (let z = 0; z <= segments; z++) {
      for (let x = 0; x <= segments; x++) {
        const i = z * s1 + x;
        const hL = x > 0 ? heightMap[i - 1] : heightMap[i];
        const hR = x < segments ? heightMap[i + 1] : heightMap[i];
        const hD = z > 0 ? heightMap[i - s1] : heightMap[i];
        const hU = z < segments ? heightMap[i + s1] : heightMap[i];
        const nx = hL - hR;
        const ny = 2.0 * step;
        const nz = hD - hU;
        const len = 1 / Math.sqrt(nx*nx + ny*ny + nz*nz);
        normals[i*3] = nx * len;
        normals[i*3+1] = ny * len;
        normals[i*3+2] = nz * len;
      }
    }

    // Indices
    let ii = 0;
    for (let z = 0; z < segments; z++) {
      for (let x = 0; x < segments; x++) {
        const tl = z * s1 + x;
        const tr = tl + 1;
        const bl = tl + s1;
        const br = bl + 1;
        indices[ii++] = tl; indices[ii++] = bl; indices[ii++] = tr;
        indices[ii++] = tr; indices[ii++] = bl; indices[ii++] = br;
      }
    }

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);

    // Position
    const pb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, pb);
    gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

    // Normal
    const nb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, nb);
    gl.bufferData(gl.ARRAY_BUFFER, normals, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);

    // Color
    const cb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, cb);
    gl.bufferData(gl.ARRAY_BUFFER, colors, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 0, 0);

    // Index
    const ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);

    gl.bindVertexArray(null);

    return {
      vao,
      indexCount: idxCount,
      vertexCount: vertCount,
      heightMap,
      slopeMap,
      riverWaterLevel,
      size,
      segments,
    };
  }

  static createCube(gl, maxInstances) {
    // Unit cube centered at origin
    const p = 0.5;
    const verts = new Float32Array([
      // Front
      -p,-p, p,  0,0,1,   p,-p, p,  0,0,1,   p, p, p,  0,0,1,
      -p,-p, p,  0,0,1,   p, p, p,  0,0,1,  -p, p, p,  0,0,1,
      // Back
       p,-p,-p,  0,0,-1, -p,-p,-p,  0,0,-1, -p, p,-p,  0,0,-1,
       p,-p,-p,  0,0,-1, -p, p,-p,  0,0,-1,  p, p,-p,  0,0,-1,
      // Top
      -p, p, p,  0,1,0,   p, p, p,  0,1,0,   p, p,-p,  0,1,0,
      -p, p, p,  0,1,0,   p, p,-p,  0,1,0,  -p, p,-p,  0,1,0,
      // Bottom
      -p,-p,-p,  0,-1,0,  p,-p,-p,  0,-1,0,  p,-p, p,  0,-1,0,
      -p,-p,-p,  0,-1,0,  p,-p, p,  0,-1,0, -p,-p, p,  0,-1,0,
      // Right
       p,-p, p,  1,0,0,   p,-p,-p,  1,0,0,   p, p,-p,  1,0,0,
       p,-p, p,  1,0,0,   p, p,-p,  1,0,0,   p, p, p,  1,0,0,
      // Left
      -p,-p,-p, -1,0,0,  -p,-p, p, -1,0,0,  -p, p, p, -1,0,0,
      -p,-p,-p, -1,0,0,  -p, p, p, -1,0,0,  -p, p,-p, -1,0,0,
    ]);

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);

    const vb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    // Position
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    // Normal
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);

    // Instance buffer (mat4 = 4 vec4 + vec3 color)
    const instanceData = new Float32Array(maxInstances * 19); // 16 + 3
    const instanceBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuf);
    gl.bufferData(gl.ARRAY_BUFFER, instanceData.byteLength, gl.DYNAMIC_DRAW);

    const stride = 19 * 4;
    for (let i = 0; i < 4; i++) {
      gl.enableVertexAttribArray(3 + i);
      gl.vertexAttribPointer(3 + i, 4, gl.FLOAT, false, stride, i * 16);
      gl.vertexAttribDivisor(3 + i, 1);
    }
    gl.enableVertexAttribArray(7);
    gl.vertexAttribPointer(7, 3, gl.FLOAT, false, stride, 64);
    gl.vertexAttribDivisor(7, 1);

    gl.bindVertexArray(null);

    return {
      vao,
      vertexCount: 36,
      indexCount: 0,
      instanceBuf,
      instanceData,
      maxInstances,
    };
  }

  static createSphere(gl, rings, sectors, maxInstances) {
    const verts = [];
    for (let r = 0; r <= rings; r++) {
      const phi = Math_PI * r / rings;
      const sp = Math.sin(phi), cp = Math.cos(phi);
      for (let s = 0; s <= sectors; s++) {
        const theta = 2 * Math_PI * s / sectors;
        const st = Math.sin(theta), ct = Math.cos(theta);
        const x = ct * sp, y = cp, z = st * sp;
        verts.push(x * 0.5, y * 0.5, z * 0.5, x, y, z);
      }
    }

    const idx = [];
    for (let r = 0; r < rings; r++) {
      for (let s = 0; s < sectors; s++) {
        const a = r * (sectors + 1) + s;
        const b = a + sectors + 1;
        idx.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }

    const vertData = new Float32Array(verts);
    const idxData = new Uint32Array(idx);

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);

    const vb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, vertData, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);

    const ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idxData, gl.STATIC_DRAW);

    // Instance buffer
    const instanceData = new Float32Array(maxInstances * 19);
    const instanceBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuf);
    gl.bufferData(gl.ARRAY_BUFFER, instanceData.byteLength, gl.DYNAMIC_DRAW);

    const stride = 19 * 4;
    for (let i = 0; i < 4; i++) {
      gl.enableVertexAttribArray(3 + i);
      gl.vertexAttribPointer(3 + i, 4, gl.FLOAT, false, stride, i * 16);
      gl.vertexAttribDivisor(3 + i, 1);
    }
    gl.enableVertexAttribArray(7);
    gl.vertexAttribPointer(7, 3, gl.FLOAT, false, stride, 64);
    gl.vertexAttribDivisor(7, 1);

    gl.bindVertexArray(null);

    return {
      vao,
      vertexCount: 0,
      indexCount: idxData.length,
      instanceBuf,
      instanceData,
      maxInstances,
    };
  }

  static createCylinder(gl, segments, maxInstances) {
    // Unit cylinder: radius 0.5, height 1, base at y=0, top at y=1
    const verts = [];
    const idx = [];
    const seg = segments;

    // Side vertices
    for (let i = 0; i <= seg; i++) {
      const theta = 2 * Math_PI * i / seg;
      const ct = Math.cos(theta), st = Math.sin(theta);
      // Bottom ring
      verts.push(ct * 0.5, 0, st * 0.5, ct, 0, st);
      // Top ring
      verts.push(ct * 0.5, 1, st * 0.5, ct, 0, st);
    }
    // Side indices
    for (let i = 0; i < seg; i++) {
      const b = i * 2, t = b + 1;
      idx.push(b, b+2, t, t, b+2, t+2);
    }
    // Top cap center
    const topCenter = verts.length / 6;
    verts.push(0, 1, 0, 0, 1, 0);
    for (let i = 0; i < seg; i++) {
      const theta1 = 2 * Math_PI * i / seg;
      const theta2 = 2 * Math_PI * (i+1) / seg;
      const vi = verts.length / 6;
      verts.push(Math.cos(theta1)*0.5, 1, Math.sin(theta1)*0.5, 0, 1, 0);
      verts.push(Math.cos(theta2)*0.5, 1, Math.sin(theta2)*0.5, 0, 1, 0);
      idx.push(topCenter, vi, vi+1);
    }
    // Bottom cap center
    const botCenter = verts.length / 6;
    verts.push(0, 0, 0, 0, -1, 0);
    for (let i = 0; i < seg; i++) {
      const theta1 = 2 * Math_PI * i / seg;
      const theta2 = 2 * Math_PI * (i+1) / seg;
      const vi = verts.length / 6;
      verts.push(Math.cos(theta2)*0.5, 0, Math.sin(theta2)*0.5, 0, -1, 0);
      verts.push(Math.cos(theta1)*0.5, 0, Math.sin(theta1)*0.5, 0, -1, 0);
      idx.push(botCenter, vi, vi+1);
    }

    const vertData = new Float32Array(verts);
    const idxData = new Uint32Array(idx);

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);

    const vb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, vertData, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);

    const ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idxData, gl.STATIC_DRAW);

    const instanceData = new Float32Array(maxInstances * 19);
    const instanceBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuf);
    gl.bufferData(gl.ARRAY_BUFFER, instanceData.byteLength, gl.DYNAMIC_DRAW);

    const stride = 19 * 4;
    for (let i = 0; i < 4; i++) {
      gl.enableVertexAttribArray(3 + i);
      gl.vertexAttribPointer(3 + i, 4, gl.FLOAT, false, stride, i * 16);
      gl.vertexAttribDivisor(3 + i, 1);
    }
    gl.enableVertexAttribArray(7);
    gl.vertexAttribPointer(7, 3, gl.FLOAT, false, stride, 64);
    gl.vertexAttribDivisor(7, 1);

    gl.bindVertexArray(null);

    return { vao, vertexCount: 0, indexCount: idxData.length, instanceBuf, instanceData, maxInstances };
  }

  static createCone(gl, segments, maxInstances) {
    // Unit cone: radius 0.5, height 1, base at y=0, tip at y=1
    const verts = [];
    const idx = [];
    const seg = segments;

    // Tip vertex
    verts.push(0, 1, 0, 0, 1, 0);

    // Side vertices (base ring, with outward-slanted normals)
    for (let i = 0; i <= seg; i++) {
      const theta = 2 * Math_PI * i / seg;
      const ct = Math.cos(theta), st = Math.sin(theta);
      // Normal points outward and upward for a cone
      const ny = 0.4472; // ~= 1/sqrt(5), angle of cone slope
      const nxz = 0.8944;
      verts.push(ct * 0.5, 0, st * 0.5, ct * nxz, ny, st * nxz);
    }
    // Side indices (triangle fan from tip)
    for (let i = 0; i < seg; i++) {
      idx.push(0, i + 2, i + 1);
    }

    // Bottom cap
    const botCenter = verts.length / 6;
    verts.push(0, 0, 0, 0, -1, 0);
    for (let i = 0; i < seg; i++) {
      const theta1 = 2 * Math_PI * i / seg;
      const theta2 = 2 * Math_PI * (i+1) / seg;
      const vi = verts.length / 6;
      verts.push(Math.cos(theta2)*0.5, 0, Math.sin(theta2)*0.5, 0, -1, 0);
      verts.push(Math.cos(theta1)*0.5, 0, Math.sin(theta1)*0.5, 0, -1, 0);
      idx.push(botCenter, vi, vi+1);
    }

    const vertData = new Float32Array(verts);
    const idxData = new Uint32Array(idx);

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);

    const vb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, vertData, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);

    const ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idxData, gl.STATIC_DRAW);

    const instanceData = new Float32Array(maxInstances * 19);
    const instanceBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuf);
    gl.bufferData(gl.ARRAY_BUFFER, instanceData.byteLength, gl.DYNAMIC_DRAW);

    const stride = 19 * 4;
    for (let i = 0; i < 4; i++) {
      gl.enableVertexAttribArray(3 + i);
      gl.vertexAttribPointer(3 + i, 4, gl.FLOAT, false, stride, i * 16);
      gl.vertexAttribDivisor(3 + i, 1);
    }
    gl.enableVertexAttribArray(7);
    gl.vertexAttribPointer(7, 3, gl.FLOAT, false, stride, 64);
    gl.vertexAttribDivisor(7, 1);

    gl.bindVertexArray(null);

    return { vao, vertexCount: 0, indexCount: idxData.length, instanceBuf, instanceData, maxInstances };
  }

  static createOctRing(gl, maxInstances) {
    // Flat octagonal ring — 2D geometry (in XY plane, centered at origin)
    // Inner radius 0.3, outer radius 0.5, double-sided
    const seg = 8;
    const innerR = 0.3, outerR = 0.5;
    const verts = [];
    const idx = [];

    // Front face vertices (normal 0,0,1)
    for (let i = 0; i < seg; i++) {
      const a = 2 * Math_PI * i / seg;
      const ct = Math.cos(a), st = Math.sin(a);
      verts.push(ct * innerR, st * innerR, 0, 0, 0, 1);
      verts.push(ct * outerR, st * outerR, 0, 0, 0, 1);
    }
    // Front face indices (quads between inner/outer)
    for (let i = 0; i < seg; i++) {
      const i0 = i * 2, i1 = i * 2 + 1;
      const j0 = ((i + 1) % seg) * 2, j1 = j0 + 1;
      idx.push(i0, j0, i1, i1, j0, j1);
    }
    // Back face (same verts, reversed winding, normal 0,0,-1)
    const backOff = seg * 2;
    for (let i = 0; i < seg; i++) {
      const a = 2 * Math_PI * i / seg;
      const ct = Math.cos(a), st = Math.sin(a);
      verts.push(ct * innerR, st * innerR, 0, 0, 0, -1);
      verts.push(ct * outerR, st * outerR, 0, 0, 0, -1);
    }
    for (let i = 0; i < seg; i++) {
      const i0 = backOff + i * 2, i1 = i0 + 1;
      const j0 = backOff + ((i + 1) % seg) * 2, j1 = j0 + 1;
      idx.push(i0, i1, j0, i1, j1, j0);
    }

    const vertData = new Float32Array(verts);
    const idxData = new Uint32Array(idx);

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);

    const vb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, vertData, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);

    const ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idxData, gl.STATIC_DRAW);

    const instanceData = new Float32Array(maxInstances * 19);
    const instanceBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuf);
    gl.bufferData(gl.ARRAY_BUFFER, instanceData.byteLength, gl.DYNAMIC_DRAW);

    const stride = 19 * 4;
    for (let i = 0; i < 4; i++) {
      gl.enableVertexAttribArray(3 + i);
      gl.vertexAttribPointer(3 + i, 4, gl.FLOAT, false, stride, i * 16);
      gl.vertexAttribDivisor(3 + i, 1);
    }
    gl.enableVertexAttribArray(7);
    gl.vertexAttribPointer(7, 3, gl.FLOAT, false, stride, 64);
    gl.vertexAttribDivisor(7, 1);

    gl.bindVertexArray(null);

    return { vao, vertexCount: 0, indexCount: idxData.length, instanceBuf, instanceData, maxInstances };
  }

  static createWaterPlane(gl, terrainData, waterLevel) {
    const tSize = terrainData.size;
    const tSeg = terrainData.segments;
    const tS1 = tSeg + 1;
    const tHalf = tSize / 2;

    // Water plane extends 3x beyond terrain in each direction
    const waterSize = tSize * 3;
    const half = waterSize / 2;
    const segments = tSeg;
    const s1 = segments + 1;
    const step = waterSize / segments;

    const positions = new Float32Array(s1 * s1 * 3);

    let vi = 0;
    for (let z = 0; z <= segments; z++) {
      for (let x = 0; x <= segments; x++) {
        const wx = -half + x * step;
        const wz = -half + z * step;

        let waterH = waterLevel;

        // Only check terrain data if within terrain bounds
        if (Math.abs(wx) <= tHalf && Math.abs(wz) <= tHalf) {
          const tx = Math.min(tSeg, Math.max(0, Math.floor(((wx + tHalf) / tSize) * tSeg)));
          const tz = Math.min(tSeg, Math.max(0, Math.floor(((wz + tHalf) / tSize) * tSeg)));
          const ti = tz * tS1 + tx;
          const terrainH = terrainData.heightMap[ti] || 0;
          const riverH = terrainData.riverWaterLevel[ti] || -999;

          if (riverH > -999 && riverH > waterLevel) {
            waterH = riverH;
          }

          // Smoothly push water down only where terrain is well above water
          // This avoids blocky cutoffs at the shoreline
          const aboveWater = terrainH - waterH;
          if (aboveWater > 2.0) {
            // Terrain is clearly above water — hide this vertex
            waterH = terrainH - 100;
          } else if (aboveWater > 0.05) {
            // Transition zone — keep water at waterLevel so it laps against shore
            waterH = waterLevel;
          }
        }

        positions[vi++] = wx;
        positions[vi++] = waterH;
        positions[vi++] = wz;
      }
    }

    // Build indices
    const indices = new Uint32Array(segments * segments * 6);
    let ii = 0;
    for (let z = 0; z < segments; z++) {
      for (let x = 0; x < segments; x++) {
        const tl = z * s1 + x;
        const tr = tl + 1;
        const bl = tl + s1;
        const br = bl + 1;
        indices[ii++] = tl; indices[ii++] = bl; indices[ii++] = tr;
        indices[ii++] = tr; indices[ii++] = bl; indices[ii++] = br;
      }
    }

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);

    const pb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, pb);
    gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

    const ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);

    gl.bindVertexArray(null);

    return { vao, indexCount: indices.length, waterLevel };
  }
}
