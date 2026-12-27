import 'dotenv/config';
import { loadCommandAccessConfig, loadRetentionCycles } from './config.js';
import { logError } from './errors.js';
import { maintainHistory } from './reminders/retention.js';

try {
    const { guildId } = loadCommandAccessConfig();
    const result = await maintainHistory(guildId, new Date(), loadRetentionCycles(), 'preview');
    console.log('Retention preview (no files changed)', result);
    if (result.failures) process.exitCode = 1;
} catch (error) {
    logError('Could not preview history retention', error);
    process.exitCode = 1;
}
