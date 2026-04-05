// ============================================================
//  COLLISION HELPERS (game-ready)
// ============================================================
const Collision = {
  // Point vs sphere
  pointInSphere(px, py, pz, sx, sy, sz, sr) {
    const dx = px - sx, dy = py - sy, dz = pz - sz;
    return dx*dx + dy*dy + dz*dz <= sr * sr;
  },

  // Sphere vs sphere
  sphereVsSphere(ax, ay, az, ar, bx, by, bz, br) {
    const dx = ax-bx, dy = ay-by, dz = az-bz;
    const d = ar + br;
    return dx*dx+dy*dy+dz*dz <= d*d;
  },

  // Point vs AABB
  pointInAABB(px, py, pz, bx, by, bz, bw, bh, bd) {
    return px >= bx - bw && px <= bx + bw &&
           py >= by - bh && py <= by + bh &&
           pz >= bz - bd && pz <= bz + bd;
  },

  // Simple raycast against terrain
  raycastTerrain(origin, dir, scene, maxDist = 200, step = 0.5) {
    const p = vec3.create();
    vec3.copy(p, origin);
    for (let t = 0; t < maxDist; t += step) {
      vec3.scaleAndAdd(p, origin, dir, t);
      const h = scene.getHeight(p[0], p[2]);
      if (p[1] <= h) return { hit: true, point: [p[0], h, p[2]], dist: t };
    }
    return { hit: false };
  }
};
