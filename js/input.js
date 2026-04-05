// ============================================================
//  INPUT HANDLER
// ============================================================
class Input {
  constructor(canvas) {
    this.w = false; this.a = false; this.s = false; this.d = false;
    this.space = false; this.shift = false;
    this.locked = false;

    // Edge-triggered inputs (true for one frame only)
    this.spacePressed = false;
    this.resetPressed = false;
    this.newSeedPressed = false;
    this.escPressed = false;
    this.timeForward = false;
    this.timeBack = false;

    // Dev mode inputs
    this.devToggle = false;
    this.devPlace = false;     // C — place checkpoint
    this.devGoal = false;      // G — place goal
    this.devDelete = false;    // X — delete nearest marker
    this.devExport = false;    // P — export map
    this.devUndo = false;      // Ctrl+Z — undo
    this.devSpawn = false;     // B — place spawn
    this.devImport = false;    // I — import map
    this.devClearCPs = false;  // Shift+X — clear all checkpoints
    this.devTeleportSpawn = false; // T — teleport to spawn
    this.menuPressed = false;   // M — return to menu
    this.screenshotPressed = false; // F2 — take screenshot
    this.mouseLeft = false;    // left click held
    this.mouseRight = false;   // right click held

    this._canvas = canvas;
    this._mouseDx = 0;
    this._mouseDy = 0;

    document.addEventListener('keydown', e => this._onKey(e, true));
    document.addEventListener('keyup', e => this._onKey(e, false));

    canvas.addEventListener('click', () => {
      if (!this.locked) canvas.requestPointerLock();
    });

    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === canvas;
    });

    canvas.addEventListener('mousedown', e => {
      if (!this.locked) return;
      if (e.button === 0) this.mouseLeft = true;
      if (e.button === 2) this.mouseRight = true;
    });
    canvas.addEventListener('mouseup', e => {
      if (e.button === 0) this.mouseLeft = false;
      if (e.button === 2) this.mouseRight = false;
    });
    canvas.addEventListener('contextmenu', e => e.preventDefault());

    document.addEventListener('mousemove', e => {
      if (!this.locked) return;
      // Clamp individual event deltas — browsers (especially on Windows) can
      // report huge garbage movementX/Y values during pointer lock, frame
      // stalls, or tab switches.  150px per event is already very fast mouse
      // movement; anything beyond that is almost certainly a driver/browser
      // glitch that would yank the camera to a random direction.
      const clamp = 150;
      const mx = Math.max(-clamp, Math.min(clamp, e.movementX));
      const my = Math.max(-clamp, Math.min(clamp, e.movementY));
      this._mouseDx += mx;
      this._mouseDy += my;
    });
  }

  _onKey(e, down) {
    switch (e.code) {
      case 'KeyW': case 'ArrowUp':    this.w = down; break;
      case 'KeyA': case 'ArrowLeft':   this.a = down; break;
      case 'KeyS': case 'ArrowDown':   this.s = down; break;
      case 'KeyD': case 'ArrowRight':  this.d = down; break;
      case 'Space':
        if (down && !this.space) this.spacePressed = true;
        this.space = down;
        e.preventDefault();
        break;
      case 'ShiftLeft': case 'ShiftRight': this.shift = down; break;
      case 'KeyT':
        if (down) { this.resetPressed = true; this.devTeleportSpawn = true; }
        break;
      case 'KeyU':
        if (down) this.newSeedPressed = true;
        break;
      case 'KeyE':
        if (down) this.escPressed = true;
        break;
      case 'BracketRight': this.timeForward = down; break;
      case 'BracketLeft':  this.timeBack = down; break;
      case 'Backquote':
        if (down) this.devToggle = true;
        break;
      case 'KeyC':
        if (down) this.devPlace = true;
        break;
      case 'KeyG':
        if (down) this.devGoal = true;
        break;
      case 'KeyX':
        if (down && e.shiftKey) this.devClearCPs = true;
        else if (down) this.devDelete = true;
        break;
      case 'KeyP':
        if (down) this.devExport = true;
        break;
      case 'KeyZ':
        if (down && e.ctrlKey) { this.devUndo = true; e.preventDefault(); }
        break;
      case 'KeyB':
        if (down) this.devSpawn = true;
        break;
      case 'KeyI':
        if (down) this.devImport = true;
        break;
      case 'KeyM':
        if (down) this.menuPressed = true;
        break;
      case 'F2':
        if (down) this.screenshotPressed = true;
        e.preventDefault();
        break;
    }
  }

  consumeMouse() {
    const dx = this._mouseDx, dy = this._mouseDy;
    this._mouseDx = 0;
    this._mouseDy = 0;
    return [dx, dy];
  }

  // Call at end of frame to clear edge-triggered flags
  endFrame() {
    this.spacePressed = false;
    this.resetPressed = false;
    this.newSeedPressed = false;
    this.escPressed = false;
    this.devToggle = false;
    this.devPlace = false;
    this.devGoal = false;
    this.devDelete = false;
    this.devExport = false;
    this.devUndo = false;
    this.devSpawn = false;
    this.devImport = false;
    this.devClearCPs = false;
    this.devTeleportSpawn = false;
    this.menuPressed = false;
    this.screenshotPressed = false;
  }
}
