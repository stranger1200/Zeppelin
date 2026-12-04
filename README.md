![Zeppelin Banner](assets/zepbanner.png)

# Zeppelin

Zeppelin is a moderation bot for Discord, designed with large servers and reliability in mind.

## Fork changes

Personal fork with extra behaviour on top of upstream. For config keys, commands, and log types, see **[FORK_README.md](FORK_README.md)**.

### Fork features

- **Automod:** Match text inside **forwards** and **polls** on word, regex, invite, and link triggers. **`staff_alert`** posts interactive mod alerts and logs **`AUTOMOD_STAFF_ALERT_ACTION`**. Optional **`invite_guild_name_alert_keywords`** limits those alerts to invites whose **server name** contains any listed word (other rule actions still run every time); optional log labels, deferred **`log`** ordering, and **`{actionsTaken}`** semantics are documented in [FORK_README.md](FORK_README.md#automod-staff-alerts-staff_alert).
- **Logs:** Better **deleted message** lines for custom emotes, stickers, and polls, plus options like **`max_emote_links`** and **`MESSAGE_DELETE_STICKER`**.
- **Utility:** **`!!userinfo`** and **`!!info`** on a user can show a **Cases** button when they have visible cases (same flow as staff alert user info; not shown on search results).
- **Mod actions:** Case lists (by user and by moderator) use **Previous** / **Next** buttons when paginated.
- **Auto reactions:** Work in **threads** and **forum** posts, with sensible parent and starter-message behaviour.
- **Case snippets:** **`case_snippets`** plugin and **`!!snippet`** / **`!!snippets`** commands for `{{name}}` placeholders in reasons.

### Fork bug fixes

- **Mutes:** Avoid restoring **`@everyone`** as a normal role; do not reapply mute after rejoin if it already expired; fix member cache so mute role and DMs work soon after someone rejoins.
- **Role assignment:** If one member in a batch cannot be fetched, the rest of the batch still runs.

**Main features include:**

- Extensive automoderator features (automod)
  - Word filters, spam detection, etc.
- Detailed moderator action tracking and notes (cases)
- Customizable server logs
- Tags/custom commands
- Reaction roles
- Tons of utility commands, including a granular member search
- Full configuration via a web dashboard
  - Override specific settings and permissions on e.g. a per-user, per-channel, or per-permission-level basis
- Bot-managed slowmodes
  - Automatically switches between native slowmodes (for 6h or less) and bot-enforced (for longer slowmodes)
- Starboard
- And more!

See https://zeppelin.gg/ for more details.

## Usage documentation

For information on how to use the bot, see https://zeppelin.gg/docs

## Development

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for instructions on running the development environment.

Once you have the environment up and running, see [docs/MANAGEMENT.md](docs/MANAGEMENT.md) for how to manage your bot.

## Production

See [docs/PRODUCTION.md](docs/PRODUCTION.md) for instructions on how to run the bot in production.

Once you have the environment up and running, see [docs/MANAGEMENT.md](docs/MANAGEMENT.md) for how to manage your bot.
