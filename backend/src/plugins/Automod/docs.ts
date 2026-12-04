import { ZeppelinPluginDocs } from "../../types.js";
import { trimPluginDescription } from "../../utils.js";
import { zAutomodConfig } from "./types.js";

export const automodPluginDocs: ZeppelinPluginDocs = {
  type: "stable",
  configSchema: zAutomodConfig,

  prettyName: "Automod",
  description: trimPluginDescription(`
      Allows specifying automated actions in response to triggers. Example use cases include word filtering and spam prevention.
  `),
  configurationGuide: trimPluginDescription(`
      The automod plugin is very customizable. For a full list of available triggers, actions, and their options, see Config schema at the bottom of this page.

      ### Rule keys and \`pretty_name\`
      The YAML key under \`rules:\` (e.g. \`invite_block_with_alert\`) is the rule’s internal id. Default **AUTOMOD** log lines use \`{rule}\` from that key unless the rule sets **\`pretty_name\`**, which is shown instead (staff alert embeds use it too). You cannot have two rules with the same key: if one rule is already \`invites:\` and you want invite matches to log as \`invites\`, either rename the other rule (e.g. \`hi_check:\`) and use \`invites:\` for invites, or keep the long key and set \`pretty_name: "invites"\` on the invite rule.

      ### Simple word filter
      Removes any messages that contain the word 'banana' and sends a warning to the user.
      Moderators (level >= 50) are ignored by the filter based on the override.
      
      ~~~yml
      automod:
        config:
          rules:
            my_filter:
              triggers:
              - match_words:
                  words: ['banana']
                  case_sensitive: false
                  only_full_words: true
              actions:
                clean: true
                warn:
                  reason: 'Do not talk about bananas!'
        overrides:
        - level: '>=50'
          config:
            rules:
              my_filter:
                enabled: false
      ~~~
      
      ### Spam detection
      This example includes 2 filters:
      
      - The first one is triggered if a user sends 5 messages within 10 seconds OR 3 attachments within 60 seconds.
        The messages are deleted and the user is muted for 5 minutes.
      - The second filter is triggered if a user sends more than 2 emoji within 5 seconds.
        The messages are deleted but the user is not muted.
      
      Moderators are ignored by both filters based on the override.
      
      ~~~yml
      automod:
        config:
          rules:
            my_spam_filter:
              triggers:
              - message_spam:
                  amount: 5
                  within: 10s
              - attachment_spam:
                  amount: 3
                  within: 60s
              actions:
                clean: true
                mute:
                  duration: 5m
                  reason: 'Auto-muted for spam'
            my_second_filter:
              triggers:
              - emoji_spam:
                  amount: 2
                  within: 5s
              actions:
                clean: true
        overrides:
        - level: '>=50'
          config:
            rules:
              my_spam_filter:
                enabled: false
              my_second_filter:
                enabled: false
      ~~~
      
      ### Custom status alerts
      This example sends an alert any time a user with a matching custom status sends a message.
      
      ~~~yml
      automod:
        config:
          rules:
            bad_custom_statuses:
              triggers:
              - match_words:
                  words: ['banana']
                  match_custom_status: true
              actions:
                alert:
                  channel: "473087035574321152"
                  text: |-
                    Bad custom status on user <@!{user.id}>:
                    {matchSummary}
      ~~~

      ### Forwards, polls, and staff alerts
      Text triggers (\`match_words\`, \`match_regex\`, \`match_invites\`, \`match_links\`) scan forwarded
      snapshots and poll question/answer text by default (\`match_forwards\` and \`match_polls\` default
      to \`true\`). Automod rules are off until you add them, so this only applies once a rule exists. Set
      either flag to \`false\` to ignore forwards or polls for that trigger.

      **Trigger fields** (same names on all four triggers above):

      | Field | Type | Default | Purpose |
      | ----- | ---- | ------- | ------- |
      | \`match_forwards\` | boolean | \`true\` | Scan text from forwarded message snapshots |
      | \`match_polls\` | boolean | \`true\` | Scan poll question and answer text |

      **Logging:** When the match text came from a **forward** or **poll** extractor, the log type is
      \`AUTOMOD_FORWARD\` or \`AUTOMOD_POLL\`. Default formats match \`AUTOMOD_ACTION\` (robot emoji, rule name,
      \`{userMention(users)}\`, \`{matchSummary}\`, \`{actionsTaken}\`), plus \`{messageText}\` for the forward snapshot;
      poll hits default to \`{pollQuestion}\` / \`{pollAnswers}\` (see below). For \`AUTOMOD_FORWARD\` only, \`{forwardLink}\` (Discord URL to the original message),
      \`{forwardTimestamp}\`, and \`{forwardSummary}\` are also set (same meaning as on message delete logs); use them
      in \`logs\` \`format\` / channel \`format\` overrides, e.g. \`\\nForwarded from {forwardLink}\`. Template fields
      also include \`{user}\`, \`{channel}\`, \`{message}\`, and legacy \`{reason}\` (summary plus actions line). Other
      hits still emit \`AUTOMOD_ACTION\`.

      For \`AUTOMOD_POLL\`, \`{pollQuestion}\` and \`{pollAnswers}\` match message delete logs: each answer is formatted with
      \`logs\` \`poll_answer_format\` (\`{n}\`, \`{text}\`), joined by \`poll_answer_separator\`, prefixed by \`poll_answer_prefix\`.
      Example format line: \`Poll title: \\\`{pollQuestion}\\\`{pollAnswers}\`. \`{messageText}\` is still the older block-style summary if you prefer it.

      The \`staff_alert\` action posts the interactive staff embed (ban, disregard, user info, cases) and
      logs \`AUTOMOD_STAFF_ALERT_ACTION\` when staff use those controls. The buttons keep working after a bot
      restart and expire 7 days after the alert is posted.

      **\`staff_alert\` fields:**

      | Field | Type | Default | Purpose |
      | ----- | ---- | ------- | ------- |
      | \`channel\` | snowflake | *(required)* | Text channel where the alert is posted |
      | \`invite_guild_name_alert_keywords\` | string array | \`[]\` | If empty, alert on every match. If non-empty, **no** staff alert is sent unless the match has a **resolved guild invite** and that server's name contains **any** of these substrings (case-insensitive). \`clean\` / \`log\` / other actions still run. Only \`match_invites\` provides a resolved invite, and it only matches a valid server invite when the trigger has a guild or invite code filter (e.g. \`exclude_guilds: ["YOUR_SERVER_ID"]\`). |
      | \`automod_log_label_without_staff_ping\` | string | *(optional)* | When keywords are non-empty: label on the Automod log line if no staff alert was posted (default: \`pretty_name\`, else the rule key). When a staff alert **was** posted, the log uses the same display name; \`{actionsTaken}\` lists \`staff_alert\` only if a staff alert message was actually posted. |
      | \`automod_log_label_with_staff_ping\` | string | *(optional)* | *Deprecated, ignored.* Kept for config compatibility. |
      | \`ping\` | string or null | \`null\` | Optional message prefix (e.g. \`"@here"\`); uses broad mention parsing when set |
      | \`cooldown_seconds\` | integer (≥ 0) | \`30\` | Suppresses repeat alerts for the same user and same message content prefix |

      **Action order:** The \`log\` action always runs **after** every other enabled action in the same rule (even if \`log\` appears first in YAML), so the Automod log step sees the final \`matchResult\` (e.g. labels set by \`staff_alert\`). For \`AUTOMOD_ACTION\`, when those labels apply, both \`rule\` and \`prettyName\` in the log payload are set to that string so custom formats that only reference \`{rule}\` stay consistent.

      **Rule field \`pretty_name\`:** Optional. The YAML rule key is the internal id; \`pretty_name\` is shown in **Automod alert** embeds and as \`{rule}\` in default \`AUTOMOD_ACTION\` / forward / poll log lines when \`staff_alert\` has not set \`automodLogRuleLabel\`. If \`staff_alert\` uses \`invite_guild_name_alert_keywords\`, you can still override the log label via \`automod_log_label_without_staff_ping\` when no alert was posted.

      ~~~yml
      automod:
        config:
          rules:
            bad_invite_alert:
              triggers:
              - match_invites:
                  # Without include_guilds / exclude_guilds (or an invite code filter), valid
                  # server invites never match. Exclude your own server so other invites do.
                  exclude_guilds: ["YOUR_SERVER_ID"]
                  allow_group_dm_invites: false
              actions:
                staff_alert:
                  channel: "MOD_CHANNEL_ID"
                  # Optional: [] or omit = alert every time. If set, staff alert only when invite
                  # guild name matches any keyword; still no alert without a resolved guild invite.
                  invite_guild_name_alert_keywords:
                    - "raid"
                    - "scam"
                  ping: "@here"
                  cooldown_seconds: 45
            sensitive_poll_word:
              triggers:
              - match_words:
                  words: ["example"]
                  match_messages: false
              actions:
                clean: true
                staff_alert:
                  channel: "MOD_CHANNEL_ID"
                  cooldown_seconds: 30
      ~~~
  `),
};
