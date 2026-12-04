import moment from "moment-timezone";
import { Repository } from "typeorm";
import { DAYS, DBDateFormat, MINUTES } from "../utils.js";
import { BaseGuildRepository } from "./BaseGuildRepository.js";
import { dataSource } from "./dataSource.js";
import {
  AutomodStaffAlert,
  AutomodStaffAlertHandledAction,
  AutomodStaffAlertSavedMessageSnapshot,
} from "./entities/AutomodStaffAlert.js";

/** How long an alert's buttons stay usable. */
export const AUTOMOD_STAFF_ALERT_LIFETIME = 7 * DAYS;

/** A ban lock older than this is considered abandoned (e.g. the bot restarted mid-ban) and can be reclaimed. */
const BAN_LOCK_STALE_AFTER = 2 * MINUTES;

function dbNow(): string {
  return moment.utc().format(DBDateFormat);
}

function staleBanLockThreshold(): string {
  return moment.utc().subtract(BAN_LOCK_STALE_AFTER, "ms").format(DBDateFormat);
}

export function isAutomodStaffAlertBanLockActive(alert: AutomodStaffAlert): boolean {
  return alert.ban_started_at != null && alert.ban_started_at >= staleBanLockThreshold();
}

export function isAutomodStaffAlertExpired(alert: AutomodStaffAlert): boolean {
  return alert.expires_at <= dbNow();
}

export class GuildAutomodStaffAlerts extends BaseGuildRepository {
  private alerts: Repository<AutomodStaffAlert>;

  constructor(guildId: string) {
    super(guildId);
    this.alerts = dataSource.getRepository(AutomodStaffAlert);
  }

  async create(data: {
    channelId: string;
    targetUserId: string;
    ruleName: string;
    reason: string;
    savedMessage: AutomodStaffAlertSavedMessageSnapshot;
  }): Promise<number> {
    const now = moment.utc();
    const { data: messageData, ...savedMessageIds } = data.savedMessage;
    const result = await this.alerts.insert({
      guild_id: this.guildId,
      channel_id: data.channelId,
      message_id: null,
      target_user_id: data.targetUserId,
      rule_name: data.ruleName.slice(0, 255),
      reason: data.reason,
      saved_message: savedMessageIds,
      message_data: messageData,
      created_at: now.format(DBDateFormat),
      expires_at: now.clone().add(AUTOMOD_STAFF_ALERT_LIFETIME, "ms").format(DBDateFormat),
    });
    return Number(result.identifiers[0].id);
  }

  async setMessageId(id: number, messageId: string): Promise<void> {
    await this.alerts.update({ id, guild_id: this.guildId }, { message_id: messageId });
  }

  async delete(id: number): Promise<void> {
    await this.alerts.delete({ id, guild_id: this.guildId });
  }

  async find(id: number): Promise<AutomodStaffAlert | null> {
    return this.alerts.findOne({ where: { id, guild_id: this.guildId } });
  }

  /**
   * Atomically claim the ban lock for an unhandled alert.
   * Returns the lock value to pass to {@link releaseBanLock}, or `null` if the alert is handled or another ban is running.
   */
  async tryClaimBanLock(id: number): Promise<string | null> {
    const lockValue = dbNow();
    const result = await this.alerts
      .createQueryBuilder()
      .update()
      .set({ ban_started_at: lockValue })
      .where("id = :id", { id })
      .andWhere("guild_id = :guildId", { guildId: this.guildId })
      .andWhere("handled_at IS NULL")
      .andWhere("(ban_started_at IS NULL OR ban_started_at < :staleThreshold)", {
        staleThreshold: staleBanLockThreshold(),
      })
      .execute();
    return result.affected ? lockValue : null;
  }

  /** Releases the ban lock only if it is still the one we claimed (a stale lock may have been reclaimed since). */
  async releaseBanLock(id: number, lockValue: string): Promise<void> {
    await this.alerts
      .createQueryBuilder()
      .update()
      .set({ ban_started_at: null })
      .where("id = :id", { id })
      .andWhere("guild_id = :guildId", { guildId: this.guildId })
      .andWhere("ban_started_at = :lockValue", { lockValue })
      .execute();
  }

  /**
   * Atomically mark an alert as handled. Returns `false` if it was already handled, or (unless `holdsBanLock`)
   * if a ban from this alert is currently running.
   */
  async tryMarkHandled(
    id: number,
    handledBy: string,
    action: AutomodStaffAlertHandledAction,
    holdsBanLock: boolean,
  ): Promise<boolean> {
    const query = this.alerts
      .createQueryBuilder()
      .update()
      .set({ handled_at: dbNow(), handled_by: handledBy, handled_action: action })
      .where("id = :id", { id })
      .andWhere("guild_id = :guildId", { guildId: this.guildId })
      .andWhere("handled_at IS NULL");
    if (!holdsBanLock) {
      query.andWhere("(ban_started_at IS NULL OR ban_started_at < :staleThreshold)", {
        staleThreshold: staleBanLockThreshold(),
      });
    }
    const result = await query.execute();
    return Boolean(result.affected);
  }
}
