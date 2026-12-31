# Production deployment

Production will run on Railway. The supplied Selene - Atreides IDs are saved in the private, Git-ignored `.env.production`. The development `.env` remains separate. Railway authentication and Discord installation/verification are still required before rollout.

## Discord installation and command access

1. In the Discord Developer Portal, select the application matching `CLIENT_ID`. Use its Guild Install link with `bot` and `applications.commands` scopes to install into Selene - Atreides.
2. In the production environment, set `GUILD_ID`, `ADMIN_ROLE_ID`, and `GUILD_LEADER_ROLE_ID` using IDs from Selene - Atreides. The same application/token can be used if this is the intended production bot. Keep the token in the host's secret/environment configuration, not in Git or chat.
3. Enable Server Members Intent in Developer Portal → Bot so the bot can fetch all guild leaders. Set `REMINDER_CHANNEL_ID` to the server text channel for Friday discussions. Check that the bot can view the channel, send messages there and mention the guild leader role. The bot itself does not require Administrator permission.
4. Register the commands using the production environment (see commands below).
5. In Discord's Server Settings → Integrations → this application, explicitly allow the specific admin role to use the bot's commands. Check for per-command overrides. Admin commands are disabled for ordinary members by default. The bot checks the exact admin role even for administrators and the server owner. Allow guild leaders to use `/reminders` and verify that members without that role cannot change preferences.
6. Restart the bot after setting `ADMIN_ROLE_ID`. All commands are restricted to the configured server. `/status`, `/reminder-check`, and `/reminder-send` require the exact admin role. `/reminders` requires the guild leader role. `/schedule` and `/info` are public. A missing role ID prevents startup.
7. Verify `/status` and `/reminder-check` with an admin-role member. Verify members without the admin role can use `/schedule` and `/info` but cannot execute administrator commands. First run `/reminder-send test:true` for a labelled DM only to yourself. A real Friday preparation message pings the guild leader role in the configured channel, including leaders who have turned off DMs. The post stays in the channel after Tuesday cleanup. Opening and final DMs can be sent during the voting window.

Discord permission behavior: https://docs.discord.com/developers/interactions/application-commands#permissions

## Railway deployment

`railway.json` selects the Dockerfile, one replica, and up to ten restarts on failure. Do not configure a public domain, HTTP healthcheck, or a cron schedule: this bot is a continuously running worker. Disable Serverless/app sleeping in the service settings.

1. Authenticate locally with `railway login` and select or create the intended Railway project/service. Review the account plan and usage charges before deploying.
2. Add a persistent volume mounted at `/app/data` before enabling reminders. Keep it attached through redeployments.
3. Set `RAILWAY_RUN_UID=0` on the service, as required by Railway's documented volume permissions for this image. Railway mounts volumes as root; the image otherwise defaults to the unprivileged node user.
4. Import the values from `.env.production` into the service variables using the dashboard or a secure local CLI workflow. Do not commit or include that file in the image. Leave `REMINDERS_ENABLED=false` during initial verification.
5. Deploy the source with Railway's CLI or a connected Git repository. Uncommitted local changes must be included if using CLI upload; a Git deployment requires the prepared changes to be committed and pushed first.
6. Register the production commands locally with `DOTENV_CONFIG_PATH=.env.production npm run deploy`. This uses the production server IDs and does not start the scheduler.
7. Verify the Discord integration permissions and `/reminder-check`. Verify write access to `/app/data/reminder-deliveries` in the deployed container before enabling scheduling.
8. Stop any other bot instance for this application, set Railway's `REMINDERS_ENABLED=true`, and redeploy. Confirm the ready and schedule logs. Keep the volume and verify the first scheduled notification.

Railway's deployment status alone does not prove a successful Discord connection; inspect logs and run the Discord check. If ten restart attempts are exhausted, inspect the failure and restart manually after correcting it.

References: [Dockerfiles](https://docs.railway.com/builds/dockerfiles), [volumes and permissions](https://docs.railway.com/volumes), [configuration reference](https://docs.railway.com/config-as-code/reference).

## Alternative: Docker Compose hosting

Use a continuously running worker/container, one instance, with persistent storage mounted at `/app/data`. No incoming port or public web endpoint is required. The platform must allow outbound HTTPS and Discord Gateway WebSocket connections. Set the restart policy to restart failed processes. The bot cannot run as a request-only serverless function.

The Docker image builds and tests TypeScript, removes development dependencies, and runs as the unprivileged `node` user. The build context excludes local secrets and delivery state. The Compose file supplies restart behavior, bounded logs, and a persistent named volume.

On a Docker Compose host, place production settings in a private `.env` file alongside `compose.yaml`:

```sh
docker compose build
docker compose run --rm --no-deps bot node dist/deploy-commands.js
```

Command registration replaces this application's complete command list in the configured guild. Confirm the target IDs before running it.

Stop the development bot before enabling production reminders. When moving the same guild to a new host, transfer both `data/reminder-deliveries/` and `data/reminder-reactions/` before starting. Keep the test server’s data separate.

```sh
docker compose up -d
docker compose logs --tail=100 -f bot
```

For a host without containers, use Node.js 22.18+ on the 22.x line or Node.js 24.11+, run `npm ci`, `npm run check`, and `npm run deploy`, then run `npm start` under the host's process supervisor with the repository root as its working directory. Preserve the `data/` directory. Keep only one instance running.

## Retention rollout and recovery

1. Preserve a private backup of the complete `/app/data` volume before the first rollout or shortening retention. Use a volume snapshot or stop writes while copying. Keep the old image and the backup until verification is complete.
2. Set `REMINDER_RETENTION_CYCLES` if you want a value other than eight completed cycles. Valid values are 1 through 52. Startup rejects invalid values.
3. Preview on the target volume or a copy with the same guild and retention configuration. Run `node dist/preview-retention.js` in the built image or `npm run retention:preview` from the checkout. The command needs `GUILD_ID` and `ADMIN_ROLE_ID` but no Discord token. Check the UTC cutoff, file counts and any failures before starting the updated bot.
4. Start one instance. The first ready scheduler tick prunes expired records, even with `REMINDERS_ENABLED=false`. Subsequent scans run at Tuesday 06:00 Amsterdam time. Check the `Reminder history retention` logs. The bot retries scan failures hourly. Discord message cleanup runs independently.
5. Check `/status` for storage access and the latest three aggregate reports. An empty history on first startup is expected. Check the next real run against the delivery logs. No command registration or database migration is required.
6. For recovery, stop the bot before restoring files. Keep any newer claims and preferences. Restoring an older snapshot alone can lose opt-outs and cause duplicate sends. Verify the configured volume, guild, and claims before resuming reminders. Backups and platform logs have their own retention policies.

## Verification and updates

- Confirm the startup log shows the bot identity and the Europe/Amsterdam schedule. The defaults are Friday 20:00, Sunday 21:00 and Monday 20:00. Review any existing `FRIDAY_REMINDER_TIME` and `MONDAY_REMINDER_TIME` overrides before starting the bot.
- Check the correct guild leader role and human recipient count with `/reminder-check`.
- Confirm the first automatic reminder at its scheduled time.
- Retain the persistent volume when updating; do not run `docker compose down -v` unless intentionally deleting delivery history.
- For updates, build the image, register commands if definitions changed, then run `docker compose up -d`. Preserve the environment and volume.

Roster lookup failures retry within the one-hour catch-up window, with delays increasing from 30 seconds to five minutes. Once the scheduled run is claimed, delivery is never replayed automatically. A single unreadable leader record or failed recipient claim leaves the rest of the roster eligible. Check the delivery summary and the affected recipient IDs, resolve storage problems, then use `/reminder-send` with the matching kind if needed. Existing recipient claims prevent repeat attempts, including uncertain deliveries.

Error logs include operation context, numeric Discord and HTTP codes where available, and selected system error codes. Discord request bodies, URLs, raw exception messages and stacks are omitted. Treat logs as private because they can still contain recipient and message IDs.

Hosts and storage do not automatically migrate from the development machine.

## DM rollout verification

Re-register commands to expose the Friday preparation choice. Use `/reminder-send kind:preparation test:true` for a private preview with no role mention. Confirm the Friday target and permissions with `/reminder-check`. Enable Server Members Intent before restarting. Keep the existing persistent delivery directory. Confirm `/reminder-check` counts the expected human leaders, then run `/reminder-send test:true` and inspect your DM. During the voting window, verify real delivery and that a repeat invocation reports skipped recipients. Check that voting DMs produce no channel ping and blocked DMs are reported without stopping other deliveries. Local tests do not verify these live Discord behaviors.


### Leader DM preferences

Register the updated command list and restart the bot. Have a test leader run `/reminders status` and `/reminders off` in the server. Confirm the private response, the aggregate counts in `/reminder-check` and that the setting persists after restart. Run `/reminders on` to restore DMs. The setting applies to manual and scheduled leader sends across cycles. Admin previews and the isolated simulation are independent. Retain the preferences directory on the persistent volume.

### Cycle reaction verification

Preserve the entire `data/` volume, including `reminder-reactions/`. Restart with this version to enable DM reaction events; no additional privileged intent or slash-command registration is needed for reactions.

1. Send a fresh `/reminder-send test:true` and click ✅, then 💤. Confirm the second choice returns an error. Remove ✅, then remove/re-add 💤 if it is still selected. Confirm snooze is accepted. Repeat the correction in the opposite direction; neither test changes real preferences.
2. During an active voting window in the test server, send a real opening reminder. Have one recipient choose ✅ and another choose 💤; confirm each receives the matching acknowledgement.
3. Restart the test bot. Run `/reminder-send kind:final` within the same window; both recipients must count as suppressed while an eligible recipient without a choice still receives the final DM.
4. Verify a reaction added after restart to a tracked DM is processed. After the cycle closes, its reactions must explain that the cycle has expired and must not suppress the next cycle.

Reactions added or removed while the bot is offline are not reconciled from message history. Users should wait for acknowledgement and remove/re-add a reaction if necessary after the bot reconnects. These live checks remain separate from the automated tests.

After saving a real choice, verify that removing a rejected reaction leaves it unchanged. Removing the accepted reaction must confirm it was cleared and make the recipient eligible for an unsent final reminder. Repeat after restarting; stale-cycle removals must not change the current cycle.


### Voting-close DM cleanup

Restart with the updated bot and retain `data/reminder-reactions/`. At Tuesday 06:00 in Europe/Amsterdam, verify the closing cycle’s tracked reminders and new-version acknowledgements disappear. They must remain until voting closes; upcoming-cycle messages must stay intact. User-authored messages must stay intact. A restart after a missed closing must catch up cleanup without sending an out-of-window reminder.

Cleanup runs even with automatic reminders disabled and retries failures hourly. Inspect `Closed-cycle DM cleanup` logs for deleted, already-deleted, and failed message IDs. Do not clear delivery claims as part of cleanup. Older untracked bot replies are outside automatic cleanup. Local boundary, restart, permission-failure, and ownership tests do not replace live verification.
