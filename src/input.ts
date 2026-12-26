import {
  isKeyDown, isKeyPressed,
  isMouseButtonDown, isMouseButtonPressed,
  getMouseDeltaX, getMouseDeltaY,
  isMobile, isTV, getPlatform,
  getTouchX, getTouchY, isTouchActive, getMaxTouchPoints,
  getScreenWidth, getScreenHeight, getDisplayScale,
  drawCircle, drawCircleLines,
  getGamepadAxis,
  isGamepadButtonDown, isGamepadButtonPressed,
  Key,
} from 'bloom';
import { getGamepadKind, GAMEPAD_KIND_REMOTE } from 'bloom/core';
import { padPresent } from './pad';
import { drawText, measureText } from './ui-text';
import {
  get, SET_SENS, SET_PAD_SENS, SET_INVERT_Y,
  SET_AIM_TOGGLE, SET_SPRINT_TOGGLE, SET_CROUCH_TOGGLE, SET_DEADZONE, SET_CURVE, SET_AIM_ASSIST,
} from './settings';
import {
  kbDown, kbPressed, padDown, padPressed,
  ACT_FWD, ACT_BACK, ACT_LEFT, ACT_RIGHT, ACT_JUMP, ACT_FIRE, ACT_AIM, ACT_SPRINT, ACT_CROUCH,
  ACT_DODGE, ACT_RELOAD, ACT_SWAP, ACT_MELEE, ACT_GRENADE, ACT_SHOULDER,
  ACT_WPN1, ACT_WPN2, ACT_WPN3, ACT_WPN4, ACT_WPN5, ACT_WPN6,
} from './binds';

export interface InputState {
  moveX: number;
  moveZ: number;
  lookX: number;
  lookY: number;
  jump: boolean;
  firePressed: boolean;
  fireDown: boolean;
  // Touch equivalents of the keyboard verbs, so main.ts can OR them into its
  // existing isKeyPressed() checks instead of growing a second code path.
  reloadPressed: boolean;   // R   — reload, or restart once the run has ended
  swapWeapon: boolean;      // 1/2 — toggle rifle <-> blaster
  // SH-028 / SH-032 / SH-038
  aimDown: boolean;         // RMB / LT — shoulder aim
  sprintDown: boolean;      // Shift / LS-click
  crouchDown: boolean;      // C — hold to crouch (SH-048)
  dodgePressed: boolean;    // Ctrl / B
  pausePressed: boolean;    // Esc / Start
  shoulderPressed: boolean; // V / RB — camera to the other shoulder
  meleePressed: boolean;    // F / LB — rifle-butt strike (plan 2.7)
  grenadePressed: boolean;  // G / Back — throw a grenade (plan 2.7)
  /// 0, or 1..4: a weapon asked for directly (number keys, D-pad). Plan 4.3: these are bindings.
  weaponSlot: number;
  /// True when a pad was the last thing touched — the HUD swaps its glyphs.
  padActive: boolean;
}

const MOUSE_SENSITIVITY = 0.004;

// ---- Gamepad (SH-039 / EN-031) ----------------------------------------------
// Axis + button indices are the engine's canonical map (see the XInput poll in
// native/windows). Sticks are 0..3, triggers 4..5.
const GP_LX = 0, GP_LY = 1, GP_RX = 2, GP_RY = 3, GP_LT = 4, GP_RT = 5;
const GP_A = 0, GP_B = 1, GP_X = 2, GP_Y = 3;
const GP_LB = 4, GP_RB = 5, GP_BACK = 6, GP_START = 7, GP_LS = 8, GP_RS = 9;

const PAD_LOOK_RATE = 2.6;    // radians/sec at full deflection

let padWasActive = false;

/// Radial deadzone + a squared response curve. Linear sticks feel twitchy at
/// small deflections and sluggish at large ones; x·|x| gives fine control near
/// centre without giving up the top end.
/// Plan 4.3: both are the player's now (SET_DEADZONE, SET_CURVE: linear, squared, cubed).
function stick(ax: number, ay: number, out: number[]): void {
  const m = Math.sqrt(ax * ax + ay * ay);
  let dz = get(SET_DEADZONE);
  if (!(dz >= 0.02)) dz = 0.02;
  if (dz > 0.6) dz = 0.6;
  if (m < dz) { out[0] = 0; out[1] = 0; return; }
  // Rescale so the deadzone edge is 0, not a jump.
  let s = (m - dz) / (1 - dz);
  if (s > 1) s = 1;
  const cv = get(SET_CURVE);
  let curved = s * s;
  if (cv === 0) curved = s;
  else if (cv === 2) curved = s * s * s;
  out[0] = (ax / m) * curved;
  out[1] = (ay / m) * curved;
}

// Radians of look per POINT the finger travels (pixels / display scale). A point is close to
// the same distance on the glass on every iPhone and iPad (about 0.17-0.19 mm), so a swipe of
// the same length turns the camera as far on a 12.9" iPad as on a phone. These were 3.4 rad per
// screen width and 2.4 per screen height, measured on the iPhone 16 Pro (874 x 402 points);
// per screen, a 12.9" iPad (1366 x 1024) needed a swipe twice as long to turn round.
// Android keeps the per-screen numbers: its BloomActivity reports no display metrics, so
// getDisplayScale() there is not the density and points would not be dp.
const TOUCH_YAW_PER_POINT = 3.4 / 874;
const TOUCH_PITCH_PER_POINT = 2.4 / 402;
const TOUCH_YAW_PER_SCREEN = 3.4;
const TOUCH_PITCH_PER_SCREEN = 2.4;

// The stick only starts steering once the thumb has travelled this far from
// where it landed, so a thumb resting on the glass doesn't creep the player.
const JOY_DEADZONE = 0.14;

export const MOBILE = isMobile();

// tvOS. NOT part of MOBILE, which also means touch controls and the phone HUD: an Apple TV is a
// gamepad and a television, and keeps the desktop HUD and menus.
export const TV = isTV();
// A phone-class GPU and memory budget: phones, and the Apple TV (an A12 with 3 GB in the 2021
// model; tvOS ends an app at 2.1 GB). Everything that sizes the picture asks this, not MOBILE.
// Until 2026-11-15 the Apple TV ran the whole desktop profile (global illumination, lit fog,
// lamp shadows, 80k grass, render scale 1) and was killed for memory while loading.
export const SMALL_GPU = MOBILE || TV;

// SH-055 — Android (Perry --target android, engine on Vulkan). MOBILE is true
// here too, but the shared mobile profile was measured on an iPhone 16 Pro
// (~50fps); a 2020-era Adreno (e.g. Pixel 4a) is ~10x weaker and needs a much
// leaner budget, so Android gets its own overrides on top of the mobile base.
export const ANDROID = getPlatform() === 5;

// SH-054 — running in a browser (Perry --target web, engine on WebGPU).
// Deliberately distinct from MOBILE: desktop web is keyboard+mouse and full
// HUD; what changes on web is the frame loop (runGame → rAF), CLI/file
// access, and the render profile.
export const WEB = getPlatform() === 7;

// ---- Touch state ------------------------------------------------------------
// Which touch slot owns each control, or T_NONE. Tracking the slot — rather
// than re-deriving the control from finger positions every frame — is what
// makes a drag a drag: a look delta is only meaningful against the *same*
// finger as last frame.
const T_NONE = -1;
let joySlot = T_NONE;
let joyOriginX = 0;
let joyOriginY = 0;
let joyCurX = 0;
let joyCurY = 0;
let lookSlot = T_NONE;
let lookLastX = 0;
let lookLastY = 0;
let fireSlot = T_NONE;

// Previous-frame button levels, for rising-edge detection.
let firePrev = false;
let jumpPrev = false;
let reloadPrev = false;
let swapPrev = false;
let dodgePrev = false;
let pausePrev = false;
let sidePrev = false;
let meleePrev = false;
let nadePrev = false;
let aimBtnPrev = false;
let crouchBtnPrev = false;
// AIM and CROUCH are latches on touch: a thumb cannot hold a button and steer.
let touchAimOn = false;
let touchCrouchOn = false;
// Crouch on a pad is a latch too (right-stick click), kept apart from the
// keyboard's hold-C so the two cannot fight.
let padCrouchOn = false;

// Control geometry, recomputed each frame from the screen size and shared with
// the draw pass — the circles you see are hit-tested from these same numbers,
// so what you press is always what you touched.
const CTRL = new Array<number>(35);
const C_SCALE = 0;
const C_JOY_R = 1;
const C_FIRE_X = 2;
const C_FIRE_Y = 3;
const C_FIRE_R = 4;
const C_JUMP_X = 5;
const C_JUMP_Y = 6;
const C_JUMP_R = 7;
const C_RELOAD_X = 8;
const C_RELOAD_Y = 9;
const C_RELOAD_R = 10;
const C_SWAP_X = 11;
const C_SWAP_Y = 12;
const C_SWAP_R = 13;
const C_AIM_X = 14;
const C_AIM_Y = 15;
const C_AIM_R = 16;
const C_DODGE_X = 17;
const C_DODGE_Y = 18;
const C_DODGE_R = 19;
const C_CROUCH_X = 20;
const C_CROUCH_Y = 21;
const C_CROUCH_R = 22;
const C_PAUSE_X = 23;
const C_PAUSE_Y = 24;
const C_PAUSE_R = 25;
const C_SIDE_X = 26;
const C_SIDE_Y = 27;
const C_SIDE_R = 28;
const C_MELEE_X = 29;
const C_MELEE_Y = 30;
const C_MELEE_R = 31;
const C_NADE_X = 32;
const C_NADE_Y = 33;
const C_NADE_R = 34;

function layoutControls(sw: number, sh: number): void {
  // Size everything off the screen height, capped so the controls don't balloon
  // on an iPad — a thumb is the same size on every device.
  const s = sh < 1300 ? sh : 1300;
  CTRL[C_SCALE] = s;
  CTRL[C_JOY_R] = s * 0.20;

  // 2026-11-16: the right thumb's buttons are one cluster round FIRE, in the order a thumb
  // reaches them (JUMP, DASH, AIM, R on an arc), and the rarer verbs (GUN, NADE, HIT, DUCK)
  // are a small row above it. The open space left of the cluster is all camera.
  const fx = sw - s * 0.20;
  const fy = sh - s * 0.22;
  CTRL[C_FIRE_R] = s * 0.14;
  CTRL[C_FIRE_X] = fx;
  CTRL[C_FIRE_Y] = fy;
  // The arc: radius 0.31 s round FIRE, angles from the left (0) up to straight above (90).
  const ring = s * 0.31;
  const br = s * 0.075;
  CTRL[C_JUMP_R] = br;
  CTRL[C_JUMP_X] = fx - ring * 0.966;       // 195 degrees: left, a little low
  CTRL[C_JUMP_Y] = fy + ring * 0.259;
  CTRL[C_DODGE_R] = br;
  CTRL[C_DODGE_X] = fx - ring * 0.906;      // 155 degrees
  CTRL[C_DODGE_Y] = fy - ring * 0.423;
  CTRL[C_AIM_R] = br;
  CTRL[C_AIM_X] = fx - ring * 0.574;        // 125 degrees
  CTRL[C_AIM_Y] = fy - ring * 0.819;
  CTRL[C_RELOAD_R] = br;
  CTRL[C_RELOAD_X] = fx + ring * 0.035;     // 88 degrees: straight above FIRE
  CTRL[C_RELOAD_Y] = fy - ring * 0.999;

  // The small row, above the arc.
  const sr = s * 0.058;
  const ry = sh - s * 0.76;
  CTRL[C_SWAP_R] = sr;
  CTRL[C_SWAP_X] = sw - s * 0.10;
  CTRL[C_SWAP_Y] = ry;
  CTRL[C_NADE_R] = sr;
  CTRL[C_NADE_X] = sw - s * 0.25;
  CTRL[C_NADE_Y] = ry;
  CTRL[C_MELEE_R] = sr;
  CTRL[C_MELEE_X] = sw - s * 0.40;
  CTRL[C_MELEE_Y] = ry;
  CTRL[C_CROUCH_R] = sr;
  CTRL[C_CROUCH_X] = sw - s * 0.55;
  CTRL[C_CROUCH_Y] = ry;

  CTRL[C_PAUSE_R] = s * 0.055;
  CTRL[C_PAUSE_X] = sw - s * 0.09;
  CTRL[C_PAUSE_Y] = s * 0.09;
  // Shoulder swap, beside pause, out of the thumb's way.
  CTRL[C_SIDE_R] = s * 0.055;
  CTRL[C_SIDE_X] = sw - s * 0.23;
  CTRL[C_SIDE_Y] = s * 0.09;
}

// The buttons exist only in a run: on a menu, the results or the title they would cover the
// screen and catch taps meant for it. main.ts says which each frame.
let touchButtonsOn = false;
export function setTouchControlsActive(on: boolean): void { touchButtonsOn = on; }

function hits(x: number, y: number, cx: number, cy: number, r: number): boolean {
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= r * r;
}

/// A button press: only while the buttons are shown (setTouchControlsActive).
function btn(x: number, y: number, cx: number, cy: number, r: number): boolean {
  if (!touchButtonsOn) return false;
  return hits(x, y, cx, cy, r);
}

export function initInput(): void {
  // cursor capture is owned by main.ts so it can be toggled with Tab
}

// ---- SH-037: hold vs toggle -------------------------------------------------
// Two slots, each holding [latched, prevRaw] for one verb. Flat arrays, and the
// helper below is written with plain `if`s rather than ternaries — Perry
// miscompiles some small functions in imported modules into a constant
// (EN-050/051, docs/perry-quirks.md #8), and a toggle stuck at one value is
// exactly the failure that would hide.
const T_AIM = 0;
const T_SPRINT = 1;
const T_CROUCH = 2;
const TOG_LATCHED = [0, 0, 0];
const TOG_PREV = [0, 0, 0];

/// In HOLD mode this is a pass-through. In TOGGLE mode the RISING EDGE of the
/// raw button flips a latch that persists until the next press.
function applyToggle(raw: boolean, toggleMode: boolean, slot: number): boolean {
  const rawNow = raw ? 1 : 0;
  const prev = TOG_PREV[slot];
  TOG_PREV[slot] = rawNow;
  if (!toggleMode) {
    // Leaving toggle mode must not strand the latch on — otherwise flipping the
    // setting mid-run leaves you permanently aiming with nothing held.
    TOG_LATCHED[slot] = 0;
    return raw;
  }
  if (rawNow === 1 && prev === 0) {
    if (TOG_LATCHED[slot] === 0) TOG_LATCHED[slot] = 1;
    else TOG_LATCHED[slot] = 0;
  }
  return TOG_LATCHED[slot] !== 0;
}

/// Drop any toggle latch — called when a run ends or the player dies, so a
/// latched aim does not survive into the next life.
export function resetInputToggles(): void {
  TOG_LATCHED[T_AIM] = 0;
  TOG_LATCHED[T_SPRINT] = 0;
  TOG_LATCHED[T_CROUCH] = 0;
  touchAimOn = false;
  touchCrouchOn = false;
  padCrouchOn = false;
}

function readTouch(): InputState {
  const sw = getScreenWidth();
  const sh = getScreenHeight();
  // Radians per pixel of drag: per point on Apple systems (pixels / display scale), per screen
  // on Android (see TOUCH_YAW_PER_POINT).
  const ds = getDisplayScale();
  const ptScale = ds >= 1 ? ds : 1;
  const yawPerPx = ANDROID ? TOUCH_YAW_PER_SCREEN / sw : TOUCH_YAW_PER_POINT / ptScale;
  const pitchPerPx = ANDROID ? TOUCH_PITCH_PER_SCREEN / sh : TOUCH_PITCH_PER_POINT / ptScale;
  layoutControls(sw, sh);

  let jumpDown = false;
  let reloadDown = false;
  let swapDown = false;
  let dodgeDown = false;
  let pauseDown = false;
  let sideDown = false;
  let meleeDown = false;
  let nadeDown = false;
  let aimBtnDown = false;
  let crouchBtnDown = false;
  let fireDown = false;
  let lookX = 0;
  let lookY = 0;

  // Release any finger that has lifted before claiming new ones. Slots go
  // sparse the moment a finger lifts out of order, and a released slot keeps
  // reporting its last coordinates — so we scan the whole slot space and let
  // isTouchActive() arbitrate. Walking 0..getTouchCount() instead would read a
  // dead slot as live and pin the stick to wherever the thumb left the glass.
  if (joySlot !== T_NONE && !isTouchActive(joySlot)) joySlot = T_NONE;
  if (lookSlot !== T_NONE && !isTouchActive(lookSlot)) lookSlot = T_NONE;
  if (fireSlot !== T_NONE && !isTouchActive(fireSlot)) fireSlot = T_NONE;

  const maxT = getMaxTouchPoints();
  for (let i = 0; i < maxT; i++) {
    if (!isTouchActive(i)) continue;
    const tx = getTouchX(i);
    const ty = getTouchY(i);

    // Fingers that already own a control keep doing their job.
    if (i === joySlot) {
      joyCurX = tx;
      joyCurY = ty;
      continue;
    }
    if (i === lookSlot || i === fireSlot) {
      // The trigger finger steers too, so you can hold fire and keep aiming
      // with the same thumb instead of having to choose.
      lookX = lookX + (tx - lookLastX) * yawPerPx;
      lookY = lookY + (ty - lookLastY) * pitchPerPx;
      lookLastX = tx;
      lookLastY = ty;
      continue;
    }

    // A new finger. Buttons win, since they sit inside the look zone.
    if (btn(tx, ty, CTRL[C_FIRE_X], CTRL[C_FIRE_Y], CTRL[C_FIRE_R])) {
      fireSlot = i;
      lookLastX = tx;
      lookLastY = ty;
      continue;
    }
    if (btn(tx, ty, CTRL[C_JUMP_X], CTRL[C_JUMP_Y], CTRL[C_JUMP_R])) {
      jumpDown = true;
      continue;
    }
    if (btn(tx, ty, CTRL[C_RELOAD_X], CTRL[C_RELOAD_Y], CTRL[C_RELOAD_R])) {
      reloadDown = true;
      continue;
    }
    if (btn(tx, ty, CTRL[C_SWAP_X], CTRL[C_SWAP_Y], CTRL[C_SWAP_R])) {
      swapDown = true;
      continue;
    }
    if (btn(tx, ty, CTRL[C_AIM_X], CTRL[C_AIM_Y], CTRL[C_AIM_R])) {
      aimBtnDown = true;
      continue;
    }
    if (btn(tx, ty, CTRL[C_DODGE_X], CTRL[C_DODGE_Y], CTRL[C_DODGE_R])) {
      dodgeDown = true;
      continue;
    }
    if (btn(tx, ty, CTRL[C_CROUCH_X], CTRL[C_CROUCH_Y], CTRL[C_CROUCH_R])) {
      crouchBtnDown = true;
      continue;
    }
    if (btn(tx, ty, CTRL[C_PAUSE_X], CTRL[C_PAUSE_Y], CTRL[C_PAUSE_R])) {
      pauseDown = true;
      continue;
    }
    if (btn(tx, ty, CTRL[C_SIDE_X], CTRL[C_SIDE_Y], CTRL[C_SIDE_R])) {
      sideDown = true;
      continue;
    }
    if (btn(tx, ty, CTRL[C_MELEE_X], CTRL[C_MELEE_Y], CTRL[C_MELEE_R])) {
      meleeDown = true;
      continue;
    }
    if (btn(tx, ty, CTRL[C_NADE_X], CTRL[C_NADE_Y], CTRL[C_NADE_R])) {
      nadeDown = true;
      continue;
    }

    // Left of the split moves, right of it looks. The stick's origin is
    // wherever the thumb lands, so there's no fixed circle to hunt for by feel.
    if (tx < sw * 0.45) {
      if (joySlot === T_NONE) {
        joySlot = i;
        joyOriginX = tx;
        joyOriginY = ty;
        joyCurX = tx;
        joyCurY = ty;
      }
    } else if (lookSlot === T_NONE) {
      lookSlot = i;
      lookLastX = tx;
      lookLastY = ty;
    }
  }

  if (fireSlot !== T_NONE) fireDown = true;

  let moveX = 0;
  let moveZ = 0;
  if (joySlot !== T_NONE) {
    const r = CTRL[C_JOY_R];
    const dx = joyCurX - joyOriginX;
    const dy = joyCurY - joyOriginY;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist > JOY_DEADZONE * r) {
      const clamped = dist > r ? r : dist;
      const scale = (clamped / r) / dist;
      moveX = dx * scale;
      // Screen-down is world-backward, matching what S does on the keyboard.
      moveZ = dy * scale;
    }
  }

  const firePressedNow = fireDown && !firePrev;
  const jumpPressedNow = jumpDown && !jumpPrev;
  const reloadPressedNow = reloadDown && !reloadPrev;
  const swapPressedNow = swapDown && !swapPrev;
  firePrev = fireDown;
  jumpPrev = jumpDown;
  reloadPrev = reloadDown;
  swapPrev = swapDown;
  const dodgePressedNow = dodgeDown && !dodgePrev;
  const pausePressedNow = pauseDown && !pausePrev;
  if (aimBtnDown && !aimBtnPrev) touchAimOn = !touchAimOn;
  if (crouchBtnDown && !crouchBtnPrev) touchCrouchOn = !touchCrouchOn;
  dodgePrev = dodgeDown;
  pausePrev = pauseDown;
  const sidePressedNow = sideDown && !sidePrev;
  sidePrev = sideDown;
  const meleePressedNow = meleeDown && !meleePrev;
  const nadePressedNow = nadeDown && !nadePrev;
  meleePrev = meleeDown;
  nadePrev = nadeDown;
  aimBtnPrev = aimBtnDown;
  crouchBtnPrev = crouchBtnDown;

  // Sprint on touch is a stick gesture, not another button: push the thumb to
  // the rim and you run. Adding a fifth circle to a phone screen already
  // holding four would cost more than it buys.
  const sprinting = joySlot !== T_NONE
    && Math.sqrt(moveX * moveX + moveZ * moveZ) > 0.92;

  return {
    moveX: moveX,
    moveZ: moveZ,
    lookX: lookX,
    lookY: lookY,
    jump: jumpPressedNow,
    firePressed: firePressedNow,
    fireDown: fireDown,
    reloadPressed: reloadPressedNow,
    swapWeapon: swapPressedNow,
    aimDown: touchAimOn,
    sprintDown: sprinting && !touchCrouchOn,
    crouchDown: touchCrouchOn,
    dodgePressed: dodgePressedNow,
    pausePressed: pausePressedNow,
    shoulderPressed: sidePressedNow,
    meleePressed: meleePressedNow,
    grenadePressed: nadePressedNow,
    weaponSlot: 0,
    padActive: false,
  };
}

// ---- The Apple TV remote on its own --------------------------------------------------------
// One touch surface, its click, and play/pause: not a gamepad, so it gets a scheme of its own
// (the engine reports GAMEPAD_KIND_REMOTE while no real pad is connected; a real pad takes the
// ordinary pad path below). The thumb's place on the surface steers: up and down walk, left and
// right TURN, since there is no second stick to look with. The ring's four clicks arrive as the
// arrow keys and mean the same. The centre click fires; an empty weapon reloads on the trigger.
// Play/pause and Menu pause. There is no pitch: the view stays level and the pad aim assist
// does the rest. Until 2026-11-16 the surface moved AND every touch on it was the left mouse
// button, so reaching for the pad fired.
const REMOTE_TURN_DEAD = 0.25;   // sideways play in which the thumb only walks
const REMOTE_TURN_RATE = 2.0;    // radians/sec at the rim
function readRemote(dt: number): InputState {
  const ls = [0, 0];
  stick(getGamepadAxis(GP_LX), getGamepadAxis(GP_LY), ls);
  let turn = ls[0];
  let moveZ = ls[1];
  if (isKeyDown(Key.UP)) moveZ = -1;
  if (isKeyDown(Key.DOWN)) moveZ = 1;
  if (isKeyDown(Key.LEFT)) turn = -1;
  if (isKeyDown(Key.RIGHT)) turn = 1;
  const at = Math.abs(turn);
  if (at < REMOTE_TURN_DEAD) turn = 0;
  else turn = (turn < 0 ? -1 : 1) * (at - REMOTE_TURN_DEAD) / (1 - REMOTE_TURN_DEAD);
  padWasActive = true;
  return {
    moveX: 0,
    moveZ: moveZ,
    lookX: turn * REMOTE_TURN_RATE * get(SET_PAD_SENS) * dt,
    lookY: 0,
    jump: false,
    firePressed: isGamepadButtonPressed(GP_A),
    fireDown: isGamepadButtonDown(GP_A),
    reloadPressed: false,
    swapWeapon: false,
    aimDown: false,
    sprintDown: false,
    crouchDown: false,
    dodgePressed: false,
    pausePressed: isGamepadButtonPressed(GP_START) || isKeyPressed(Key.ESCAPE),
    shoulderPressed: false,
    meleePressed: false,
    grenadePressed: false,
    weaponSlot: 0,
    padActive: true,
  };
}

export function readInput(dt: number): InputState {
  if (MOBILE) return readTouch();
  if (TV && padPresent() && getGamepadKind() === GAMEPAD_KIND_REMOTE) return readRemote(dt);

  let moveX = 0;
  let moveZ = 0;

  // Plan 4.3: every verb below is read through the binding table (binds.ts). The arrow keys
  // always move too, whatever W/A/S/D have been rebound to.
  if (kbDown(ACT_FWD) || isKeyDown(Key.UP)) moveZ -= 1;
  if (kbDown(ACT_BACK) || isKeyDown(Key.DOWN)) moveZ += 1;
  if (kbDown(ACT_LEFT) || isKeyDown(Key.LEFT)) moveX -= 1;
  if (kbDown(ACT_RIGHT) || isKeyDown(Key.RIGHT)) moveX += 1;

  const len = Math.sqrt(moveX * moveX + moveZ * moveZ);
  if (len > 1) { moveX /= len; moveZ /= len; }

  const sens = get(SET_SENS);
  const invert = get(SET_INVERT_Y) !== 0 ? -1 : 1;
  let lookX = getMouseDeltaX() * MOUSE_SENSITIVITY * sens;
  let lookY = getMouseDeltaY() * MOUSE_SENSITIVITY * sens * invert;

  let jump = kbPressed(ACT_JUMP);
  let firePressed = kbPressed(ACT_FIRE);
  let fireDown = kbDown(ACT_FIRE);
  let aimDown = kbDown(ACT_AIM);
  let sprintDown = kbDown(ACT_SPRINT);
  let crouchDown = kbDown(ACT_CROUCH);
  let dodgePressed = kbPressed(ACT_DODGE);
  let reloadPressed = kbPressed(ACT_RELOAD);
  let swapWeapon = kbPressed(ACT_SWAP);
  let pausePressed = isKeyPressed(Key.ESCAPE);
  let shoulderPressed = kbPressed(ACT_SHOULDER);
  let meleePressed = kbPressed(ACT_MELEE);
  let grenadePressed = kbPressed(ACT_GRENADE);
  let weaponSlot = 0;
  if (kbPressed(ACT_WPN1)) weaponSlot = 1;
  if (kbPressed(ACT_WPN2)) weaponSlot = 2;
  if (kbPressed(ACT_WPN3)) weaponSlot = 3;
  if (kbPressed(ACT_WPN4)) weaponSlot = 4;
  if (kbPressed(ACT_WPN5)) weaponSlot = 5;
  if (kbPressed(ACT_WPN6)) weaponSlot = 6;

  // --- gamepad, folded into the same verbs ---------------------------------
  // Anything the pad reports is OR'd in rather than replacing the keyboard, so
  // a player can switch mid-fight without the game caring.
  // The keyboard and the mouse take the hints back, as the pad does (padWasActive below).
  const kbUsed = moveX !== 0 || moveZ !== 0 || jump || fireDown || aimDown || sprintDown || crouchDown
    || dodgePressed || reloadPressed || swapWeapon || pausePressed || meleePressed || grenadePressed || weaponSlot !== 0;
  let padUsed = false;
  if (padPresent()) {
    const ls = [0, 0];
    const rs = [0, 0];
    stick(getGamepadAxis(GP_LX), getGamepadAxis(GP_LY), ls);
    stick(getGamepadAxis(GP_RX), getGamepadAxis(GP_RY), rs);

    if (ls[0] !== 0 || ls[1] !== 0) {
      moveX = moveX + ls[0];
      moveZ = moveZ + ls[1];
      const l2 = Math.sqrt(moveX * moveX + moveZ * moveZ);
      if (l2 > 1) { moveX /= l2; moveZ /= l2; }
      padUsed = true;
    }
    if (rs[0] !== 0 || rs[1] !== 0) {
      // Pad look is a RATE (rad/sec), not a delta — a held stick must keep
      // turning. Mouse look is a delta. Conflating the two is the classic way
      // to get a pad that feels like sludge.
      const padSens = get(SET_PAD_SENS);
      lookX = lookX + rs[0] * PAD_LOOK_RATE * padSens * dt;
      lookY = lookY + rs[1] * PAD_LOOK_RATE * padSens * invert * dt;
      padUsed = true;
    }

    if (padDown(ACT_FIRE)) { fireDown = true; padUsed = true; }
    if (padPressed(ACT_FIRE)) firePressed = true;
    if (padDown(ACT_AIM)) { aimDown = true; padUsed = true; }
    if (padDown(ACT_SPRINT)) { sprintDown = true; padUsed = true; }
    if (padPressed(ACT_JUMP)) { jump = true; padUsed = true; }
    if (padPressed(ACT_DODGE)) { dodgePressed = true; padUsed = true; }
    if (padPressed(ACT_RELOAD)) { reloadPressed = true; padUsed = true; }
    if (padPressed(ACT_SWAP)) { swapWeapon = true; padUsed = true; }
    if (isGamepadButtonPressed(GP_START)) { pausePressed = true; padUsed = true; }
    if (padPressed(ACT_SHOULDER)) { shoulderPressed = true; padUsed = true; }
    if (padPressed(ACT_MELEE)) { meleePressed = true; padUsed = true; }
    if (padPressed(ACT_GRENADE)) { grenadePressed = true; padUsed = true; }
    if (padPressed(ACT_WPN1)) { weaponSlot = 1; padUsed = true; }
    if (padPressed(ACT_WPN2)) { weaponSlot = 2; padUsed = true; }
    if (padPressed(ACT_WPN3)) { weaponSlot = 3; padUsed = true; }
    if (padPressed(ACT_WPN4)) { weaponSlot = 4; padUsed = true; }
    if (padPressed(ACT_WPN5)) { weaponSlot = 5; padUsed = true; }
    if (padPressed(ACT_WPN6)) { weaponSlot = 6; padUsed = true; }
    // Crouch on the pad is a latch whatever the hold/toggle setting says: the default button
    // is a stick click, which nobody can hold while steering. Sprinting or jumping stands up.
    if (padPressed(ACT_CROUCH)) { padCrouchOn = !padCrouchOn; padUsed = true; }
    if (sprintDown || jump) padCrouchOn = false;
  }
  // SH-037 / plan 4.4 — hold or toggle, for aim, sprint and (new) crouch. Applied after the
  // pad has been folded in, so the setting means the same on every device; toggle is an
  // accessibility setting first (holding a button for a whole fight is a real barrier).
  aimDown = applyToggle(aimDown, get(SET_AIM_TOGGLE) !== 0, T_AIM);
  sprintDown = applyToggle(sprintDown, get(SET_SPRINT_TOGGLE) !== 0, T_SPRINT);
  crouchDown = applyToggle(crouchDown, get(SET_CROUCH_TOGGLE) !== 0, T_CROUCH);
  if (sprintDown || jump) TOG_LATCHED[T_CROUCH] = 0;
  if (padCrouchOn) crouchDown = true;
  if (kbUsed) padWasActive = false;
  if (padUsed) padWasActive = true;
  // Any mouse movement hands the "last input" crown back to the keyboard, so
  // the HUD's glyphs follow whatever the player is actually holding.
  if (getMouseDeltaX() !== 0 || getMouseDeltaY() !== 0) padWasActive = false;

  return {
    moveX: moveX,
    moveZ: moveZ,
    lookX: lookX,
    lookY: lookY,
    jump: jump,
    firePressed: firePressed,
    fireDown: fireDown,
    reloadPressed: reloadPressed,
    swapWeapon: swapWeapon,
    aimDown: aimDown,
    sprintDown: sprintDown,
    crouchDown: crouchDown,
    dodgePressed: dodgePressed,
    pausePressed: pausePressed,
    shoulderPressed: shoulderPressed,
    meleePressed: meleePressed,
    grenadePressed: grenadePressed,
    weaponSlot: weaponSlot,
    padActive: padWasActive,
  };
}

/// True when a pad was the last device touched (the pad-only aim assists ask).
export function padIsActive(): boolean { return padWasActive; }

/// SH-039 — pad aim assist. Inside a narrow cone of a target, slow the look
/// stick down. This is the standard console-shooter concession: it is not
/// magnetism (the stick still does all the aiming), it just widens the window
/// in which fine adjustment is possible with a thumb.
export function aimAssistScale(cosToNearestEnemy: number): number {
  if (!padWasActive) return 1;
  // 6° cone. Plan 4.4: the setting is a strength now (0..1), not a switch: at 1 the look
  // slows to 65%, as before; at 0.5 to 82%.
  const COS_6DEG = 0.9945;
  const k = get(SET_AIM_ASSIST);
  return cosToNearestEnemy > COS_6DEG ? 1 - 0.35 * k : 1;
}

// Drawn in raw screen pixels, deliberately outside the HUD's scaled 2D camera:
// these circles have to land on exactly the coordinates readTouch() hit-tests,
// or you get controls that don't press where they look.
export function drawTouchControls(): void {
  if (!MOBILE) return;
  if (!touchButtonsOn) return;

  const idle = { r: 255, g: 255, b: 255, a: 40 };
  const live = { r: 255, g: 255, b: 255, a: 95 };
  const ink = { r: 255, g: 255, b: 255, a: 165 };

  // The movement stick only appears once a thumb is down — it materialises
  // wherever you touched, so there's nothing to show until then.
  if (joySlot !== T_NONE) {
    const r = CTRL[C_JOY_R];
    drawCircleLines(joyOriginX, joyOriginY, r, idle);
    const dx = joyCurX - joyOriginX;
    const dy = joyCurY - joyOriginY;
    const dist = Math.sqrt(dx * dx + dy * dy);
    let hx = joyCurX;
    let hy = joyCurY;
    if (dist > r) {
      hx = joyOriginX + (dx / dist) * r;
      hy = joyOriginY + (dy / dist) * r;
    }
    drawCircle(hx, hy, r * 0.38, live);
  }

  drawCircle(CTRL[C_FIRE_X], CTRL[C_FIRE_Y], CTRL[C_FIRE_R],
             fireSlot !== T_NONE ? live : idle);
  labelAt('FIRE', CTRL[C_FIRE_X], CTRL[C_FIRE_Y], CTRL[C_FIRE_R] * 0.42, ink);

  drawCircle(CTRL[C_JUMP_X], CTRL[C_JUMP_Y], CTRL[C_JUMP_R], idle);
  labelAt('JUMP', CTRL[C_JUMP_X], CTRL[C_JUMP_Y], CTRL[C_JUMP_R] * 0.50, ink);

  drawCircle(CTRL[C_RELOAD_X], CTRL[C_RELOAD_Y], CTRL[C_RELOAD_R], idle);
  labelAt('R', CTRL[C_RELOAD_X], CTRL[C_RELOAD_Y], CTRL[C_RELOAD_R] * 0.80, ink);

  drawCircle(CTRL[C_SWAP_X], CTRL[C_SWAP_Y], CTRL[C_SWAP_R], idle);
  labelAt('GUN', CTRL[C_SWAP_X], CTRL[C_SWAP_Y], CTRL[C_SWAP_R] * 0.52, ink);

  drawCircle(CTRL[C_AIM_X], CTRL[C_AIM_Y], CTRL[C_AIM_R], touchAimOn ? live : idle);
  labelAt('AIM', CTRL[C_AIM_X], CTRL[C_AIM_Y], CTRL[C_AIM_R] * 0.52, ink);

  drawCircle(CTRL[C_DODGE_X], CTRL[C_DODGE_Y], CTRL[C_DODGE_R], idle);
  labelAt('DASH', CTRL[C_DODGE_X], CTRL[C_DODGE_Y], CTRL[C_DODGE_R] * 0.46, ink);

  drawCircle(CTRL[C_CROUCH_X], CTRL[C_CROUCH_Y], CTRL[C_CROUCH_R], touchCrouchOn ? live : idle);
  labelAt('DUCK', CTRL[C_CROUCH_X], CTRL[C_CROUCH_Y], CTRL[C_CROUCH_R] * 0.46, ink);

  drawCircle(CTRL[C_PAUSE_X], CTRL[C_PAUSE_Y], CTRL[C_PAUSE_R], idle);
  labelAt('II', CTRL[C_PAUSE_X], CTRL[C_PAUSE_Y], CTRL[C_PAUSE_R] * 0.80, ink);


  drawCircle(CTRL[C_SIDE_X], CTRL[C_SIDE_Y], CTRL[C_SIDE_R], idle);
  labelAt('<>', CTRL[C_SIDE_X], CTRL[C_SIDE_Y], CTRL[C_SIDE_R] * 0.70, ink);

  drawCircle(CTRL[C_MELEE_X], CTRL[C_MELEE_Y], CTRL[C_MELEE_R], idle);
  labelAt('HIT', CTRL[C_MELEE_X], CTRL[C_MELEE_Y], CTRL[C_MELEE_R] * 0.52, ink);

  drawCircle(CTRL[C_NADE_X], CTRL[C_NADE_Y], CTRL[C_NADE_R], idle);
  labelAt('NADE', CTRL[C_NADE_X], CTRL[C_NADE_Y], CTRL[C_NADE_R] * 0.42, ink);
}

function labelAt(text: string, cx: number, cy: number, size: number,
                 col: { r: number; g: number; b: number; a: number }): void {
  const w = measureText(text, size);
  drawText(text, cx - w / 2, cy - size / 2, size, col);
}
