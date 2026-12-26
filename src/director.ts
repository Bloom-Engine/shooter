// SH-025b — the enemy director, out of main.ts: wave plan + spawning,
// the per-kind AI state machines (Round-9), enemy projectiles, damage
// and death. Player-side combat (firing, the player projectile pool,
// pickups) stays in main.ts until SH-025c.
//
// Perry rules (same as environment.ts, learned the hard way there):
// every function is TOP-LEVEL (nested declarations kill the process
// silently at boot); no exported `let` (cross-module reassignment does
// not propagate) — mutable state lives in the const DIR object,
// literal-key access only; no engine calls at module scope (data-only
// initializers are fine); dependencies main.ts owns (sounds, feel,
// score hooks) arrive once through initDirector and live in DEPS.o.
import {
  vec3, getTime, playSound3D, playSound, getFPS,
} from 'bloom';
import { playSoundEx } from 'bloom/audio';
import { animPlay } from 'bloom/models';
import { createRagdoll, releaseRagdoll } from 'bloom/models';
import { setBodyPosition, raycast, Layer } from 'bloom/physics';
import { GS } from './gamestate';
import * as W from './world-runtime';
import { terrainHeightAt } from './terrain';
import {
  surfaceHeightAt, navGoal, navStairBlocked, SAME_FLOOR_EPS, PLAYER_FEET_OFF,
} from './nav';
import {
  routeGoal, flowRecompute, flowBlockedAt, flowSegBlocked, flowCovers, flowInBuilding,
} from './flow';
import { bootStage, BOOT_ALIENS } from './boot';
import {
  playerPosition, isInvulnerable, isCrouching, isSprinting, playerSpeed,
} from './player';
import * as VFX from './vfx';
import * as SFX from './sfx';
import * as FEEL from './feel';
import * as SCORE from './score';
import * as MIX from './audio-mix';
import * as SET from './settings';
import * as WPN from './weapons';
import * as OBJECTIVE from './objective';
import { OBJ } from './objective';
import * as TUTOR from './tutor';
import * as PROFILE from './profile';
import {
  MAX_ENEMIES, KIND_POOL, KIND_SLOT0, KIND_COUNT,
  enAlive, enDying, enX, enY, enZ, enHP, enBody, enKind,
  enAttackCD, enFlashT, enPhase, enAIState, enStateT, enOrbitDir,
  enChargeX, enChargeZ, enSpeedMul, enFlinchLock, enDmgWindow,
  enDmgTimer, enAttackLayer, enStepPhase, vxLast, vzLast,
  enAnimClip, enHeading, enDeathT, enDeathYaw,
  enDeathDX, enDeathDY, enDeathDZ, enDeathImp,
  KIND_HP, KIND_DMG, KIND_CD, KIND_MELEE, KIND_SPEED, KIND_Y_OFF, KIND_STRIDE,
  KIND_SCALE, KIND_BLOOD_R, KIND_BLOOD_G, KIND_BLOOD_B,
  KIND_RANGED, RANGED_MIN, RANGED_MAX, RANGED_CD, RANGED_SHOTS,
  RANGED_DMG, RANGED_SPEED, RANGED_SPREAD,
  K_ADV_MARAUDER, K_ADV_DRAGOON, DRETCH_HIT_FLASH,
  enBurst, enBurstT, enRagActive, enRagdoll, enRangedCD,
  FLINCH_LOCKOUT, FLINCH_TIME, STAGGER_FRAC, STAGGER_TIME, STAGGER_WINDOW,
  KIND_HX, KIND_LIGHT, RANGED_WINDUP,
  AI_APPROACH, AI_ORBIT, AI_CHARGE, AI_RECOVER, AI_WINDUP, AI_FLINCH,
  initEnemyPool,
  enAware, enSeenT, enLastX, enLastY, enLastZ, enLos, enLosT, enReactT, enSearchT,
  enBlockT, enRouteT, enRouted,
  KIND_SIGHT, SIGHT_COS, SIGHT_CROUCH_MUL, SENSE_NEAR, LOSE_TIME, ALERT_SHARE_R,
  AI_STRIKE_WIND, AI_STRIKE_HIT, AI_STRIKE_REC,
  STRIKE_WINDUP, STRIKE_ACTIVE, STRIKE_RECOVER, STRIKE_START, STRIKE_REACH,
  STRIKE_RADIUS, STRIKE_LUNGE, enHitDone, enStrikeSeq, enHasToken,
  KIND_HEIGHT, LOC_BODY, LOC_HEAD, LOC_WEAK, LOC_SHELL, LOC_LIMB,
  enPosed, enHitDX, enHitDZ, enHitK, enDeathClip, enDeathVX, enDeathVZ, enDeathVY,
  enDeathLift, ANIM_FALL_IDX, ANIM_DIE_IDX, KIND_BOX_Y, KIND_BOX_HX,
  enElite, ELITE_HP, ELITE_DMG, ELITE_SCORE, K_BOSS,
} from './enemies';

/// Mutable director state, const-object slots (the DEPS.o.CAM pattern).
/// Player damage is applied directly to GS.playerHP where it happens (melee
/// in updateDirector, bolts in updateEnemyProjectiles) — there is no
/// accumulate-then-apply step in main.ts.
export const DIR: any = {
  waveIdx: 0,
  waveSpawned: 0,
  waveBreakTimer: 2.5,
  spawnTimer: 0,
  gameWon: false,
  eprojNext: 0,
  // Plan 2.1 - how far the player can be HEARD right now (metres). Gunfire and explosions set
  // it (makeNoise) and it rings down over about a second; footsteps are added per frame.
  noiseR: 0,
  // How many creatures are alerted, and how many alive: the HUD's "unseen" tag reads both.
  awareCount: 0,
  aliveCount: 0,
  // Plan 2.5 - attack tokens in use this frame, and the limit.
  tokensOut: 0,
  // A dodge that made a blow miss: seconds left on the HUD's confirmation.
  dodgedT: 0,
  hpNext: 0,
  // Phase 6 - the group being spawned: seconds since it began, the wave entry it began at
  // (-1 none yet), the spawn point(s) its pattern chose, creatures it has put down, and how
  // many times an objective wave's list has come round.
  groupT: 0,
  groupEntry: -1,
  groupSp0: 0,
  groupSp1: 0,
  groupN: 0,
  cycle: 0,
  // Seconds the last few creatures of a wave have all been unaware of the player.
  lostT: 0,
  // Elites alive right now (the HUD marks them).
  eliteCount: 0,
  // False under a test harness: a scripted run must not write the player's best score,
  // credits or stars (a bot run did overwrite a best score once).
  bank: true,
};

// ---- Plan 2.1 tuning: what the player sounds like ------------------------------------------
const NOISE_SPRINT = 16.0;     // metres a sprint carries
const NOISE_RUN = 9.0;         // the normal run
const NOISE_WALK = 5.0;        // aiming or strafing pace
const NOISE_DECAY = 60.0;      // m/s the gunfire radius shrinks at
const TRACK_GRACE = 1.5;       // seconds an alerted creature still knows where you went
const SEARCH_TIME = 9.0;       // seconds a blind hunt lasts before the pack guesses again
const SEARCH_SPEED = 0.55;     // fraction of its speed while casting about for the player
const SEARCH_LOPE = 0.85;      // ...and while still far from where it expects them
// ---- Plan 2.5 tuning ------------------------------------------------------------------------
const TOKENS_BASE = 2;         // creatures that may be mid-attack at once (3 from wave 4, 4 from wave 8)
const RING_EXTRA = 1.6;        // token-less creatures hold this far outside their strike range
// ---- Plan 2.7: health --------------------------------------------------------------------
export const REGEN_DELAY = 5.0;    // seconds unhurt before health starts coming back
export const REGEN_CAP = 40;       // ...and it only comes back this far
const REGEN_RATE = 9.0;            // HP per second
export const HEAL_AMOUNT = 30;
const HEAL_RADIUS = 1.5;
const HEAL_LIFE = 30.0;
//                        skitter stalker ravager bruiser colossus spitter bombard
const KIND_DROP_CHANCE = [0.08,  0.12,   0.18,   0.60,   1.00,    0.18,   0.60, 1.00];
export const MAX_HEALS = 6;
export const hpX = new Array<number>(MAX_HEALS);
export const hpY = new Array<number>(MAX_HEALS);
export const hpZ = new Array<number>(MAX_HEALS);
export const hpLife = new Array<number>(MAX_HEALS);
for (let i = 0; i < MAX_HEALS; i++) { hpX[i] = 0; hpY[i] = 0; hpZ[i] = 0; hpLife[i] = 0; }

/// The player made a noise that carries `radius` metres (a shot, an explosion).
export function makeNoise(radius: number): void {
  if (radius > DIR.noiseR) DIR.noiseR = radius;
}

/// A creature becomes aware of the player. `react` is its "noticed you" pause; `share` lets it
/// rouse the others around it (they take a beat longer, so a pack turns its heads in a ripple).
function alertEnemy(i: number, react: number, share: boolean): void {
  const pp = playerPosition();
  enAware[i] = 1;
  enSeenT[i] = 0;
  enLastX[i] = pp.x; enLastY[i] = pp.y - PLAYER_FEET_OFF; enLastZ[i] = pp.z;
  if (enReactT[i] < react) enReactT[i] = react;
  if (!share) return;
  // Plan 5.2: the alert call (one at a time). The attack snarl stood in for it before.
  if (!SFX.alertCall(enKind[i], enX[i], enY[i], enZ[i])) SFX.vox(DEPS.o.sfxAlienAttack[enKind[i]], enX[i], enY[i] + 1, enZ[i]);
  for (let j = 0; j < MAX_ENEMIES; j++) {
    if (j === i || enAlive[j] === 0 || enAware[j] === 1) continue;
    const dx = enX[j] - enX[i], dz = enZ[j] - enZ[i];
    if (dx * dx + dz * dz < ALERT_SHARE_R * ALERT_SHARE_R) {
      alertEnemy(j, 0.45 + Math.random() * 0.45, false);
    }
  }
}

/// Every source of damage to the player from the world goes through here: health, the damage
/// arc, the camera flinch, the pain or death voice, and the end of the run. (sx, sz) is where
/// it came from. Returns false when it did nothing (the run is already over).
export function damagePlayer(dmg: number, sx: number, sz: number, voice: number): boolean {
  if (GS.gameOver || dmg <= 0) return false;
  const pp = playerPosition();
  // Plan 4.3 - difficulty: what a blow costs. (Creature health is scaled where they spawn.)
  const dealt = dmg * SCORE.diffDamageMul();
  SCORE.noteDamage(dealt);
  GS.playerHP = GS.playerHP - dealt;
  GS.damageFlashT = 0.5;
  GS.sinceHurt = 0;
  // Direction TO the source, relative to where the camera looks.
  const hitYaw = Math.atan2(sx - pp.x, -(sz - pp.z));
  let rel = hitYaw - DEPS.o.CAM[0];
  while (rel > Math.PI) rel = rel - Math.PI * 2;
  while (rel < -Math.PI) rel = rel + Math.PI * 2;
  GS.lastHitAngle = rel;
  GS.lastHitT = 1.4;
  FEEL.addTrauma(0.30 + dmg * 0.006);
  FEEL.flinch(-Math.sign(rel) * 0.035, -0.02);
  FEEL.damageFlash(1);
  MIX.duckMusicOnDamage();
  FEEL.rumble(0.55, 0.35, 0.18);
  if (GS.playerHP <= 0) {
    GS.playerHP = 0;
    playSound(DEPS.o.sfxPlayerDie[voice & 1]);
    FEEL.addTrauma(1.0);
    bankRun(false);
    playSound(DEPS.o.stingDeath);  // SH-036
    GS.gameOver = true;
  } else {
    playSound(DEPS.o.sfxPlayerPain[voice & 1]);
  }
  return true;
}

/// The run is over: the best score into settings.json, the rest (credits, stars, lifetime
/// numbers) into the profile.
function bankRun(won: boolean): void {
  if (!DIR.bank) return;
  SCORE.commitRun(W.ARENA_INDEX);
  SET.saveSettings();
  PROFILE.commitRun(W.ARENA_INDEX, won, SCORE.score(), SCORE.kills(), GS.runElapsed,
                    SCORE.shotsFired(), SCORE.shotsHit(), SCORE.crits(), SCORE.comboPeak(),
                    SCORE.accuracy(), SCORE.damageTaken(),
                    SCORE.killsOfKind(0), SCORE.killsOfKind(1), SCORE.killsOfKind(2),
                    SCORE.killsOfKind(3), SCORE.killsOfKind(4), SCORE.killsOfKind(5),
                    SCORE.killsOfKind(6), SCORE.killsOfKind(7));
}

function dropHeal(x: number, y: number, z: number): void {
  const n = DIR.hpNext;
  hpX[n] = x; hpY[n] = y; hpZ[n] = z; hpLife[n] = HEAL_LIFE;
  DIR.hpNext = (n + 1) % MAX_HEALS;
}

/// main.ts-owned dependencies, handed over once by initDirector.
const DEPS: any = { o: null };

/// Seconds the Colossus stands rooted before its slam lands: the dodge window.
const SLAM_WINDUP = 0.6;

/// SH-051 — scratch for navGoal's [x, z, active] result. One shared array,
/// written every call: allocating a fresh one per enemy per frame is exactly the
/// per-frame garbage the hot paths here avoid, and Perry's object-shorthand
/// return values are not trustworthy anyway (perry-quirks #2).
const NAVOUT = [0, 0, 0, -1, 0, 0];

export function initDirector(phys: any, stagedAliens: number[]): void {
  bootStage(BOOT_ALIENS);
  initEnemyPool(phys, stagedAliens);
}

/// Called once, just before the main loop: some of the handles (the
/// pickup arrays) are declared after the director's boot position, so
/// the hand-over cannot happen inside initDirector.
export function setDirectorDeps(deps: any): void {
  DEPS.o = deps;
}


// Wave director — spawners, wave plan, and kind sequence all come from the
// world file (see enemy_spawner + wave_config entities in arena_02.world.json).
const spawnerX = W.SPAWNER_X;
const spawnerZ = W.SPAWNER_Z;
export const wavePlan = W.WAVE_SIZE;
const WAVE_OFFS = W.WAVE_OFFS;
const WAVE_KINDS = W.WAVE_KIND;
const WAVE_SPAWN_DELAY = 1.2;      // between creatures of an old-style round-robin wave
const GROUP_SPAWN_DELAY = 0.45;    // between creatures of a choreographed group
const NEST_SPAWN_DELAY = 0.9;      // between creatures climbing out of the nests
const NEST_CONCURRENT = 9;         // a nest wave holds fewer on the field: the nests are the job
const SPAWN_MIN_DIST = 9.0;        // no group arrives closer to the player than this
export const WAVE_BREAK_DELAY = 3.5;
// Round-2 audit (F11): with one kind per wave and BODIES_PER_KIND=2 pool
// slots, the shipped game never showed more than 2 enemies at once — the
// arena felt empty and the measured pool-max load never occurred in play.
// Waves now mix kinds (see arena_02.world.json), so the concurrency cap
// is the real limit again.
//
// SH-042 asked for 6 -> 8 once skinned VB caching landed, gated on "re-verify
// combat frame time" (acceptance: >= 35 fps at 4K/TSR). Measured 2026-07-15 on
// the dev box rather than assumed, and the result reframes the gate:
//
//   0 enemies alive -> ~28 fps        3 enemies alive -> ~27.5 fps
//
// Enemies cost roughly 0.2 fps EACH. They are not what the frame is spent on —
// the static scene is (4K at 0.75 render scale, the forest, the house, GI/SSR/
// SSAO/shadows). So the bump is safe: 8 concurrent is worth well under 1 fps.
//
// The honest part: the >= 35 fps acceptance FAILS ANYWAY, on the baseline, with
// no enemies on screen at all. That is a rendering-cost problem and it is not
// this constant's to solve — see docs/perf-audit-2026-07.md. Raising this does
// not cause that gap and lowering it would not close it.
// Plan 2.6 raised it to 12 with the larger pool (30 bodies; see KIND_POOL in enemies.ts).
const MAX_CONCURRENT = 12;
// The stuck-breaker's state per slot (see "nothing stays stuck" in updateDirector): seconds
// since the last position sample, the sample, seconds of sidestep left, and its side.
const UN_T = new Array<number>(MAX_ENEMIES);
const UN_X = new Array<number>(MAX_ENEMIES);
const UN_Z = new Array<number>(MAX_ENEMIES);
const UN_K = new Array<number>(MAX_ENEMIES);
const UN_D = new Array<number>(MAX_ENEMIES);
const UN_N = new Array<number>(MAX_ENEMIES);   // times wedged in a row
const UN_Q = new Array<number>(MAX_ENEMIES);   // seconds since it was last wedged
for (let i = 0; i < MAX_ENEMIES; i++) { UN_T[i] = 0; UN_X[i] = 0; UN_Z[i] = 0; UN_K[i] = 0; UN_D[i] = 1; UN_N[i] = 0; UN_Q[i] = 0; }
// The slower rule, for a pocket: where it was, for how long it has been within PEN_R of there, and
// seconds of squeezing left.
const PEN_X = new Array<number>(MAX_ENEMIES);
const PEN_Z = new Array<number>(MAX_ENEMIES);
const PEN_T = new Array<number>(MAX_ENEMIES);
const PEN_S = new Array<number>(MAX_ENEMIES);
const PEN_R = 2.5;
for (let i = 0; i < MAX_ENEMIES; i++) { PEN_X[i] = 0; PEN_Z[i] = 0; PEN_T[i] = 0; PEN_S[i] = 0; }



// Shortest-arc turn toward a target yaw, clamped to maxStep radians.
// Keeps enemy headings continuous so models wheel around instead of
// snapping 180°.
function turnToward(cur: number, target: number, maxStep: number): number {
  let d = target - cur;
  while (d > Math.PI)  d = d - Math.PI * 2;
  while (d < -Math.PI) d = d + Math.PI * 2;
  if (d >  maxStep) d =  maxStep;
  if (d < -maxStep) d = -maxStep;
  return cur + d;
}

export function countAlive(): number {
  let c = 0;
  for (let i = 0; i < MAX_ENEMIES; i++) if (enAlive[i] > 0) c = c + 1;
  return c;
}

function findDormantSlot(kind: number): number {
  for (let j = 0; j < KIND_POOL[kind]; j++) {
    const i = KIND_SLOT0[kind] + j;
    // A dying slot still owns the corpse on screen — don't respawn into it
    // or the death anim snaps into a fresh enemy mid-fall.
    if (enAlive[i] === 0 && enDying[i] === 0) return i;
  }
  return -1;
}

/// A group begins: its pattern picks the spawn point(s) from where the player stands and looks
/// RIGHT NOW. That is the choreography: a flank comes from both sides of the view, an ambush
/// from behind it, a ranged line from as far off as the arena allows.
function startGroup(pat: number): void {
  const n = W.SPAWNER_COUNT;
  DIR.groupT = 0;
  DIR.groupN = 0;
  DIR.groupSp0 = 0;
  DIR.groupSp1 = 0;
  if (n <= 0) return;
  if (pat === W.PAT_SURROUND) { DIR.groupSp0 = Math.floor(Math.random() * n) % n; return; }
  if (pat === W.PAT_ROUND) return;
  const pp = playerPosition();
  const yaw = DEPS.o.CAM[0];
  const fx = Math.sin(yaw), fz = -Math.cos(yaw);       // where the camera looks
  const rx = Math.cos(yaw), rz = Math.sin(yaw);        // its right
  let b0 = -1, b1 = -1;
  let s0 = -1e9, s1 = -1e9;
  for (let pass = 0; pass < 2 && b0 < 0; pass++) {
    for (let i = 0; i < n; i++) {
      const dx = spawnerX[i] - pp.x, dz = spawnerZ[i] - pp.z;
      const d = Math.sqrt(dx * dx + dz * dz);
      // First pass: nothing on top of the player. If that leaves no point at all, any will do.
      if (pass === 0 && d < SPAWN_MIN_DIST) continue;
      const inv = d > 0.001 ? 1 / d : 0;
      const ahead = (dx * fx + dz * fz) * inv;
      const side = (dx * rx + dz * rz) * inv;
      let a = 0, b = -1e9;
      if (pat === W.PAT_FRONT) a = ahead;
      else if (pat === W.PAT_AMBUSH) a = -ahead;
      else if (pat === W.PAT_FAR) a = d;
      else if (pat === W.PAT_NEAR) a = d >= 14 ? -d : -1000 - (14 - d);
      else { a = side; b = -side; }                    // FLANK: one from each side
      if (a > s0) { s0 = a; b0 = i; }
      if (b > s1) { s1 = b; b1 = i; }
    }
  }
  DIR.groupSp0 = b0 < 0 ? 0 : b0;
  DIR.groupSp1 = b1 < 0 ? DIR.groupSp0 : b1;
}

/// Put down wave entry `entry`. False when no body of its kind is free (try again next tick).
function spawnEnemy(entry: number): boolean {
  // SUMMON[0] === 1: this is not a wave entry but a creature the boss calls up (kind, x, z,
  // elite in SUMMON[1..4]); it does not count toward the wave's list.
  const summoned = SUMMON[0] === 1;
  const kind = summoned ? SUMMON[1] : WAVE_KINDS[entry];
  const slot = findDormantSlot(kind);
  if (slot < 0) return false;   // all bodies of this kind busy; retry next tick
  const pat = summoned ? W.PAT_ROUND : W.WAVE_PAT[entry];
  const nSp = W.SPAWNER_COUNT;
  let sxw = 0, szw = 0;
  const nest = (!summoned && OBJ.type === OBJECTIVE.OBJ_NESTS) ? OBJECTIVE.pickNest(DIR.waveSpawned) : -1;
  if (summoned) {
    sxw = SUMMON[2]; szw = SUMMON[3];
  } else if (nest >= 0) {
    // Out of a nest: a step to one side of it, so it does not stand inside the shell.
    const na = Math.random() * Math.PI * 2;
    sxw = OBJECTIVE.nestX[nest] + Math.cos(na) * 1.9;
    szw = OBJECTIVE.nestZ[nest] + Math.sin(na) * 1.9;
  } else if (nSp > 0) {
    let sp = DIR.groupSp0;
    if (pat === W.PAT_ROUND) sp = DIR.waveSpawned % nSp;
    else if (pat === W.PAT_SURROUND) sp = (DIR.groupSp0 + DIR.groupN) % nSp;
    else if (pat === W.PAT_FLANK) sp = (DIR.groupN & 1) === 0 ? DIR.groupSp0 : DIR.groupSp1;
    // Spread a group over a couple of metres, so it arrives as a pack and not as a stack.
    const jit = pat === W.PAT_ROUND ? 0 : 1.3;
    sxw = spawnerX[sp] + (Math.random() * 2 - 1) * jit;
    szw = spawnerZ[sp] + (Math.random() * 2 - 1) * jit;
  }
  enX[slot] = sxw;
  enZ[slot] = szw;
  enY[slot] = terrainHeightAt(enX[slot], enZ[slot]);
  UN_T[slot] = 0; UN_X[slot] = sxw; UN_Z[slot] = szw; UN_K[slot] = 0; UN_N[slot] = 0; UN_Q[slot] = 0;
  PEN_X[slot] = sxw; PEN_Z[slot] = szw; PEN_T[slot] = 0; PEN_S[slot] = 0;
  enElite[slot] = summoned ? SUMMON[4] : W.WAVE_ELITE[entry];
  if (kind === K_BOSS) { enElite[slot] = 0; BOSS[0] = 0; BOSS[1] = 3; BOSS[2] = 0; BOSS[5] = 6; BOSS[6] = 0; BOSS[7] = slot; }
  enHP[slot] = KIND_HP[kind] * SCORE.diffHealthMul() * (enElite[slot] === 1 ? ELITE_HP : 1);
  if (enElite[slot] === 1) TUTOR.hint(TUTOR.HINT_ELITE);
  enAlive[slot] = 1;
  enAttackCD[slot] = 0;
  enFlashT[slot] = 0;
  enPhase[slot] = Math.random() * Math.PI * 2;
  enAIState[slot] = AI_APPROACH;
  enStateT[slot] = 0.5 + Math.random();          // stagger first specials
  enOrbitDir[slot] = Math.random() < 0.5 ? -1 : 1;
  enChargeX[slot] = 0;
  enChargeZ[slot] = 1;
  enSpeedMul[slot] = 1;
  enFlinchLock[slot] = 0;
  enDmgWindow[slot] = 0;
  enDmgTimer[slot] = 0;
  enAttackLayer[slot] = 0;
  enStepPhase[slot] = 0;
  vxLast[slot] = 0;
  vzLast[slot] = 0;
  // Plan 2.1 - it arrives hunting, not homing: the pack knows roughly where the player is
  // (within ten metres), and each creature has to see or hear them to know better.
  {
    const pS = playerPosition();
    const ga = Math.random() * Math.PI * 2;
    const gr = 4 + Math.random() * 6;
    enAware[slot] = 0;
    enSeenT[slot] = 99;
    enLastX[slot] = pS.x + Math.cos(ga) * gr;
    enLastY[slot] = pS.y - PLAYER_FEET_OFF;
    enLastZ[slot] = pS.z + Math.sin(ga) * gr;
    enLos[slot] = 0;
    enLosT[slot] = Math.random() * 0.2;
    enReactT[slot] = 0;
    enSearchT[slot] = SEARCH_TIME + Math.random() * 4;
    enBlockT[slot] = 0;
    enRouteT[slot] = Math.random() * 0.3;
    enRouted[slot] = 0;
    enHitDone[slot] = 0;
    enHasToken[slot] = 0;
    enPosed[slot] = 0;
    enHitK[slot] = 0;
    enRangedCD[slot] = 0.8 + Math.random();
  }
  // Force the mixer to re-trigger: the slot may still hold the die clip from
  // the previous occupant, and animPlay is (deliberately) a no-op when asked
  // for the clip that is already playing.
  enAnimClip[slot] = -1;
  // Start facing the player (the corners used to face the middle of the arena).
  {
    const pH = playerPosition();
    enHeading[slot] = Math.atan2(pH.x - enX[slot], -(pH.z - enZ[slot]));
  }
  setBodyPosition(enBody[slot],
    vec3(enX[slot], enY[slot] + KIND_BOX_Y[kind], enZ[slot]), true);
  // Plan 5.6: it comes up out of the ground, and is heard doing it.
  SFX.spawned(kind, enX[slot], enY[slot], enZ[slot], enElite[slot] === 1);
  if (summoned) return true;
  DIR.waveSpawned = DIR.waveSpawned + 1;
  DIR.groupN = DIR.groupN + 1;
  return true;
}

// ---- Slice D: the boss (the Matriarch, kind K_BOSS) ------------------------------------------
// One creature with three phases by health. It walks and strikes like a faster Colossus, and
// between strikes it does one of three things, each with a rooted wind-up that is the tell:
//   VOLLEY  a fan of slow bolts, twice (three times from phase 2). Sidestep between them.
//   SUMMON  (phase 2 on) calls up skitters round itself; in phase 3 an elite stalker with them.
//   SLAM    (phase 3, when the player is close) a shock ring: roll through it or be out of it.
// A phase change staggers it for a moment: that is the opening it gives.
//   0 phase 1..3 (0 = none alive)   1 seconds to the next special   2 special in progress
//   (0 none, 1 volley, 2 summon, 3 slam)   3 seconds left of its wind-up   4 volleys left
//   5 seconds until it may summon again   6 seconds left of the HUD's phase flash   7 its slot
export const BOSS = [0, 0, 0, 0, 0, 0, 0, -1];
const SUMMON = [0, 0, 0, 0, 0];
const BOSS_SLAM_R = 7.5;
const BOSS_SLAM_DMG = 34;
const BOSS_BOLT_DMG = 12;
const BOSS_BOLT_SPEED = 19.0;

/// The boss's health, 0..1 (0 when there is none).
export function bossHealth(): number {
  const i = BOSS[7];
  if (BOSS[0] === 0 || i < 0 || enAlive[i] === 0) return 0;
  return Math.max(0, enHP[i] / (KIND_HP[K_BOSS] * SCORE.diffHealthMul()));
}

function bossSummon(i: number, kind: number, elite: number, ang: number): void {
  if (countAlive() >= MAX_CONCURRENT) return;
  SUMMON[0] = 1; SUMMON[1] = kind; SUMMON[4] = elite;
  SUMMON[2] = enX[i] + Math.sin(ang) * 3.2;
  SUMMON[3] = enZ[i] - Math.cos(ang) * 3.2;
  spawnEnemy(0);
  SUMMON[0] = 0;
}

/// One frame of the boss's specials. True while it is rooted in one (the caller then leaves
/// its walking and striking alone).
function bossSpecial(i: number, dt: number, striking: boolean, pdist: number,
                     pdx: number, pdz: number, aware: boolean, sameFloor: boolean): boolean {
  // (Not bossHealth(): that answers 0 until a phase is set, which is what this decides.)
  const hpF = enHP[i] / (KIND_HP[K_BOSS] * SCORE.diffHealthMul());
  const want = hpF > 0.66 ? 1 : (hpF > 0.33 ? 2 : 3);
  if (BOSS[5] > 0) BOSS[5] = BOSS[5] - dt;
  if (BOSS[6] > 0) BOSS[6] = BOSS[6] - dt;
  if (want > BOSS[0]) {
    if (BOSS[0] > 0) {
      // A new phase: it reels (the opening), roars, and the next special comes sooner.
      enAIState[i] = AI_FLINCH;
      enStateT[i] = 1.6;
      enHitK[i] = 1;
      BOSS[2] = 0; BOSS[6] = 3.0; BOSS[5] = 0;
      if (!SFX.bossRoar(enX[i], enY[i] + 3, enZ[i])) SFX.vox(DEPS.o.sfxAlienPain[K_BOSS], enX[i], enY[i] + 2, enZ[i]);
      FEEL.addTrauma(0.5);
      FEEL.rumble(0.8, 0.6, 0.4);
    }
    BOSS[0] = want;
    BOSS[1] = 2.2;
    return false;
  }
  if (BOSS[2] === 0) {
    if (!aware || striking) return false;
    BOSS[1] = BOSS[1] - dt;
    if (BOSS[1] > 0) return false;
    let sp = 1;
    if (BOSS[0] >= 3 && pdist < BOSS_SLAM_R + 1.5 && sameFloor) sp = 3;
    else if (BOSS[0] >= 2 && BOSS[5] <= 0) sp = 2;
    BOSS[2] = sp;
    BOSS[3] = sp === 3 ? 1.1 : (sp === 2 ? 1.2 : 0.9);
    BOSS[4] = sp === 1 ? (BOSS[0] >= 2 ? 3 : 2) : 1;
    // AI_WINDUP is what the HUD's threat marks and the wind-up subtitle read.
    enAIState[i] = AI_WINDUP;
    enStateT[i] = BOSS[3];
    SFX.vox(DEPS.o.sfxAlienAttack[K_BOSS], enX[i], enY[i] + 2, enZ[i]);
    return true;
  }
  BOSS[3] = BOSS[3] - dt;
  if (BOSS[3] > 0) return true;
  let over = true;
  if (BOSS[2] === 1) {
    // a fan of bolts at the player: five, seven from phase 2, eight degrees apart
    const n = BOSS[0] >= 2 ? 7 : 5;
    const pp = playerPosition();
    const my = enY[i] + KIND_HEIGHT[K_BOSS] * 0.72;
    const base = Math.atan2(pdx, -pdz);
    const dyv = (pp.y - my) / Math.max(4, pdist);
    for (let b = 0; b < n; b++) {
      const a = base + (b - (n - 1) / 2) * 0.14;
      spawnEnemyProjectile(enX[i] + Math.sin(a) * 1.2, my, enZ[i] - Math.cos(a) * 1.2,
                           Math.sin(a) * BOSS_BOLT_SPEED, dyv * BOSS_BOLT_SPEED, -Math.cos(a) * BOSS_BOLT_SPEED,
                           BOSS_BOLT_DMG, K_ADV_DRAGOON);
    }
    if (!SFX.spit(true, enX[i], my, enZ[i])) SFX.vox(DEPS.o.sfxAlienAttack[K_ADV_DRAGOON], enX[i], my, enZ[i]);
    BOSS[4] = BOSS[4] - 1;
    if (BOSS[4] > 0) { BOSS[3] = 0.6; enStateT[i] = 0.6; over = false; }
  } else if (BOSS[2] === 2) {
    SFX.bossSummon(enX[i], enY[i] + 3, enZ[i]);
    const a0 = Math.random() * 6.28;
    bossSummon(i, 0, 0, a0);
    bossSummon(i, 0, 0, a0 + 2.1);
    if (BOSS[0] >= 3) bossSummon(i, 1, 1, a0 + 4.2);
    else bossSummon(i, 0, 0, a0 + 4.2);
    BOSS[5] = BOSS[0] >= 3 ? 11 : 14;
  } else {
    // the slam: a ring of dust, and everything inside it is hit unless it is mid-roll
    const gy = terrainHeightAt(enX[i], enZ[i]);
    for (let q = 0; q < 10; q++) {
      const a = q / 10 * 6.28;
      VFX.emitFootDust(enX[i] + Math.sin(a) * BOSS_SLAM_R * 0.7, gy + 0.1, enZ[i] - Math.cos(a) * BOSS_SLAM_R * 0.7, 3.0);
    }
    FEEL.addTrauma(0.7);
    FEEL.requestHitstop(0.05);
    if (!SFX.bossSlam(enX[i], gy, enZ[i], BOSS_SLAM_R)) playSound3D(DEPS.o.sfxSwing, enX[i], gy + 1, enZ[i]);
    GS.capEvent = 5;
    if (pdist < BOSS_SLAM_R && sameFloor) {
      if (isInvulnerable()) DIR.dodgedT = 0.8;
      else damagePlayer(BOSS_SLAM_DMG, enX[i], enZ[i], i);
    }
  }
  if (over) {
    BOSS[2] = 0;
    BOSS[1] = BOSS[0] >= 3 ? 3.6 : (BOSS[0] === 2 ? 5.0 : 6.0);
    enAIState[i] = AI_APPROACH;
    enStateT[i] = 0;
  }
  return true;
}

// SH-042 — ENEMY projectiles. Deliberately a separate pool from the player's:
// they travel slower and they are DODGEABLE, which is the whole design. A
// hitscan ranged enemy would just be an unavoidable damage tax; a slow visible
// bolt is a thing you can sidestep, and that is what makes the new kinds a
// skill check rather than a nuisance.
export const MAX_EPROJ = 24;
export const eX = new Array<number>(MAX_EPROJ);
export const eY = new Array<number>(MAX_EPROJ);
export const eZ = new Array<number>(MAX_EPROJ);
export const eVX = new Array<number>(MAX_EPROJ);
export const eVY = new Array<number>(MAX_EPROJ);
export const eVZ = new Array<number>(MAX_EPROJ);
export const eLife = new Array<number>(MAX_EPROJ);
export const eDmg = new Array<number>(MAX_EPROJ);
export const eKind = new Array<number>(MAX_EPROJ);
for (let i = 0; i < MAX_EPROJ; i++) { eLife[i] = 0; eDmg[i] = 0; eKind[i] = 0; }

function spawnEnemyProjectile(x: number, y: number, z: number,
                              vx: number, vy: number, vz: number,
                              dmg: number, kind: number): void {
  eX[DIR.eprojNext] = x; eY[DIR.eprojNext] = y; eZ[DIR.eprojNext] = z;
  eVX[DIR.eprojNext] = vx; eVY[DIR.eprojNext] = vy; eVZ[DIR.eprojNext] = vz;
  eLife[DIR.eprojNext] = 3.0;
  eDmg[DIR.eprojNext] = dmg;
  eKind[DIR.eprojNext] = kind;
  DIR.eprojNext = (DIR.eprojNext + 1) % MAX_EPROJ;
}

export function despawnAllEnemies(): void {
  for (let i = 0; i < MAX_ENEMIES; i++) {
    // SH-031 — release any live ragdoll before wiping the slot, or its bodies
    // stay in the DEPS.o.physics world forever. A restart is exactly the moment such a
    // leak would go unnoticed.
    if (enRagActive[i] === 1 && enRagdoll[i] > 0) {
      releaseRagdoll(enRagdoll[i]);
      enRagdoll[i] = createRagdoll();
    }
    enRagActive[i] = 0;
    enAlive[i] = 0;
    enHP[i] = 0;
    enAttackCD[i] = 0;
    enFlashT[i] = 0;
    enPhase[i] = Math.random() * Math.PI * 2;
    enAnimClip[i] = -1;
    enAttackLayer[i] = 0;
    enFlinchLock[i] = 0;
    enDmgWindow[i] = 0;
    enDmgTimer[i] = 0;
    enDying[i] = 0;
    enDeathT[i] = 0;
    enDeathYaw[i] = 0;
    enAware[i] = 0; enReactT[i] = 0; enHasToken[i] = 0; enPosed[i] = 0; enHitK[i] = 0;
    enElite[i] = 0;
    enAIState[i] = AI_APPROACH;
    enX[i] = 0; enY[i] = -100; enZ[i] = 0;
    setBodyPosition(enBody[i], vec3(0, -100, 0), false);
  }
  for (let i = 0; i < MAX_HEALS; i++) hpLife[i] = 0;
  DIR.noiseR = 0; DIR.awareCount = 0; DIR.aliveCount = 0; DIR.tokensOut = 0; DIR.dodgedT = 0;
  DIR.groupT = 0; DIR.groupEntry = -1; DIR.groupN = 0; DIR.cycle = 0; DIR.eliteCount = 0;
  BOSS[0] = 0; BOSS[2] = 0; BOSS[6] = 0; BOSS[7] = -1; SUMMON[0] = 0;
  OBJECTIVE.clearObjective();
}

/// `loc` is where the shot landed (LOC_* in enemies.ts); the caller has already applied the
/// location's damage multiplier and passes it so the feedback matches: a head or weak-point hit
/// gets the critical marker and sound, a shell hit sparks instead of bleeding.
export function damageEnemy(i: number, dmg: number,
                     hx: number, hy: number, hz: number,
                     dirX: number, dirY: number, dirZ: number, loc: number): void {
  const k = enKind[i];
  enHP[i] = enHP[i] - dmg;
  enFlashT[i] = DRETCH_HIT_FLASH;
  const crit = loc === LOC_HEAD || loc === LOC_WEAK;

  const groundY = terrainHeightAt(enX[i], enZ[i]);
  if (loc === LOC_SHELL) {
    // Armour: sparks and a ricochet, no ichor. The picture says "wrong side".
    VFX.emitImpactHard(hx, hy, hz, -dirX, -dirY, -dirZ, Math.random() * 6.28);
    SFX.ricochet(hx, hy, hz);
  } else {
    VFX.emitImpactFlesh(hx, hy, hz, dirX, dirY, dirZ,
                        KIND_BLOOD_R[k], KIND_BLOOD_G[k], KIND_BLOOD_B[k],
                        groundY + 0.02, Math.random() * 6.28);
    SFX.fleshHit(hx, hy, hz);
  }
  GS.hitMarkT = crit ? 0.28 : 0.18;
  GS.hitMarkCrit = crit ? 1 : 0;
  if (crit) { playSoundEx(DEPS.o.sfxCrit, false, 0.9, 1.0, 0); SCORE.noteCrit(); }

  // Being shot tells it where you are, wherever it was looking.
  if (enAware[i] === 0) alertEnemy(i, 0.12, true);
  enSeenT[i] = 0;

  // Plan 2.4 - the jolt: the upper body is knocked along the shot for a moment (main turns
  // this into a spine rotation). Scaled down on the heavies, up on a critical hit.
  {
    const hl = Math.sqrt(dirX * dirX + dirZ * dirZ);
    if (hl > 0.001) { enHitDX[i] = dirX / hl; enHitDZ[i] = dirZ / hl; }
    const light0 = KIND_LIGHT[k] === 1;
    let jolt = light0 ? 0.75 : 0.3;
    if (crit) jolt = jolt * 1.5;
    if (jolt > enHitK[i]) enHitK[i] = jolt > 1 ? 1 : jolt;
  }

  if (enHP[i] <= 0) {
    // Death: AI/waves see it gone (enAlive 0), the DEPS.o.physics body leaves play,
    // but the corpse keeps drawing while the die animation runs.
    enAlive[i] = 0;
    enDying[i] = 1;
    enDeathT[i] = 0;
    enHasToken[i] = 0;
    if (k === K_BOSS) { BOSS[0] = 0; BOSS[2] = 0; FEEL.addTrauma(1.0); FEEL.requestHitstop(0.16); }
    // Freeze the AI heading — a dragoon killed mid-charge collapses along its
    // charge line rather than snapping around toward the player.
    enDeathYaw[i] = enHeading[i];
    // SH-031 — remember the killing shot so the ragdoll is thrown along it.
    enDeathDX[i] = dirX;
    enDeathDY[i] = dirY;
    enDeathDZ[i] = dirZ;
    enDeathImp[i] = dmg;
    // Plan 2.4 - the death is chosen by the blow (decision: authored clips, not the ragdoll,
    // which still cannot hold this skeleton).
    //   shot from the front      -> "death": thrown onto its back, away from the shooter
    //   shot from behind / head  -> "fall": it crumples where it stands
    //   a blast or a heavy round -> "death", and the body is THROWN along the blow
    {
      const fwX = Math.sin(enHeading[i]), fwZ = -Math.cos(enHeading[i]);
      const fromBehind = dirX * fwX + dirZ * fwZ > 0.25;
      const heavyBlow = dmg >= 45 && KIND_LIGHT[k] === 1;
      enDeathClip[i] = ANIM_DIE_IDX[k];
      enDeathVX[i] = 0; enDeathVZ[i] = 0; enDeathVY[i] = 0; enDeathLift[i] = 0;
      if (heavyBlow) {
        const thr = 5.5 + Math.min(4, dmg * 0.03);
        enDeathVX[i] = enHitDX[i] * thr;
        enDeathVZ[i] = enHitDZ[i] * thr;
        enDeathVY[i] = 3.2;
        // Land on the back with the feet toward the blast: face the blow.
        enDeathYaw[i] = Math.atan2(-enHitDX[i], enHitDZ[i]);
      } else if (fromBehind || loc === LOC_HEAD) {
        enDeathClip[i] = ANIM_FALL_IDX;
      }
    }
    setBodyPosition(enBody[i], vec3(enX[i], -100, enZ[i]), false);
    SFX.vox(DEPS.o.sfxAlienDie[k * 3 + (i % 3)], enX[i], enY[i] + 1, enZ[i]);

    VFX.emitDeathBurst(hx, hy, hz,
                       KIND_BLOOD_R[k], KIND_BLOOD_G[k], KIND_BLOOD_B[k],
                       0.6 + KIND_SCALE[k]);
    // SH-029 — hit-stop. The single cheapest way to make a kill land: the frame
    // holds for ~50 ms and the brain reads it as impact. Heavier kinds hold
    // longer, which is most of why killing a tyrant feels different.
    FEEL.requestHitstop(k >= 3 ? 0.09 : 0.05);
    FEEL.addTrauma(0.12 + KIND_SCALE[k] * 0.1);
    FEEL.rumble(0.5, 0.4, 0.12);
    if (enElite[i] === 1) { SCORE.noteKillMul(k, ELITE_SCORE); PROFILE.noteElite(); }
    else SCORE.noteKill(k);
    // Plan 2.7 - a kill can leave a field dressing. The chance doubles when the player is
    // badly hurt, so the game leans toward keeping a fight alive without guaranteeing it.
    {
      let ch = KIND_DROP_CHANCE[k];
      if (GS.playerHP < 40) ch = ch * 2;
      if (enElite[i] === 1) ch = 1;        // an elite always leaves one
      if (Math.random() < ch) dropHeal(enX[i], groundY, enZ[i]);
    }
    return;
  }

  // Not dead — should it flinch?
  // Light kinds flinch on any hit (with a lockout so sustained fire cannot
  // stun-lock them). Heavies need enough damage inside a window, so a tyrant
  // shrugs off a rifle but staggers under a cannon: unflinching by default is
  // what makes it frightening. A weak-point hit counts triple toward that meter,
  // which is what makes the weak point worth finding.
  const light = KIND_LIGHT[k] === 1;
  if (light) {
    if (enFlinchLock[i] <= 0) {
      enAIState[i] = AI_FLINCH;
      enStateT[i] = FLINCH_TIME;
      // An elite shrugs most of them off: three times as long before the next flinch.
      enFlinchLock[i] = enElite[i] === 1 ? FLINCH_LOCKOUT * 3 : FLINCH_LOCKOUT;
      enHasToken[i] = 0;
    }
  } else {
    enDmgWindow[i] = enDmgWindow[i] + dmg * (loc === LOC_WEAK ? 3 : 1);
    enDmgTimer[i] = STAGGER_WINDOW;
    if (enDmgWindow[i] >= KIND_HP[k] * STAGGER_FRAC && enFlinchLock[i] <= 0) {
      enAIState[i] = AI_FLINCH;
      enStateT[i] = STAGGER_TIME;
      enFlinchLock[i] = FLINCH_LOCKOUT * 2;
      enDmgWindow[i] = 0;
      enHasToken[i] = 0;
      enHitK[i] = 1;
      SFX.vox(DEPS.o.sfxAlienPain[k], enX[i], enY[i] + 1, enZ[i]);
    }
  }
  if ((i & 3) === 0) {
    SFX.vox(DEPS.o.sfxAlienPain[k], enX[i], enY[i] + 1, enZ[i]);
  }
}

/// Plan 2.7 - the rifle-butt strike and anything else that shoves a creature: knock it back
/// `dist` metres along (dx, dz) and stagger it for `stun` seconds, heavies included.
export function shoveEnemy(i: number, dx: number, dz: number, dist: number, stun: number): void {
  if (enAlive[i] === 0 || enKind[i] === K_BOSS) return;      // a rifle butt does not move the boss
  enX[i] = enX[i] + dx * dist;
  enZ[i] = enZ[i] + dz * dist;
  enAIState[i] = AI_FLINCH;
  enStateT[i] = stun;
  enFlinchLock[i] = stun + FLINCH_LOCKOUT;
  enHasToken[i] = 0;
  enHitDX[i] = dx; enHitDZ[i] = dz; enHitK[i] = 1;
}

/// The per-kind AI + the wave director — one call per frame. dtReal is
/// the unscaled frame dt (hit-stop scales dt; the music must not stall).
export function updateDirector(dt: number, dtReal: number, playing: boolean): void {
  // ---- Enemy AI + wave director (M5 / M6, Round-9 rework) ---------------
  // Old behaviour was a straight beeline + melee — every kind identical.
  // Now each kind runs its own steering flavour + state machine:
  //   dretch   — skittering swarm: full speed but weaving hard around the
  //              direct line, so packs wash around the player.
  //   mantis   — circler: orbits at ~7 m, darts in for one hit, backs off.
  //   marauder — flanker: approaches on a wide curve toward your side.
  //   dragoon  — pouncer: rooted 0.65 s telegraph (roar), then a locked-
  //              direction 3.4× charge you can sidestep.
  //   tyrant   — bulldozer: momentum builds in a straight line but the
  //              turn rate is capped, so dodging works and it has to
  //              wheel around after an overrun.
  // Shared: pairwise separation (no model-pile), trunk-circle avoidance
  // (enemies are kinematic — Jolt won't resolve their contacts), terrain
  // following, and a turn-rate-limited heading the draw code renders.
  if (playing) {
    const pp = playerPosition();
    const pFeetY = pp.y - PLAYER_FEET_OFF;
    flowRecompute(pp.x, pFeetY, pp.z);
    const tAI = getTime();

    // Plan 2.7 - partial regeneration: a few seconds without being hurt and health comes back,
    // but only to REGEN_CAP. The rest has to be picked up.
    GS.sinceHurt = GS.sinceHurt + dt;
    if (GS.sinceHurt > REGEN_DELAY && GS.playerHP > 0 && GS.playerHP < REGEN_CAP) {
      GS.playerHP = GS.playerHP + REGEN_RATE * dt;
      if (GS.playerHP > REGEN_CAP) GS.playerHP = REGEN_CAP;
    }
    if (DIR.dodgedT > 0) DIR.dodgedT = DIR.dodgedT - dt;

    // Plan 2.1 - how loud the player is this frame. Crouching is silent; walking, running and
    // sprinting carry further in that order; a shot carries furthest and rings down.
    const crouched = isCrouching();
    const pspd = playerSpeed();
    let stepNoise = 0;
    if (!crouched && pspd > 1.0) {
      stepNoise = isSprinting() ? NOISE_SPRINT : (pspd > 3.0 ? NOISE_RUN : NOISE_WALK);
    }
    if (DIR.noiseR > 0) DIR.noiseR = DIR.noiseR - NOISE_DECAY * dt;
    const noiseR = stepNoise > DIR.noiseR ? stepNoise : DIR.noiseR;

    // Plan 2.5 - attack tokens. Count who is mid-attack; a light creature may only begin a
    // strike while fewer than `maxTokens` are, and otherwise holds a ring around the player.
    let tokensOut = 0;
    for (let i = 0; i < MAX_ENEMIES; i++) {
      if (enAlive[i] === 0) { enHasToken[i] = 0; continue; }
      const st = enAIState[i];
      const attacking = st === AI_STRIKE_WIND || st === AI_STRIKE_HIT
        || (enKind[i] === 3 && (st === AI_WINDUP || st === AI_CHARGE));
      enHasToken[i] = attacking ? 1 : 0;
      if (attacking) tokensOut = tokensOut + 1;
    }
    const maxTokens = TOKENS_BASE + (DIR.waveIdx >= 3 ? 1 : 0) + (DIR.waveIdx >= 7 ? 1 : 0);
    let eliteCount = 0;
    let awareCount = 0;
    let aliveCount = 0;

    for (let i = 0; i < MAX_ENEMIES; i++) {
      if (enAlive[i] === 0) continue;
      aliveCount = aliveCount + 1;
      if (enElite[i] === 1) eliteCount = eliteCount + 1;
      const k = enKind[i];
      // The REAL offset to the player: perception and the blows themselves use it.
      const pdx = pp.x - enX[i];
      const pdz = pp.z - enZ[i];
      const pdist = Math.sqrt(pdx * pdx + pdz * pdz);
      const invP = pdist > 0.001 ? 1 / pdist : 0;

      // SH-051 — the VERTICAL half of "where is the player", which this AI did
      // not have. `dist` is XZ only: it is the right number for steering
      // (you walk around a building in plan), and it was also being used as the
      // melee range, where it is catastrophically wrong. An enemy on the ground
      // floor directly beneath a player on the first floor has dist ~= 0, so it
      // clawed them through the ceiling from 3.7 m below. That is the whole
      // "I die without them being physically near me" report.
      //
      // Feet-to-feet: playerPosition() is the capsule CENTRE (see
      // PLAYER_FEET_OFF), and an enemy's Y is its feet. Mixing them silently
      // hands out 0.95 m of extra reach.
      const dyFeet = pFeetY - enY[i];
      const sameFloor = Math.abs(dyFeet) <= SAME_FLOOR_EPS;
      if (enStateT[i] > 0) enStateT[i] = enStateT[i] - dt;
      if (enFlinchLock[i] > 0) enFlinchLock[i] = enFlinchLock[i] - dt;
      // Damage window for the heavies' stagger meter.
      if (enDmgTimer[i] > 0) {
        enDmgTimer[i] = enDmgTimer[i] - dt;
        if (enDmgTimer[i] <= 0) enDmgWindow[i] = 0;
      }

      // ---- Plan 2.1: perception ----------------------------------------------
      // Until 2026-11 every creature read the player's position every frame, through walls,
      // from the moment it spawned. Now it has to see them (a cone, a range, a clear line),
      // hear them (footsteps and gunfire carry different distances) or be touched or shot.
      // The sight line is one ray against the static world every ~0.2 s per creature,
      // staggered by slot.
      enLosT[i] = enLosT[i] - dt;
      if (enLosT[i] <= 0) {
        enLosT[i] = 0.18 + (i % 5) * 0.02;
        enLos[i] = 0;
        if (pdist < KIND_SIGHT[k] * 1.6) {
          const eyeY = enY[i] + KIND_HEIGHT[k] * 0.85;
          const lx = pdx, ly = (pp.y + (crouched ? -0.25 : 0.25)) - eyeY, lz = pdz;
          const ll = Math.sqrt(lx * lx + ly * ly + lz * lz);
          enLos[i] = 1;
          if (ll > 0.6) {
            const blocked = raycast(DEPS.o.physics, vec3(enX[i], eyeY, enZ[i]),
                                    vec3(lx / ll, ly / ll, lz / ll),
                                    ll - 0.4, 1 << Layer.NON_MOVING);
            if (blocked) enLos[i] = 0;
          }
        }
      }
      {
        const hdX0 = Math.sin(enHeading[i]), hdZ0 = -Math.cos(enHeading[i]);
        const facingDot = (pdx * hdX0 + pdz * hdZ0) * invP;
        let sightR = KIND_SIGHT[k] * (crouched ? SIGHT_CROUCH_MUL : 1);
        if (enAware[i] === 1) sightR = sightR * 1.5;      // it is looking for you now
        const sees = enLos[i] === 1 && pdist < sightR
          && (enAware[i] === 1 || facingDot > SIGHT_COS);
        // Sound goes round corners, but a wall takes some of it.
        const hears = pdist < noiseR * (enLos[i] === 1 ? 1 : 0.6);
        const touched = pdist < SENSE_NEAR && sameFloor;
        if (sees || hears || touched) {
          enSeenT[i] = 0;
          if (enAware[i] === 0) alertEnemy(i, 0.30 + Math.random() * 0.25, true);
        } else {
          enSeenT[i] = enSeenT[i] + dt;
        }
        if (enAware[i] === 1) {
          // It keeps a short memory of where you went (a creature rounding a corner after
          // you is not instantly lost), then it only has the last place it knew.
          if (enSeenT[i] < TRACK_GRACE) {
            enLastX[i] = pp.x; enLastY[i] = pFeetY; enLastZ[i] = pp.z;
          }
          const stA = enAIState[i];
          const midAttack = stA === AI_STRIKE_WIND || stA === AI_STRIKE_HIT
            || stA === AI_WINDUP || stA === AI_CHARGE;
          if (enSeenT[i] > LOSE_TIME && !midAttack) {
            enAware[i] = 0;
            enAIState[i] = AI_APPROACH;
            enSearchT[i] = SEARCH_TIME;
          }
        }
        if (enAware[i] === 1) awareCount = awareCount + 1;
      }
      const aware = enAware[i] === 1;

      // Everything below steers at the TARGET: the player while it knows where they are, the
      // last known position otherwise.
      const dx = enLastX[i] - enX[i];
      const dz = enLastZ[i] - enZ[i];
      const dist = Math.sqrt(dx * dx + dz * dz);
      const invD = dist > 0.001 ? 1 / dist : 0;
      const toPX = dx * invD;                    // unit vector to the target
      const toPZ = dz * invD;
      const tFeetY = enLastY[i];
      const sameFloorT = Math.abs(tFeetY - enY[i]) <= SAME_FLOOR_EPS;

      // Steering output: desired velocity (m/s) + what to face.
      let vx = 0;
      let vz = 0;
      let faceX = toPX;
      let faceZ = toPZ;
      let navGoalDist = 1e9;

      // SH-051 — cross-floor routing. When the player is on another storey, the
      // player's XZ position is the WRONG thing to walk at: it is through a
      // ceiling. Walk at the staircase instead, and let the per-kind AI resume
      // once we are on the same floor. Evaluated per frame from position alone
      // (no latched waypoint), so an enemy cannot get stuck holding a target it
      // has already walked past.
      //
      // Plan 2.5 - and on the SAME floor when the house is in the way: the field (its grid now
      // reaches 10 m past the walls) walks an alerted creature round the corner or through the
      // door instead of into the brickwork. The wall test is a sampled segment, refreshed a few
      // times a second per creature.
      enRouteT[i] = enRouteT[i] - dt;
      if (enRouteT[i] <= 0) {
        enRouteT[i] = 0.25 + (i % 4) * 0.03;
        // ...and anywhere in or against the house while the target is not within a few steps:
        // a doorway is 1.2 m wide and the wall circles either side of it close it to anyone
        // who is not following the field (a Ravager stood in the south door for a whole wave).
        enRouted[i] = (sameFloorT && flowCovers(enX[i], enZ[i])
          && (flowSegBlocked(enX[i], enZ[i], enLastX[i], enLastZ[i], enY[i])
              || (dist > 4.0 && flowInBuilding(enX[i], enZ[i], 1.5)))) ? 1 : 0;
      }
      if (!sameFloorT || enRouted[i] === 1) routeGoal(enX[i], enY[i], enZ[i], tFeetY, NAVOUT);
      else { NAVOUT[2] = 0; NAVOUT[3] = -1; NAVOUT[4] = 0; NAVOUT[5] = 0; }
      const navving = NAVOUT[2] === 1;
      const stNow = enAIState[i];
      const striking = stNow === AI_STRIKE_WIND || stNow === AI_STRIKE_HIT || stNow === AI_STRIKE_REC;

      // SH-030 — a flinching enemy is rooted. This is the whole point: it is
      // the reward for landing shots, and the window in which you can push.
      if (enAIState[i] === AI_FLINCH) {
        if (enStateT[i] <= 0) {
          enAIState[i] = AI_APPROACH;
          enStateT[i] = 0;
        }
        // No steering this frame — fall through to the shared tail below with
        // vx = vz = 0.
      } else if (enReactT[i] > 0) {
        // It has just noticed the player: a beat of standing and turning before it acts. This
        // is the moment a quiet approach buys.
        enReactT[i] = enReactT[i] - dt;
        faceX = pdx * invP; faceZ = pdz * invP;
      } else if (k === K_BOSS && bossSpecial(i, dt, striking, pdist, pdx, pdz, aware, sameFloor)) {
        // Rooted in a volley, a summons or a slam: it stands and turns with the player.
        faceX = pdx * invP; faceZ = pdz * invP;
      } else if (stNow === AI_STRIKE_WIND) {
        // ---- Plan 2.2: the wind-up. Rooted, arm back, turning with the player for the first
        // part and then COMMITTED to a line: a sidestep in the last third makes it miss.
        if (enStateT[i] > STRIKE_WINDUP[k] * 0.35) {
          enHeading[i] = turnToward(enHeading[i], Math.atan2(pdx * invP, -pdz * invP), 5.0 * dt);
        }
        if (enStateT[i] <= 0) {
          enAIState[i] = AI_STRIKE_HIT;
          enStateT[i] = STRIKE_ACTIVE[k];
          enHitDone[i] = 0;
          playSound3D(DEPS.o.sfxSwing, enX[i], enY[i] + KIND_HEIGHT[k] * 0.6, enZ[i]);
        }
      } else if (stNow === AI_STRIKE_HIT) {
        // ---- the active frames. The blow is a disc in front of the body, and it exists only
        // now. One hit per strike; a dodging Trooper inside it is a whiff.
        const hdX = Math.sin(enHeading[i]), hdZ = -Math.cos(enHeading[i]);
        // The lunge closes the gap; it does not plough through the Trooper once it is on them.
        if (pdist > KIND_BOX_HX[k] + 0.75) {
          vx = hdX * STRIKE_LUNGE[k];
          vz = hdZ * STRIKE_LUNGE[k];
        }
        if (enHitDone[i] === 0 && sameFloor) {
          const cxS = enX[i] + hdX * STRIKE_REACH[k], czS = enZ[i] + hdZ * STRIKE_REACH[k];
          const ex = pp.x - cxS, ez = pp.z - czS;
          const rr = STRIKE_RADIUS[k] + 0.32;
          if (ex * ex + ez * ez < rr * rr) {
            enHitDone[i] = 1;
            if (isInvulnerable()) {
              DIR.dodgedT = 0.8;
            } else {
              damagePlayer(KIND_DMG[k] * (enElite[i] === 1 ? ELITE_DMG : 1), enX[i], enZ[i], i);
              SFX.vox(DEPS.o.sfxAlienAttack[k], enX[i], enY[i] + 1, enZ[i]);
            }
          }
        }
        if (enStateT[i] <= 0) {
          enAIState[i] = AI_STRIKE_REC;
          enStateT[i] = STRIKE_RECOVER[k];
          enAttackCD[i] = KIND_CD[k];
        }
      } else if (stNow === AI_STRIKE_REC) {
        // ---- recovery: it stands in its follow-through. This is the opening.
        if (enStateT[i] <= 0) {
          if (k === 1) { enAIState[i] = AI_RECOVER; enStateT[i] = 1.0; }
          else if (k === 3) { enAIState[i] = AI_APPROACH; enStateT[i] = 1.5 + Math.random(); }
          else { enAIState[i] = AI_APPROACH; enStateT[i] = 0; }
          if (k === 4) enSpeedMul[i] = 0.7;
        }
      } else if (navving) {
        // SH-051 — TRAVELLING. A plain seek to the stair waypoint, deliberately
        // bypassing the per-kind state machine: orbiting, darting and pounce
        // telegraphs are all about fighting the player, and this enemy cannot
        // reach the player yet. Running the dretch's weave up a 2.8 m-wide
        // staircase would just walk it off the side.
        const gx = NAVOUT[0] - enX[i];
        const gz = NAVOUT[1] - enZ[i];
        const gl = Math.sqrt(gx * gx + gz * gz);
        const gi = gl > 0.001 ? 1 / gl : 0;
        vx = gx * gi * KIND_SPEED[k];
        vz = gz * gi * KIND_SPEED[k];
        faceX = gx * gi;
        faceZ = gz * gi;
        navGoalDist = gl;
      } else if (!aware) {
        // ---- Plan 2.1: hunting blind. It walks (not runs) to the last place the pack
        // believes the player is, and casts about when it gets there. When the hunt runs out
        // the pack closes in: a fresh guess within nine metres of the player. So hiding buys
        // time and the first shot, not safety, and a wave can never stall.
        enSearchT[i] = enSearchT[i] - dt;
        if (enSearchT[i] <= 0) {
          const ga = Math.random() * Math.PI * 2;
          const gr = 3 + Math.random() * 6;
          enLastX[i] = pp.x + Math.cos(ga) * gr;
          enLastZ[i] = pp.z + Math.sin(ga) * gr;
          enLastY[i] = pFeetY;
          enSearchT[i] = SEARCH_TIME + Math.random() * 4;
        } else if (dist < 1.5) {
          const ga = Math.random() * Math.PI * 2;
          const gr = 3 + Math.random() * 4;
          enLastX[i] = enX[i] + Math.cos(ga) * gr;
          enLastZ[i] = enZ[i] + Math.sin(ga) * gr;
        }
        // Loping in from the edge of the arena, slowing to cast about near where it expects them.
        const huntSpd = KIND_SPEED[k] * (dist > 14 ? SEARCH_LOPE : SEARCH_SPEED);
        vx = toPX * huntSpd;
        vz = toPZ * huntSpd;
      } else if (k === 0) {
        // DRETCH — weave amplitude fades out inside 6 m so the final
        // lunge still connects; i*2.399 desyncs pack members.
        const weave = Math.sin(tAI * 3.0 + i * 2.399) * 0.85
                    * Math.min(1, Math.max(0, (dist - 2.5) / 4));
        const cw = Math.cos(weave), sw = Math.sin(weave);
        if (dist > STRIKE_START[k] * 0.8) {
          vx = (toPX * cw - toPZ * sw) * KIND_SPEED[k] * 1.15;
          vz = (toPX * sw + toPZ * cw) * KIND_SPEED[k] * 1.15;
        }
      } else if (k === 1) {
        // MANTIS — approach → orbit → dart → back off.
        if (enAIState[i] === AI_APPROACH) {
          if (dist < 9) {
            enAIState[i] = AI_ORBIT;
            enStateT[i] = 1.2 + Math.random() * 1.4;
          } else {
            vx = toPX * KIND_SPEED[k];
            vz = toPZ * KIND_SPEED[k];
          }
        } else if (enAIState[i] === AI_ORBIT) {
          // Tangential motion + gentle spring toward the 7 m ring.
          const inward = Math.max(-1, Math.min(1, (dist - 7) * 0.3));
          vx = (-toPZ * enOrbitDir[i] + toPX * inward) * KIND_SPEED[k] * 0.9;
          vz = ( toPX * enOrbitDir[i] + toPZ * inward) * KIND_SPEED[k] * 0.9;
          if (dist > 14) enAIState[i] = AI_APPROACH;
          else if (enStateT[i] <= 0) {
            enAIState[i] = AI_CHARGE;              // dart in
            enStateT[i] = 1.1;
            enChargeX[i] = toPX;
            enChargeZ[i] = toPZ;
          }
        } else if (enAIState[i] === AI_CHARGE) {
          // Mostly locked, slight homing so it isn't trivially cheesed.
          const hx = enChargeX[i] * 0.8 + toPX * 0.2;
          const hz = enChargeZ[i] * 0.8 + toPZ * 0.2;
          const hl = Math.sqrt(hx * hx + hz * hz);
          enChargeX[i] = hx / hl;
          enChargeZ[i] = hz / hl;
          vx = enChargeX[i] * KIND_SPEED[k] * 1.85;
          vz = enChargeZ[i] * KIND_SPEED[k] * 1.85;
          faceX = enChargeX[i]; faceZ = enChargeZ[i];
          if (enStateT[i] <= 0) { enAIState[i] = AI_RECOVER; enStateT[i] = 0.8; }
        } else {
          // AI_RECOVER — back away facing the player, then re-approach.
          vx = (-toPX + -toPZ * enOrbitDir[i] * 0.5) * KIND_SPEED[k] * 0.8;
          vz = (-toPZ +  toPX * enOrbitDir[i] * 0.5) * KIND_SPEED[k] * 0.8;
          if (enStateT[i] <= 0) enAIState[i] = AI_APPROACH;
        }
      } else if (k === 2) {
        // MARAUDER — flank: aim beside the player, the offset shrinking
        // as it closes, so it comes in on a curve toward your side.
        const m = Math.min(6, Math.max(0, dist - 3) * 0.5);
        const aimX = enLastX[i] - toPZ * enOrbitDir[i] * m - enX[i];
        const aimZ = enLastZ[i] + toPX * enOrbitDir[i] * m - enZ[i];
        const al = Math.sqrt(aimX * aimX + aimZ * aimZ);
        if (dist > STRIKE_START[k] * 0.8 && al > 0.001) {
          vx = (aimX / al) * KIND_SPEED[k];
          vz = (aimZ / al) * KIND_SPEED[k];
        }
      } else if (k === 3) {
        // DRAGOON — pounce with a rooted, audible telegraph.
        if (enAIState[i] === AI_APPROACH) {
          if (dist > STRIKE_START[k] * 0.8) {
            vx = toPX * KIND_SPEED[k];
            vz = toPZ * KIND_SPEED[k];
          }
          if (dist < 12 && dist > 4.5 && enStateT[i] <= 0) {
            enAIState[i] = AI_WINDUP;
            enStateT[i] = 0.65;
            enStrikeSeq[i] = enStrikeSeq[i] + 1;
            SFX.vox(DEPS.o.sfxAlienAttack[k], enX[i], enY[i] + 1, enZ[i]);  // roar
          }
        } else if (enAIState[i] === AI_WINDUP) {
          // Rooted — the player's dodge window.
          if (enStateT[i] <= 0) {
            enAIState[i] = AI_CHARGE;
            enStateT[i] = 1.2;
            enChargeX[i] = toPX;
            enChargeZ[i] = toPZ;
            enHitDone[i] = 0;
          }
        } else if (enAIState[i] === AI_CHARGE) {
          vx = enChargeX[i] * KIND_SPEED[k] * 3.4;   // fully locked — dodgeable
          vz = enChargeZ[i] * KIND_SPEED[k] * 3.4;
          faceX = enChargeX[i]; faceZ = enChargeZ[i];
          // The charge IS the blow: its active frames last as long as it runs, and the hit
          // shape is the body itself.
          if (enHitDone[i] === 0 && sameFloor && pdist <= 1.7) {
            enHitDone[i] = 1;
            if (isInvulnerable()) DIR.dodgedT = 0.8;
            else damagePlayer(KIND_DMG[k] * (enElite[i] === 1 ? ELITE_DMG : 1), enX[i], enZ[i], i);
          }
          if (enHitDone[i] === 1 || enStateT[i] <= 0) {
            enAIState[i] = AI_RECOVER;
            enStateT[i] = 1.4;
            enAttackCD[i] = KIND_CD[k];
          }
        } else {
          // AI_RECOVER — winded: creep, then re-arm the pounce.
          if (dist > STRIKE_START[k] * 0.8) {
            vx = toPX * KIND_SPEED[k] * 0.6;
            vz = toPZ * KIND_SPEED[k] * 0.6;
          }
          if (enStateT[i] <= 0) {
            enAIState[i] = AI_APPROACH;
            enStateT[i] = 1.5 + Math.random();       // pounce cooldown
          }
        }
      } else if (k === 4 || k === K_BOSS) {
        // TYRANT — heading-locked momentum. (The boss walks the same way, turns faster, and
        // in its last phase is a third quicker.) Speed builds only while the
        // player sits near its nose; hard turns bleed it off, so a
        // sidestep leaves 3+ tons wheeling around for another pass.
        const tgtYaw = Math.atan2(toPX, -toPZ);
        enHeading[i] = turnToward(enHeading[i], tgtYaw, (k === K_BOSS ? 2.3 : 1.5) * dt);
        let err = tgtYaw - enHeading[i];
        while (err > Math.PI)  err = err - Math.PI * 2;
        while (err < -Math.PI) err = err + Math.PI * 2;
        const aligned = Math.cos(err);
        const accel = aligned > 0.8 ? 0.55 : -1.4;
        enSpeedMul[i] = Math.max(0.7, Math.min(2.6, enSpeedMul[i] + accel * dt));
        const hdX = Math.sin(enHeading[i]);
        const hdZ = -Math.cos(enHeading[i]);
        // Its blow is the generic strike below (plan 2.2), with the longest wind-up of the
        // cast. Here it only walks: stop pushing once the player is at arm's length and in
        // front, so it does not shove through them.
        if (dist > STRIKE_START[k] * 0.75 || aligned < 0.5) {
          const rage = (k === K_BOSS && BOSS[0] >= 3) ? 1.35 : 1;
          vx = hdX * KIND_SPEED[k] * enSpeedMul[i] * rage;
          vz = hdZ * KIND_SPEED[k] * enSpeedMul[i] * rage;
        }
        faceX = hdX; faceZ = hdZ;
      } else {
        // SH-042 — RANGED (adv marauder, adv dragoon).
        //
        // Hold a band and shoot from it. Closer than MIN it backs off, further
        // than MAX it closes, and inside the band it strafes — so it is always
        // moving laterally, which is what makes it hard to hit without leading
        // and what stops the fight from becoming a staring contest.
        //
        // The volley is TELEGRAPHED: a rooted wind-up first (the attack clip
        // plays, the thing stops moving), then the rounds. Without that, ranged
        // damage arrives with no tell and reads as unfair rather than as
        // something you failed to dodge.
        const lo = RANGED_MIN[k];
        const hi = RANGED_MAX[k];
        const spd = KIND_SPEED[k];

        if (enRangedCD[i] > 0) enRangedCD[i] = enRangedCD[i] - dt;

        if (enAIState[i] === AI_WINDUP) {
          // Rooted telegraph — the dodge window.
          if (enStateT[i] <= 0) {
            enAIState[i] = AI_CHARGE;                 // reuse as "firing"
            enBurst[i] = RANGED_SHOTS[k];
            enBurstT[i] = 0;
          }
        } else if (enAIState[i] === AI_CHARGE) {
          // Firing the volley — still rooted, so the burst has a cost.
          enBurstT[i] = enBurstT[i] - dt;
          if (enBurstT[i] <= 0 && enBurst[i] > 0) {
            enBurst[i] = enBurst[i] - 1;
            enBurstT[i] = 0.14;

            const muzY = enY[i] + KIND_Y_OFF[k] * 0.8;
            const tx = pp.x - enX[i];
            const ty = (pp.y + 0.35) - muzY;      // chest, not the top of the helmet
            const tz = pp.z - enZ[i];
            const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
            const sp = RANGED_SPREAD[k];
            const jx = (Math.random() * 2 - 1) * sp;
            const jy = (Math.random() * 2 - 1) * sp;
            const jz = (Math.random() * 2 - 1) * sp;
            const vsp = RANGED_SPEED[k];
            spawnEnemyProjectile(
              enX[i], muzY, enZ[i],
              (tx / tl + jx) * vsp, (ty / tl + jy) * vsp, (tz / tl + jz) * vsp,
              RANGED_DMG[k] * (enElite[i] === 1 ? ELITE_DMG : 1), k);
            if (!SFX.spit(k === K_ADV_DRAGOON, enX[i], muzY, enZ[i])) SFX.vox(DEPS.o.sfxAlienAttack[k], enX[i], muzY, enZ[i]);
            VFX.emitMuzzle(enX[i], muzY, enZ[i], tx / tl, ty / tl, tz / tl, 0, 0);
          }
          if (enBurst[i] <= 0) {
            enAIState[i] = AI_RECOVER;
            enStateT[i] = 0.5;
            enRangedCD[i] = RANGED_CD[k];
          }
        } else {
          // Reposition: hold the band, strafing.
          let radial = 0;
          if (dist > hi) radial = 1;          // too far — close
          else if (dist < lo) radial = -1;    // too close — back off
          // Plan 2.5 - no shot from here for over a second: stop holding the band and go and
          // find one. It closes in (down to half its near limit) while it circles, and swaps
          // direction every two seconds it stays blind, so a Spitter comes round the corner of
          // the house instead of pacing behind it.
          if (enBlockT[i] > 1.0) {
            radial = dist > lo * 0.5 ? 1 : 0;
            if (enBlockT[i] > 3.0) { enOrbitDir[i] = -enOrbitDir[i]; enBlockT[i] = 1.0; }
          }
          const tangX = -toPZ * enOrbitDir[i];
          const tangZ =  toPX * enOrbitDir[i];
          vx = (toPX * radial + tangX * 0.85) * spd;
          vz = (toPZ * radial + tangZ * 0.85) * spd;

          if (enStateT[i] <= 0) {
            // Occasionally reverse the strafe so it is not a predictable circle.
            enOrbitDir[i] = -enOrbitDir[i];
            enStateT[i] = 1.5 + Math.random() * 2.0;
          }
          // In the band, with a CLEAR line and off cooldown -> telegraph. The
          // line is a real ray against the static world, muzzle to chest: until
          // 2026-11 this only checked range, so volleys were thrown at walls.
          // One ray per ready shooter, and a blocked one waits 0.25 s before
          // asking again, so this is a handful of casts a second at most.
          if (enRangedCD[i] <= 0 && dist >= lo * 0.8 && dist <= hi * 1.15) {
            const losY = enY[i] + KIND_Y_OFF[k] * 0.8;
            const lx = pp.x - enX[i];
            const ly = (pp.y + 0.2) - losY;
            const lz = pp.z - enZ[i];
            const ll = Math.sqrt(lx * lx + ly * ly + lz * lz);
            let clear = true;
            if (ll > 0.5) {
              const blocked = raycast(DEPS.o.physics, vec3(enX[i], losY, enZ[i]),
                                      vec3(lx / ll, ly / ll, lz / ll),
                                      ll - 0.4, 1 << Layer.NON_MOVING);
              if (blocked) clear = false;
            }
            if (clear) {
              enAIState[i] = AI_WINDUP;
              enStateT[i] = RANGED_WINDUP[k];
              enBlockT[i] = 0;
              enStrikeSeq[i] = enStrikeSeq[i] + 1;
              SFX.vox(DEPS.o.sfxAlienPain[k], enX[i], enY[i] + 1, enZ[i]);   // hiss/tell
            } else {
              enRangedCD[i] = 0.25;
              enBlockT[i] = enBlockT[i] + 0.25;
            }
          }
        }
      }

      // ---- Plan 2.2 / 2.5: begin a strike, or hold the ring -----------------------
      // A melee creature that is alerted, in reach, off cooldown and free to act starts a
      // strike - if there is an attack token for it. The Bruiser and the Colossus never
      // wait for one (a heavy that politely queues is not a threat), and neither does a
      // Stalker already committed to its dart. Everyone else without a token circles just
      // outside reach, which is what turns a pile into a surround.
      if (KIND_RANGED[k] === 0 && aware && !navving && enReactT[i] <= 0
          && (stNow === AI_APPROACH || stNow === AI_ORBIT
              || (stNow === AI_CHARGE && k === 1) || (stNow === AI_RECOVER && k === 3))) {
        const inReach = sameFloor && pdist <= STRIKE_START[k];
        const priority = k >= 3 || stNow === AI_CHARGE;
        if (inReach && enAttackCD[i] <= 0 && (priority || tokensOut < maxTokens)) {
          enAIState[i] = AI_STRIKE_WIND;
          enStateT[i] = STRIKE_WINDUP[k];
          enStrikeSeq[i] = enStrikeSeq[i] + 1;
          enHasToken[i] = 1;
          tokensOut = tokensOut + 1;
          vx = 0; vz = 0;
          // The tell you can hear: every kind has its own attack voice.
          SFX.vox(DEPS.o.sfxAlienAttack[k], enX[i], enY[i] + KIND_HEIGHT[k] * 0.7, enZ[i]);
        } else if (k < 3 && stNow !== AI_CHARGE && sameFloor
                   && (tokensOut >= maxTokens || enAttackCD[i] > 0)
                   && pdist < STRIKE_START[k] + RING_EXTRA + 1.0) {
          // Hold the ring: circle at reach + RING_EXTRA, sprung toward that radius.
          const ringR = STRIKE_START[k] + RING_EXTRA;
          const inward = Math.max(-1, Math.min(1, (pdist - ringR) * 1.2));
          const rpx = pdx * invP, rpz = pdz * invP;
          vx = (-rpz * enOrbitDir[i] * 0.75 + rpx * inward) * KIND_SPEED[k] * 0.8;
          vz = ( rpx * enOrbitDir[i] * 0.75 + rpz * inward) * KIND_SPEED[k] * 0.8;
          faceX = rpx; faceZ = rpz;
        }
      }

      // Separation — pack members shoulder each other apart instead of
      // stacking into one model pile. NOT while climbing: a shove is exactly
      // what knocked climbers off the wedge's side (STAIRTEST yo-yo); on a
      // 2.8 m staircase they queue instead.
      for (let j = 0; j < MAX_ENEMIES; j++) {
        if (NAVOUT[4] === 1) break;
        if (j === i || enAlive[j] === 0) continue;
        const sx = enX[i] - enX[j];
        const sz = enZ[i] - enZ[j];
        const sd2 = sx * sx + sz * sz;
        // Body widths plus a hand of air (the physics boxes are body-sized since plan 2.3).
        const minS = (KIND_BOX_HX[k] + KIND_BOX_HX[enKind[j]]) * 1.3 + 0.25;
        if (sd2 < minS * minS && sd2 > 0.0001) {
          const sd = Math.sqrt(sd2);
          const push = ((minS - sd) / minS) * 3.0;
          vx = vx + (sx / sd) * push;
          vz = vz + (sz / sd) * push;
        }
      }

      // Phase 6 - nothing stays stuck. A creature that wants to move and has not covered 35 cm
      // in a second and a half is wedged (the first ten-wave bot run found a Ravager parked
      // behind one tree trunk for the rest of the wave: it was following the house's flow
      // field, which does not know about trees, straight through the trunk's centre line,
      // where the slide below has nothing tangential to keep). It steps a right angle to its
      // course for a second, to the other side each time, and then tries again.
      // A wall is wider than a trunk (a Skitter spent fifteen minutes against the checkpoint
      // building, stepping one metre aside and back), so each failure in a row doubles down:
      // 1.6 s to one side, 1.6 s to the other, then 3.2 s each way, up to 6.4 s, which carries
      // it round anything in these arenas. Twelve seconds without being wedged forgets the count.
      UN_T[i] = UN_T[i] + dt;
      UN_Q[i] = UN_Q[i] + dt;
      if (UN_Q[i] > 12) UN_N[i] = 0;
      if (UN_T[i] >= 1.5) {
        const mvx = enX[i] - UN_X[i], mvz = enZ[i] - UN_Z[i];
        if (mvx * mvx + mvz * mvz < 0.35 * 0.35 && vx * vx + vz * vz > 1.0) {
          UN_N[i] = UN_N[i] + 1;
          UN_Q[i] = 0;
          let turns = Math.floor((UN_N[i] + 1) / 2);
          if (turns > 4) turns = 4;
          UN_K[i] = 1.6 * turns;
          UN_D[i] = (UN_N[i] & 1) === 1 ? 1 : -1;
        }
        UN_T[i] = 0; UN_X[i] = enX[i]; UN_Z[i] = enZ[i];
      }
      if (UN_K[i] > 0) {
        UN_K[i] = UN_K[i] - dt;
        const sx = -vz * UN_D[i], sz = vx * UN_D[i];
        vx = sx * 0.95 + vx * 0.15;
        vz = sz * 0.95 + vz * 0.15;
      }

      // Penned in: two trees and two barriers of the plaza close a pocket two metres wide, and a
      // Ravager paced in it for the rest of a wave (P2BOT, 2026-12-25), always moving, so never
      // "wedged". One that has hunted for twelve seconds without leaving a small circle, the player
      // far off, pushes out between the trunks and props. The house's walls stay solid.
      {
        const px = enX[i] - PEN_X[i], pz = enZ[i] - PEN_Z[i];
        const gx = enLastX[i] - enX[i], gz = enLastZ[i] - enZ[i];
        if (px * px + pz * pz > PEN_R * PEN_R || gx * gx + gz * gz < 36 || enAware[i] !== 1
            || vx * vx + vz * vz < 1.0) {
          PEN_X[i] = enX[i]; PEN_Z[i] = enZ[i]; PEN_T[i] = 0;
        } else {
          PEN_T[i] = PEN_T[i] + dt;
          if (PEN_T[i] > 12) { PEN_T[i] = 0; PEN_S[i] = 2.5; UN_K[i] = 0; }
        }
        if (PEN_S[i] > 0) PEN_S[i] = PEN_S[i] - dt;
      }
      const squeeze = PEN_S[i] > 0;

      // Integrate, then slide the tentative position out of any trunk
      // circle — projection keeps the tangential component, so enemies
      // skim around trees instead of head-butting them.
      let nx = enX[i] + vx * dt;
      let nz = enZ[i] + vz * dt;
      const bodyR = KIND_HX[k] * 0.55;
      // SH-051b — the wall circles' ~1.3 m padding both fences the bottom
      // tread AND fights the field on the apron (an enemy the field walks
      // along a wall reaches circle-vs-goal equilibrium and parks — STAIRTEST
      // caught one frozen at the south face for six straight seconds). So for
      // a FIELD-FOLLOWER the circles stand down entirely and the flow graph's
      // own Y-aware wall test (flowBlockedAt, checked at the move below) is
      // its wall collision. Tree circles never stand down, and everyone not
      // following the field keeps the circles exactly as before.
      const wallsOff = navving && NAVOUT[5] === 1;
      let hitO = -1;
      for (let o = 0; o < GS.OBST_COUNT; o++) {
        if (wallsOff && o >= GS.OBST_WALL_START) continue;
        if (squeeze && o < GS.OBST_WALL_START) continue;
        const odx = nx - DEPS.o.OBST_X[o];
        const odz = nz - DEPS.o.OBST_Z[o];
        const minD = DEPS.o.OBST_R[o] + bodyR;
        const od2 = odx * odx + odz * odz;
        if (od2 < minD * minD && od2 > 0.000001) {
          const od = Math.sqrt(od2);
          nx = DEPS.o.OBST_X[o] + (odx / od) * minD;
          nz = DEPS.o.OBST_Z[o] + (odz / od) * minD;
          hitO = o;
        }
      }
      // Plan 3.1 - long props (a log, a barrier, the truck) are rows of circles: a wall. A walker
      // heading straight into one has no sideways component for the projection above to keep,
      // so it presses on the spot (P2BOT caught a Skitter doing that against the truck for a
      // whole run). When a circle ate most of the step, go round instead: along the tangent of
      // the circle that pushed, always to this creature's own side (enOrbitDir), so it cannot
      // dither, and a row of circles is convex, so rounding it ends.
      if (hitO >= 0 && !wallsOff && !squeeze) {
        const want = Math.sqrt(vx * vx + vz * vz) * dt;
        const got = Math.sqrt((nx - enX[i]) * (nx - enX[i]) + (nz - enZ[i]) * (nz - enZ[i]));
        if (want > 0.0005 && got < want * 0.45) {
          const rdx = enX[i] - DEPS.o.OBST_X[hitO], rdz = enZ[i] - DEPS.o.OBST_Z[hitO];
          const rl = Math.sqrt(rdx * rdx + rdz * rdz) + 0.0001;
          const side = enOrbitDir[i] >= 0 ? 1 : -1;
          let tx2 = enX[i] + (-rdz / rl) * side * want;
          let tz2 = enZ[i] + ( rdx / rl) * side * want;
          for (let o = 0; o < GS.OBST_COUNT; o++) {
            const odx = tx2 - DEPS.o.OBST_X[o];
            const odz = tz2 - DEPS.o.OBST_Z[o];
            const minD = DEPS.o.OBST_R[o] + bodyR;
            const od2 = odx * odx + odz * odz;
            if (od2 < minD * minD && od2 > 0.000001) {
              const od = Math.sqrt(od2);
              tx2 = DEPS.o.OBST_X[o] + (odx / od) * minD;
              tz2 = DEPS.o.OBST_Z[o] + (odz / od) * minD;
            }
          }
          nx = tx2; nz = tz2;
        }
      }
      // SH-051 — the stairs' solid mass, which the obstacle circles above cannot
      // represent. They are 2D: a staircase is a wall from the high side and a
      // ramp from the low side, and only the walker's HEIGHT says which. Circles
      // had to pick one for everybody, and picking "wall" is what fenced enemies
      // out of the stairwell for good.
      //
      // Blocked head-on, walk AROUND. Axis-sliding is not enough and the
      // STAIRTEST harness proved it: an enemy that came into the house behind
      // the staircase wants to go due east to the bottom tread, its desired
      // velocity has no sideways component to slide on, so X-only and Z-only
      // both resolve to "don't move" and it presses into the wedge forever
      // (parked at -13.7, the stair's west face, for the whole run).
      //
      // So: when blocked, try the two perpendiculars and take the free one that
      // ends nearer the goal. The staircase is a convex box, and greedily
      // rounding a convex obstacle terminates — which is the whole reason this
      // is enough without a path graph. `d1 <= d2` breaks ties the same way
      // every frame, so it cannot dither on the centre line.
      if (wallsOff && flowBlockedAt(nx, nz, enY[i])
          && !flowBlockedAt(enX[i], enZ[i], enY[i])) {
        // Field-follower about to enter a wall's mass (its circles are off):
        // slide along the free axis, else stay. The !blocked-here arm is what
        // lets a walker ALREADY inside an inflated zone (shoved there, or
        // standing on the pad's edge) walk out instead of freezing — a
        // cancel with no escape hatch parked one on the south apron forever.
        if (!flowBlockedAt(nx, enZ[i], enY[i])) { nz = enZ[i]; }
        else if (!flowBlockedAt(enX[i], nz, enY[i])) { nx = enX[i]; }
        else { nx = enX[i]; nz = enZ[i]; }
      }
      if (navStairBlocked(nx, nz, enY[i])) {
        const spd = Math.sqrt(vx * vx + vz * vz);
        let moved = false;
        if (spd > 0.001) {
          const t1x = enX[i] + (-vz) * dt, t1z = enZ[i] + (vx) * dt;   // +90
          const t2x = enX[i] + (vz) * dt,  t2z = enZ[i] + (-vx) * dt;  // -90
          const f1 = !navStairBlocked(t1x, t1z, enY[i]);
          const f2 = !navStairBlocked(t2x, t2z, enY[i]);
          const gx2 = navving ? NAVOUT[0] : pp.x;
          const gz2 = navving ? NAVOUT[1] : pp.z;
          const d1 = (gx2 - t1x) * (gx2 - t1x) + (gz2 - t1z) * (gz2 - t1z);
          const d2 = (gx2 - t2x) * (gx2 - t2x) + (gz2 - t2z) * (gz2 - t2z);
          if (f1 && (!f2 || d1 <= d2)) { nx = t1x; nz = t1z; moved = true; }
          else if (f2) { nx = t2x; nz = t2z; moved = true; }
        }
        if (!moved) { nx = enX[i]; nz = enZ[i]; }
      }
      // Record the realised velocity BEFORE the obstacle projection is
      // forgotten — the draw pass matches animation playback to it.
      vxLast[i] = vx;
      vzLast[i] = vz;
      enX[i] = nx;
      enZ[i] = nz;
      // Follow the walkable surface — enemies are steered in XZ, so
      // their Y must track it or they walk into hills.
      //
      // SH-051 — this was `terrainHeightAt(nx, nz)`, which is why an enemy could
      // never be upstairs: the heightfield has no idea the house exists, so the
      // AI was permanently at ground level no matter what it stood on.
      // surfaceHeightAt adds the building's floors and treads, gated on how far
      // the enemy can step UP from where it already is (STEP_UP) — that gate is
      // what makes a 0.31 m tread climbable and a 3.7 m slab solid ceiling.
      enY[i] = surfaceHeightAt(nx, nz, enY[i]);
      setBodyPosition(enBody[i],
        vec3(nx, enY[i] + KIND_BOX_Y[k], nz), true);

      // Turn-rate-limited facing (tyrant already steered its own).
      // A striking creature set its own heading above (committed), and so did the Colossus -
      // except while it is noticing the player, when it turns like anything else.
      if (!striking && (k !== 4 || enReactT[i] > 0 || !aware || navving)) {
        const wantYaw = Math.atan2(faceX, -faceZ);
        enHeading[i] = turnToward(enHeading[i], wantYaw, (k === 4 ? 2.5 : 7.0) * dt);
      }

      // (Melee damage is no longer applied here: until 2026-11 it landed the instant range and
      // cooldown allowed. It is the AI_STRIKE_HIT branch above now, and the Bruiser's charge.
      // Ranged kinds still do not melee at all: if they did, the answer to them would be to
      // walk up and hug them, which is exactly the play they exist to punish.)
      if (enAttackCD[i] > 0) enAttackCD[i] = enAttackCD[i] - dt;
      if (enFlashT[i]   > 0) enFlashT[i]   = enFlashT[i]   - dt;
      enPhase[i] = enPhase[i] + dt;   // seconds into current animation

      // SH-003/SH-052 — locomotion is audible for EVERY kind now, from the
      // same per-kind stride accumulator the tyrant has always used. The
      // tyrant keeps his heavy step + trauma + dust; everything else gets a
      // positional chitin skitter (light or heavy bank by kind), which is the
      // sound of something closing in that you haven't seen yet.
      {
        const spd = Math.sqrt(vx * vx + vz * vz);
        enStepPhase[i] = enStepPhase[i] + spd * dt;
        if (enStepPhase[i] > KIND_STRIDE[k]) {
          enStepPhase[i] = 0;
          if (k === 4) {
            MIX.tyrantStep(enX[i], enY[i], enZ[i]);
            if (dist < 15) FEEL.addTrauma(0.05 * (1 - dist / 15));
            VFX.emitFootDust(enX[i], enY[i] + 0.05, enZ[i], 3);
          } else if (spd > 0.4) {
            MIX.skitterStep(k, enX[i], enY[i] + 0.15, enZ[i]);
          }
        }
      }
    }

    DIR.awareCount = awareCount;
    DIR.eliteCount = eliteCount;
    DIR.aliveCount = aliveCount;
    DIR.tokensOut = tokensOut;

    // Plan 2.7 - field dressings dropped by kills: walk over one to heal. They wait for a
    // player who needs them (full health leaves them lying) and fade after HEAL_LIFE.
    for (let i = 0; i < MAX_HEALS; i++) {
      if (hpLife[i] <= 0) continue;
      hpLife[i] = hpLife[i] - dt;
      const hdx = pp.x - hpX[i], hdz = pp.z - hpZ[i];
      const hdy = pFeetY - hpY[i];
      if (hdx * hdx + hdz * hdz < HEAL_RADIUS * HEAL_RADIUS && hdy > -2.0 && hdy < 2.0
          && GS.playerHP < DEPS.o.PLAYER_HP_MAX) {
        GS.playerHP = GS.playerHP + HEAL_AMOUNT;
        if (GS.playerHP > DEPS.o.PLAYER_HP_MAX) GS.playerHP = DEPS.o.PLAYER_HP_MAX;
        GS.healFlashT = 0.6;
        GS.capEvent = 7;                 // subtitle: field dressing applied (hud.ts CAP_*)
        hpLife[i] = 0;
        playSound(DEPS.o.sfxHeal);
      }
    }

    // Pickups — proximity collect, respawn after delay. The crate refills the
    // weapon it is for; the amount is a column of the weapon table now.
    for (let i = 0; i < DEPS.o.PICKUP_COUNT; i++) {
      if (DEPS.o.pickupActive[i] === 0) {
        DEPS.o.pickupRespawnT[i] = DEPS.o.pickupRespawnT[i] - dt;
        if (DEPS.o.pickupRespawnT[i] <= 0) DEPS.o.pickupActive[i] = 1;
        continue;
      }
      const pdx = pp.x - DEPS.o.pickupX[i];
      const pdz = pp.z - DEPS.o.pickupZ[i];
      // Same-floor gate: the house stacks pickups on three levels now, and an
      // XZ-only radius let the ground floor hoover up the roof cache.
      const pdy = pp.y - DEPS.o.pickupY[i];
      if (pdx * pdx + pdz * pdz < DEPS.o.PICKUP_RADIUS * DEPS.o.PICKUP_RADIUS
          && pdy > -2.0 && pdy < 2.0) {
        const w = DEPS.o.pickupKind[i] === DEPS.o.PICKUP_RIFLE ? WPN.W_RIFLE : WPN.W_BLASTER;
        WPN.addAmmo(w, WPN.W_PICKUP_AMT[w]);
        // Ammo you can't use is no reward: top up whatever else you carry too.
        for (let q = 2; q < WPN.WEAPON_COUNT; q++) {
          if (WPN.isUnlocked(q)) WPN.addAmmo(q, Math.floor(WPN.W_PICKUP_AMT[q] * 0.5));
        }
        // ...and every crate carries one grenade (plan 2.7).
        if (GS.grenades < GS.grenadeMax) GS.grenades = GS.grenades + 1;
        DEPS.o.pickupActive[i] = 0;
        DEPS.o.pickupRespawnT[i] = DEPS.o.PICKUP_RESPAWN;
        playSound(DEPS.o.sfxPickup);
      }
    }

    // Wave director
    const alive = countAlive();
    {
      // Plan 5.5: what the music needs to know about the fight.
      let awareN = 0, eliteN = 0;
      for (let q = 0; q < MAX_ENEMIES; q++) {
        if (enAlive[q] === 0) continue;
        if (enAware[q] === 1) awareN = awareN + 1;
        if (enElite[q] === 1) eliteN = eliteN + 1;
      }
      const wtM = DIR.waveIdx < wavePlan.length ? W.WAVE_TYPE[DIR.waveIdx] : 0;
      MIX.updateMusicIntensity(dtReal, alive, DIR.waveBreakTimer <= 0, awareN,
                               eliteN > 0 || wtM !== 0, bossHealth() > 0);
    }
    if (DIR.waveIdx < wavePlan.length) {
      if (DIR.waveBreakTimer > 0) {
        // The tutorial holds the first countdown until it has been answered or skipped.
        if (!TUTOR.tutorialActive()) DIR.waveBreakTimer = DIR.waveBreakTimer - dt;
        if (DIR.waveBreakTimer <= 0) {
          SCORE.beginWave(GS.runElapsed);
          DIR.groupT = 0; DIR.groupEntry = -1; DIR.groupN = 0; DIR.cycle = 0;
          DIR.spawnTimer = 0;
          const wt0 = W.WAVE_TYPE[DIR.waveIdx];
          if (wt0 === W.WAVE_KILL) OBJECTIVE.clearObjective();
          else OBJECTIVE.beginObjective(wt0, W.WAVE_PARAM[DIR.waveIdx], SCORE.diffHealthMul());
          if (OBJ.type === OBJECTIVE.OBJ_HOLD) TUTOR.hint(TUTOR.HINT_HOLD);
          if (OBJ.type === OBJECTIVE.OBJ_NESTS) TUTOR.hint(TUTOR.HINT_NESTS);
        }
      } else {
        const waveSize = wavePlan[DIR.waveIdx];
        // An objective wave that found its site in this world (OBJ.type is 0 when it did not,
        // and the wave is then an ordinary one).
        const objective = OBJ.type !== OBJECTIVE.OBJ_NONE;
        if (objective) OBJECTIVE.updateObjective(dt);
        DIR.groupT = DIR.groupT + dt;
        // An objective wave's list comes round again until the objective is done.
        if (objective && !OBJ.done && DIR.waveSpawned >= waveSize) {
          DIR.waveSpawned = 0;
          DIR.cycle = DIR.cycle + 1;
          DIR.groupEntry = -1;
        }
        const more = DIR.waveSpawned < waveSize && !(objective && OBJ.done);
        const cap = OBJ.type === OBJECTIVE.OBJ_NESTS ? NEST_CONCURRENT : MAX_CONCURRENT;
        if (more && alive < cap) {
          DIR.spawnTimer = DIR.spawnTimer - dt;
          if (DIR.spawnTimer <= 0) {
            const entry = WAVE_OFFS[DIR.waveIdx] + DIR.waveSpawned;
            const gap = W.WAVE_GAP[entry];
            let go = true;
            if (gap >= 0 && DIR.groupEntry !== entry) {
              // First of a group: wait out the gap since the last one began, unless the field
              // is nearly clear (a player who kills fast is not left standing about).
              const first = DIR.waveSpawned === 0 && DIR.cycle === 0;
              const early = alive <= 2 && DIR.groupT > 1.0;
              if (!first && DIR.groupT < gap && !early) go = false;
              if (go) { startGroup(W.WAVE_PAT[entry]); DIR.groupEntry = entry; }
            }
            if (go && spawnEnemy(entry)) {
              const pat = W.WAVE_PAT[entry];
              DIR.spawnTimer = OBJ.type === OBJECTIVE.OBJ_NESTS ? NEST_SPAWN_DELAY
                : (pat === W.PAT_ROUND ? WAVE_SPAWN_DELAY : GROUP_SPAWN_DELAY);
            }
          }
        }
        // The last few must not wander for ever: when nothing more is coming, three or fewer
        // are left and none of them has known where the player is for twenty seconds, they are
        // told. (They still have to get there; the compass shows the player where they are.)
        if (!more && alive > 0 && alive <= 3 && DIR.awareCount === 0) {
          DIR.lostT = DIR.lostT + dt;
          if (DIR.lostT > 20) {
            DIR.lostT = 0;
            for (let i = 0; i < MAX_ENEMIES; i++) {
              if (enAlive[i] === 1 && enAware[i] === 0) alertEnemy(i, 0.3, false);
            }
          }
        } else {
          DIR.lostT = 0;
        }
        const cleared = objective ? (OBJ.done && alive === 0)
                                  : (DIR.waveSpawned >= waveSize && alive === 0);
        if (cleared) {
          OBJECTIVE.clearObjective();
          // SH-041 — bank the wave: a time bonus for clearing fast, an accuracy
          // bonus for clearing cleanly. Shown on the report card.
          GS.waveBonus = SCORE.endWave(GS.runElapsed);
          GS.waveBonusT = 4.0;
          DIR.waveIdx = DIR.waveIdx + 1;
          DIR.waveSpawned = 0;
          DIR.waveBreakTimer = WAVE_BREAK_DELAY;
          if (DIR.waveIdx >= wavePlan.length) {
            DIR.gameWon = true;
            // SH-036 — the run is over; the victory sting replaces the wave-clear
            // one rather than stacking on top of it.
            playSound(DEPS.o.stingVictory);
            // Clearing the arena unlocks the next weapon and persists it.
            // Each arena has its own prize: the first in the manifest gives the
            // chaingun, any later one the cannon. (Until 2026-11 this line was a
            // constant W_CHAIN, so the cannon could never be unlocked at all.)
            // Slice D: one weapon per arena, in order (chaingun, cannon, scattergun, lance); the
            // last arena has the boss and no prize of this kind.
            const nextUnlock = W.ARENA_INDEX + 2;
            if (nextUnlock < WPN.WEAPON_COUNT && !WPN.isUnlocked(nextUnlock)) {
              WPN.unlock(nextUnlock);
              SET.setUnlockMask(SET.unlockMask() | (1 << nextUnlock));
              GS.unlockBannerT = 5.0;
              GS.unlockBannerWeapon = nextUnlock;
            }
            bankRun(true);
          } else {
            // SH-036 — a wave died and another is coming. The sting lands over the
            // bed while the mixer is already crossfading combat -> calm.
            playSound(DEPS.o.stingWaveClear);
          }
        }
      }
    }
  }
}

/// Enemy bolt flight + player hits — one call per frame.
export function updateEnemyProjectiles(dt: number, playing: boolean): void {
  // ---- SH-042: enemy projectiles ----------------------------------------
  // Segment-raycast like the player's, so a fast bolt can't tunnel a wall — and
  // so it can be BLOCKED by the world, which is what turns the building and the
  // treeline into cover.
  // One position read for the whole pool — this used to be an FFI call PER
  // BOLT, up to 24 a frame, for a value that cannot change mid-loop.
  const ppE = playerPosition();
  for (let i = 0; i < MAX_EPROJ; i++) {
    if (eLife[i] <= 0) continue;
    eVY[i] = eVY[i] - 3.0 * dt;            // slight droop: it reads as a lob
    const ox = eX[i], oy = eY[i], oz = eZ[i];
    const nx2 = ox + eVX[i] * dt;
    const ny2 = oy + eVY[i] * dt;
    const nz2 = oz + eVZ[i] * dt;
    const sx2 = nx2 - ox, sy2 = ny2 - oy, sz2 = nz2 - oz;
    const seg = Math.sqrt(sx2 * sx2 + sy2 * sy2 + sz2 * sz2);
    const inv2 = seg > 0 ? 1 / seg : 0;

    // Does it reach the player this step? Point-segment distance against the
    // capsule, which is cheaper and fairer than raycasting at a moving target.
    // The capsule's middle: lower while crouched (plan 1.6), so a bolt at standing chest
    // height passes over a ducking Trooper.
    const pcY = ppE.y + (isCrouching() ? -0.35 : 0.2);
    const pcR = isCrouching() ? 0.45 : 0.55;
    const rx = ppE.x - ox, ry = pcY - oy, rz = ppE.z - oz;
    const t = Math.max(0, Math.min(seg, rx * sx2 * inv2 + ry * sy2 * inv2 + rz * sz2 * inv2));
    const cxp = ox + sx2 * inv2 * t, cyp = oy + sy2 * inv2 * t, czp = oz + sz2 * inv2 * t;
    const dxp = ppE.x - cxp, dyp = pcY - cyp, dzp = ppE.z - czp;
    // A bolt passes through a dodging player (i-frames) and flies on.
    const hitPlayer = (dxp * dxp + dyp * dyp + dzp * dzp) < pcR * pcR && !isInvulnerable();

    if (hitPlayer && playing) {
      SFX.fleshHit(cxp, cyp, czp);
      VFX.emitAcid(cxp, cyp, czp);
      // Where it came from: back along its flight.
      damagePlayer(eDmg[i], ppE.x - sx2 * inv2 * 4, ppE.z - sz2 * inv2 * 4, i);
      eLife[i] = 0;
      continue;
    }

    const hitW = raycast(DEPS.o.physics, vec3(ox, oy, oz),
                         vec3(sx2 * inv2, sy2 * inv2, sz2 * inv2),
                         seg, 1 << Layer.NON_MOVING);
    if (hitW) {
      SFX.acid(hitW.point.x, hitW.point.y, hitW.point.z);
      eLife[i] = 0;
      continue;
    }

    eX[i] = nx2; eY[i] = ny2; eZ[i] = nz2;
    eLife[i] = eLife[i] - dt;
    VFX.emitTrail(1, nx2, ny2, nz2);
  }

}
