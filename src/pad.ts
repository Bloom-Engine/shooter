// The connected controller: which make it is (so hints show the names printed on it), whether it
// has just gone away, and the extras only some pads have: the light bar and the adaptive
// triggers of a DualSense (engine docs/gamepads.md). binds.ts says which button does what,
// input.ts reads them, feel.ts rumbles; this module is the rest.
//
// Buttons and axes are the engine's one contract on every platform (XInput and PlayStation pads
// over HID on Windows, GameController on Apple, evdev on Linux, the browser's Gamepad API), so
// nothing here asks which platform it is on. A pad without a light or such triggers ignores the
// requests.
//
// Perry rules: top-level functions, state in a const array, no engine call at module scope.

import { isGamepadAvailable } from 'bloom';
import {
  getGamepadKind, GAMEPAD_KIND_PLAYSTATION, GAMEPAD_KIND_NINTENDO,
  isGamepadJustConnected, isGamepadJustDisconnected,
  setGamepadLight, setGamepadTriggerEffect, setGamepadPlayerLights,
} from 'bloom/core';

export const MAKE_XBOX = 0;          // and every pad the engine cannot name
export const MAKE_PLAYSTATION = 1;
export const MAKE_NINTENDO = 2;

// [0] 1 = the padtest harness injects a pad, [1] make forced by a harness or -1,
// [2] what the triggers show now (-2 = never set), [3] what the light shows now (-1 = never set)
const P = [0, -1, -2, -1];

/// Test harnesses: count injected presses as a pad although none is plugged in.
export function pretendPad(on: boolean): void { P[0] = on ? 1 : 0; }
export function forceMake(m: number): void { P[1] = m; }

export function padPresent(): boolean { return P[0] === 1 || isGamepadAvailable(); }

export function padMake(): number {
  if (P[1] >= 0) return P[1];
  const k = getGamepadKind();
  if (k === GAMEPAD_KIND_PLAYSTATION) return MAKE_PLAYSTATION;
  if (k === GAMEPAD_KIND_NINTENDO) return MAKE_NINTENDO;
  return MAKE_XBOX;
}

/// True on the one frame the player's pad went away (flat battery, cable out): the game pauses.
export function padLost(): boolean { return isGamepadJustDisconnected(0); }

// How far the fire trigger travels before the shot, and how hard it pushes back, per weapon
// (weapons.ts order: rifle, blaster, chaingun, cannon, scattergun, lance).
const TRIG_START = [0.25, 0.20, 0.15, 0.10, 0.30, 0.30];
const TRIG_END   = [0.50, 0.45, 1.00, 1.00, 0.60, 0.65];
const TRIG_FORCE = [0.45, 0.30, 0.55, 0.60, 0.90, 0.80];
// 2 WEAPON: gives way like a gun's trigger. 1 RESISTANCE: the cannon is charged by holding it.
// 3 VIBRATION: the chaingun hammers for as long as it is held.
const TRIG_MODE  = [2, 2, 3, 1, 2, 2];

/// Once a frame. `playing`: in a fight, no menu open. `effects`: the VIBRATION setting.
/// `fireCode` / `aimCode`: the pad codes of FIRE and AIM (104 left trigger, 105 right trigger).
export function updatePadExtras(playing: boolean, effects: boolean, weapon: number, hp01: number,
                                fireCode: number, aimCode: number): void {
  // A pad forgets its requests when it disconnects, so a new one is told everything again.
  if (isGamepadJustConnected(0)) { P[2] = -2; P[3] = -1; setGamepadPlayerLights(0, 1); }

  let want = -1;
  if (playing && effects) want = weapon + 10 * fireCode + 10000 * aimCode;
  if (want !== P[2]) {
    P[2] = want;
    setGamepadTriggerEffect(0, 0, 0, 0, 0, 1, 0);
    setGamepadTriggerEffect(0, 1, 0, 0, 0, 1, 0);
    if (want >= 0) {
      if (aimCode === 104 || aimCode === 105) setGamepadTriggerEffect(0, aimCode - 104, 1, 0.35, 0.18, 1, 0);
      if (fireCode === 104 || fireCode === 105) {
        setGamepadTriggerEffect(0, fireCode - 104, TRIG_MODE[weapon], TRIG_START[weapon],
                                TRIG_FORCE[weapon], TRIG_END[weapon], 0.35);
      }
    }
  }

  // The light bar is the health bar: green, amber under 60 %, red under 30 %; amber in menus.
  let light = 1;
  if (playing) light = hp01 < 0.3 ? 2 : (hp01 < 0.6 ? 1 : 0);
  if (light !== P[3]) {
    P[3] = light;
    if (light === 0) setGamepadLight(0, 20, 170, 70);
    else if (light === 1) setGamepadLight(0, 255, 130, 20);
    else setGamepadLight(0, 255, 10, 5);
  }
}
