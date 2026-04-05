// ============================================================
//  HUD — speed display + checkpoint progress + level complete
// ============================================================
class HUD {
  constructor() {
    this.speedEl = document.getElementById('speed-display');
    this._smoothSpeed = 0;

    // Checkpoint progress display
    this._cpEl = document.createElement('div');
    this._cpEl.id = 'checkpoint-display';
    document.getElementById('hud').appendChild(this._cpEl);
    this._cpEl.style.display = 'none';

    // Timer display
    this._timerEl = document.createElement('div');
    this._timerEl.id = 'timer-display';
    document.getElementById('hud').appendChild(this._timerEl);
    this._timerEl.style.display = 'none';

    // Level complete screen (full-screen menu, not just overlay)
    this._completeEl = document.createElement('div');
    this._completeEl.id = 'level-complete';
    this._completeEl.innerHTML = `
      <div class="lc-title">LEVEL COMPLETE</div>
      <div class="lc-stars"></div>
      <div class="lc-progress"></div>
      <div class="lc-time"></div>
      <div class="lc-best"></div>
      <div class="lc-buttons">
        <button class="lc-btn" data-action="next">NEXT LEVEL</button>
        <button class="lc-btn" data-action="restart">RESTART</button>
        <button class="lc-btn" data-action="home">HOME</button>
      </div>
    `;
    document.body.appendChild(this._completeEl);
    this._completeEl.style.display = 'none';

    // Button references
    this._nextBtn = this._completeEl.querySelector('[data-action="next"]');
    this._restartBtn = this._completeEl.querySelector('[data-action="restart"]');
    this._homeBtn = this._completeEl.querySelector('[data-action="home"]');

    // Callbacks set by main.js
    this.onNext = null;
    this.onRestart = null;
    this.onHome = null;

    this._nextBtn.addEventListener('click', () => { if (this.onNext) this.onNext(); });
    this._restartBtn.addEventListener('click', () => { if (this.onRestart) this.onRestart(); });
    this._homeBtn.addEventListener('click', () => { if (this.onHome) this.onHome(); });

    this._flashTimer = 0;
    this._levelComplete = false;

    // Screenshot system
    this._screenshots = [];
    this._screenshotFlash = document.getElementById('screenshot-flash');
    this._screenshotBtn = document.getElementById('screenshot-btn');
    this._galleryEl = document.querySelector('.screenshots-gallery');
    this._screenshotBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.takeScreenshot();
    });
  }

  update(dt, renderer, camera, levelManager) {
    // Speed
    let speed = 0;
    if (camera.gliding) {
      speed = camera.glideSpeed;
    } else if (camera.freefalling) {
      const vx = camera.freefallVel[0], vz = camera.freefallVel[2];
      speed = Math.sqrt(vx * vx + camera.verticalVel * camera.verticalVel + vz * vz);
    }

    const mph = speed * 2.237;
    this._smoothSpeed += (mph - this._smoothSpeed) * Math.min(8 * dt, 1);

    this.speedEl.classList.add('visible');
    this.speedEl.innerHTML = (this._smoothSpeed | 0) + ' <span class="speed-unit">MPH</span>';

    // Checkpoint progress + timer
    if (levelManager && levelManager.active) {
      this._cpEl.style.display = '';
      const r = levelManager.checkpointsReached;
      const t = levelManager.totalCheckpoints;

      // Tick timer — in tutorial, wait until first glide; otherwise, first WASD/space
      if (!levelManager.goalReached) {
        if (!levelManager.timerStarted) {
          const tut = window._gameTutorial;
          if (tut && tut.active) {
            // Tutorial: only start timer once gliding begins
            const cam = window._gameCamera;
            if (cam && cam.gliding) {
              levelManager.timerStarted = true;
            }
          } else {
            const inp = window._gameInput;
            if (inp && (inp.w || inp.a || inp.s || inp.d || inp.space)) {
              levelManager.timerStarted = true;
            }
          }
        }
        if (levelManager.timerStarted) {
          levelManager.timer += dt;
        }
      }

      // Timer display
      this._timerEl.style.display = '';
      this._timerEl.textContent = LevelManager.formatTime(levelManager.timer);

      if (levelManager.goalReached) {
        this._cpEl.textContent = 'COMPLETE';
        if (!this._levelComplete) {
          this._levelComplete = true;
          this._showComplete(levelManager);
        }
      } else if (r >= t && levelManager.goal) {
        this._cpEl.textContent = r + '/' + t + ' \u2014 FIND THE GOAL';
      } else {
        this._cpEl.textContent = r + '/' + t + ' CHECKPOINTS';
      }

      // Flash effect on checkpoint hit
      if (this._flashTimer > 0) {
        this._flashTimer -= dt;
        this._cpEl.classList.add('cp-flash');
      } else {
        this._cpEl.classList.remove('cp-flash');
      }
    } else {
      this._cpEl.style.display = 'none';
      this._timerEl.style.display = 'none';
    }
  }

  _showComplete(levelManager) {
    const time = levelManager.finishTime;
    const id = levelManager.currentLevelId;
    const best = levelManager.getBestTime(id);
    const isNewBest = best != null && time <= best;

    // Stars earned this run
    const stars = levelManager.getStars(id, time);
    this._completeEl.querySelector('.lc-stars').innerHTML = LevelManager.starHTML(stars);

    // Progress bar showing how close to next star (or past previous threshold)
    this._buildProgressBar(levelManager, id, time, best);

    this._completeEl.querySelector('.lc-time').textContent =
      'TIME: ' + LevelManager.formatTime(time);
    this._completeEl.querySelector('.lc-best').textContent =
      best != null ? (isNewBest ? 'NEW BEST!' : 'BEST: ' + LevelManager.formatTime(best)) : '';

    // Show/hide next level button
    const nextId = levelManager.getNextLevelId();
    this._nextBtn.style.display = nextId ? '' : 'none';

    this._completeEl.style.display = '';

    // Release pointer lock so cursor is visible for buttons
    if (document.pointerLockElement) document.exitPointerLock();
  }

  _buildProgressBar(levelManager, levelId, time, bestTime) {
    const el = this._completeEl.querySelector('.lc-progress');
    const info = levelManager.levels.find(l => l.id === levelId);
    if (!info || !info.stars) { el.innerHTML = ''; return; }

    // thresholds: [1-star, 2-star, 3-star] — lower time = better
    // e.g. [20, 12, 9.5] means <20s=1star, <12s=2star, <9.5s=3star
    const th = info.stars;

    // Bar range: left = 1-star threshold (slowest), right = past 3-star
    const barLeft = th[0];
    const barRight = th[2] * 0.9;
    const range = barLeft - barRight;
    const toPct = (t) => Math.max(0, Math.min(100, ((barLeft - t) / range) * 100));

    // Fill = this run's time
    const fillPct = toPct(time);

    // Best score line (only if there's a previous best different from this run)
    const bestPct = bestTime != null ? toPct(bestTime) : null;
    const showBest = bestPct != null && Math.abs(bestPct - fillPct) > 1;

    // Star marker positions
    const s1Pct = 0;
    const s2Pct = toPct(th[1]);
    const s3Pct = toPct(th[2]);

    // Stars earned this run
    const earned = levelManager.getStars(levelId, time);

    const markerHTML = (pct, starNum) => {
      const active = earned >= starNum;
      return `<div class="lc-marker ${active ? 'active' : ''}" style="left:${pct.toFixed(1)}%">
        <div class="lc-marker-tick"></div>
        <div class="lc-marker-label">${starNum} &#9733;</div>
      </div>`;
    };

    const bestLineHTML = showBest
      ? `<div class="lc-best-line" style="left:${bestPct.toFixed(1)}%"><span class="lc-best-tag">PB</span></div>`
      : '';

    el.innerHTML = `
      <div class="lc-bar-wrap">
        <div class="lc-bar-fill" style="width:${fillPct.toFixed(1)}%"></div>
        ${bestLineHTML}
        ${markerHTML(s1Pct, 1)}
        ${markerHTML(s2Pct, 2)}
        ${markerHTML(s3Pct, 3)}
      </div>
    `;
  }

  flashCheckpoint() {
    this._flashTimer = 0.8;
  }

  hideComplete() {
    this._completeEl.style.display = 'none';
    this._levelComplete = false;
  }

  takeScreenshot() {
    const canvas = document.getElementById('gl');
    const dataURL = canvas.toDataURL('image/png');
    const timestamp = new Date();
    const entry = { dataURL, timestamp };
    this._screenshots.unshift(entry);

    // Flash effect
    this._screenshotFlash.classList.add('active');
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        this._screenshotFlash.classList.remove('active');
      });
    });

    this._updateGallery();
  }

  _updateGallery() {
    if (!this._galleryEl) return;
    if (this._screenshots.length === 0) {
      this._galleryEl.innerHTML = '<div class="screenshots-empty">No screenshots yet. Press <kbd>F2</kbd> during gameplay to capture.</div>';
      return;
    }

    this._galleryEl.innerHTML = '';
    this._screenshots.forEach((entry, i) => {
      const card = document.createElement('div');
      card.className = 'screenshot-card';

      const img = document.createElement('img');
      img.src = entry.dataURL;
      img.title = 'Click to open full size';
      img.addEventListener('click', () => {
        const w = window.open('');
        if (w) { w.document.write('<img src="' + entry.dataURL + '" style="max-width:100%">'); }
      });

      const info = document.createElement('div');
      info.className = 'screenshot-info';

      const time = document.createElement('span');
      time.className = 'screenshot-time';
      const h = entry.timestamp.getHours().toString().padStart(2, '0');
      const m = entry.timestamp.getMinutes().toString().padStart(2, '0');
      const s = entry.timestamp.getSeconds().toString().padStart(2, '0');
      time.textContent = h + ':' + m + ':' + s;

      const dl = document.createElement('button');
      dl.className = 'screenshot-dl';
      dl.textContent = 'SAVE';
      dl.addEventListener('click', (e) => {
        e.stopPropagation();
        const a = document.createElement('a');
        a.href = entry.dataURL;
        a.download = 'squirrelsuit_' + entry.timestamp.toISOString().replace(/[:.]/g, '-') + '.png';
        a.click();
      });

      info.appendChild(time);
      info.appendChild(dl);
      card.appendChild(img);
      card.appendChild(info);
      this._galleryEl.appendChild(card);
    });
  }
}
