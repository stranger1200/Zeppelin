import { MigrationInterface, QueryRunner, Table } from "typeorm";

export class CreateAutomodStaffAlertsTable1796379234000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: "automod_staff_alerts",
        columns: [
          {
            name: "id",
            type: "int",
            unsigned: true,
            isPrimary: true,
            isGenerated: true,
            generationStrategy: "increment",
          },
          {
            name: "guild_id",
            type: "bigint",
            unsigned: true,
          },
          {
            // Channel the alert was posted in
            name: "channel_id",
            type: "bigint",
            unsigned: true,
          },
          {
            // Alert message id; null until the alert message has been posted
            name: "message_id",
            type: "bigint",
            unsigned: true,
            isNullable: true,
          },
          {
            name: "target_user_id",
            type: "bigint",
            unsigned: true,
          },
          {
            // Rule display name used in AUTOMOD_STAFF_ALERT_ACTION logs
            name: "rule_name",
            type: "varchar",
            length: "255",
          },
          {
            name: "reason",
            type: "text",
          },
          {
            // JSON snapshot of the flagged SavedMessage's ids (no content); the messages table is purged long before alerts expire
            name: "saved_message",
            type: "mediumtext",
          },
          {
            // JSON of the flagged message's content (SavedMessage.data); wiped after 1 day like the messages table
            name: "message_data",
            type: "mediumtext",
            isNullable: true,
          },
          {
            name: "created_at",
            type: "datetime",
            default: "CURRENT_TIMESTAMP",
          },
          {
            name: "expires_at",
            type: "datetime",
          },
          {
            name: "handled_at",
            type: "datetime",
            isNullable: true,
            default: null,
          },
          {
            name: "handled_by",
            type: "bigint",
            unsigned: true,
            isNullable: true,
            default: null,
          },
          {
            name: "handled_action",
            type: "varchar",
            length: "32",
            isNullable: true,
            default: null,
          },
          {
            // Ban lock: set while a ban from this alert is running
            name: "ban_started_at",
            type: "datetime",
            isNullable: true,
            default: null,
          },
        ],
        indices: [
          {
            columnNames: ["guild_id"],
          },
          {
            columnNames: ["created_at"],
          },
        ],
      }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable("automod_staff_alerts", true);
  }
}
