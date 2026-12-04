// tslint:disable:no-console

import { HOURS } from "../../utils.js";
import { cleanupAutomodStaffAlerts, scrubAutomodStaffAlertMessageData } from "../cleanup/automodStaffAlerts.js";

const LOOP_INTERVAL = 1 * HOURS;

/** Process-wide loop (started once from index.ts), not per guild. */
export async function runAutomodStaffAlertCleanupLoop() {
  try {
    const scrubbed = await scrubAutomodStaffAlertMessageData();
    if (scrubbed > 0) {
      console.log(
        `[AUTOMOD STAFF ALERT CLEANUP LOOP] Wiped message content from ${scrubbed} staff alerts older than 1 day`,
      );
    }
    const deleted = await cleanupAutomodStaffAlerts();
    if (deleted > 0) {
      console.log(`[AUTOMOD STAFF ALERT CLEANUP LOOP] Deleted ${deleted} old staff alerts from the database`);
    }
  } catch (err) {
    console.error(`[AUTOMOD STAFF ALERT CLEANUP LOOP] Error: ${err}`);
  } finally {
    setTimeout(() => runAutomodStaffAlertCleanupLoop(), LOOP_INTERVAL);
  }
}
