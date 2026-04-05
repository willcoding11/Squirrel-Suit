// ============================================================
//  DEV MODE — terrain editing, checkpoints, goals, map export
// ============================================================
class DevMode {
  constructor(scene, camera) {
    this.scene = scene;
    this.camera = camera;
    this.active = false;
    this.brushRadius = 2;    // grid cells
    this.checkpoints = [];   // {x, y, z, index}
    this.goal = null;        // {x, y, z}
    this.spawnPoint = null;  // {x, y, z, yaw}
    this._dirty = false;     // terrain modified this frame
    this._rebuildTimer = 0;  // debounce mesh rebuild
    this._terrainRebuilt = false; // flag for main loop to update shadows
    this._wasMouseLeft = false;
    this._wasMouseRight = false;
    this.dayTime = 0.35;      // synced from main loop for export
    this.seed = null;         // synced from main loop for export
    this.heightScale = 1.0;   // synced from main loop for export
    this._undoStack = [];     // density snapshots for undo
    this._maxUndo = 20;
    this._hudEl = null;
    this._initHUD();
  }

  _initHUD() {
    const el = document.createElement('div');
    el.id = 'dev-hud';
    el.innerHTML = `
      <div class="dev-title">DEV MODE</div>
      <div class="dev-info">
        <div>LClick: Raise &middot; RClick: Lower</div>
        <div>C: Checkpoint &middot; G: Goal &middot; X: Delete &middot; Shift+X: Clear All CPs</div>
        <div>B: Spawn &middot; T: Go to Spawn &middot; I: Import &middot; P: Export</div>
        <div>Ctrl+Z: Undo &middot; Scroll: Brush &middot; \`: Toggle</div>
        <div id="dev-brush">Brush: 2</div>
        <div id="dev-look">Looking at: —</div>
        <div id="dev-cp-count">Checkpoints: 0</div>
        <div id="dev-spawn">Spawn: not set</div>
      </div>
    `;
    document.body.appendChild(el);
    this._hudEl = el;
    el.style.display = 'none';

    // Scroll to change brush size
    document.addEventListener('wheel', (e) => {
      if (!this.active) return;
      this.brushRadius = Math.max(1, Math.min(15, this.brushRadius + (e.deltaY > 0 ? -1 : 1)));
      document.getElementById('dev-brush').textContent = 'Brush: ' + this.brushRadius;
    });
  }

  toggle() {
    this.active = !this.active;
    if (this.active) {
      // Reset to clean state each time dev mode is opened
      this.checkpoints = [];
      this.goal = null;
      this.spawnPoint = null;
      this._undoStack = [];
      document.getElementById('dev-cp-count').textContent = 'Checkpoints: 0';
      document.getElementById('dev-spawn').textContent = 'Spawn: not set';
    }
    this._hudEl.style.display = this.active ? '' : 'none';
    this._syncMarkerEntities();
  }

  // Raycast from camera to terrain — uses 3D density field for accurate hit detection
  raycastTerrain() {
    const cam = this.camera;
    const step = 0.5;
    const maxDist = 200;
    const terrain = this.scene.terrain;
    for (let d = 1; d < maxDist; d += step) {
      const px = cam.position[0] + cam.front[0] * d;
      const py = cam.position[1] + cam.front[1] * d;
      const pz = cam.position[2] + cam.front[2] * d;
      // Check 3D density: positive = inside solid
      if (terrain.sampleDensity && terrain.sampleDensity(px, py, pz) > 0) {
        return { x: px, y: py, z: pz };
      }
    }
    return null;
  }

  // Save density snapshot for undo
  _pushUndo() {
    const t = this.scene.terrain;
    this._undoStack.push(new Float32Array(t.density));
    if (this._undoStack.length > this._maxUndo) {
      this._undoStack.shift();
    }
  }

  undo() {
    if (this._undoStack.length === 0) return;
    const t = this.scene.terrain;
    const snapshot = this._undoStack.pop();
    t.density.set(snapshot);
    t._updateHeightMapFull();
    t._updateSlopeMap();
    this._dirty = true;
  }

  // Stamp a 3D sphere into volumetric terrain using CSG
  editTerrain(wx, wz, raise, dt, hitY) {
    this._pushUndo();
    const t = this.scene.terrain;
    const worldR = this.brushRadius * t.voxelSize;

    // Sphere center: offset so it sits on the surface you're looking at
    const centerY = raise ? hitY + worldR * 0.5 : hitY - worldR * 0.5;

    t.editSphere(wx, centerY, wz, worldR, raise);
    this._dirty = true;
  }

  addCheckpoint(x, y, z) {
    const idx = this.checkpoints.length + 1;
    this.checkpoints.push({ x, y, z, index: idx });
    this._syncMarkerEntities();
    document.getElementById('dev-cp-count').textContent = 'Checkpoints: ' + this.checkpoints.length;
  }

  setGoal(x, y, z) {
    this.goal = { x, y, z };
    this._syncMarkerEntities();
  }

  setSpawn(x, y, z) {
    this.spawnPoint = { x, y, z, yaw: this.camera.yaw };
    this._syncMarkerEntities();
    document.getElementById('dev-spawn').textContent = `Spawn: ${x|0}, ${y|0}, ${z|0}`;
  }

  // Load checkpoints/goal/spawn/dayTime from map data (e.g. when a level is loaded)
  loadFromMapData(mapData) {
    this.checkpoints = (mapData.checkpoints || []).map(cp => ({ x: cp.x, y: cp.y, z: cp.z, index: cp.index }));
    this.goal = mapData.goal ? { x: mapData.goal.x, y: mapData.goal.y, z: mapData.goal.z } : null;
    this.spawnPoint = mapData.spawnPoint ? { x: mapData.spawnPoint.x, y: mapData.spawnPoint.y, z: mapData.spawnPoint.z, yaw: mapData.spawnPoint.yaw } : null;
    this.dayTime = mapData.dayTime != null ? mapData.dayTime : 0.5;
    if (mapData.seed != null) this.seed = mapData.seed;
    if (mapData.heightScale != null) this.heightScale = mapData.heightScale;
    this._syncMarkerEntities();
    document.getElementById('dev-cp-count').textContent = 'Checkpoints: ' + this.checkpoints.length;
    document.getElementById('dev-spawn').textContent = this.spawnPoint
      ? `Spawn: ${this.spawnPoint.x|0}, ${this.spawnPoint.y|0}, ${this.spawnPoint.z|0}`
      : 'Spawn: not set';
    this._undoStack = [];
  }

  importMap() {
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = '.json';
    fileInput.style.display = 'none';
    document.body.appendChild(fileInput);
    fileInput.onchange = (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
        try {
          const mapData = JSON.parse(ev.target.result);
          if (!mapData.seed) { console.error('Invalid map file — missing seed'); return; }

          // Load marker data
          this.checkpoints = (mapData.checkpoints || []).map(cp => ({
            x: cp.x, y: cp.y, z: cp.z, index: cp.index
          }));
          this.goal = mapData.goal || null;
          this.spawnPoint = mapData.spawnPoint || null;
          this.seed = mapData.seed;
          this.heightScale = mapData.heightScale || 1.0;
          if (mapData.dayTime != null) this.dayTime = mapData.dayTime;

          // Regenerate terrain from seed
          Noise.seed(mapData.seed);
          this.scene._onRebuildComplete = () => {
            this._syncMarkerEntities();
            this.scene._onRebuildComplete = null;
          };
          this.scene.rebuild(mapData.seed, this.heightScale);

          document.getElementById('dev-cp-count').textContent = 'Checkpoints: ' + this.checkpoints.length;
          document.getElementById('dev-spawn').textContent = this.spawnPoint
            ? `Spawn: ${this.spawnPoint.x|0}, ${this.spawnPoint.y|0}, ${this.spawnPoint.z|0}`
            : 'Spawn: not set';
          this._undoStack = [];
        } catch (err) { console.error('Map parse error:', err); }
      };
      reader.readAsText(file);
      document.body.removeChild(fileInput);
    };
    fileInput.click();
  }

  clearAllCheckpoints() {
    this.checkpoints = [];
    this._syncMarkerEntities();
    document.getElementById('dev-cp-count').textContent = 'Checkpoints: 0';
  }

  deleteNearest(wx, wy, wz) {
    let bestDist = Infinity, bestIdx = -1, isGoal = false;

    // Check checkpoints
    for (let i = 0; i < this.checkpoints.length; i++) {
      const cp = this.checkpoints[i];
      const d = Math.sqrt((cp.x - wx) ** 2 + (cp.y - wy) ** 2 + (cp.z - wz) ** 2);
      if (d < bestDist) { bestDist = d; bestIdx = i; isGoal = false; }
    }

    // Check goal
    if (this.goal) {
      const g = this.goal;
      const d = Math.sqrt((g.x - wx) ** 2 + (g.y - wy) ** 2 + (g.z - wz) ** 2);
      if (d < bestDist) { bestDist = d; bestIdx = 0; isGoal = true; }
    }

    if (bestDist > 50) return; // too far

    if (isGoal) {
      this.goal = null;
    } else {
      this.checkpoints.splice(bestIdx, 1);
      // Re-index
      this.checkpoints.forEach((cp, i) => cp.index = i + 1);
    }
    this._syncMarkerEntities();
    document.getElementById('dev-cp-count').textContent = 'Checkpoints: ' + this.checkpoints.length;
  }

  // Sync checkpoint/goal/spawn entities into scene
  _syncMarkerEntities() {
    // Remove old markers
    this.scene.entities = this.scene.entities.filter(e => e.tag !== 'checkpoint' && e.tag !== 'goal' && e.tag !== 'spawn');

    if (!this.active) {
      this.scene._buildSpatialGrid();
      return;
    }

    // Add checkpoint markers (octagon rings — same as in-game)
    for (const cp of this.checkpoints) {
      const cx = cp.x, cy = cp.y, cz = cp.z;
      const ring1 = new Entity('octring', cx, cy, cz, 20, 20, 20, 0.2, 0.85, 1.0);
      ring1.tag = 'checkpoint'; ring1.ry = 0;
      this.scene.entities.push(ring1);
      const ring2 = new Entity('octring', cx, cy, cz, 16, 16, 16, 0.1, 0.6, 1.0);
      ring2.tag = 'checkpoint'; ring2.ry = Math.PI / 3; ring2.rx = 0.3;
      this.scene.entities.push(ring2);
      const ring3 = new Entity('octring', cx, cy, cz, 12, 12, 12, 0.3, 0.9, 0.7);
      ring3.tag = 'checkpoint'; ring3.ry = Math.PI * 2 / 3; ring3.rx = -0.3;
      this.scene.entities.push(ring3);
    }

    // Add goal marker (flag pole + cloth — same as in-game)
    if (this.goal) {
      const gx = this.goal.x, gy = this.goal.y, gz = this.goal.z;
      const pole = new Entity('cylinder', gx, gy, gz, 0.15, 12, 0.15, 0.75, 0.65, 0.25);
      pole.tag = 'goal';
      this.scene.entities.push(pole);
      const fw = 9;
      const flag = new Entity('cube', gx + fw * 0.5, gy + 11, gz, fw, 5.4, 0.12, 1.0, 0.85, 0.1);
      flag.tag = 'goal';
      this.scene.entities.push(flag);
    }

    // Add spawn marker (green cube)
    if (this.spawnPoint) {
      const e = new Entity('cube', this.spawnPoint.x, this.spawnPoint.y + 2, this.spawnPoint.z, 2, 2, 2, 0.1, 1.0, 0.3);
      e.tag = 'spawn';
      this.scene.entities.push(e);
    }

    this.scene._buildSpatialGrid();
  }

  exportMap() {
    const round1 = v => Math.round(v * 10) / 10;
    const mapData = {
      seed: this.seed,
      heightScale: this.heightScale || 1.0,
      dayTime: Math.round((this.dayTime || 0.5) * 1000) / 1000,
      checkpoints: this.checkpoints.map(cp => ({
        x: round1(cp.x), y: round1(cp.y), z: round1(cp.z), index: cp.index
      })),
      goal: this.goal ? {
        x: round1(this.goal.x), y: round1(this.goal.y), z: round1(this.goal.z)
      } : null,
      spawnPoint: this.spawnPoint ? {
        x: round1(this.spawnPoint.x), y: round1(this.spawnPoint.y), z: round1(this.spawnPoint.z),
        yaw: Math.round((this.spawnPoint.yaw || 0) * 1000) / 1000
      } : null,
    };

    const json = JSON.stringify(mapData, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    this._exportCount = (this._exportCount || 0) + 1;
    a.download = 'level_' + this._exportCount + '.json';
    a.click();
    URL.revokeObjectURL(url);
  }

  update(dt, input) {
    if (!this.active) return;

    const hit = this.raycastTerrain();
    const lookEl = document.getElementById('dev-look');
    if (hit) {
      lookEl.textContent = `Looking at: ${hit.x|0}, ${hit.y|0}, ${hit.z|0}`;
    } else {
      lookEl.textContent = 'Looking at: —';
    }

    // Terrain editing — stamp one sphere per click
    const leftDown = input.mouseLeft && !this._wasMouseLeft;
    const rightDown = input.mouseRight && !this._wasMouseRight;
    this._wasMouseLeft = input.mouseLeft;
    this._wasMouseRight = input.mouseRight;

    if (hit && (leftDown || rightDown)) {
      this.editTerrain(hit.x, hit.z, leftDown, dt, hit.y);
    }

    // Debounce terrain mesh rebuild
    if (this._dirty) {
      this._rebuildTimer += dt;
      if (this._rebuildTimer > 0.1) {
        this.scene.rebuildTerrainMesh();
        this._dirty = false;
        this._rebuildTimer = 0;
        this._terrainRebuilt = true;
      }
    }

    // Checkpoint placement
    if (input.devPlace && hit) {
      this.addCheckpoint(hit.x, hit.y, hit.z);
    }

    // Goal placement
    if (input.devGoal && hit) {
      this.setGoal(hit.x, hit.y, hit.z);
    }

    // Spawn placement — saves at player's current position and orientation
    if (input.devSpawn) {
      const cam = this.camera;
      this.setSpawn(cam.position[0], cam.position[1], cam.position[2]);
    }

    // Delete nearest
    if (input.devDelete && hit) {
      this.deleteNearest(hit.x, hit.y, hit.z);
    }

    // Clear all checkpoints
    if (input.devClearCPs) {
      this.clearAllCheckpoints();
    }

    // Undo
    if (input.devUndo) {
      this.undo();
    }

    // Import
    if (input.devImport) {
      this.importMap();
    }

    // Teleport to spawn
    if (input.devTeleportSpawn && this.spawnPoint) {
      this.camera.position[0] = this.spawnPoint.x;
      this.camera.position[1] = this.spawnPoint.y + this.camera.playerHeight;
      this.camera.position[2] = this.spawnPoint.z;
      this.camera.yaw = this.spawnPoint.yaw || 0;
      this.camera.verticalVel = 0;
      this.camera.grounded = true;
      this.camera.stopGlide();
    }

    // Export
    if (input.devExport) {
      this.exportMap();
    }
  }
}
