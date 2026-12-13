import type { BotSummary, Capabilities, Clock, Tri } from '../types/index.js';
import type { PionexClient } from './client.js';
import { PionexError } from './errors.js';

/**
 * Works out what a key can do without changing anything.
 * - Read: GET account/balances
 * - Bot read: GET bot/orders
 * - Bot control: a dry-run on a futures grid: resumeCheck on a RUNNING one (with "Bot trading"
 *   Pionex answers checkResult:false / ORDER_NOT_PAUSED), or pauseCheck on a PAUSED one when none
 *   is running. Without the permission either answers PERMISSION_DENIED.
 *   We never call pause or resume to find out.
 * - Withdraw: no API reveals it, so the user is asked to confirm.
 */
export async function detectCapabilities(
  client: PionexClient,
  clock: Clock,
): Promise<{ caps: Capabilities; bots: BotSummary[] }> {
  const notes: string[] = [];
  const read = await probe(() => client.balances(), notes, 'Read');
  let bots: BotSummary[] = [];
  const botRead = await probe(
    async () => {
      bots = await client.listBots();
    },
    notes,
    'Bot reading',
  );

  let botControl: Tri = 'unknown';
  const running = bots.find((b) => b.kind === 'futures_grid' && b.status === 'running');
  const paused = bots.find((b) => b.kind === 'futures_grid' && b.status === 'paused');
  if (botRead !== 'yes') {
    notes.push('Bot control could not be checked without bot reading.');
  } else if (running) {
    botControl = await probe(() => client.resumeCheck(running.id), notes, 'Bot trading');
  } else if (paused) {
    botControl = await probe(() => client.pauseCheck(paused.id), notes, 'Bot trading');
  } else {
    notes.push('Bot control is checked against a futures grid. You have none, so it is unknown for now.');
  }

  return {
    caps: { read, botRead, botControl, withdraw: 'cannot_detect', checkedAt: clock.now(), notes },
    bots,
  };
}

async function probe(fn: () => Promise<unknown>, notes: string[], label: string): Promise<Tri> {
  try {
    await fn();
    return 'yes';
  } catch (e) {
    if (e instanceof PionexError) {
      if (e.isPermissionDenied) return 'no';
      if (e.isAuthError || e.isIpNotWhitelisted) {
        notes.push(`${label}: ${e.message}`);
        return 'no';
      }
      // Any other answer from Pionex itself (e.g. ORDER_NOT_PAUSED, or a refusal about this bot's
      // state) means the key got past the permission check. Only outages leave it unknown.
      const outage =
        e.isRateLimited || e.httpStatus >= 500 || ['BOT_INTERNAL_ERROR', 'INVALID_TIMESTAMP', 'BAD_RESPONSE'].includes(e.code);
      if (!outage) return 'yes';
      notes.push(`${label}: ${e.message}`);
    } else {
      notes.push(`${label}: ${(e as Error).message}`);
    }
    return 'unknown';
  }
}
