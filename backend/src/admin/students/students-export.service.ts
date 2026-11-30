/**
 * students-export.service.ts
 * ---------------------------------------------------------------------------
 * The admin's students list as a CSV file (same filters as the list screen: search, account
 * status, application status, track, cohort).
 *
 *  - It reads the list through AdminStudentsService, so the file always matches the screen.
 *  - Because the file LEAVES the system, it holds only: name, email, whether the email is
 *    confirmed, account status, application status and date, track, course, cohort and when the
 *    account was created. NEVER a phone number, school, date of birth or guardian detail.
 *  - Safe to open in a spreadsheet (names that look like formulas are neutralised), at most
 *    5,000 rows, and written to the audit log with counts and filters - never names.
 */
import { Injectable } from '@nestjs/common';

import type { AuthenticatedUser, RequestContext } from '../../auth/auth.types';
import { AuditService } from '../../common/audit/audit.service';
import { MAX_PAGE_SIZE } from '../../common/pagination/pagination';
import { branding } from '../../config/branding.config';
import { toCsv } from '../../instructor/workspace/csv';
import type { ListStudentsQuery } from './dto/list-students.query';
import type { StudentSummary } from './student.view';
import { AdminStudentsService } from './students.service';

/** The most students one export may contain. */
export const ADMIN_EXPORT_MAX_ROWS = 5000;

@Injectable()
export class StudentsExportService {
  constructor(
    private readonly students: AdminStudentsService,
    private readonly audit: AuditService,
  ) {}

  async exportCsv(admin: AuthenticatedUser, query: ListStudentsQuery, context: RequestContext): Promise<string> {
    // Page through the SAME list the screen shows, 100 at a time.
    const rows: StudentSummary[] = [];
    let total = 0;
    for (let page = 1; rows.length < ADMIN_EXPORT_MAX_ROWS; page++) {
      const result = await this.students.list({ ...query, page, pageSize: MAX_PAGE_SIZE } as ListStudentsQuery);
      total = result.total;
      rows.push(...result.items);
      if (result.items.length < MAX_PAGE_SIZE || rows.length >= total) break;
    }
    const selected = rows.slice(0, ADMIN_EXPORT_MAX_ROWS);

    const header = [
      'Student', 'Email', 'Email confirmed', 'Account status', 'Application status', 'Applied on',
      'Track', 'Course', 'Cohort', 'Account created',
    ];
    const body = selected.map((row) => [
      row.fullName,
      row.email,
      row.emailVerified ? 'Yes' : 'No',
      row.accountStatus,
      row.application?.status ?? '',
      row.application ? row.application.submittedAt.toISOString() : '',
      row.enrollment?.trackName ?? '',
      row.enrollment?.courseTitle ?? '',
      row.enrollment?.cohortName ?? '',
      row.createdAt.toISOString(),
    ]);

    // The audit entry holds the numbers and the filters used - never a student's name or email.
    await this.audit.record({
      actorId: admin.id,
      action: 'admin.students_exported',
      entityType: 'student_list',
      metadata: {
        rows: selected.length,
        truncated: total > selected.length,
        accountStatus: query.accountStatus ?? null,
        applicationStatus: query.applicationStatus ?? null,
        trackId: query.trackId ?? null,
        cohortId: query.cohortId ?? null,
        searched: Boolean(query.search),
      },
      ipAddress: context.ipAddress,
    });

    return toCsv([header, ...body]);
  }

  /** The date in the filename: today in the programme's timezone, like 2026-11-27. */
  fileDate(now: Date = new Date()): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: branding.timezone }).format(now);
  }
}
