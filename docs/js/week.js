/**
 * week.js — the fridge, for the Plan screen.
 *
 * Every batch made stays in the fridge until someone says none is left.
 * Portions aren't counted down from the log, as not every portion gets logged
 * and the count was more often wrong than right. None left is kept on the cook
 * record's `weigh` as `left: {portions: 0, at}`.
 */
import { pastBatches, saveRun } from './cook.js';

/**
 * The batches still in the fridge, newest first: each {run, food, made}, made
 * being the portions it was split into, or null when it never was. A batch
 * stays until someone says none is left.
 */
export function inFridge(runs, foods) {
  return pastBatches(runs, foods, 50).flatMap(({ run, food }) => {
    const left = run.weigh?.left;
    if (left && Number(left.portions) <= 0) return [];
    const made = Number(run.weigh?.portions);
    return [{ run, food, made: made > 0 ? made : null }];
  });
}

/** None left: the batch leaves the fridge. Kept on its record, with when. */
export function clearBatch(run, email, now = new Date()) {
  return saveRun({ ...run, weigh: { ...(run.weigh ?? {}), left: { portions: 0, at: now.toISOString() } } }, email);
}
