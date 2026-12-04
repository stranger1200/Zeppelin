import { Column, Entity, PrimaryGeneratedColumn } from "typeorm";
import { ISavedMessageData, SavedMessage } from "./SavedMessage.js";

/** Snapshot of the flagged message, as needed by `logAutomodStaffAlertAction`. */
export type AutomodStaffAlertSavedMessageSnapshot = Pick<
  SavedMessage,
  "id" | "guild_id" | "channel_id" | "user_id" | "is_bot" | "data" | "posted_at"
>;

export type AutomodStaffAlertHandledAction = "disregard" | "ban";

@Entity("automod_staff_alerts")
export class AutomodStaffAlert {
  @PrimaryGeneratedColumn() id: number;

  @Column() guild_id: string;

  @Column() channel_id: string;

  @Column({ type: String, nullable: true }) message_id: string | null;

  @Column() target_user_id: string;

  @Column() rule_name: string;

  @Column("text") reason: string;

  /** The flagged message without its content (see `message_data`) */
  @Column("simple-json") saved_message: Omit<AutomodStaffAlertSavedMessageSnapshot, "data">;

  /** The flagged message's content; set to null after 1 day, matching how long the bot keeps messages */
  @Column({ type: "simple-json", nullable: true }) message_data: ISavedMessageData | null;

  @Column() created_at: string;

  @Column() expires_at: string;

  @Column({ type: String, nullable: true }) handled_at: string | null;

  @Column({ type: String, nullable: true }) handled_by: string | null;

  @Column({ type: String, nullable: true }) handled_action: AutomodStaffAlertHandledAction | null;

  @Column({ type: String, nullable: true }) ban_started_at: string | null;
}
