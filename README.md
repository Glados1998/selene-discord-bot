# Selene Discord bot

Selene will remind members of **Selene - Atreides** with the **guild leader** role to vote on Landsraad decrees in **Dune: Awakening**.

Guild leaders can manage their own DM settings with `/reminders`. The bot provides public `/schedule` and `/info` commands, an administrator-only `/status`, an administrator setup check (`/reminder-check`), and manual reminder delivery (`/reminder-send`). Automatic weekly reminders use Europe/Amsterdam time and persistent delivery claims to prevent repeats after restarts.

## Requirements

- Node.js 22.18+ on the 22.x line or Node.js 24.11+ and npm. CI runs on Node 22 and 26.
- A Discord application with a bot installed in your server, authorized with the `bot` and `applications.commands` scopes.
- Access to a server channel where you can invoke the bot's commands.

Enable **Server Members Intent** in Discord Developer Portal → Bot before starting this version. The bot requests Guilds and GuildMembers to fetch the full leader roster, plus DirectMessageReactions to handle reminder responses.

## Setup

```sh
npm ci
cp .env.example .env
```

If `.env` already exists, edit it instead of copying over it. Fill in:

| Variable | Value | Used by |
| --- | --- | --- |
| `DISCORD_TOKEN` | Bot token from the Discord Developer Portal | Bot and command registration |
| `CLIENT_ID` | Application ID from the Developer Portal | Command registration |
| `GUILD_ID` | Selene - Atreides server ID (Copy Server ID with Discord Developer Mode enabled) | Bot and command registration |
| `ADMIN_ROLE_ID` | Exact admin role ID from the configured server | Access to administrator commands |
| `REMINDER_RETENTION_CYCLES` | Optional integer from 1 to 52, default 8 | Completed voting cycles to retain |

Keep the token private. `.env` and local environment variants are ignored by Git. Configuration errors identify the variable without printing its value.

Run commands from the project root so dotenv can find `.env`.

## Validate and run

```sh
npm run check
npm start
```

`npm run check` checks formatting, runs ESLint and strict TypeScript checks, runs all offline tests with coverage, then builds the bot. It needs no Discord credentials. Only the application is emitted to `dist/`.

| Command | Purpose |
| --- | --- |
| `npm run format` | Apply Prettier to source, tests, tooling configuration and workflow files |
| `npm run format:check` | Check formatting without editing files |
| `npm run lint` | Run ESLint with zero warnings allowed |
| `npm run typecheck` | Check application and test types and unused names without emitting files |
| `npm test` | Run the offline tests without collecting coverage |
| `npm run coverage` | Run the tests and print per-file coverage, with an LCOV report in `coverage/lcov.info` |
| `npm run build` | Compile the application |

Coverage uses Node’s test runner with source maps. Each of line, branch and function coverage must reach 85% across the source files loaded by the tests. The tests exercise the simulation’s startup safeguards. Live delivery still requires the separate test-server exercise.

GitHub Actions runs `npm ci` and `npm run check` on pull requests, pushes to `dev`, `main` and `prod`, and manual runs. Each Node version publishes its own LCOV artifact for 14 days. The workflow has read-only repository access and performs no deployment.

For development, use `npm run dev` to restart automatically when source files change. `npm start` uses compiled files in `dist`, so rebuild after source changes.

Register slash commands once before trying `/status`, and repeat when command definitions change:

```sh
npm run deploy
```

This replaces the application's complete guild command list in `GUILD_ID` with the commands defined in this project. Currently that list contains `/schedule`, `/info`, `/reminders`, `/status`, `/reminder-check`, and `/reminder-send`. Registration is separate from bot startup.

After starting the bot, look for `Logged in as ...`, then invoke `/status` in the configured server. The private response reports connection readiness, uptime, latency, configured schedule, reminder permissions, storage writability, and the last three recorded reminder runs. It sends no DMs. Stop with Ctrl+C; SIGINT and SIGTERM close the Discord client.

## Code layout

- `src/config.ts`: environment validation; no Discord connections.
- `src/index.ts`: startup, login, and shutdown.
- `src/bot.ts`: client construction and event handling.
- `src/commands/`: command definitions and execution, shared by the bot and registration script.
- `src/deploy-commands.ts`: guild command registration.
- `tests/`: local configuration, interaction, and failure-path checks with no Discord traffic.

Startup and registration failures return a nonzero exit code. Command failures are logged without terminating the bot; a failed Discord reply may leave the user without a response.

## Check the reminder target

Add these values to your existing `.env` (leave the token and existing IDs intact):

```dotenv
GUILD_LEADER_ROLE_ID=your_role_id
REMINDER_CHANNEL_ID=your_discussion_channel_id
```

With Discord Developer Mode enabled, copy the ID of the **guild leader** role and the server text channel where leaders discuss decrees. IDs keep the configuration stable when names change. `GUILD_ID` must identify Selene - Atreides.

Run `npm run deploy` to register the new command, then restart development mode or run `npm run build` and `npm start`. Run `/reminder-check` as a member with the configured **admin role** in the configured server.

The check validates the role and fetches all members to count human leaders and report how many have enabled or disabled DMs. It does not send DMs or prove their privacy settings allow delivery. It also checks the Friday channel. The bot needs View Channel and Send Messages there and permission to mention the guild leader role. Only that role is allowed in the ping. A missing or misconfigured channel blocks Friday’s post and leaves voting DMs available.

With scheduling disabled, reminder configuration is validated when this command runs, so `/status` remains available while setup is incomplete. Enabling scheduling requires the guild and leader role IDs at startup. The Friday channel is checked separately before posting. The reusable target resolver lives in `src/reminders/target.ts` and is also used by manual and scheduled delivery.

## Manage your reminder DMs

Run these commands in the configured server with the guild leader role. Only you can see your response.

- `/reminders status` shows your current setting and whether a vote or snooze is suppressing this cycle’s reminders.
- `/reminders off` stops opening and final DMs, including manual sends, until you turn them on again. Friday’s server role ping still applies.
- `/reminders on` resumes eligible reminders. It keeps existing votes, snoozes and delivery history intact.

DMs are on by default. To skip Monday’s reminder for one cycle, react with 💤 on the opening DM. Each leader controls only their own setting. Preferences persist under `data/reminder-reactions/preferences/` across restarts and Tuesday cleanup. A DM already being sent may still arrive. Explicit admin previews and the isolated test simulation remain available.

## Send a manual reminder

Register the updated command list with `npm run deploy`, then restart the bot (run `npm run build` first if using `npm start`). As a member with the configured **admin role**, run `/reminder-send` in the configured server.

Use `test:true` at any time for a labelled DM sent only to you. Previews skip roster lookup and leave real delivery claims untouched. For real delivery, omit `test:true`. The time limits below use Europe/Amsterdam.

| Private preview | When an admin can send the real reminder |
| --- | --- |
| `/reminder-send kind:preparation test:true` | Friday only, as a role ping in the configured channel |
| `/reminder-send test:true` | Sunday 21:00 until Tuesday 06:00, for the opening message (default `kind:voting-open`) |
| `/reminder-send kind:final test:true` | Sunday 21:00 until Tuesday 06:00, for the closing reminder |

`/reminder-send kind:preparation` posts one message in `REMINDER_CHANNEL_ID` and mentions `GUILD_LEADER_ROLE_ID`. It encourages discussion within each guild and invites leaders to share their priorities with other guilds in the channel. The preview uses a plain-text role label in a private DM.

Opening and final reminders go to human members with `GUILD_LEADER_ROLE_ID` and DMs enabled. Each DM uses the leader’s server display name. The private response reports sent, already-attempted, opted-out, voted/snoozed and failed or uncertain counts. Logs identify failed recipients.

Manual and automatic sends share delivery records. Friday has one claim per server and cycle. Opening and final DMs have separate claims per recipient and cycle. Repeated commands skip previous attempts. Blocked DMs do not stop delivery to other leaders. Failed or uncertain attempts remain claimed and are not retried, because Discord might have accepted the message. The bot records self-reported votes through reactions; it does not verify votes or query the game outcome.

`src/reminders/send.ts` owns message construction and delivery, shared by manual and scheduled reminders.

## Simulate a full voting cycle on the test server

Run `npm run simulate:cycle` from the project root with the test bot’s local environment and `REMINDERS_ENABLED=false`. The command uses the dedicated test application and server and checks that the application owner has both the admin and guild leader roles. Only that account receives test DMs. The simulation runs as a standalone process and needs no slash-command registration.

1. A private preview of the Friday post arrives without voting controls. The simulation never posts in the server or pings the role.
2. Five seconds into the simulation, the opening DM arrives with ✅ and 💤. Try one, then the other to check that the bot rejects a conflicting choice. Remove the accepted reaction before choosing again. If Discord still highlights a rejected reaction, remove it and add it again.
3. After another 90 seconds, the bot runs the Monday check. A saved choice skips the final reminder. Leave both reactions clear to receive the final DM.
4. After another 45 seconds, the bot simulates Tuesday closing, deletes the tracked DMs from this run, verifies their removal with Discord and exits. Ctrl+C during the exercise also starts cleanup.

Each run uses its own directory under `data/simulations/`. The weekly schedule, delivery records, reaction choices and unrelated DMs are unaffected. The terminal reports delivery, reaction events, suppression and deletion results. For a second run, use the other final reminder outcome.

## Respond to a reminder

Friday’s channel post is for discussing decrees. The opening and final DMs include two reactions.

- ✅ **I voted** records the recipient’s confirmation and skips remaining reminders, including Monday’s final DM, for that voting cycle.
- 💤 **Snooze this cycle** silences remaining reminders for that cycle without marking a vote.

The bot acknowledges each choice in a separate DM. Only the recipient of that tracked message can use it. Choices expire with the Sunday–Tuesday voting window, so next week’s reminders resume automatically. Reacting to an expired reminder returns an explanation and cannot affect the new cycle. Only one choice can be active. Adding the opposite reaction returns an error and leaves the original choice unchanged. To correct a mistake, remove the accepted reaction from the original reminder, wait for the clearing acknowledgement, then add the correct reaction. If the rejected reaction is still selected in Discord, remove it and add it again. Removing a rejected reaction does not clear the accepted choice.

`/reminder-send test:true` includes working reactions. Previews enforce the same one-choice and remove-to-correct rules, independently for each preview. Test acknowledgements explicitly say that real reminder settings are unchanged; previews can be tested outside voting hours. Restart the updated bot and send a new preview. Existing DMs sent before this feature are not registered for reactions. Re-register commands to add the Friday preparation choice.

Keep `data/reminder-reactions/` alongside `data/reminder-deliveries/` on persistent storage. Saved choices and message ownership survive restarts; reactions added after restarting work on previously tracked DMs. Removing the accepted reaction makes the user eligible for remaining scheduled reminders again; it does not resend a reminder that already passed. The bot must be online to process reaction additions and removals. If no acknowledgement arrives, remove and re-add the reaction while it is online. A message already in flight cannot be cancelled by a later reaction.

Delivery results report cleanup tracking or reaction setup failures separately from DM failures. If a choice cannot be saved, the bot asks the user to retry and does not claim it succeeded. If acknowledgement delivery fails after saving, the choice remains effective.

## Keep reminder DMs tidy

At each Tuesday 06:00 voting close (Europe/Amsterdam), the bot deletes tracked messages from the cycle that just ended and any older cycles: reminder DMs, previews, and reaction acknowledgements or errors. It keeps messages belonging to upcoming cycles. Cleanup starts within the normal 30-second polling interval after voting closes, following daylight saving changes.

If the bot was offline, cleanup catches up when it reconnects, even after the one-hour reminder catch-up window. Failed deletions remain recorded and retry hourly; already-deleted messages are safely forgotten. Cleanup remains enabled when `REMINDERS_ENABLED=false`, so manually sent reminders are cleaned too.

The Friday announcement and its discussion stay in the channel. The bot only deletes recorded messages that it authored in the matching recipient’s DM. User messages and untracked conversation history are untouched. Earlier reminder DMs with saved IDs are eligible, but acknowledgement/error messages from before tracking was introduced cannot be removed automatically. No extra cleanup notification is sent.

Preserve `data/reminder-reactions/` to retain message IDs. Cleanup removes message records only after successful deletion (or Discord confirms the message is already gone). It keeps delivery claims and cycle choices, so clearing the chat cannot resend a reminder or change next cycle’s eligibility. Restart the updated bot to enable cleanup; no slash-command registration change is needed.

## Delivery history and retention

The private admin command `/status` shows up to three recorded runs for this server. Each entry shows the start time, kind and source. Friday reports whether the role ping was posted, already attempted or uncertain. Voting DM reports include counts for sent, failed or uncertain, previously attempted, opted out, and voted or snoozed. A DM whose reaction controls failed is included in the sent count. Discord accepting a DM does not tell us whether the recipient read it.

Each completed run adds one aggregate JSON report under `data/reminder-deliveries/history/`. Reports contain no recipient list or message text. Previews and isolated simulations stay out of the reports. Earlier versions recorded claims without outcomes, so there is no historical backfill. Interrupted runs and failures before delivery starts may have no report. A failed report write is logged and cannot trigger another DM.

By default the bot keeps eight **completed** cycles plus any current and future cycles. Set `REMINDER_RETENTION_CYCLES` to an integer from 1 to 52 to change this. On startup and each Tuesday at 06:00 Amsterdam time, even with automatic reminders disabled, it removes expired claims, reports and saved cycle choices for the configured server. It uses the voting cycle encoded in the record name, independent of file modification times. Failed scans retry hourly.

- Personal opt-outs and opt-ins never expire. Cycle choices still stop affecting delivery at the close of their own cycle.
- Message tracking stays intact until Discord cleanup confirms deletion. Unrecognized files, other servers and `data/simulations/` are outside the retention policy.
- Before a rollout or a shorter retention period, back up the volume and run `npm run retention:preview` against that data. The preview prints the earliest retained opening in UTC and eligible file counts without changing files or connecting to Discord.

This single-process deployment continues to use JSON with atomic replacement for settings and reports, and exclusive creation for claims. Keeping the same formats avoids migrating live opt-outs, message IDs and duplicate protection. Reconsider SQLite if historical queries or multi-record transactions become necessary.

## Automatic weekly reminders

The agreed schedule uses **Europe/Amsterdam**, including daylight saving changes:

| Day | Local time | Message |
| --- | --- | --- |
| Friday | 20:00 | Ping guild leaders to discuss decrees with members and coordinate across guilds |
| Sunday | 21:00 | Announce the scheduled voting window and ask members to check the outcome |
| Monday | 20:00 | Final reminder before voting closes Tuesday at 06:00 |

Voting runs from Sunday 21:00 to Tuesday 06:00 in Europe/Amsterdam, following daylight saving changes. `/schedule` and reminder messages use Discord timestamps so each reader sees their local date/time and a relative countdown. `/schedule` shows the current window until closing, then the next window.

`FRIDAY_REMINDER_TIME` and `MONDAY_REMINDER_TIME` each default to `20:00` and accept times from `18:00` through `22:59`. Check any existing Friday setting before rollout. The old `TUESDAY_REMINDER_TIME` variable is ignored.

These reminders repeat every week and follow the configured timetable. Wording is conditional: Atreides may lose to the Harkonnen, so members are asked to check the outcome and vote only if voting is available to us. The bot does not query the game to determine the winner, confirm that polls opened, or retrieve previous discussions.

```dotenv
REMINDERS_ENABLED=true
FRIDAY_REMINDER_TIME=20:00
MONDAY_REMINDER_TIME=20:00
```

The example environment file leaves automatic sending disabled for new installations. Rebuild and restart the bot to load changes, or restart `npm run dev` after editing `.env`. `/reminder-check` displays the configured schedule. Changing only the schedule times does not require command registration.

The bot must remain running on a machine with network access. Scheduling runs inside this bot, checks every 30 seconds, and waits for a ready Discord connection. A restart can catch up for up to one hour after the scheduled time; older reminders are skipped. This does not create an operating-system service or keep a sleeping computer awake.

Delivery claims are stored in `data/reminder-deliveries/`, excluded from Git. Keep this directory across restarts and deployments, and use one running bot instance. The scheduler checks Friday’s channel permissions or fetches the voting DM roster before recording a scheduled run. If either check fails, it retries after 30 seconds, then 1, 2, 4 and at most 5 minutes between attempts, within the original one-hour window. A late roster cannot start an expired run.

The bot records a claim for the scheduled run before starting delivery and a separate claim before attempting the channel post or each individual DM. A crash or failure after a claim can leave a reminder unsent. Existing claims are never cleared for a retry, even if Discord’s response is lost. An unreadable preference or voting choice, or a failed recipient claim, skips only that leader. Check the logs, fix the storage issue and use `/reminder-send` with the appropriate kind during its allowed period if needed. Previously claimed recipients stay skipped. Removing claims can cause duplicate notifications.

The modules are deliberately separate: `schedule.ts` determines what is due, `scheduler.ts` coordinates polling and delivery, `delivery-store.ts` persists claims, and `reaction-store.ts` / `reactions.ts` handle cycle choices and DM responses. Local tests cover summer/winter time, daylight saving transitions, missed windows, duplicate claims, restarts, offline clients, and storage/delivery failures.

## Production and command permissions

The public `/schedule` and `/info` commands are available to all members of `GUILD_ID` without pinging anyone. Both reply privately, visible only to the person who invoked the command. `/schedule` shows the voting window and configured reminder times, or indicates that automatic reminders are disabled. `/info` explains the Herald and lists the public commands. Both commands reject DMs and other servers.

The administrator commands `/status`, `/reminder-check`, and `/reminder-send` require membership in the exact role identified by `ADMIN_ROLE_ID` in `GUILD_ID`. Discord Administrator permission alone is not sufficient. Set this required variable before restarting the updated bot; there is no fallback to a role name or a broader permission.

Run `npm run deploy` after this permissions change. In Discord's server integration settings, allow the admin role to use the administrator commands. Allow the guild leader role to use `/reminders`. Ensure server integration permissions allow everyone to use `/schedule` and `/info`. Discord's defaults restrict visibility, and the bot enforces role membership again when a command is invoked.

See [the production deployment guide](docs/production.md) for installation into Selene - Atreides, hosting configuration, persistent storage, and rollout verification.
