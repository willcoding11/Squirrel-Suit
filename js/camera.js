// ============================================================
//  CAMERA (FPS, delta-time based, with elytra/squirrel suit gliding)
// ============================================================
class Camera {
  constructor() {
    this.position = new Float32Array([0, 12, 0]);
    this.velocity = new Float32Array(3);
    this.yaw = -90 * DEG;
    this.pitch = -10 * DEG;
    this.front = new Float32Array(3);
    this.right = new Float32Array(3);
    this.up = new Float32Array([0, 1, 0]);

    this.viewMatrix = mat4.create();
    this.projMatrix = mat4.create();

    this.speed = 17;
    this.sensitivity = 0.002;
    this.fov = 70 * DEG;
    this.baseFov = 70 * DEG;
    this.near = 0.1;
    this.far = 800;

    // Physics
    this.grounded = false;
    this.verticalVel = 0;
    this.gravity = -20;
    this.jumpForce = 7;
    this.playerHeight = 0.5;

    // ---- Gliding (elytra / squirrel suit) ----
    this.gliding = false;
    this.glideVel = new Float32Array(3);  // full 3D velocity while gliding
    this.glideSpeed = 0;                  // cached speed magnitude

    // Glide physics constants (tuned for big mountain terrain)
    this.glideDrag = 0.28;         // moderate base drag — you slow down over time
    this.glideGravity = -4.5;      // lighter pull — more horizontal glide
    this.glideLift = 18.0;         // lift force along look direction
    this.glideMaxSpeed = 120;      // high speed cap for big terrain
    this.glideCruiseSpeed = 30;    // comfortable cruise speed
    this.glideMinActivationFall = -1; // easy to deploy

    // Freefall after glider disengage — preserves horizontal momentum
    this.freefalling = false;
    this.freefallVel = new Float32Array(3);

    // Landing impact
    this.landingImpactSpeed = 0;


    this._target = new Float32Array(3);
    this._updateVectors();
  }

  _updateVectors() {
    this.front[0] = Math.cos(this.yaw) * Math.cos(this.pitch);
    this.front[1] = Math.sin(this.pitch);
    this.front[2] = Math.sin(this.yaw) * Math.cos(this.pitch);
    vec3.normalize(this.front, this.front);
    vec3.cross(this.right, this.front, this.up);
    vec3.normalize(this.right, this.right);
  }

  handleMouse(dx, dy) {
    // Reject NaN (can happen if a browser reports bogus movementX/Y)
    if (dx !== dx || dy !== dy) return;   // fast NaN check

    // Clamp accumulated mouse deltas to prevent camera snapping on frame spikes.
    // 150px at 0.002 sensitivity = 0.3 rad ≈ 17° — still a fast turn, but not
    // the 34°+ jumps that made the camera feel "random" during rendering stalls.
    const maxDelta = 150;
    dx = Math.max(-maxDelta, Math.min(maxDelta, dx));
    dy = Math.max(-maxDelta, Math.min(maxDelta, dy));

    this.yaw += dx * this.sensitivity;
    this.pitch -= dy * this.sensitivity;
    this.pitch = Math.max(-89 * DEG, Math.min(89 * DEG, this.pitch));

    // Keep yaw in [-PI, PI] to avoid floating-point drift over long sessions
    if (this.yaw > Math.PI) this.yaw -= 2 * Math.PI;
    else if (this.yaw < -Math.PI) this.yaw += 2 * Math.PI;

    this._updateVectors();
  }

  // Start gliding — called when player presses space while airborne & falling
  startGlide() {
    if (this.grounded || this.gliding) return false;

    // Re-engaging from freefall — use existing momentum
    if (this.freefalling) {
      this.gliding = true;
      this.glideVel[0] = this.freefallVel[0];
      this.glideVel[1] = this.verticalVel;
      this.glideVel[2] = this.freefallVel[2];
      this.freefalling = false;
      this.freefallVel[0] = 0;
      this.freefallVel[1] = 0;
      this.freefallVel[2] = 0;
      return true;
    }

    // Normal activation — must be falling
    if (this.verticalVel > this.glideMinActivationFall) return false;

    this.gliding = true;

    // Initialize glide velocity — big forward kick so you don't stall immediately
    const launchSpeed = 15;
    this.glideVel[0] = this.front[0] * launchSpeed;
    this.glideVel[1] = Math.min(this.verticalVel, -1); // keep some downward momentum
    this.glideVel[2] = this.front[2] * launchSpeed;

    return true;
  }

  // Disengage glider mid-air — maintain full trajectory, speed, velocity
  disengageGlide() {
    if (!this.gliding) return;
    this.gliding = false;

    // Transfer full 3D velocity into freefall state
    this.freefalling = true;
    this.freefallVel = new Float32Array([this.glideVel[0], this.glideVel[1], this.glideVel[2]]);
    this.verticalVel = this.glideVel[1];
    this.glideVel[0] = 0;
    this.glideVel[1] = 0;
    this.glideVel[2] = 0;
    this.glideSpeed = 0;
  }

  stopGlide() {
    if (this.gliding) {
      this.verticalVel = this.glideVel[1];
    }
    this.gliding = false;
    this.glideVel[0] = 0;
    this.glideVel[1] = 0;
    this.glideVel[2] = 0;
    this.glideSpeed = 0;
    this.freefalling = false;
    this.freefallVel[0] = 0;
    this.freefallVel[1] = 0;
    this.freefallVel[2] = 0;
  }

  update(dt, input, getHeight, getWaterSurface) {
    // Sample a grid around feet to avoid sinking on sharp convex edges
    // While gliding, use only the center point so skimming close to terrain works
    const px = this.position[0], py = this.position[1], pz = this.position[2];
    let terrainH = getHeight(px, py, pz);
    if (!this.gliding) {
      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          if (ox === 0 && oz === 0) continue;
          terrainH = Math.max(terrainH, getHeight(px + ox, py, pz + oz));
        }
      }
    }
    const waterH = getWaterSurface(px, pz);
    const floorH = Math.max(terrainH, waterH) + this.playerHeight;

    if (this.gliding) {
      this._updateGlide(dt, input, floorH);
    } else {
      this._updateWalk(dt, input, floorH, getHeight);
    }

    // Smoothly interpolate FOV based on speed
    let targetFov = this.baseFov;
    let speed = 0;
    if (this.gliding) {
      speed = this.glideSpeed;
    } else if (this.freefalling) {
      const vx = this.freefallVel[0], vz = this.freefallVel[2];
      speed = Math.sqrt(vx * vx + this.verticalVel * this.verticalVel + vz * vz);
    }
    if (speed > 0) {
      const speedRatio = Math.min(speed / this.glideMaxSpeed, 1);
      targetFov = this.baseFov + speedRatio * 45 * DEG;
    }
    this.fov += (targetFov - this.fov) * Math.min(dt * 5, 1);

    // View matrix
    vec3.add(this._target, this.position, this.front);
    mat4.lookAt(this.viewMatrix, this.position, this._target, this.up);
  }

  _updateWalk(dt, input, floorH, getHeight) {
    const speed = this.speed;

    // Horizontal movement (XZ plane only)
    const flatFront = _v3a;
    flatFront[0] = Math.cos(this.yaw);
    flatFront[1] = 0;
    flatFront[2] = Math.sin(this.yaw);

    const move = _v3b;
    vec3.set(move, 0, 0, 0);

    if (input.w) vec3.scaleAndAdd(move, move, flatFront, 1);
    if (input.s) vec3.scaleAndAdd(move, move, flatFront, -1);
    if (input.d) vec3.scaleAndAdd(move, move, this.right, 1);
    if (input.a) vec3.scaleAndAdd(move, move, this.right, -1);

    const len = vec3.len(move);
    if (len > 0) {
      // Scale horizontal speed so the 3D travel speed stays constant on slopes.
      // Only apply slope slowdown when grounded — in the air, move freely.
      let horizScale = 1.0;
      if (this.grounded) {
        const dirX = move[0] / len, dirZ = move[2] / len;
        const probe = 1.5;
        const curH = getHeight(this.position[0], this.position[1], this.position[2]);
        const aheadH = getHeight(this.position[0] + dirX * probe, this.position[1], this.position[2] + dirZ * probe);
        const rise = (aheadH - curH) / probe;
        horizScale = 1.0 / Math.sqrt(1.0 + rise * rise);
      }

      vec3.scale(move, move, speed * horizScale * dt / len);
      this.position[0] += move[0];
      this.position[2] += move[2];
    }

    // Freefall after glider disengage — carry horizontal momentum
    if (this.freefalling) {
      this.position[0] += this.freefallVel[0] * dt;
      this.position[2] += this.freefallVel[2] * dt;

      // Gradual air drag on horizontal freefall velocity
      const drag = Math.max(0, 1 - 0.5 * dt);
      this.freefallVel[0] *= drag;
      this.freefallVel[2] *= drag;

      // End freefall when horizontal speed is negligible
      const hSpeed = Math.sqrt(this.freefallVel[0] * this.freefallVel[0] + this.freefallVel[2] * this.freefallVel[2]);
      if (hSpeed < 0.5) {
        this.freefalling = false;
      }
    }

    // Jump
    if (input.space && this.grounded) {
      this.verticalVel = this.jumpForce;
      this.grounded = false;
    }

    // Gravity
    this.verticalVel += this.gravity * dt;
    this.position[1] += this.verticalVel * dt;

    // Ground collision
    if (this.position[1] <= floorH) {
      this.position[1] = floorH;
      this.verticalVel = 0;
      this.grounded = true;
      this.freefalling = false;
    } else {
      this.grounded = false;
    }
  }

  _updateGlide(dt, input, floorH) {
    // ---- Core elytra physics ----
    // Pitch drives the flight model:
    //   Looking down -> gain speed (dive)
    //   Looking level -> gentle descent, good distance
    //   Looking up -> trade speed for altitude, risk stall

    const pitchRad = this.pitch; // negative = looking down, positive = looking up
    const pitchNorm = pitchRad / (89 * DEG); // -1 to +1

    // 1. Apply reduced gravity
    this.glideVel[1] += this.glideGravity * dt;

    // 2. Compute lift/thrust along look direction based on current speed
    //    The faster you go, the more lift you generate (like real aerodynamics)
    const speed = Math.sqrt(
      this.glideVel[0] * this.glideVel[0] +
      this.glideVel[1] * this.glideVel[1] +
      this.glideVel[2] * this.glideVel[2]
    );
    this.glideSpeed = speed;

    // Lift scales with speed — at low speed you get very little, creating stall behavior
    // Cap at 2.0 so fast dives translate into powerful climbs
    const speedFactor = Math.min(speed / this.glideCruiseSpeed, 2.0);

    // Lift efficiency depends on pitch:
    //   Steep dive: full lift — converts altitude to speed
    //   Shallow dive: moderate lift
    //   Level: weak lift — you need to point down to maintain speed
    //   Climbing: very weak lift
    let liftEfficiency;
    if (pitchNorm < -0.5) {
      liftEfficiency = 1.0 + (-pitchNorm - 0.5) * 0.8; // extra boost in steep dives (up to 1.4)
    } else if (pitchNorm < -0.3) {
      liftEfficiency = 1.0;  // full power in a real dive
    } else if (pitchNorm < 0) {
      // Shallow dive: ramp from 0.3 at level to 1.0 at -0.3
      liftEfficiency = 0.3 + (-pitchNorm / 0.3) * 0.7;
    } else {
      // Level or climbing: weak lift, drops further when climbing
      liftEfficiency = 0.3 - pitchNorm * 0.1;
    }

    const liftMag = this.glideLift * speedFactor * liftEfficiency * dt;

    // Apply lift along the look direction
    this.glideVel[0] += this.front[0] * liftMag;
    this.glideVel[1] += this.front[1] * liftMag;
    this.glideVel[2] += this.front[2] * liftMag;

    // 3. Apply drag — climbing is expensive, level flight costs a bit, diving is cheap
    let dragMult = this.glideDrag;
    if (pitchNorm > 0) {
      // Climb drag — costs speed but not brutally
      dragMult += pitchNorm * 0.55;
    } else if (pitchNorm > -0.15) {
      // Level/near-level flight: extra drag, you lose speed without diving
      dragMult += 0.2;
    }
    // Terminal velocity limiting at extreme dives (relaxed for faster acceleration)
    if (pitchNorm < -0.7) {
      dragMult += (-pitchNorm - 0.7) * 0.5;
    }

    const dragFactor = Math.max(0, 1 - dragMult * dt);
    this.glideVel[0] *= dragFactor;
    this.glideVel[1] *= dragFactor;
    this.glideVel[2] *= dragFactor;

    // 4. Redirect velocity toward look direction
    //    Blend current velocity direction toward look direction, preserving magnitude.
    //    This prevents "sliding sideways" without adding or removing energy.
    const curSpeed = Math.sqrt(
      this.glideVel[0] * this.glideVel[0] +
      this.glideVel[1] * this.glideVel[1] +
      this.glideVel[2] * this.glideVel[2]
    );
    if (curSpeed > 0.5) {
      // Frame-rate independent blend
      const alignRate = 1 - Math.exp(-3.0 * dt);

      // Blend direction, not velocity — preserves speed
      let dirX = this.glideVel[0] / curSpeed;
      let dirY = this.glideVel[1] / curSpeed;
      let dirZ = this.glideVel[2] / curSpeed;

      dirX += (this.front[0] - dirX) * alignRate;
      dirY += (this.front[1] - dirY) * alignRate;
      dirZ += (this.front[2] - dirZ) * alignRate;

      // Re-normalize
      const len = Math.sqrt(dirX * dirX + dirY * dirY + dirZ * dirZ);
      if (len > 0.001) {
        this.glideVel[0] = dirX / len * curSpeed;
        this.glideVel[1] = dirY / len * curSpeed;
        this.glideVel[2] = dirZ / len * curSpeed;
      }
    }

    // 5. Speed cap
    const newSpeed = Math.sqrt(
      this.glideVel[0] * this.glideVel[0] +
      this.glideVel[1] * this.glideVel[1] +
      this.glideVel[2] * this.glideVel[2]
    );
    if (newSpeed > this.glideMaxSpeed) {
      const scale = this.glideMaxSpeed / newSpeed;
      this.glideVel[0] *= scale;
      this.glideVel[1] *= scale;
      this.glideVel[2] *= scale;
    }
    this.glideSpeed = Math.min(newSpeed, this.glideMaxSpeed);

    // 7. Apply velocity to position
    this.position[0] += this.glideVel[0] * dt;
    this.position[1] += this.glideVel[1] * dt;
    this.position[2] += this.glideVel[2] * dt;

    // 8. Ground collision — end glide on landing
    if (this.position[1] <= floorH) {
      this.landingImpactSpeed = this.glideSpeed;
      this.position[1] = floorH;
      this.stopGlide();
      this.verticalVel = 0;
      this.grounded = true;
    }

    // 9. Stall detection — ran out of energy (must stay slow for a bit)
    if (this.glideSpeed < 2 && this.pitch >= -5 * DEG) {
      this._stallTimer = (this._stallTimer || 0) + dt;
      if (this._stallTimer > 0.5) {
        this._stallTimer = 0;
        this.stopGlide();
      }
    } else {
      this._stallTimer = 0;
    }
  }

  updateProjection(aspect) {
    mat4.perspective(this.projMatrix, this.fov, aspect, this.near, this.far);
  }
}
