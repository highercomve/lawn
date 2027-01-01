// Keeping a second video in step with the first while both play.

const IN_STEP_SECONDS = 0.04;
const TOO_FAR_SECONDS = 0.4;
const MAX_CORRECTION = 0.08;

/**
 * What the follower has to do: nothing, run a little faster or slower, or jump.
 * Jumping makes a stream load again, so it is kept for when it is far off.
 */
export function followCorrection(leader: number, follower: number, rate: number) {
  const behind = leader - follower;
  if (Math.abs(behind) > TOO_FAR_SECONDS) return { rate, seekTo: leader };
  if (Math.abs(behind) <= IN_STEP_SECONDS) return { rate };
  const correction = Math.max(-MAX_CORRECTION, Math.min(MAX_CORRECTION, behind / 2));
  return { rate: rate * (1 + correction) };
}

/** Where a shorter video stays when the other goes on: on its last frame. */
export function holdAt(time: number, duration: number) {
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  return Math.min(time, Math.max(0, duration - 0.01));
}
