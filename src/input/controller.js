/**
 * AETHER RIFT — Unified Input Controller (Keyboard, Mouse, Touch Dual-Stick)
 * Produces deterministic bitmask + byte-quantized aim frames matching ReplayPlayer bit-for-bit.
 */

import { INPUT_BITS } from '../engine/constants.js';
import { quantizeAngleToByte, dequantizeByteToAngle } from '../engine/replay.js';
import { screenToArena } from '../render/renderer.js';

const MOVE_KEYS = new Set([
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
]);

const GAMEPLAY_PREVENT_KEYS = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
]);

function isEditableTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return Boolean(target.isContentEditable);
}

function hasOpenModalDialog() {
  if (typeof document === 'undefined') return false;
  return Boolean(document.querySelector('dialog[open]'));
}

/**
 * Creates the input controller bound to the arena canvas and optional touch controls container.
 * @param {HTMLCanvasElement} canvas
 * @param {object} renderer
 * @param {HTMLElement|null} touchControlsEl
 * @param {object} [callbacks]
 * @param {() => void} [callbacks.onPause]
 * @param {() => void} [callbacks.onTelemetryToggle]
 * @param {(enabled: boolean) => void} [callbacks.onAutoFireChange]
 * @param {() => void} [callbacks.onAIToggle]
 * @param {() => void} [callbacks.onCyclePosture]
 * @param {() => void} [callbacks.onFirstGesture]
 */
export function createInputController(canvas, renderer, touchControlsEl = null, callbacks = {}) {
  let enabled = false;
  let autoFire = false;
  let touchActive =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches;

  const heldCodes = new Set();
  let mouseFireHeld = false;
  let mouseChronoHeld = false;
  let mouseCanvasActive = false;
  let dashQueued = false;

  let hasPointerAim = false;
  let pointerClientX = 0;
  let pointerClientY = 0;
  let lastAimAngle = 0;

  // Touch dual-stick state
  let movePointerId = null;
  let touchMoveX = 0;
  let touchMoveY = 0;

  let firePointerId = null;
  let fireOriginX = 0;
  let fireOriginY = 0;
  let touchAimActive = false;
  let touchAimAngle = 0;
  let touchFireHeld = false;

  let dashPointerId = null;
  let touchDashHeld = false;

  let chronoPointerId = null;
  let touchChronoHeld = false;

  // Optional touch DOM references
  const movePad = touchControlsEl ? touchControlsEl.querySelector('#touch-move-pad') : null;
  const moveKnob = touchControlsEl ? touchControlsEl.querySelector('#touch-move-knob') : null;
  const btnFire = touchControlsEl ? touchControlsEl.querySelector('#touch-btn-fire') : null;
  const btnDash = touchControlsEl ? touchControlsEl.querySelector('#touch-btn-dash') : null;
  const btnChrono = touchControlsEl ? touchControlsEl.querySelector('#touch-btn-chrono') : null;
  const btnAutoFire = touchControlsEl ? touchControlsEl.querySelector('#touch-btn-autofire') : null;

  const cleanups = [];
  function listen(target, type, handler, options) {
    if (!target) return;
    target.addEventListener(type, handler, options);
    cleanups.push(() => target.removeEventListener(type, handler, options));
  }

  function updateMoveKnob(dxPx, dyPx) {
    if (!moveKnob) return;
    moveKnob.style.setProperty('--stick-x', `${dxPx.toFixed(1)}px`);
    moveKnob.style.setProperty('--stick-y', `${dyPx.toFixed(1)}px`);
  }

  function syncAutoFireUI() {
    if (btnAutoFire) {
      btnAutoFire.setAttribute('aria-pressed', autoFire ? 'true' : 'false');
    }
    if (typeof callbacks.onAutoFireChange === 'function') {
      callbacks.onAutoFireChange(autoFire);
    }
  }

  function setAutoFire(next) {
    const coerced = Boolean(next);
    if (autoFire !== coerced) {
      autoFire = coerced;
      syncAutoFireUI();
    } else if (btnAutoFire) {
      btnAutoFire.setAttribute('aria-pressed', autoFire ? 'true' : 'false');
    }
  }

  function toggleAutoFire() {
    setAutoFire(!autoFire);
  }

  function clearState() {
    heldCodes.clear();
    mouseFireHeld = false;
    mouseChronoHeld = false;
    mouseCanvasActive = false;
    dashQueued = false;

    movePointerId = null;
    touchMoveX = 0;
    touchMoveY = 0;
    updateMoveKnob(0, 0);

    firePointerId = null;
    touchAimActive = false;
    touchFireHeld = false;
    if (btnFire) btnFire.dataset.active = 'false';

    dashPointerId = null;
    touchDashHeld = false;
    if (btnDash) btnDash.dataset.active = 'false';

    chronoPointerId = null;
    touchChronoHeld = false;
    if (btnChrono) btnChrono.dataset.active = 'false';
  }

  function setEnabled(next) {
    enabled = Boolean(next);
    if (!enabled) {
      clearState();
    }
  }

  // --- Keyboard Listeners ---
  listen(window, 'keydown', (e) => {
    if (typeof callbacks.onFirstGesture === 'function') {
      callbacks.onFirstGesture();
    }

    if (e.code === 'F3') {
      e.preventDefault();
      if (typeof callbacks.onTelemetryToggle === 'function') {
        callbacks.onTelemetryToggle();
      }
      return;
    }

    // Never interfere with typing in form controls or open native <dialog> modals
    if (isEditableTarget(e.target) || hasOpenModalDialog()) {
      return;
    }

    if (!enabled) {
      if (e.code === 'KeyI' && !e.repeat && typeof callbacks.onAIToggle === 'function') {
        e.preventDefault();
        callbacks.onAIToggle();
      } else if (e.code === 'KeyV' && !e.repeat && typeof callbacks.onCyclePosture === 'function') {
        e.preventDefault();
        callbacks.onCyclePosture();
      } else if ((e.code === 'KeyP' || e.code === 'Escape') && !e.repeat && typeof callbacks.onPause === 'function') {
        e.preventDefault();
        callbacks.onPause();
      }
      return;
    }

    if (e.code === 'KeyI' && !e.repeat && typeof callbacks.onAIToggle === 'function') {
      e.preventDefault();
      callbacks.onAIToggle();
      return;
    }

    if (e.code === 'KeyV' && !e.repeat && typeof callbacks.onCyclePosture === 'function') {
      e.preventDefault();
      callbacks.onCyclePosture();
      return;
    }

    if (e.code === 'KeyP' || e.code === 'Escape') {
      if (!e.repeat && typeof callbacks.onPause === 'function') {
        e.preventDefault();
        callbacks.onPause();
      }
      return;
    }

    if (e.code === 'KeyF' && !e.repeat) {
      e.preventDefault();
      toggleAutoFire();
      return;
    }

    if (
      e.code === 'Space' &&
      e.target &&
      typeof e.target.closest === 'function' &&
      e.target.closest('button, [role="button"], a[href]')
    ) {
      return;
    }

    if (GAMEPLAY_PREVENT_KEYS.has(e.code)) {
      e.preventDefault();
    }

    if ((e.code === 'Space' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') && !e.repeat) {
      dashQueued = true;
    }

    if (
      MOVE_KEYS.has(e.code) ||
      e.code === 'Space' ||
      e.code === 'ShiftLeft' ||
      e.code === 'ShiftRight' ||
      e.code === 'KeyE' ||
      e.code === 'KeyJ'
    ) {
      heldCodes.add(e.code);
    }
  });

  listen(window, 'keyup', (e) => {
    heldCodes.delete(e.code);
  });

  listen(window, 'blur', () => {
    clearState();
  });

  // --- Canvas Mouse / Pointer Listeners ---
  listen(canvas, 'pointerdown', (e) => {
    if (typeof callbacks.onFirstGesture === 'function') {
      callbacks.onFirstGesture();
    }
    if (e.pointerType === 'touch') {
      touchActive = true;
      return;
    }
    if (!enabled) return;

    pointerClientX = e.clientX;
    pointerClientY = e.clientY;
    hasPointerAim = true;

    if (typeof e.buttons === 'number' && e.buttons > 0) {
      mouseFireHeld = Boolean(e.buttons & 1);
      mouseChronoHeld = Boolean(e.buttons & 2);
    } else {
      if (e.button === 0) mouseFireHeld = true;
      if (e.button === 2) mouseChronoHeld = true;
    }
    mouseCanvasActive = mouseFireHeld || mouseChronoHeld;
  });

  listen(window, 'pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    pointerClientX = e.clientX;
    pointerClientY = e.clientY;
    hasPointerAim = true;

    if (enabled && mouseCanvasActive && typeof e.buttons === 'number') {
      mouseFireHeld = Boolean(e.buttons & 1);
      mouseChronoHeld = Boolean(e.buttons & 2);
      if ((e.buttons & 3) === 0) {
        mouseCanvasActive = false;
      }
    }
  });

  listen(window, 'pointerup', (e) => {
    if (e.pointerType === 'touch') return;
    if (typeof e.buttons === 'number' && (mouseCanvasActive || e.buttons > 0)) {
      mouseFireHeld = Boolean(e.buttons & 1);
      mouseChronoHeld = Boolean(e.buttons & 2);
      if ((e.buttons & 3) === 0) {
        mouseCanvasActive = false;
      }
    } else {
      if (e.button === 0) {
        mouseFireHeld = false;
      } else if (e.button === 2) {
        mouseChronoHeld = false;
      }
      if (!mouseFireHeld && !mouseChronoHeld) {
        mouseCanvasActive = false;
      }
    }
  });

  listen(window, 'pointercancel', () => {
    mouseFireHeld = false;
    mouseChronoHeld = false;
    mouseCanvasActive = false;
  });

  listen(canvas, 'contextmenu', (e) => {
    if (enabled) {
      e.preventDefault();
    }
  });

  // --- Touch Virtual Joystick & Action Buttons ---
  if (movePad) {
    const updateMoveStick = (clientX, clientY) => {
      const rect = movePad.getBoundingClientRect();
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      const maxRadius = Math.max(24, rect.width * 0.36);

      let dx = clientX - cx;
      let dy = clientY - cy;
      const dist = Math.hypot(dx, dy);
      if (dist > maxRadius) {
        dx = (dx / dist) * maxRadius;
        dy = (dy / dist) * maxRadius;
      }

      touchMoveX = dx / maxRadius;
      touchMoveY = dy / maxRadius;
      updateMoveKnob(dx, dy);
    };

    listen(movePad, 'pointerdown', (e) => {
      touchActive = true;
      if (typeof callbacks.onFirstGesture === 'function') {
        callbacks.onFirstGesture();
      }
      if (!enabled || movePointerId !== null) return;
      e.preventDefault();
      movePointerId = e.pointerId;
      if (typeof movePad.setPointerCapture === 'function') {
        try {
          movePad.setPointerCapture(e.pointerId);
        } catch {
          // Ignore capture errors on synthetic pointers
        }
      }
      updateMoveStick(e.clientX, e.clientY);
    });

    listen(movePad, 'pointermove', (e) => {
      if (e.pointerId !== movePointerId) return;
      e.preventDefault();
      updateMoveStick(e.clientX, e.clientY);
    });

    const releaseMoveStick = (e) => {
      if (e.pointerId !== movePointerId) return;
      movePointerId = null;
      touchMoveX = 0;
      touchMoveY = 0;
      updateMoveKnob(0, 0);
    };

    listen(movePad, 'pointerup', releaseMoveStick);
    listen(movePad, 'pointercancel', releaseMoveStick);
  }

  if (btnFire) {
    listen(btnFire, 'pointerdown', (e) => {
      touchActive = true;
      if (typeof callbacks.onFirstGesture === 'function') {
        callbacks.onFirstGesture();
      }
      if (!enabled || firePointerId !== null) return;
      e.preventDefault();
      firePointerId = e.pointerId;
      touchFireHeld = true;
      btnFire.dataset.active = 'true';

      const rect = btnFire.getBoundingClientRect();
      fireOriginX = rect.left + rect.width * 0.5;
      fireOriginY = rect.top + rect.height * 0.5;

      if (typeof btnFire.setPointerCapture === 'function') {
        try {
          btnFire.setPointerCapture(e.pointerId);
        } catch {
          // Ignore synthetic pointer capture error
        }
      }
    });

    listen(btnFire, 'pointermove', (e) => {
      if (e.pointerId !== firePointerId) return;
      const dx = e.clientX - fireOriginX;
      const dy = e.clientY - fireOriginY;
      if (Math.hypot(dx, dy) > 10) {
        touchAimActive = true;
        touchAimAngle = Math.atan2(dy, dx);
      }
    });

    const releaseFire = (e) => {
      if (e.pointerId !== firePointerId) return;
      firePointerId = null;
      touchFireHeld = false;
      touchAimActive = false;
      btnFire.dataset.active = 'false';
    };

    listen(btnFire, 'pointerup', releaseFire);
    listen(btnFire, 'pointercancel', releaseFire);
  }

  if (btnDash) {
    listen(btnDash, 'pointerdown', (e) => {
      touchActive = true;
      if (typeof callbacks.onFirstGesture === 'function') {
        callbacks.onFirstGesture();
      }
      if (!enabled || dashPointerId !== null) return;
      e.preventDefault();
      dashPointerId = e.pointerId;
      touchDashHeld = true;
      dashQueued = true;
      btnDash.dataset.active = 'true';
      if (typeof btnDash.setPointerCapture === 'function') {
        try {
          btnDash.setPointerCapture(e.pointerId);
        } catch {
          // Ignore synthetic pointer capture error
        }
      }
    });

    const releaseDash = (e) => {
      if (e.pointerId !== dashPointerId) return;
      dashPointerId = null;
      touchDashHeld = false;
      btnDash.dataset.active = 'false';
    };

    listen(btnDash, 'pointerup', releaseDash);
    listen(btnDash, 'pointercancel', releaseDash);
  }

  if (btnChrono) {
    listen(btnChrono, 'pointerdown', (e) => {
      touchActive = true;
      if (typeof callbacks.onFirstGesture === 'function') {
        callbacks.onFirstGesture();
      }
      if (!enabled || chronoPointerId !== null) return;
      e.preventDefault();
      chronoPointerId = e.pointerId;
      touchChronoHeld = true;
      btnChrono.dataset.active = 'true';
      if (typeof btnChrono.setPointerCapture === 'function') {
        try {
          btnChrono.setPointerCapture(e.pointerId);
        } catch {
          // Ignore synthetic pointer capture error
        }
      }
    });

    const releaseChrono = (e) => {
      if (e.pointerId !== chronoPointerId) return;
      chronoPointerId = null;
      touchChronoHeld = false;
      btnChrono.dataset.active = 'false';
    };

    listen(btnChrono, 'pointerup', releaseChrono);
    listen(btnChrono, 'pointercancel', releaseChrono);
  }

  if (btnAutoFire) {
    listen(btnAutoFire, 'click', (e) => {
      e.preventDefault();
      touchActive = true;
      toggleAutoFire();
    });
  }

  /**
   * Samples current input state into a deterministic tick input frame.
   * @param {number} playerX Logical arena X coordinate (0..1280)
   * @param {number} playerY Logical arena Y coordinate (0..720)
   * @returns {{ buttons: number, aimByte: number, aimAngle: number }}
   */
  function sampleInput(playerX, playerY) {
    if (!enabled) {
      const aimByte = quantizeAngleToByte(lastAimAngle);
      return {
        buttons: 0,
        aimByte,
        aimAngle: dequantizeByteToAngle(aimByte),
      };
    }

    let buttons = 0;

    const up = heldCodes.has('KeyW') || heldCodes.has('ArrowUp') || touchMoveY < -0.24;
    const down = heldCodes.has('KeyS') || heldCodes.has('ArrowDown') || touchMoveY > 0.24;
    const left = heldCodes.has('KeyA') || heldCodes.has('ArrowLeft') || touchMoveX < -0.24;
    const right = heldCodes.has('KeyD') || heldCodes.has('ArrowRight') || touchMoveX > 0.24;

    if (up) buttons |= INPUT_BITS.UP;
    if (down) buttons |= INPUT_BITS.DOWN;
    if (left) buttons |= INPUT_BITS.LEFT;
    if (right) buttons |= INPUT_BITS.RIGHT;

    const fire = mouseFireHeld || heldCodes.has('KeyJ') || touchFireHeld || autoFire;
    if (fire) buttons |= INPUT_BITS.FIRE;

    const dash =
      dashQueued ||
      heldCodes.has('Space') ||
      heldCodes.has('ShiftLeft') ||
      heldCodes.has('ShiftRight') ||
      touchDashHeld;
    if (dash) buttons |= INPUT_BITS.DASH;
    dashQueued = false;

    const chrono = heldCodes.has('KeyE') || mouseChronoHeld || touchChronoHeld;
    if (chrono) buttons |= INPUT_BITS.CHRONO;

    // Resolve aim direction
    let rawAngle = lastAimAngle;
    if (touchAimActive) {
      rawAngle = touchAimAngle;
    } else if (touchActive && (Math.abs(touchMoveX) > 0.24 || Math.abs(touchMoveY) > 0.24)) {
      rawAngle = Math.atan2(touchMoveY, touchMoveX);
    } else if (hasPointerAim && renderer) {
      const arenaPt = screenToArena(renderer, pointerClientX, pointerClientY);
      const dx = arenaPt.x - playerX;
      const dy = arenaPt.y - playerY;
      if (dx * dx + dy * dy > 1e-4) {
        rawAngle = Math.atan2(dy, dx);
      }
    } else if (up || down || left || right) {
      const mx = (right ? 1 : 0) - (left ? 1 : 0);
      const my = (down ? 1 : 0) - (up ? 1 : 0);
      if (mx !== 0 || my !== 0) {
        rawAngle = Math.atan2(my, mx);
      }
    }

    const aimByte = quantizeAngleToByte(rawAngle);
    const quantizedAngle = dequantizeByteToAngle(aimByte);
    lastAimAngle = quantizedAngle;

    return {
      buttons,
      aimByte,
      aimAngle: quantizedAngle,
    };
  }

  function isEnabled() {
    return enabled;
  }

  function isTouchActive() {
    return touchActive;
  }

  function isAutoFire() {
    return autoFire;
  }

  function destroy() {
    clearState();
    for (const cleanup of cleanups) {
      cleanup();
    }
    cleanups.length = 0;
  }

  return {
    sampleInput,
    setEnabled,
    isEnabled,
    isTouchActive,
    isAutoFire,
    setAutoFire,
    toggleAutoFire,
    clearState,
    destroy,
  };
}
