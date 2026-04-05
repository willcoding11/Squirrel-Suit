// ============================================================
//  LEVEL MANAGER — loading maps, tracking checkpoint progress
// ============================================================
class LevelManager {
  constructor() {
    this.levels = [
      { id: 'level_1', name: 'Level 1', file: 'maps/level_1.json', heightScale: 1.0, stars: [20, 12, 9.5] },
      { id: 'level_2', name: 'Level 2', file: 'maps/level_2.json', heightScale: 1.0, stars: [20, 12, 10] },
      { id: 'level_3', name: 'Level 3', file: 'maps/level_3.json', heightScale: 1.0, stars: [20, 14, 10] },
      { id: 'level_4', name: 'Level 4', file: 'maps/level_4.json', heightScale: 2.2, stars: [15, 11, 10] },
      { id: 'level_5', name: 'Level 5', file: 'maps/level_5.json', heightScale: 2.2, stars: [20, 14, 12] },
      { id: 'level_6', name: 'Level 6', file: 'maps/level_6.json', heightScale: 2.2, stars: [16, 13, 11] },
      { id: 'level_7', name: 'Level 7', file: 'maps/level_7.json', heightScale: 4.0, stars: [18, 16, 15] },
    ];

    this.currentLevel = null;   // loaded map data
    this.currentLevelId = null;  // id of the currently playing level
    this.checkpoints = [];      // {x, y, z, index, reached}
    this.goal = null;           // {x, y, z}
    this.spawnPoint = null;     // {x, y, z, yaw}
    this.checkpointsReached = 0;
    this.totalCheckpoints = 0;
    this.goalReached = false;
    this.active = false;        // true when playing a level
    this.timer = 0;             // elapsed time in seconds
    this.timerStarted = false;  // starts on first movement input
    this.finishTime = null;     // time when goal was reached
  }

  // ---- Progress persistence ----

  _storageKey() { return 'squirrelsuit_progress'; }

  _loadProgress() {
    try {
      return JSON.parse(localStorage.getItem(this._storageKey())) || {};
    } catch { return {}; }
  }

  _saveProgress(data) {
    localStorage.setItem(this._storageKey(), JSON.stringify(data));
  }

  isCompleted(levelId) {
    return !!this._loadProgress()[levelId];
  }

  markCompleted(levelId, time) {
    const data = this._loadProgress();
    data[levelId] = true;
    this._saveProgress(data);
    if (time != null) this._saveBestTime(levelId, time);
  }

  _saveBestTime(levelId, time) {
    const times = this._loadTimes();
    if (!times[levelId] || time < times[levelId]) {
      times[levelId] = time;
      localStorage.setItem('squirrelsuit_times', JSON.stringify(times));
    }
  }

  _loadTimes() {
    try {
      return JSON.parse(localStorage.getItem('squirrelsuit_times')) || {};
    } catch { return {}; }
  }

  getBestTime(levelId) {
    return this._loadTimes()[levelId] || null;
  }

  // Returns 0-3 stars for a given level and time
  getStars(levelId, time) {
    const info = this.levels.find(l => l.id === levelId);
    if (!info || !info.stars || time == null) return 0;
    let earned = 0;
    for (let i = 0; i < info.stars.length; i++) {
      if (time < info.stars[i]) earned = i + 1;
    }
    return earned;
  }

  getBestStars(levelId) {
    const best = this.getBestTime(levelId);
    if (best == null) return 0;
    return this.getStars(levelId, best);
  }

  static formatTime(seconds) {
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    const ms = Math.floor((seconds % 1) * 100);
    return (m > 0 ? m + ':' : '') + (m > 0 ? String(s).padStart(2, '0') : s) + '.' + String(ms).padStart(2, '0');
  }

  // Returns how many levels are unlocked (0-indexed count)
  getUnlockedCount() {
    const tutorialDone = localStorage.getItem('squirrelsuit_tutorial_done') === '1';
    if (!tutorialDone) return 0;

    // Tutorial done = levels 1 & 2 unlocked (indices 0, 1)
    let unlocked = 2;

    // Each completed level unlocks one more
    for (let i = 0; i < this.levels.length; i++) {
      if (this.isCompleted(this.levels[i].id)) {
        unlocked = Math.max(unlocked, i + 2); // completing level i unlocks i+1 (next)
      }
    }

    return Math.min(unlocked, this.levels.length);
  }

  isUnlocked(levelId) {
    const idx = this.levels.findIndex(l => l.id === levelId);
    if (idx < 0) return false;
    return idx < this.getUnlockedCount();
  }

  // Update all level button DOM elements
  updateLevelButtons() {
    document.querySelectorAll('.level-btn').forEach(btn => {
      const id = btn.dataset.level;
      const unlocked = this.isUnlocked(id);
      const completed = this.isCompleted(id);

      btn.classList.toggle('locked', !unlocked);
      btn.classList.toggle('completed', completed);
      btn.disabled = !unlocked;

      // Update or create the status badge
      let badge = btn.querySelector('.level-status');
      if (!badge) {
        badge = document.createElement('span');
        badge.className = 'level-status';
        btn.appendChild(badge);
      }

      // Update or create stars display
      let starsEl = btn.querySelector('.level-stars');
      if (!starsEl) {
        starsEl = document.createElement('span');
        starsEl.className = 'level-stars';
        btn.appendChild(starsEl);
      }

      if (completed) {
        const best = this.getBestTime(id);
        badge.textContent = best != null ? LevelManager.formatTime(best) : 'COMPLETED';
        const bestStars = this.getBestStars(id);
        starsEl.innerHTML = LevelManager.starHTML(bestStars);
      } else if (!unlocked) {
        badge.textContent = 'LOCKED';
        starsEl.innerHTML = LevelManager.starHTML(0);
      } else {
        badge.textContent = '';
        starsEl.innerHTML = LevelManager.starHTML(0);
      }
    });
  }

  static starHTML(count) {
    let html = '';
    for (let i = 0; i < 3; i++) {
      html += '<span class="star ' + (i < count ? 'earned' : 'empty') + '">&#9733;</span>';
    }
    return html;
  }

  async loadLevel(id) {
    const info = this.levels.find(l => l.id === id);
    if (!info) throw new Error('Unknown level: ' + id);

    const resp = await fetch(info.file + '?t=' + Date.now());
    const mapData = await resp.json();

    this.currentLevel = mapData;
    this.currentLevelId = id;
    this.currentLevelInfo = info;
    this.checkpoints = (mapData.checkpoints || []).map(cp => ({
      x: cp.x, y: cp.y, z: cp.z, index: cp.index, reached: false
    }));
    this.goal = mapData.goal || null;
    this.spawnPoint = mapData.spawnPoint || null;
    this.totalCheckpoints = this.checkpoints.length;
    this.checkpointsReached = 0;
    this.goalReached = false;
    this.active = true;
    this.timer = 0;
    this.timerStarted = false;
    this.finishTime = null;

    // Use heightScale from file if present, otherwise use level definition
    if (mapData.heightScale != null) {
      info.heightScale = mapData.heightScale;
    }

    return mapData;
  }

  // Call each frame with player position — returns event or null
  checkProgress(px, py, pz) {
    if (!this.active) return null;

    const checkRadius = 25; // world units — generous for gliding speed
    const r2 = checkRadius * checkRadius;

    // Check unreached checkpoints
    for (const cp of this.checkpoints) {
      if (cp.reached) continue;
      const dx = px - cp.x, dy = py - cp.y, dz = pz - cp.z;
      if (dx * dx + dy * dy + dz * dz < r2) {
        cp.reached = true;
        this.checkpointsReached++;
        return { type: 'checkpoint', index: cp.index, total: this.totalCheckpoints, reached: this.checkpointsReached };
      }
    }

    // Check goal (only after all checkpoints)
    if (this.goal && !this.goalReached && this.checkpointsReached >= this.totalCheckpoints) {
      const dx = px - this.goal.x, dy = py - this.goal.y, dz = pz - this.goal.z;
      if (dx * dx + dy * dy + dz * dz < r2) {
        this.goalReached = true;
        this.finishTime = this.timer;
        // Mark this level as completed and unlock next
        if (this.currentLevelId) {
          this.markCompleted(this.currentLevelId, this.finishTime);
        }
        return { type: 'goal' };
      }
    }

    return null;
  }

  reset() {
    this.checkpoints.forEach(cp => cp.reached = false);
    this.checkpointsReached = 0;
    this.goalReached = false;
    this.timer = 0;
    this.timerStarted = false;
    this.finishTime = null;
  }

  getNextLevelId() {
    const idx = this.levels.findIndex(l => l.id === this.currentLevelId);
    if (idx < 0 || idx >= this.levels.length - 1) return null;
    return this.levels[idx + 1].id;
  }

  // Add goal flag and checkpoint markers as visible entities in the scene
  spawnMarkers(scene) {
    // Remove old level markers
    scene.entities = scene.entities.filter(e => e.tag !== 'lv-goal' && e.tag !== 'lv-checkpoint');

    // Checkpoint markers
    for (const cp of this.checkpoints) {
      const cx = cp.x, cy = cp.y, cz = cp.z;

      // Three concentric octagon rings at different tilts for visibility
      const ring1 = new Entity('octring', cx, cy, cz, 20, 20, 20, 0.2, 0.85, 1.0);
      ring1.tag = 'lv-checkpoint';
      ring1.ry = 0;
      scene.entities.push(ring1);

      const ring2 = new Entity('octring', cx, cy, cz, 16, 16, 16, 0.1, 0.6, 1.0);
      ring2.tag = 'lv-checkpoint';
      ring2.ry = Math.PI / 3;
      ring2.rx = 0.3;
      scene.entities.push(ring2);

      const ring3 = new Entity('octring', cx, cy, cz, 12, 12, 12, 0.3, 0.9, 0.7);
      ring3.tag = 'lv-checkpoint';
      ring3.ry = Math.PI * 2 / 3;
      ring3.rx = -0.3;
      scene.entities.push(ring3);
    }

    if (this.goal) {
      const gx = this.goal.x, gy = this.goal.y, gz = this.goal.z;
      // Flag pole (tall thin cylinder, bottom at ground)
      const pole = new Entity('cylinder', gx, gy, gz, 0.15, 12, 0.15, 0.75, 0.65, 0.25);
      pole.tag = 'lv-goal';
      scene.entities.push(pole);
      // Flag cloth (left edge flush with pole, near top)
      const fw = 9;
      const flag = new Entity('cube', gx + fw * 0.5, gy + 11, gz, fw, 5.4, 0.12, 1.0, 0.85, 0.1);
      flag.tag = 'lv-goal';
      scene.entities.push(flag);
    }

    scene._buildSpatialGrid();
  }
}
