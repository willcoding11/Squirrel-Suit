// ============================================================
//  TUTORIAL — step-by-step intro, skippable, remembered
// ============================================================
class Tutorial {
  constructor() {
    this.active = false;
    this.currentStep = -1;
    this._startPos = null;       // player position when step began
    this._mouseMoved = 0;        // cumulative mouse movement
    this._onFinish = null;       // callback when tutorial ends
    this._delayTimer = 0;        // countdown before advancing to next step
    this._stepDone = false;      // whether current step's check passed
    this._spawnPos = null;       // spawn position — boundary center for early steps
    this._peakPos = null;        // highest point — boundary center
    this._boundaryRadius = 15;   // max distance from spawn before glide step
    this._wasdFrames = 0;        // frames with WASD held

    // DOM
    this.overlayEl = document.getElementById('tutorial-overlay');
    this.textEl = document.getElementById('tutorial-text');
    this.hintEl = document.getElementById('tutorial-hint');
    this.skipBtn = document.getElementById('tutorial-skip');
    this.dotsEl = document.getElementById('tutorial-dots');

    this.skipBtn.addEventListener('click', () => this.skip());

    // ESC to skip (using actual Escape key, not the game's E-key binding)
    document.addEventListener('keydown', (e) => {
      if (this.active && e.code === 'Escape') this.skip();
    });

    // Step definitions
    this.steps = [
      {
        text: 'Click to begin',
        hint: '',
        allow: {},
        check: (cam, inp) => inp.locked,
        delay: 0, // no delay for this one
      },
      {
        text: 'Move your mouse to look around',
        hint: '',
        allow: { mouse: true },
        check: () => this._mouseMoved > 300,
        onEnter: () => { this._mouseMoved = 0; },
        delay: 2,
      },
      {
        text: 'Use WASD to walk around',
        hint: 'W A S D',
        allow: { mouse: true, wasd: true },
        check: (cam, inp) => {
          if (inp.w || inp.a || inp.s || inp.d) this._wasdFrames++;
          return this._wasdFrames > 60;
        },
        onEnter: () => { this._wasdFrames = 0; },
        delay: 2,
      },
      {
        text: 'Press SPACE to jump',
        hint: 'SPACE',
        allow: { mouse: true, wasd: true, space: true },
        check: (cam, inp) => inp.spacePressed && cam.grounded,
        delay: 2,
      },
      {
        text: 'Walk to a cliff edge and jump off!\nPress SPACE mid-air to deploy your suit',
        hint: 'SPACE in air',
        allow: { mouse: true, wasd: true, space: true },
        check: (cam) => cam.gliding,
        delay: 2,
      },
      {
        text: 'Aim down to gain speed, pull up to climb\nFly through the checkpoint ring!',
        hint: '',
        allow: { mouse: true, wasd: true, space: true },
        check: (cam, inp, lm) => lm.checkpointsReached >= 1,
        delay: 2,
      },
      {
        text: 'Keep flying through the checkpoints',
        hint: '',
        allow: { mouse: true, wasd: true, space: true },
        check: (cam, inp, lm) => lm.checkpointsReached >= lm.totalCheckpoints,
        delay: 2,
      },
      {
        text: 'Reach the flag to complete the level!',
        hint: '',
        allow: { mouse: true, wasd: true, space: true },
        check: (cam, inp, lm) => lm.goalReached,
        delay: 0,
      },
    ];
  }

  static get LEVEL_ID() { return 'level_1'; }

  static isDone() {
    return localStorage.getItem('squirrelsuit_tutorial_done') === '1';
  }

  static markDone() {
    localStorage.setItem('squirrelsuit_tutorial_done', '1');
  }

  setSpawn(x, y, z) {
    this._spawnPos = [x, y, z];
  }

  setPeak(x, y, z) {
    this._peakPos = [x, y, z];
  }

  start(onFinish) {
    this.active = true;
    this.currentStep = -1;
    this._onFinish = onFinish;
    this._mouseMoved = 0;
    this._anyKeyPressed = false;
    this._delayTimer = 0;
    this._stepDone = false;
    this.overlayEl.style.display = '';
    this._buildDots();
    this._advance();
  }

  skip() {
    this._end();
  }

  _end() {
    this.active = false;
    this.overlayEl.style.display = 'none';
    Tutorial.markDone();
    if (this._anyKeyHandler) {
      document.removeEventListener('keydown', this._anyKeyHandler);
      this._anyKeyHandler = null;
    }
    if (this._onFinish) this._onFinish();
  }

  _advance() {
    this.currentStep++;
    this._stepDone = false;
    this._delayTimer = 0;
    if (this.currentStep >= this.steps.length) {
      this._end();
      return;
    }
    const step = this.steps[this.currentStep];
    this.textEl.textContent = step.text;
    this.hintEl.textContent = step.hint || '';
    this._updateDots();
    if (step.onEnter) step.onEnter(this._lastCam);
  }

  _saveStart(cam) {
    this._startPos = [cam.position[0], cam.position[1], cam.position[2]];
  }

  _distFromStart(cam) {
    if (!this._startPos) return 0;
    const dx = cam.position[0] - this._startPos[0];
    const dz = cam.position[2] - this._startPos[2];
    return Math.sqrt(dx * dx + dz * dz);
  }

  _buildDots() {
    this.dotsEl.innerHTML = '';
    for (let i = 0; i < this.steps.length; i++) {
      const dot = document.createElement('span');
      dot.className = 'tut-dot';
      this.dotsEl.appendChild(dot);
    }
  }

  _updateDots() {
    const dots = this.dotsEl.children;
    for (let i = 0; i < dots.length; i++) {
      dots[i].classList.toggle('active', i <= this.currentStep);
      dots[i].classList.toggle('current', i === this.currentStep);
    }
  }

  // Call each frame before input is processed — gates controls
  filterInput(input) {
    if (!this.active || this.currentStep < 0 || this.currentStep >= this.steps.length) return;
    const allow = this.steps[this.currentStep].allow;

    // Track mouse movement for step detection
    this._mouseMoved += Math.abs(input._mouseDx) + Math.abs(input._mouseDy);

    if (!allow.mouse) {
      input._mouseDx = 0;
      input._mouseDy = 0;
    }
    if (!allow.wasd) {
      input.w = false; input.a = false; input.s = false; input.d = false;
    }
    if (!allow.space) {
      input.space = false;
      input.spacePressed = false;
    }

    // Block game-disrupting keys during tutorial
    input.menuPressed = false;
    input.devToggle = false;
    input.newSeedPressed = false;
    input.resetPressed = false;
    input.escPressed = false;
  }

  // Call each frame to check step completion
  update(dt, camera, input, levelManager) {
    if (!this.active || this.currentStep < 0 || this.currentStep >= this.steps.length) return;
    this._lastCam = camera;

    // Keep player near spawn until the glide step (index 4)
    if (this.currentStep < 4 && this._spawnPos) {
      const cx = this._spawnPos[0], cz = this._spawnPos[2], cr = this._boundaryRadius;
      const dx = camera.position[0] - cx;
      const dz = camera.position[2] - cz;
      const dist = Math.sqrt(dx * dx + dz * dz);
      if (dist > cr) {
        const scale = cr / dist;
        camera.position[0] = cx + dx * scale;
        camera.position[2] = cz + dz * scale;
      }
    }

    // Save start pos when entering movement steps
    if (this.currentStep === 2 && !this._startPos) {
      this._saveStart(camera);
    }

    const step = this.steps[this.currentStep];

    // If step already completed, count down the delay
    if (this._stepDone) {
      this._delayTimer -= dt;
      if (this._delayTimer <= 0) {
        this._advance();
      }
      return;
    }

    // Check if step is complete
    const done = step.checkOverride
      ? step.checkOverride()
      : step.check(camera, input, levelManager);

    if (done) {
      const delay = step.delay || 0;
      if (delay > 0) {
        this._stepDone = true;
        this._delayTimer = delay;
      } else {
        this._advance();
      }
    }
  }
}
