import moment from "moment-timezone";
import { In } from "typeorm";
import { DAYS, DBDateFormat } from "../../utils.js";
import { dataSource } from "../dataSource.js";
import { AUTOMOD_STAFF_ALERT_LIFETIME } from "../GuildAutomodStaffAlerts.js";
import { AutomodStaffAlert } from "../entities/AutomodStaffAlert.js";

/** Rows are deleted once their buttons expire (7 days after posting). */
export const AUTOMOD_STAFF_ALERT_RETENTION_PERIOD = AUTOMOD_STAFF_ALERT_LIFETIME;
/** The flagged message's content is wiped after 1 day, matching the messages table (see cleanup/messages.ts). */
export const AUTOMOD_STAFF_ALERT_MESSAGE_DATA_RETENTION_PERIOD = 1 * DAYS;
const CLEAN_PER_LOOP = 500;

export async function cleanupAutomodStaffAlerts(): Promise<number> {
  let cleaned = 0;

  const alertsRepository = dataSource.getRepository(AutomodStaffAlert);
  const dateThreshold = moment.utc().subtract(AUTOMOD_STAFF_ALERT_RETENTION_PERIOD, "ms").format(DBDateFormat);

  let rows;
  do {
    rows = await dataSource.query(
      `
      SELECT id
      FROM automod_staff_alerts
      WHERE created_at < ?
      LIMIT ${CLEAN_PER_LOOP}
    `,
      [dateThreshold],
    );

    if (rows.length > 0) {
      await alertsRepository.delete({
        id: In(rows.map((r) => r.id)),
      });
    }

    cleaned += rows.length;
  } while (rows.length === CLEAN_PER_LOOP);

  return cleaned;
}

/** Wipes the stored message content of alerts older than 1 day. Returns how many alerts were wiped. */
export async function scrubAutomodStaffAlertMessageData(): Promise<number> {
  const dateThreshold = moment
    .utc()
    .subtract(AUTOMOD_STAFF_ALERT_MESSAGE_DATA_RETENTION_PERIOD, "ms")
    .format(DBDateFormat);
  const result = await dataSource
    .getRepository(AutomodStaffAlert)
    .createQueryBuilder()
    .update()
    .set({ message_data: null })
    .where("created_at < :dateThreshold", { dateThreshold })
    .andWhere("message_data IS NOT NULL")
    .execute();
  return result.affected ?? 0;
}
