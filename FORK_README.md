# Fork feature reference

This document lists additions and fixes on top of upstream Zeppelin: config keys, commands, and behaviour. For build and deployment, see the main [README.md](README.md).

---

## Automod: forward and poll matching

Text triggers can scan **forwarded message snapshots** and **poll question/answer text**, not only the main message body. **Defaults are on** for both; only guilds with Automod rules are affected (no rule, no matching). Set a flag to `false` to skip forwards or polls for that trigger.

**Plugins:** `automod`  
**Triggers:** `match_words`, `match_regex`, `match_invites`, `match_links` (each has the same two flags).

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `match_forwards` | boolean | `true` | Match against text from forwarded snapshots on the saved message. |
| `match_polls` | boolean | `true` | Match against the poll question and each answer string. |

Other text-source toggles on those triggers (unchanged upstream semantics) include `match_messages`, `match_embeds`, `match_visible_names`, `match_usernames`, `match_nicknames`, `match_custom_status`, plus trigger-specific options (e.g. invite allowlists, regex patterns, link rules).

**Logging:** Hits from **forward** or **poll** extractors emit **`AUTOMOD_FORWARD`** or **`AUTOMOD_POLL`**. Default lines match **`AUTOMOD_ACTION`** styling (robot emoji, rule label, `{userMention(users)}`, `{matchSummary}`, `{actionsTaken}`), with “(forwarded content)” or “(poll text)” on the first line and `{messageText}` for the snapshot/poll body. `{reason}`, `{message}`, `{channel}` remain available for custom formats. Other hits emit **`AUTOMOD_ACTION`** as usual.

**`AUTOMOD_POLL` formatting:** `{pollAnswers}` uses the same **`logs.config`** options as message-delete poll logs — **`poll_answer_separator`**, **`poll_answer_format`**, **`poll_answer_prefix`** (see the [Logs](#logs-emoji-and-sticker-detail-on-message-deletes) table below).

---

## Automod: staff alerts (`staff_alert`)

Interactive mod-channel alerts (embed + **Ban**, **Disregard**, **User Info**, **Cases**). Buttons respect Zeppelin permissions (`can_ban`, `can_userinfo`, `can_view`, etc.).

Alerts are stored in the `automod_staff_alerts` table (migration `1796379234000-CreateAutomodStaffAlertsTable`, run migrations as usual, e.g. the Docker `migrate` service or `pnpm run run:migrate` after a build), so the buttons keep working after a bot restart. Buttons expire 7 days after the alert is posted (clicking then replies "This alert has expired" and disables them); the flagged message's content is wiped from the table after 1 day (the same as the bot's normal message retention) and the rest of the row is deleted when the buttons expire. Actions taken after the first day are still logged, just without the message text. Alerts posted by the older in-memory version reply as expired. A pending ban confirmation (after the reason modal) is in-memory only and times out after 30 seconds.

**Plugins:** `automod` (depends on `logs`, `mod_actions`, `utility`, … as upstream)  
**Action:** `staff_alert`

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `channel` | snowflake | *(required)* | Text channel where the alert is posted. |
| `invite_guild_name_alert_keywords` | string[] | `[]` | If non-empty, staff alert only when the match has a **resolved guild invite** and the server's name contains **any** keyword (case-insensitive substring). If empty, alert on every match. Does not affect other rule actions. |
| `automod_log_label_without_staff_ping` | string | *(optional)* | When `invite_guild_name_alert_keywords` is non-empty: label on the Automod log line when **no** staff alert was sent (defaults to `pretty_name`, else the YAML rule key). When a staff alert **was** sent, the log uses the same display name. |
| `automod_log_label_with_staff_ping` | string | *(optional)* | **Deprecated, ignored.** Kept for config compatibility only. |
| `ping` | string or `null` | `null` | Optional message prefix (e.g. `"@here"`). When set, mentions are parsed broadly. |
| `cooldown_seconds` | integer ≥ 0 | `30` | Suppresses repeat alerts for the same user and same message content prefix. |

**Behaviour:** The **`log`** action always runs **after** every other enabled action in the same rule (even if `log` appears first in YAML), so the Automod log step sees the final match state (e.g. labels set by `staff_alert`). **`{actionsTaken}`** lists actions that actually ran; **`staff_alert`** appears only if a staff alert message was posted. Each rule’s YAML key is its internal id; optional **`pretty_name`** is shown in staff alert embeds and in default Automod log lines unless overridden by `staff_alert` / `automod_log_label_without_staff_ping` as above.

**Logs:** Staff interactions on the alert log **`AUTOMOD_STAFF_ALERT_ACTION`** (configure under `logs.config.format` and channel `include`).

---

## Censor

Censor is the same as upstream (deprecated there in favour of Automod). For forward and poll filtering use Automod, which logs **`AUTOMOD_FORWARD`** / **`AUTOMOD_POLL`**.

---

## Logs: emoji and sticker detail on message deletes

Richer delete logs for messages that used **custom emotes** or **stickers**, and dedicated handling for **sticker-only** deletes.

**Plugin:** `logs`

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `max_emote_links` | integer ≥ 1 | `10` | Cap on custom emote URLs expanded into `{emoteLinks}` for delete logs. |
| `emote_link_separator` | string | `""` | Joiner between emote links in `{emoteLinks}` (e.g. `"\n"`). |
| `sticker_link_separator` | string | `" "` | Joiner between sticker links in `{stickerLinks}`. |
| `poll_answer_separator` | string | `"\n"` | Between poll answers in `{pollAnswers}` (default: one answer per line). |
| `poll_answer_format` | string | `Answer {n}: \`{text}\`` | Per-answer format; `{n}`, `{text}`. |
| `poll_answer_prefix` | string | `"\n"` | Inserted before the first answer (default: newline after the poll title). |
| `original_message_link_format` | string | `"\nOriginal message: {link}"` | Forwarded messages: `{link}` to source URL; `""` hides. |

**Log types:** `MESSAGE_DELETE`, `MESSAGE_DELETE_POLL`, and **`MESSAGE_DELETE_STICKER`** (when the deleted message had stickers). Use `{emoteLinks}` / `{stickerLinks}` in the matching `format` entries.

**Other:** `EMOJI_*` / `STICKER_*` guild emoji/sticker audit events are logged when those events are wired (see `LogsPlugin` events).

**Invite links in log text:** Many log and Automod templates run user text through a helper that inserts a **zero-width space** into Discord invite hosts (`discord.gg`, `discord(app).com/invite/`), so logged invites don't embed or become clickable. **Poll question and answer text** (delete-log `{messageSummaryText}`, `{pollQuestion}` / `{pollAnswers}`, Automod poll bodies and the case notes / staff alerts built from them) is user-written and not inside a code block, so every `http(s)://` URL in it also gets a zero-width space after the scheme and is neither clickable nor previewed. Other URLs are left alone: message jump links (e.g. `{originalMessageLink}`, `{reply.link}`) are raw, and attachment URLs in message summaries are wrapped in `<...>` to suppress previews.

---

## Utility: `!!userinfo` / `!!info` user view + Cases button

On **`!!userinfo`**, and on **`!!info`** when it resolves to a user (with **`can_userinfo`**), the bot attaches a **Cases** button if that user has at least one case the compact cases list would show (non-hidden, excluding Deleted/Softban). The button opens the same compact cases flow as elsewhere (ephemeral, paginated **Previous** / **Next** where needed; requires `can_view`). Search results (including `info_on_single_result`) don't get the button.

**Also used by:** Automod **`staff_alert`** User Info button (`prepareUserInfoCasesPayload` / `attachUserInfoCasesButtonCollector`).

**Plugin:** `utility` — existing `can_info`, `can_userinfo`, etc. apply.

---

## Mod actions: cases UI buttons

**Cases** lists, both user-targeted and moderator-targeted (cases by a mod), in commands and compact interaction flows, use **`createPaginatedMessage`**: when there is more than one page, **Previous** / **Next** buttons appear. Expanded single-case flows remain where configured.

---

## Auto reactions: threads, forum posts, and parent channels

**Plugin:** `auto_reactions`

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `can_manage` | boolean | `false` | Allows `!!auto_reactions` / `!!auto_reactions disable` for users matching overrides. |

**Behaviour:**

- Reactions are resolved for the **current channel** first (including **threads** with their own row in storage).
- If unset in the thread, the **parent** channel is checked (so **forum** and **text** parents can define defaults).
- **Forum threads:** when config is inherited from the forum (not thread-specific), reactions apply only to the **starter (first) message** of each thread; thread-specific config reacts to **all** messages in that thread.
- **Mentions / visibility:** uses normal `messageCreate` in those channels—ensure the bot can **View Channel**, **Read Message History**, and **Add Reactions** where needed (missing perms can `BOT ALERT`).

---

## Case snippets

Reusable text in mod action **reasons** via `{{snippet_name}}` placeholders (resolved when cases are created/updated through the usual ModActions paths).

**Plugin:** `case_snippets`

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `can_manage` | boolean | `false` | Allows snippet commands for matching level overrides. |
| `snippets` | map string → string | `{}` | **Config-only** snippets (YAML). Not deletable or overridable via commands. |

**Commands** (message prefix as per guild, e.g. `!!`):

| Command | Permission | Description |
|---------|------------|-------------|
| `snippets` | `can_manage` | Lists all snippet names (config + database). |
| `snippet <name> <text…>` | `can_manage` | Creates/overwrites a **database** snippet (`name`: lowercase letters, digits, `_`, `-`, max 100 chars). |
| `snippet <name>` | `can_manage` | Prints snippet source (config or DB). |
| `snippet <name> -d` | `can_manage` | Deletes a **database** snippet only (config snippets cannot be removed here). |

Unrecognised `{{name}}` in a reason can trigger a **confirmation** flow (see `confirmUnresolvedSnippets`).

**Migration:** `case_snippets` table — run backend migrations as usual.

---

## Bug fixes

### Mutes: `@everyone` restored on expiry

After a mute expired, role restore could treat **`@everyone`** (guild ID) as a normal role and cause **`BOT ALERT`**. That role is **excluded** when storing and restoring roles on mute/unmute.

### Mutes: stale mute role after rejoin

If a user **left while muted** and **rejoined after the mute had already expired**, the mute role could be **reapplied incorrectly**. Rejoin handling now **detects expiry** and **cleans up** instead of reapplying.

### Mutes: mute not applied shortly after rejoin

A **`resolveMember` / `unknownMembers` cache** could hide a member for up to **15 minutes** after they appeared offline, so mute role + DMs **failed silently**. Fresh lookups can **bypass** that cache when an explicit fetch is required.

### Role assignment: batch aborted on one failure

If **one** member in a role-assignment **batch** could not be fetched, the **rest of the batch was skipped** with no continuation. The loop now **skips** the bad member and **continues** the batch.

---

## Quick plugin checklist

| Area | Plugin key(s) |
|------|----------------|
| Automod parity + staff alerts | `automod`, `logs` |
| Delete log emotes/stickers/polls | `logs` |
| Info + cases button | `utility`, `mod_actions` |
| Auto reactions everywhere | `auto_reactions` |
| Snippets | `case_snippets` |

For full schemas, use the dashboard **Config** docs (Zod-driven) or export the JSON schema from the backend when your environment allows.
