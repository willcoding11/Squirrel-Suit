// ============================================================
//  LEVEL CODEC — delta-column Int16 encoding/decoding
//  Compresses density fields from ~15MB JSON to ~130KB JSON
//  Uses base64-encoded gzipped delta-column Int16 inside JSON
// ============================================================
const LevelCodec = {

  // Encode Float32 density → delta-column Int16 buffer
  encodeDensity(density, gridX, gridY, gridZ) {
    const deltas = new Int16Array(density.length);
    let writeIdx = 0;
    for (let iz = 0; iz < gridZ; iz++) {
      for (let ix = 0; ix < gridX; ix++) {
        let prev = 0;
        for (let iy = 0; iy < gridY; iy++) {
          const val = Math.round(density[ix + iy * gridX + iz * gridX * gridY] * 100) / 100;
          const delta = Math.round((val - prev) * 100);
          deltas[writeIdx++] = Math.max(-32768, Math.min(32767, delta));
          prev = val;
        }
      }
    }
    return deltas;
  },

  // Decode delta-column Int16 buffer → Float32 density
  decodeDensity(deltas, gridX, gridY, gridZ) {
    const density = new Float32Array(gridX * gridY * gridZ);
    let readIdx = 0;
    for (let iz = 0; iz < gridZ; iz++) {
      for (let ix = 0; ix < gridX; ix++) {
        let accum = 0;
        for (let iy = 0; iy < gridY; iy++) {
          accum += deltas[readIdx++] / 100;
          density[ix + iy * gridX + iz * gridX * gridY] = accum;
        }
      }
    }
    return density;
  },

  // Uint8Array → base64 string
  _toBase64(uint8Array) {
    let binary = '';
    const len = uint8Array.length;
    for (let i = 0; i < len; i += 8192) {
      binary += String.fromCharCode.apply(null, uint8Array.subarray(i, Math.min(i + 8192, len)));
    }
    return btoa(binary);
  },

  // base64 string → Uint8Array
  _fromBase64(b64) {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  },

  // Compress Int16Array → gzipped Uint8Array
  async compress(int16Array) {
    const blob = new Blob([int16Array.buffer]);
    const cs = new CompressionStream('gzip');
    const stream = blob.stream().pipeThrough(cs);
    const compressed = await new Response(stream).arrayBuffer();
    return new Uint8Array(compressed);
  },

  // Decompress gzipped Uint8Array → Int16Array
  async decompress(compressedBytes) {
    const blob = new Blob([compressedBytes]);
    const ds = new DecompressionStream('gzip');
    const stream = blob.stream().pipeThrough(ds);
    const decompressed = await new Response(stream).arrayBuffer();
    return new Int16Array(decompressed);
  },

  // Pack a full level into a single JSON string (with embedded base64 density)
  async packLevel(terrain, checkpoints, goal, spawnPoint, dayTime, seed) {
    const deltas = this.encodeDensity(terrain.density, terrain.gridX, terrain.gridY, terrain.gridZ);
    const compressed = await this.compress(deltas);
    const b64 = this._toBase64(compressed);

    const mapData = {
      version: 3,
      seed: seed || null,
      terrainSize: terrain.size,
      voxelSize: terrain.voxelSize,
      yMin: terrain.yMin,
      yMax: terrain.yMax,
      gridX: terrain.gridX,
      gridY: terrain.gridY,
      gridZ: terrain.gridZ,
      densityB64: b64,
      checkpoints: (checkpoints || []).map(cp => ({
        x: Math.round(cp.x * 10) / 10,
        y: Math.round(cp.y * 10) / 10,
        z: Math.round(cp.z * 10) / 10,
        index: cp.index
      })),
      goal: goal ? {
        x: Math.round(goal.x * 10) / 10,
        y: Math.round(goal.y * 10) / 10,
        z: Math.round(goal.z * 10) / 10
      } : null,
      spawnPoint: spawnPoint ? {
        x: Math.round(spawnPoint.x * 10) / 10,
        y: Math.round(spawnPoint.y * 10) / 10,
        z: Math.round(spawnPoint.z * 10) / 10,
        yaw: Math.round(spawnPoint.yaw * 1000) / 1000
      } : null,
      dayTime: Math.round((dayTime || 0.5) * 1000) / 1000,
    };

    return JSON.stringify(mapData);
  },

  // Unpack: decode base64 density from JSON mapData object
  async unpackLevel(mapData) {
    const compressed = this._fromBase64(mapData.densityB64);
    const deltas = await this.decompress(compressed);
    const density = this.decodeDensity(deltas, mapData.gridX, mapData.gridY, mapData.gridZ);
    return { ...mapData, density, densityB64: undefined };
  }
};
