/**
 * run-weekly-summary.ts
 * ---------------------------------------------------------------------------
 * Command-line tool that queues the weekly summary email for the admins: what instructors published
 * or restored in the last 7 days, and how many template suggestions are waiting.
 *
 *   npm run summary:weekly                 queue the emails (then `npm run email:send` sends them)
 *   npm run summary:weekly -- --dry-run    only say what WOULD be sent; change nothing
 *
 * Safe to run as often as you like: it sends nothing when there is nothing to report, does nothing
 * when the setting is off, and never queues a second summary in the same week. Example (every
 * Monday at 08:00, followed by the email sender a few minutes later):
 *
 *   0 8 * * 1  cd /path/to/backend && npm run summary:weekly >> summary.log 2>&1
 */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';

async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');
  let app: INestApplicationContext | undefined;

  try {
    // Loaded only now, so setup errors are reported as one friendly message.
    const { AppModule } = await import('../app.module');
    const { WeeklySummaryService } = await import('../course-content/weekly-summary.service');

    app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
    const result = await app.get(WeeklySummaryService).run({ dryRun });

    switch (result.status) {
      case 'DISABLED':
        console.log('\nThe weekly summary is switched off in the settings. Nothing was done.\n');
        break;
      case 'NOTHING_TO_REPORT':
        console.log(`\nNothing to report for ${result.week}: no instructor published a change and no suggestion is waiting.\n`);
        break;
      case 'ALREADY_SENT':
        console.log(`\nThe summary for ${result.week} was already queued. Nothing was done.\n`);
        break;
      case 'NO_ADMINS':
        console.log('\nThere is no active admin to send the summary to.\n');
        break;
      case 'DRY_RUN':
        console.log(
          `\nDry run for ${result.week}: would email ${result.recipients} admin(s) about ${result.versions} published version(s) in ${result.cohorts} cohort(s), with ${result.pendingSuggestions} suggestion(s) waiting. Nothing was changed.\n`,
        );
        break;
      case 'QUEUED':
        console.log(
          `\nQueued the summary for ${result.week}: ${result.recipients} admin(s), ${result.versions} published version(s) in ${result.cohorts} cohort(s), ${result.pendingSuggestions} suggestion(s) waiting. Run "npm run email:send" to send them.\n`,
        );
        break;
    }
  } catch (error) {
    console.error(`\nThe weekly summary failed: ${(error as Error).message}\n`);
    process.exitCode = 1;
  } finally {
    await app?.close();
  }
}

void main();
