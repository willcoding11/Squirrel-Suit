// ============================================================
//  ENTITY SYSTEM (game-ready)
// ============================================================
class Entity {
  constructor(type, x, y, z, scaleX, scaleY, scaleZ, r, g, b) {
    this.type = type; // 'cube', 'sphere', 'cylinder', or 'cone'
    this.x = x; this.y = y; this.z = z;
    this.sx = scaleX; this.sy = scaleY; this.sz = scaleZ;
    this.r = r; this.g = g; this.b = b;
    this.active = true;
    // Rotation (radians) for tilt effects
    this.rx = 0; this.ry = 0; this.rz = 0;
    // Game-ready properties
    this.vx = 0; this.vy = 0; this.vz = 0;
    this.health = 100;
    this.tag = '';
  }
}
