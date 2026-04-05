// ============================================================
//  TERRAIN WORKER — runs heightmap generation off the main thread
// ============================================================

// Inline Simplex noise (same as noise.js)
const Noise = (() => {
  const F2 = 0.5 * (Math.sqrt(3) - 1);
  const G2 = (3 - Math.sqrt(3)) / 6;
  const grad = [[1,1],[-1,1],[1,-1],[-1,-1],[1,0],[-1,0],[0,1],[0,-1]];
  const perm = new Uint8Array(512);
  const p = new Uint8Array(256);

  function seed(s) {
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
      s = (s * 16807 + 0) % 2147483647;
      const j = s % (i + 1);
      [p[i], p[j]] = [p[j], p[i]];
    }
    for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  }

  seed(42);

  function simplex2(x, y) {
    const s = (x + y) * F2;
    const i = Math.floor(x + s), j = Math.floor(y + s);
    const t = (i + j) * G2;
    const x0 = x - (i - t), y0 = y - (j - t);
    const i1 = x0 > y0 ? 1 : 0, j1 = x0 > y0 ? 0 : 1;
    const x1 = x0 - i1 + G2, y1 = y0 - j1 + G2;
    const x2 = x0 - 1 + 2 * G2, y2 = y0 - 1 + 2 * G2;
    const ii = i & 255, jj = j & 255;
    let n0 = 0, n1 = 0, n2 = 0;
    let t0 = 0.5 - x0*x0 - y0*y0;
    if (t0 > 0) { t0 *= t0; const g = grad[perm[ii + perm[jj]] & 7]; n0 = t0 * t0 * (g[0]*x0 + g[1]*y0); }
    let t1 = 0.5 - x1*x1 - y1*y1;
    if (t1 > 0) { t1 *= t1; const g = grad[perm[ii+i1 + perm[jj+j1]] & 7]; n1 = t1 * t1 * (g[0]*x1 + g[1]*y1); }
    let t2 = 0.5 - x2*x2 - y2*y2;
    if (t2 > 0) { t2 *= t2; const g = grad[perm[ii+1 + perm[jj+1]] & 7]; n2 = t2 * t2 * (g[0]*x2 + g[1]*y2); }
    return 70 * (n0 + n1 + n2);
  }

  return {
    seed,
    fbm: (x, y, octaves = 6, lacunarity = 2, gain = 0.5) => {
      let sum = 0, amp = 1, freq = 1, max = 0;
      for (let i = 0; i < octaves; i++) {
        sum += simplex2(x * freq, y * freq) * amp;
        max += amp;
        amp *= gain;
        freq *= lacunarity;
      }
      return sum / max;
    },
    simplex2
  };
})();

// Generate heightmap (passes 1-3: base, hydraulic erosion, thermal erosion)
function generateHeightMap(size, segments, noiseSeed, heightScale) {
  Noise.seed(noiseSeed);
  const hs = heightScale || 1.0;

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

      // Apply height scale for mountain steepness
      if (h > 0) {
        heightMap[i] = h * hs;
      } else {
        heightMap[i] = h;
      }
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
  const flatRadius = 0.5; // barely noticeable
  for (let z = peakZ - flatRadius * 2; z <= peakZ + flatRadius * 2; z++) {
    for (let x = peakX - flatRadius * 2; x <= peakX + flatRadius * 2; x++) {
      if (x < 0 || x > segments || z < 0 || z > segments) continue;
      const dx = x - peakX, dz = z - peakZ;
      const dist = Math.sqrt(dx * dx + dz * dz);
      if (dist < flatRadius) {
        // Fully flat inner area
        heightMap[z * s1 + x] = peakH;
      } else if (dist < flatRadius * 2) {
        // Smooth blend to natural terrain
        const t = (dist - flatRadius) / flatRadius;
        const smooth = t * t * (3 - 2 * t); // smoothstep
        heightMap[z * s1 + x] = peakH * (1 - smooth) + heightMap[z * s1 + x] * smooth;
      }
    }
  }

  // Transfer the buffer back
  return heightMap;
}

// Worker message handler
self.onmessage = function(e) {
  const { size, segments, noiseSeed, heightScale } = e.data;
  const heightMap = generateHeightMap(size, segments, noiseSeed, heightScale);
  self.postMessage({ heightMap: heightMap.buffer }, [heightMap.buffer]);
};
