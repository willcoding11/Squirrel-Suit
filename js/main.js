// ============================================================
//  MAIN LOOP
// ============================================================
// One-time localStorage reset (remove this block after first load)
if (!localStorage.getItem('squirrelsuit_reset_v1')) {
  localStorage.removeItem('squirrelsuit_progress');
  localStorage.removeItem('squirrelsuit_times');
  localStorage.removeItem('squirrelsuit_tutorial_done');
  localStorage.setItem('squirrelsuit_reset_v1', '1');
}

(() => {
  const canvas = document.getElementById('gl');
  const renderer = new Renderer(canvas);
  const camera = new Camera();
  const input = new Input(canvas);
  window._gameInput = input;
  const scene = new Scene(renderer.gl);
  const hud = new HUD();
  const devMode = new DevMode(scene, camera);
  const levelManager = new LevelManager();
  const tutorial = new Tutorial();
  window._gameCamera = camera;
  window._gameTutorial = tutorial;

  // Height scale multipliers for mountain modes
  const HEIGHT_SCALES = {
    'normal': 1.0,
    'steep': 2.2,
    'super-steep': 4.0,
  };
  let currentHeightScale = 1.0;
  let currentSeed = null; // Track the active seed for display

  // Lighting setup
  const sun = {
    direction: new Float32Array(3),
    color: new Float32Array(3),
    ambient: new Float32Array(3),
    fogColor: new Float32Array(3),
    fogNear: 200,
    fogFar: 600,
    skyTop: new Float32Array(3),
    skyHorizon: new Float32Array(3),
  };

  // Day/night — manual control with [ and ]
  const TIME_SPEED = 0.15; // how fast keys move time
  let dayTime = 0.35; // start at mid-morning

  function lerpF(a, b, t) { return a + (b - a) * t; }
  function lerpV3(out, a, b, t) {
    out[0] = a[0] + (b[0] - a[0]) * t;
    out[1] = a[1] + (b[1] - a[1]) * t;
    out[2] = a[2] + (b[2] - a[2]) * t;
  }

  function updateSun(dt) {
    // No auto-advance — controlled by [ ] keys only

    // Sun angle: 0=midnight(below), 0.25=sunrise(horizon), 0.5=noon(top), 0.75=sunset(horizon)
    const angle = dayTime * Math.PI * 2;
    // Sun orbits in a tilted plane
    sun.direction[0] = Math.sin(angle) * 0.3;
    sun.direction[1] = -Math.cos(angle);          // -1 at midnight, +1 at noon
    sun.direction[2] = Math.sin(angle) * 0.15;
    vec3.normalize(sun.direction, sun.direction);

    const sunY = sun.direction[1]; // -1 to 1

    // How much sun is above horizon
    const sunUp = Math.max(0, sunY);
    // Sunrise/sunset zone
    const sunsetT = 1.0 - Math.min(1, Math.max(0, (sunY - 0.0) / 0.25));  // 1 at horizon, 0 when high

    // Sun color: warm at horizon, bright white at noon, dim at night
    const dayIntensity = Math.max(0, Math.min(1, (sunY + 0.05) / 0.55));
    sun.color[0] = lerpF(0.05, lerpF(1.5, 1.3, sunsetT), dayIntensity);
    sun.color[1] = lerpF(0.05, lerpF(1.15, 0.7, sunsetT), dayIntensity);
    sun.color[2] = lerpF(0.08, lerpF(0.95, 0.3, sunsetT), dayIntensity);

    // Ambient: blueish during day, dark at night
    sun.ambient[0] = lerpF(0.04, lerpF(0.25, 0.18, sunsetT), dayIntensity);
    sun.ambient[1] = lerpF(0.04, lerpF(0.28, 0.12, sunsetT), dayIntensity);
    sun.ambient[2] = lerpF(0.06, lerpF(0.35, 0.15, sunsetT), dayIntensity);

    // Sky top: deep blue during day, warm bleed at sunset, dark at night
    const nightSkyTop = [0.01, 0.01, 0.04];
    const daySkyTop = [0.10, 0.20, 0.50];
    const sunsetSkyTop = [0.35, 0.12, 0.25];
    if (dayIntensity > 0.5) {
      const t2 = (dayIntensity - 0.5) * 2;
      // Ease the transition so sunset colors linger longer into the upper sky
      const t2e = t2 * t2;
      lerpV3(sun.skyTop, sunsetSkyTop, daySkyTop, t2e);
    } else {
      const t2 = dayIntensity * 2;
      const t2e = 1.0 - (1.0 - t2) * (1.0 - t2);
      lerpV3(sun.skyTop, nightSkyTop, sunsetSkyTop, t2e);
    }

    // Sky horizon: pale blue during day, rich orange at sunset, dark at night
    const nightHorizon = [0.02, 0.02, 0.05];
    const dayHorizon = [0.58, 0.68, 0.80];
    const sunsetHorizon = [0.75, 0.30, 0.10];
    if (dayIntensity > 0.5) {
      const t2 = (dayIntensity - 0.5) * 2;
      const t2e = t2 * t2;
      lerpV3(sun.skyHorizon, sunsetHorizon, dayHorizon, t2e);
    } else {
      const t2 = dayIntensity * 2;
      const t2e = 1.0 - (1.0 - t2) * (1.0 - t2);
      lerpV3(sun.skyHorizon, nightHorizon, sunsetHorizon, t2e);
    }

    // Fog matches horizon
    sun.fogColor[0] = sun.skyHorizon[0];
    sun.fogColor[1] = sun.skyHorizon[1];
    sun.fogColor[2] = sun.skyHorizon[2];

    // Mark shadows dirty since sun moved
    shadowDirty = true;
  }

  // Shadow mapping state
  const _lightPos = new Float32Array(3);
  const _lightTarget = new Float32Array(3);
  const _lightView = mat4.create();
  const _lightProj = mat4.create();
  const _lightVP = mat4.create();
  let shadowDirty = true;
  let shadowFrameCounter = 99;

  // Initialize sun for first frame
  updateSun(0);

  // Find highest point and spawn there
  let peak = scene.findHighestPoint();

  function resetToTop() {
    camera.position[0] = peak.x;
    camera.position[2] = peak.z;
    camera.position[1] = peak.y + camera.playerHeight;
    camera.verticalVel = 0;
    camera.grounded = true;
    camera.stopGlide();
  }

  // Generate random menu background terrain
  function generateMenuBackground() {
    const menuSeed = Math.floor(Math.random() * 2147483647);
    currentSeed = menuSeed;
    const menuScale = 1.0;
    Noise.seed(menuSeed);
    const times = [0.27, 0.50, 0.72, 0.74]; // morning, midday, afternoon, sunset
    dayTime = times[Math.floor(Math.random() * times.length)];
    updateSun(0);
    // Place camera high up immediately so terrain is never seen from below
    camera.position[0] = 0;
    camera.position[1] = 200;
    camera.position[2] = 0;
    camera.pitch = -10 * DEG;
    scene._onRebuildComplete = () => {
      peak = scene.findHighestPoint();
      resetToTop();
      shadowDirty = true;
      scene._onRebuildComplete = null;
    };
    scene.rebuild(menuSeed, menuScale);
    updateSeedDisplay();
  }

  // Tutorial launch — loads level 1 as the tutorial level
  async function startTutorial() {
    modeSelect.style.display = 'none';
    hudEl.style.display = '';
    gameStarted = true;
    document.getElementById('seed-display').style.display = 'none';

    const mapData = await levelManager.loadLevel(Tutorial.LEVEL_ID);
    const tutSeed = mapData.seed || Math.floor(Math.random() * 2147483647);
    const tutHeightScale = levelManager.currentLevelInfo.heightScale || 1.0;
    currentSeed = tutSeed;
    currentHeightScale = tutHeightScale;
    Noise.seed(tutSeed);
    dayTime = mapData.dayTime || 0.5;

    function finishTutorialSetup() {
      levelManager.spawnMarkers(scene);
      peak = scene.findHighestPoint();
      updateSun(0);
      shadowDirty = true;

      if (levelManager.spawnPoint) {
        const sp = levelManager.spawnPoint;
        camera.position[0] = sp.x;
        camera.position[1] = sp.y + camera.playerHeight;
        camera.position[2] = sp.z;
        camera.yaw = sp.yaw || 0;
        camera.verticalVel = 0;
        camera.grounded = true;
        camera.stopGlide();
      } else {
        resetToTop();
      }

      const sp2 = levelManager.spawnPoint;
      if (sp2) tutorial.setSpawn(sp2.x, sp2.y, sp2.z);
      tutorial.setPeak(peak.x, peak.y, peak.z);
      tutorial.start(() => {
        // Tutorial ended — if goal was reached, let the level complete screen
        // handle navigation (next/restart/home). Otherwise (skipped), go home.
        if (levelManager.goalReached) return;
        gameStarted = false;
        levelManager.active = false;
        modeSelect.style.display = '';
        hudEl.style.display = 'none';
        hud.hideComplete();
        if (input.locked) document.exitPointerLock();
        levelManager.updateLevelButtons();
        generateMenuBackground();
      });
    }

    scene._onRebuildComplete = () => {
      finishTutorialSetup();
      scene._onRebuildComplete = null;
    };
    scene.rebuild(tutSeed, tutHeightScale);
  }

  let lastTime = performance.now();
  let settingsOpen = false;
  let gameStarted = false;

  // Mode selection
  const modeSelect = document.getElementById('mode-select');
  const hudEl = document.getElementById('hud');

  // Settings panel
  const settingsPanel = document.getElementById('settings-panel');
  const setClouds = document.getElementById('set-clouds');
  const setTreeDist = document.getElementById('set-tree-dist');
  const setTreeDistVal = document.getElementById('set-tree-dist-val');
  const setTime = document.getElementById('set-time');

  setClouds.addEventListener('change', () => {
    renderer.cloudsEnabled = setClouds.checked;
  });
  setTreeDist.addEventListener('input', () => {
    const v = parseInt(setTreeDist.value);
    setTreeDistVal.textContent = v;
    scene.treeCullDist = v;
  });
  setTime.addEventListener('change', () => {
    dayTime = parseInt(setTime.value) / 100;
    updateSun(0);
  });

  // Menu settings — synced with in-game settings
  const menuClouds = document.getElementById('menu-clouds');
  const menuTreeDist = document.getElementById('menu-tree-dist');
  const menuTreeDistVal = document.getElementById('menu-tree-dist-val');
  const menuTime = document.getElementById('menu-time');

  menuClouds.addEventListener('change', () => {
    renderer.cloudsEnabled = menuClouds.checked;
    setClouds.checked = menuClouds.checked;
  });
  menuTreeDist.addEventListener('input', () => {
    const v = parseInt(menuTreeDist.value);
    menuTreeDistVal.textContent = v;
    scene.treeCullDist = v;
    setTreeDist.value = v;
    setTreeDistVal.textContent = v;
  });
  menuTime.addEventListener('change', () => {
    dayTime = parseInt(menuTime.value) / 100;
    updateSun(0);
    setTime.value = menuTime.value;
  });

  // Keep in-game settings synced back to menu
  setClouds.addEventListener('change', () => {
    menuClouds.checked = setClouds.checked;
  });
  setTreeDist.addEventListener('input', () => {
    menuTreeDist.value = setTreeDist.value;
    menuTreeDistVal.textContent = setTreeDist.value;
  });
  setTime.addEventListener('change', () => {
    menuTime.value = setTime.value;
  });

  function toggleSettings() {
    settingsOpen = !settingsOpen;
    settingsPanel.classList.toggle('open', settingsOpen);
    if (settingsOpen && input.locked) {
      document.exitPointerLock();
    }
  }

  // Seed display elements
  const seedValueEl = document.getElementById('seed-value');
  const menuSeedValueEl = document.getElementById('menu-seed-value');
  const copySeedBtn = document.getElementById('copy-seed');
  const seedInput = document.getElementById('seed-input');

  function updateSeedDisplay() {
    if (currentSeed !== null) {
      seedValueEl.textContent = currentSeed;
      menuSeedValueEl.textContent = currentSeed;
    }
  }

  copySeedBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (currentSeed !== null) {
      navigator.clipboard.writeText(String(currentSeed)).then(() => {
        copySeedBtn.textContent = 'COPIED';
        setTimeout(() => { copySeedBtn.textContent = 'COPY'; }, 1200);
      });
    }
  });

  // Only allow numeric input for seed field
  seedInput.addEventListener('input', () => {
    seedInput.value = seedInput.value.replace(/[^0-9]/g, '');
  });

  // Prevent pointer lock when clicking seed input
  seedInput.addEventListener('mousedown', (e) => e.stopPropagation());

  // Tab switching
  document.querySelectorAll('.mode-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.mode-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      document.querySelectorAll('.tab-panel').forEach(p => p.style.display = 'none');
      document.getElementById('tab-' + tab.dataset.tab).style.display = '';
    });
  });

  const seedDisplayEl = document.getElementById('seed-display');

  // Free Play buttons
  document.querySelectorAll('.mode-btn[data-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.mode;
      currentHeightScale = HEIGHT_SCALES[mode];

      modeSelect.style.display = 'none';
      hudEl.style.display = '';
      gameStarted = true;
      levelManager.active = false;
      seedDisplayEl.style.display = '';

      // Rebuild terrain with new height scale
      const seedInput = document.getElementById('seed-input');
      const typed = seedInput.value.trim();
      let newSeed;
      if (typed !== '') {
        newSeed = parseInt(typed, 10);
        if (isNaN(newSeed) || newSeed < 1) newSeed = Math.floor(Math.random() * 2147483647);
        newSeed = newSeed % 2147483647 || 1;
      } else {
        newSeed = Math.floor(Math.random() * 2147483647);
      }
      seedInput.value = '';
      currentSeed = newSeed;
      updateSeedDisplay();
      Noise.seed(newSeed);
      scene._onRebuildComplete = () => {
        peak = scene.findHighestPoint();
        resetToTop();
        shadowDirty = true;
        scene._onRebuildComplete = null;
      };
      scene.rebuild(newSeed, currentHeightScale);
    });
  });

  // Replay tutorial button
  document.getElementById('replay-tutorial').addEventListener('click', () => {
    startTutorial();
  });

  // Play current seed button — jump into the background terrain as-is
  document.getElementById('play-current-seed').addEventListener('click', () => {
    modeSelect.style.display = 'none';
    hudEl.style.display = '';
    gameStarted = true;
    levelManager.active = false;
    currentHeightScale = 1.0;
    seedDisplayEl.style.display = '';

    // Terrain is already loaded from generateMenuBackground — just spawn at peak
    peak = scene.findHighestPoint();
    resetToTop();
    shadowDirty = true;
  });

  // Load and start a level by id
  async function startLevel(levelId) {
    // Immediately clear old level state so the complete screen disappears
    // and the game loop doesn't process stale goalReached
    levelManager.active = false;
    levelManager.goalReached = false;
    hud.hideComplete();
    gameStarted = false; // pause game loop updates while loading

    modeSelect.style.display = 'none';
    hudEl.style.display = '';
    seedDisplayEl.style.display = 'none';

    const mapData = await levelManager.loadLevel(levelId);
    const levelSeed = mapData.seed || Math.floor(Math.random() * 2147483647);
    const levelHeightScale = levelManager.currentLevelInfo.heightScale || 1.0;
    currentSeed = levelSeed;
    currentHeightScale = levelHeightScale;
    Noise.seed(levelSeed);
    dayTime = mapData.dayTime || 0.5;

    scene._onRebuildComplete = () => {
      levelManager.spawnMarkers(scene);
      peak = scene.findHighestPoint();
      updateSun(0);
      shadowDirty = true;

      if (levelManager.spawnPoint) {
        const sp = levelManager.spawnPoint;
        camera.position[0] = sp.x;
        camera.position[1] = sp.y + camera.playerHeight;
        camera.position[2] = sp.z;
        camera.yaw = sp.yaw || 0;
        camera.verticalVel = 0;
        camera.grounded = true;
        camera.stopGlide();
      } else {
        resetToTop();
      }
      gameStarted = true; // resume game loop after spawn is set
      scene._onRebuildComplete = null;
    };
    scene.rebuild(levelSeed, levelHeightScale);
  }

  // Level buttons
  document.querySelectorAll('.level-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const levelId = btn.dataset.level;
      if (!levelManager.isUnlocked(levelId)) return;
      startLevel(levelId);
    });
  });

  // Level complete menu callbacks
  hud.onNext = () => {
    const nextId = levelManager.getNextLevelId();
    if (nextId) startLevel(nextId);
  };
  hud.onRestart = () => {
    if (levelManager.currentLevelId) startLevel(levelManager.currentLevelId);
  };
  hud.onHome = () => {
    gameStarted = false;
    levelManager.active = false;
    modeSelect.style.display = '';
    hudEl.style.display = 'none';
    hud.hideComplete();
    if (input.locked) document.exitPointerLock();
    if (devMode.active) devMode.toggle();
    levelManager.updateLevelButtons();
    generateMenuBackground();
  };

  window.addEventListener('resize', () => renderer.resize());
  camera.updateProjection(renderer.aspect);

  // Boot: tutorial on first visit, menu otherwise
  levelManager.updateLevelButtons();
  if (!Tutorial.isDone()) {
    startTutorial();
  } else {
    generateMenuBackground();
  }

  function frame(now) {
    requestAnimationFrame(frame);

    const dt = Math.min((now - lastTime) / 1000, 0.05); // Cap at 50ms
    lastTime = now;

    // Menu camera: slowly rotate at peak
    if (!gameStarted) {
      camera.yaw += dt * 0.04;
      camera.pitch = -5 * DEG;
      camera._updateVectors();
      // Build view matrix for menu
      const t = [camera.position[0] + camera.front[0], camera.position[1] + camera.front[1], camera.position[2] + camera.front[2]];
      mat4.lookAt(camera.viewMatrix, camera.position, t, camera.up);
      camera.updateProjection(renderer.aspect);

      // Render menu scene
      const { cubeCount, sphereCount, cylCount, coneCount, octRingCount } = scene.updateInstances(camera.position, sun.fogFar, camera.viewMatrix, camera.projMatrix);
      renderer.beginFrame();
      renderer.drawSky(camera, sun, now * 0.001);
      renderer.setMainUniforms(camera, sun);
      renderer.drawMesh(scene.terrain);
      renderer.drawInstanced(scene.cubeMesh, cubeCount);
      renderer.drawInstanced(scene.sphereMesh, sphereCount);
      renderer.drawInstanced(scene.cylinderMesh, cylCount);
      renderer.drawInstanced(scene.coneMesh, coneCount);
      renderer.drawInstanced(scene.octRingMesh, octRingCount);
      renderer.drawWater(scene.waterMesh, camera, sun, now * 0.001);
      input.endFrame();
      return;
    }

    // Tutorial input gating & step checks — must happen before anything reads input
    if (tutorial.active) {
      tutorial.filterInput(input);
      tutorial.update(dt, camera, input, levelManager);
    }

    // Block all player input when level complete screen is showing
    if (levelManager.goalReached) {
      input.consumeMouse();
      input.endFrame();
      // Still render the scene behind the complete screen
      camera._updateVectors();
      const t2 = [camera.position[0] + camera.front[0], camera.position[1] + camera.front[1], camera.position[2] + camera.front[2]];
      mat4.lookAt(camera.viewMatrix, camera.position, t2, camera.up);
      camera.updateProjection(renderer.aspect);
      const { cubeCount, sphereCount, cylCount, coneCount, octRingCount } = scene.updateInstances(camera.position, sun.fogFar, camera.viewMatrix, camera.projMatrix);
      renderer.beginFrame();
      renderer.drawSky(camera, sun, now * 0.001);
      renderer.setMainUniforms(camera, sun);
      renderer.drawMesh(scene.terrain);
      renderer.drawInstanced(scene.cubeMesh, cubeCount);
      renderer.drawInstanced(scene.sphereMesh, sphereCount);
      renderer.drawInstanced(scene.cylinderMesh, cylCount);
      renderer.drawInstanced(scene.coneMesh, coneCount);
      renderer.drawInstanced(scene.octRingMesh, octRingCount);
      renderer.drawWater(scene.waterMesh, camera, sun, now * 0.001);
      hud.update(dt, renderer, camera, levelManager);
      return;
    }

    // Input
    const [mx, my] = input.consumeMouse();
    if (input.locked) camera.handleMouse(mx, my);

    // Glide toggle: space while gliding disengages, space while airborne engages
    if (input.spacePressed && !camera.grounded) {
      if (camera.gliding) {
        camera.disengageGlide();
      } else {
        camera.startGlide();
      }
    }

    // Reset: press T (skip if dev mode is active — T is used for teleport to spawn there)
    if (input.resetPressed && !devMode.active) {
      if (levelManager.active) {
        // Reset level progress and teleport to spawn
        levelManager.reset();
        levelManager.spawnMarkers(scene);
        hud.hideComplete();
        if (levelManager.spawnPoint) {
          const sp = levelManager.spawnPoint;
          camera.position[0] = sp.x;
          camera.position[1] = sp.y + camera.playerHeight;
          camera.position[2] = sp.z;
          camera.yaw = sp.yaw || 0;
          camera.verticalVel = 0;
          camera.grounded = true;
          camera.stopGlide();
        } else {
          resetToTop();
        }
      } else {
        resetToTop();
      }
    }

    // Settings toggle: ESC
    if (input.escPressed) {
      toggleSettings();
    }

    // Return to menu: press M
    if (input.menuPressed) {
      gameStarted = false;
      levelManager.active = false;
      modeSelect.style.display = '';
      hudEl.style.display = 'none';
      hud.hideComplete();
      if (input.locked) document.exitPointerLock();
      if (devMode.active) devMode.toggle();
      levelManager.updateLevelButtons();
      generateMenuBackground();
    }

    // Dev mode toggle
    if (input.devToggle) {
      devMode.toggle();
    }

    // New seed: press U — regenerate entire world (async via Web Worker) — disabled in level mode
    if (input.newSeedPressed && !scene._rebuilding && !levelManager.active) {
      const newSeed = Math.floor(Math.random() * 2147483647);
      Noise.seed(newSeed);
      scene._onRebuildComplete = () => {
        peak = scene.findHighestPoint();
        resetToTop();
        shadowDirty = true;
        scene._onRebuildComplete = null;
      };
      scene.rebuild(newSeed, currentHeightScale);
    }

    // Day/night — hold [ or ] to change time of day
    if (input.timeForward || input.timeBack) {
      const dir = input.timeForward ? 1 : -1;
      dayTime = ((dayTime + dir * TIME_SPEED * dt) % 1.0 + 1.0) % 1.0;
      updateSun(0);
    }

    // Update
    camera.update(dt, input, (x, y, z) => scene.getHeight3D(x, y, z), (x, z) => scene.getWaterSurface(x, z));
    camera.updateProjection(renderer.aspect);

    // Shadow map — update every 4 frames for performance (terrain only, no trees)
    shadowFrameCounter++;
    if (shadowDirty && shadowFrameCounter >= 4) {
      shadowFrameCounter = 0;
      shadowDirty = false;
      const shadowExtent = 500;
      _lightTarget[0] = 0;
      _lightTarget[1] = 20;
      _lightTarget[2] = 0;
      _lightPos[0] = _lightTarget[0] + sun.direction[0] * 400;
      _lightPos[1] = _lightTarget[1] + sun.direction[1] * 400;
      _lightPos[2] = _lightTarget[2] + sun.direction[2] * 400;
      mat4.lookAt(_lightView, _lightPos, _lightTarget, [0, 1, 0]);
      mat4.ortho(_lightProj, -shadowExtent, shadowExtent, -shadowExtent, shadowExtent, 1, 1000);
      mat4.multiply(_lightVP, _lightProj, _lightView);

      renderer.beginShadowPass(_lightVP);
      renderer.drawShadowMesh(scene.terrain);
      renderer.endShadowPass();
    }

    // Cull & build instance buffers for camera view
    // Rotate checkpoint octring entities
    if (levelManager.active) {
      for (const e of scene.entities) {
        if (e.tag === 'lv-checkpoint' && e.type === 'octring') {
          e.ry += dt * 1.5;
        }
      }
    }

    const { cubeCount, sphereCount, cylCount, coneCount, octRingCount } = scene.updateInstances(camera.position, sun.fogFar, camera.viewMatrix, camera.projMatrix);

    // Render
    renderer.beginFrame();
    renderer.drawSky(camera, sun, now * 0.001);
    renderer.setMainUniforms(camera, sun);
    renderer.drawMesh(scene.terrain);
    renderer.drawInstanced(scene.cubeMesh, cubeCount);
    renderer.drawInstanced(scene.sphereMesh, sphereCount);
    renderer.drawInstanced(scene.cylinderMesh, cylCount);
    renderer.drawInstanced(scene.coneMesh, coneCount);
    renderer.drawInstanced(scene.octRingMesh, octRingCount);
    renderer.drawWater(scene.waterMesh, camera, sun, now * 0.001);

    // Dev mode — sync dayTime, seed, and heightScale for export
    devMode.dayTime = dayTime;
    devMode.seed = currentSeed;
    devMode.heightScale = currentHeightScale;
    devMode.update(dt, input);
    if (devMode._terrainRebuilt) {
      shadowDirty = true;
      devMode._terrainRebuilt = false;
    }

    // Level checkpoint progress
    if (levelManager.active) {
      const evt = levelManager.checkProgress(camera.position[0], camera.position[1], camera.position[2]);
      if (evt) {
        if (evt.type === 'checkpoint') hud.flashCheckpoint();
      }
    }

    // Screenshot (F2)
    if (input.screenshotPressed) {
      hud.takeScreenshot();
    }

    // HUD
    hud.update(dt, renderer, camera, levelManager);

    // Clear edge-triggered inputs
    input.endFrame();
  }

  requestAnimationFrame(frame);
})();
