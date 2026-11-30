/**
 * run-completion-sweep.ts
 * ---------------------------------------------------------------------------
 * Command-line tool that completes the enrollment of every student who has ALREADY finished
 * her course (all lessons done and the capstone marked Completed) but whose enrollment is
 * still marked active - for example students who finished before automatic completion existed.
 *
 *   npm run completion:sweep                 do it
 *   npm run completion:sweep -- --dry-run    only count who qualifies; change nothing
 *
 * New completions happen by themselves right after the last lesson or the capstone review, so
 * this is only a safety net. Safe to run as often as you like: a completed enrollment is never
 * touched again. Example (every day at 04:00):
 *
 *   0 4 * * *  cd /path/to/backend && npm run completion:sweep >> completion.log 2>&1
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
    const { EnrollmentCompletionService } = await import('../learning/enrollment-completion.service');

    app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
    const completion = app.get(EnrollmentCompletionService);

    const { checked, eligible, completed } = await completion.sweep(dryRun);
    if (dryRun) {
      console.log(`\nDry run: ${eligible} of ${checked} active student(s) have finished their course. Nothing was changed.\n`);
      return;
    }
    console.log(`\nDone: ${completed} enrollment(s) completed (${eligible} qualified, ${checked} active student(s) checked).\n`);
    if (completed < eligible) {
      console.error('Some students could not be completed (see the messages above). They will be retried next run.\n');
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(`\nThe completion sweep failed: ${(error as Error).message}\n`);
    process.exitCode = 1;
  } finally {
    await app?.close();
  }
}

void main();
