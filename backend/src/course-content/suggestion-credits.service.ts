/**
 * suggestion-credits.service.ts
 * ---------------------------------------------------------------------------
 * The database side of crediting suggestions. When the course TEMPLATE is published, the
 * publisher (course-versions.service.ts) asks this service which accepted suggestions have not yet
 * been credited, writes their authors' names into the new version's summary, and then stamps each
 * of those suggestions with the version number that included it - all in the publish transaction.
 */
import { Injectable } from '@nestjs/common';
import { SuggestionStatus } from '@prisma/client';

import type { DbClient } from '../common/types/db-client';

@Injectable()
export class SuggestionCreditsService {
  /** The accepted suggestions of this course that no published version has credited yet. */
  async pending(db: DbClient, courseId: string): Promise<{ ids: string[]; names: string[] }> {
    const rows = await db.templateSuggestion.findMany({
      where: { courseId, status: SuggestionStatus.ACCEPTED, appliedInVersion: null },
      orderBy: [{ reviewedAt: 'asc' }, { id: 'asc' }],
      select: { id: true, suggestedBy: { select: { fullName: true } } },
    });
    return { ids: rows.map((row) => row.id), names: rows.map((row) => row.suggestedBy.fullName) };
  }

  /** Stamps those suggestions with the template version that included them. */
  async markApplied(db: DbClient, ids: readonly string[], version: number): Promise<void> {
    if (ids.length === 0) return;
    await db.templateSuggestion.updateMany({
      where: { id: { in: [...ids] }, status: SuggestionStatus.ACCEPTED, appliedInVersion: null },
      data: { appliedInVersion: version },
    });
  }
}
