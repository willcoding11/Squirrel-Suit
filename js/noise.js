// ============================================================
//  NOISE (Simplex 2D — compact, fast, reseedable)
// ============================================================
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

  // Default seed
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
