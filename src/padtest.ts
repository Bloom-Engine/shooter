// PADTEST harness (./main --harness padtest): walks the menus and a run with a pretend controller
// (the engine's gamepad injection, so the whole path from the pad's state to the game's verbs is
// tested without one) and logs a PAD line per check, then PADSUM. tools/check.sh reads them.
import { injectGamepadAxis, injectGamepadButtonDown, injectGamepadButtonUp } from 'bloom/core';
import { InputState } from './input';

/// What main.ts knows and this module asks for, set every frame:
/// menu, row, gameState, weapon, settings tab, rounds in the magazine.
export const PT = [0, 0, 0, 0, 0, 0];

const R = [0, 0, 0, 0, 0];   // ok, wrong, seen flag, value held at the start of a step, value 2
function check(name: string, ok: boolean): void {
  if (ok) R[0] = R[0] + 1; else R[1] = R[1] + 1;
  console.log('PAD ' + (ok ? 'ok    ' : 'WRONG ') + name + '  (menu ' + PT[0] + ' row ' + PT[1] + ' state ' + PT[2] + ' weapon ' + PT[3] + ')');
}
function tap(f: number, at: number, b: number): void {
  if (f === at) injectGamepadButtonDown(b);
  if (f === at + 3) injectGamepadButtonUp(b);
}

const VERBS = 12;
const VNAME = ['A jumps', 'B dodges', 'X reloads', 'Y swaps weapon', 'LB strikes', 'RB changes shoulder',
  'Back throws a grenade', 'LS sprints', 'RS crouches', 'D-pad up: weapon 1', 'D-pad right: weapon 2', 'D-pad down: weapon 3'];
const VBTN = [0, 1, 2, 3, 4, 5, 6, 8, 9, 10, 13, 11];
function verb(k: number, i: InputState): boolean {
  if (k === 0) return i.jump;
  if (k === 1) return i.dodgePressed;
  if (k === 2) return i.reloadPressed;
  if (k === 3) return i.swapWeapon;
  if (k === 4) return i.meleePressed;
  if (k === 5) return i.shoulderPressed;
  if (k === 6) return i.grenadePressed;
  if (k === 7) return i.sprintDown;
  if (k === 8) return i.crouchDown;
  if (k === 9) return i.weaponSlot === 1;
  if (k === 10) return i.weaponSlot === 2;
  return i.weaponSlot === 3;
}

/// Once a frame after readInput. True when it is through.
export function padTestStep(f: number, i: InputState): boolean {
  // -- menus: title -> settings -> next tab -> back -> play
  if (f === 40) { check('title is up', PT[0] === 4 && PT[2] === 0); R[3] = PT[1]; }
  tap(f, 45, 11);
  if (f === 54) check('D-pad down moves the selection', PT[1] === R[3] + 1);
  if (f === 56) injectGamepadAxis(1, 1);
  // Two frames: held for four, a slow machine reached the menu's stick repeat and went a row too far.
  if (f === 58) injectGamepadAxis(1, 0);
  if (f === 66) check('left stick down moves the selection', PT[1] >= R[3] + 2);
  tap(f, 90, 0);
  if (f === 100) { check('A opens the row (settings)', PT[0] === 2); R[3] = PT[4]; }
  tap(f, 102, 5);
  if (f === 110) check('RB turns to the next tab', PT[4] === R[3] + 1);
  tap(f, 112, 1);
  if (f === 122) check('B goes back to the title', PT[0] === 4);
  tap(f, 126, 0);
  if (f === 140) check('A on PLAY starts the run', PT[0] === 0 && PT[2] === 1);

  // -- in the run: sticks and triggers
  if (f === 150) injectGamepadAxis(1, -1);
  if (f === 155) { check('left stick up walks forward', i.moveZ < -0.9); check('the hints show the pad', i.padActive); injectGamepadAxis(1, 0); }
  if (f === 160) injectGamepadAxis(0, 1);
  if (f === 165) { check('left stick right walks right', i.moveX > 0.9); injectGamepadAxis(0, 0); }
  if (f === 170) { injectGamepadAxis(2, 1); injectGamepadAxis(3, 0); }
  if (f === 175) { check('right stick right turns right', i.lookX > 0 && i.lookY === 0); injectGamepadAxis(2, 0); injectGamepadAxis(3, 1); }
  if (f === 180) { check('right stick down looks down', i.lookY > 0 && i.lookX === 0); injectGamepadAxis(3, 0); }
  if (f === 185) { check('sticks at rest do nothing', i.moveX === 0 && i.moveZ === 0 && i.lookX === 0 && i.lookY === 0); injectGamepadAxis(4, 1); }
  if (f === 190) { check('left trigger aims', i.aimDown); injectGamepadAxis(4, 0); R[3] = PT[5]; }
  if (f === 195) injectGamepadAxis(5, 1);
  if (f === 215) { check('right trigger fires', i.fireDown); check('a shot leaves the magazine', PT[5] < R[3]); injectGamepadAxis(5, 0); }

  // -- in the run: every button
  const k = Math.floor((f - 230) / 40), at = (f - 230) % 40;
  if (f >= 230 && k < VERBS) {
    if (at === 0) { R[2] = 0; injectGamepadButtonDown(VBTN[k]); }
    if (verb(k, i)) R[2] = 1;
    if (at === 4) injectGamepadButtonUp(VBTN[k]);
    if (at === 12) check(VNAME[k], R[2] === 1);
    if (k === 8 && at === 14) injectGamepadButtonDown(0);   // stand up again
    if (k === 8 && at === 17) injectGamepadButtonUp(0);
  }

  // -- pause and back
  const p = 230 + VERBS * 40;
  tap(f, p + 5, 7);
  if (f === p + 15) check('Start pauses', PT[0] === 1);
  tap(f, p + 20, 7);
  if (f === p + 30) check('Start resumes', PT[0] === 0 && PT[2] === 1);
  if (f === p + 35) {
    console.log('PADSUM ' + R[0] + ' of ' + (R[0] + R[1]) + ' checks');
    return true;
  }
  return false;
}
