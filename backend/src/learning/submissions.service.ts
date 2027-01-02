/**
 * submissions.service.ts
 * ---------------------------------------------------------------------------
 * A student sending in her work.
 *
 * What she can send: up to 5 files (only the types the assignment allows, checked by their
 * real contents), and/or a link, and a written note - at least one file or a link.
 *
 * VERSIONS. The first send is version 1. Every version is read-only for ever (the database
 * refuses changes). To change her work she sends a NEW version:
 *   - at any time until the assignment CLOSES (7 days after the due time), unless it was
 *     marked complete;
 *   - after it has closed, only when an instructor asked for changes ("Needs revision"), and
 *     only until the date they set.
 * A new version puts the submission back to "Submitted" so it gets looked at again.
 *
 * LATE. A version sent after the due time (but before the close) is stored as Late, at the
 * moment it is sent - moving the class date later never changes it. A version sent because
 * an instructor asked for changes is never Late.
 *
 * Each submission has a receipt (GSG-SUB-n) made by the database, and each version records
 * which published course version she answered, so later edits to the course never change
 * what she was asked.
 *
 * SAFETY. Nothing is stored until every check passed. Files are saved first, then the
 * records are written in ONE transaction; if that fails, the saved files are removed again.
 */
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ActivityType, ReviewOutcome, SubmissionStatus } from '@prisma/client';

import { ActivityService } from '../achievements/activity.service';
import { BadgesService } from '../achievements/badges.service';
import type { AuthenticatedUser, RequestContext } from '../auth/auth.types';
import { AuditService } from '../common/audit/audit.service';
import { parseHttpUrl } from '../course-content/block-data';
import { PrismaService } from '../prisma/prisma.service';
import { UploadScannerService } from '../common/upload-scan/upload-scanner.service';
import { StoredFileView, SubmissionFilesService } from './submission-files.service';
import { MAX_UPLOAD_BYTES } from './uploads/upload.constants';
import { checkUploads, IncomingFile } from './uploads/upload-checks';
import { AssignmentContextService } from './assignment-context.service';
import { phaseAt, scheduleFor, submitDecision } from './assignment-rules';
import type { SubmitDto } from './dto/submit.dto';
import { toStudentFeedback } from './feedback-view';
import { READ_ONLY_MESSAGE } from './learning.constants';
import { PublishedCourseService } from './published-course.service';
import { MAX_SUBMISSION_FILES } from './submission.constants';

/** What the assignment list shows about a submission. */
export interface SubmissionSummary {
  reference: string;
  status: SubmissionStatus;
  revisionOpenUntil: Date | null;
  version: number;
  versionCount: number;
  isLate: boolean;
  submittedAt: Date;
  /** The instructor's review of the latest version (null until there is one). */
  review: { outcome: ReviewOutcome; reviewedAt: Date; editedAt: Date | null } | null;
}

@Injectable()
export class SubmissionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly context: AssignmentContextService,
    private readonly files: SubmissionFilesService,
    private readonly audit: AuditService,
    private readonly published: PublishedCourseService,
    private readonly activity: ActivityService,
    private readonly badges: BadgesService,
    private readonly scanner: UploadScannerService,
  ) {}

  // ------------------------------------------------------------------ submit

  async submit(
    user: AuthenticatedUser,
    assignmentId: string,
    uploads: readonly IncomingFile[],
    dto: SubmitDto,
    requestContext: RequestContext,
  ) {
    const ctx = await this.context.requireReady(user);
    if (ctx.readOnly) throw new ForbiddenException(READ_ONLY_MESSAGE);

    const { snapshot, weeks } = await this.context.load(ctx);
    const index = snapshot.weeks.findIndex((week) => week.assignment?.id === assignmentId);
    const week = snapshot.weeks[index];
    const assignment = week?.assignment;
    if (!week || !assignment) throw new NotFoundException('Assignment not found.');
    if (!weeks[index].open) throw new ForbiddenException(weeks[index].lockedReason?.message ?? 'This week is not open yet.');

    const schedule = scheduleFor(week.classSession ? new Date(week.classSession.startsAt) : null);

    // 1) Her input, checked completely before anything is stored.
    const problems: string[] = [];
    let linkUrl: string | null = null;
    if (dto.linkUrl) {
      const parsed = parseHttpUrl(dto.linkUrl);
      if (parsed) linkUrl = parsed.href;
      else problems.push('The link must be a web address starting with http:// or https://.');
    }
    const checked = checkUploads(uploads, assignment.allowedFileTypes, {
      maxFiles: MAX_SUBMISSION_FILES,
      maxBytes: MAX_UPLOAD_BYTES,
    });
    problems.push(...checked.problems);
    if (problems.length === 0 && checked.files.length === 0 && !linkUrl) problems.push('Add at least one file or a link.');
    if (problems.length > 0) throw new BadRequestException(problems);

    // 2) A quick look so that a refused submission never writes a file.
    const existing = await this.prisma.submission.findUnique({
      where: { enrollmentId_assignmentId: { enrollmentId: ctx.enrollmentId, assignmentId } },
      select: { status: true, revisionOpenUntil: true, _count: { select: { versions: true } } },
    });
    const early = submitDecision({
      phase: phaseAt(schedule, new Date()),
      status: existing?.status ?? null,
      revisionOpenUntil: existing?.revisionOpenUntil ?? null,
      now: new Date(),
      versionCount: existing?._count.versions ?? 0,
    });
    if (!early.allowed) throw new ConflictException(early.reason);

    // 2b) Scan every file for viruses BEFORE anything is written: an infected file is refused and never stored.
    await this.scanner.assertAllClean(
      checked.files.map((file) => ({
        source: { buffer: file.buffer },
        info: { area: 'submission' as const, userId: user.id, role: user.role, fileName: file.name, sizeBytes: file.buffer.length, sha256: file.sha256 },
      })),
    );

    // 3) Store the files, then 4) write the records in one transaction.
    const saved: StoredFileView[] = [];
    try {
      for (const file of checked.files) {
        saved.push(
          await this.files.save({
            name: file.name,
            contentType: file.contentType,
            buffer: file.buffer,
            sha256: file.sha256,
            uploadedById: user.id,
          }),
        );
      }

      await this.prisma.$transaction(async (tx) => {
        // Make sure the row exists, then take turns with any other send for the same assignment.
        await tx.submission.createMany({
          data: [{ enrollmentId: ctx.enrollmentId, assignmentId, weekId: week.id }],
          skipDuplicates: true,
        });
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "submissions"
           WHERE "enrollment_id" = ${ctx.enrollmentId}::uuid AND "assignment_id" = ${assignmentId}::uuid
             FOR UPDATE
        `;
        const submissionId = locked[0].id;

        const current = await tx.submission.findUniqueOrThrow({
          where: { id: submissionId },
          select: {
            status: true,
            revisionOpenUntil: true,
            versions: { orderBy: { number: 'desc' }, take: 1, select: { number: true } },
          },
        });
        const versionCount = current.versions[0]?.number ?? 0;
        const now = new Date();

        // The final decision, made while holding the lock.
        const decision = submitDecision({
          phase: phaseAt(schedule, now),
          status: versionCount === 0 ? null : current.status,
          revisionOpenUntil: current.revisionOpenUntil,
          now,
          versionCount,
        });
        if (!decision.allowed) throw new ConflictException(decision.reason);

        const version = await tx.submissionVersion.create({
          data: {
            submissionId,
            number: versionCount + 1,
            courseVersion: ctx.version,
            isLate: decision.isLate,
            linkUrl,
            note: dto.note ?? null,
            files: { create: saved.map((file, position) => ({ fileId: file.id, position: position + 1 })) },
          },
          select: { id: true, createdAt: true },
        });
        await tx.submission.update({ where: { id: submissionId }, data: { status: SubmissionStatus.SUBMITTED, revisionOpenUntil: null } });

        // The activity log: written in this same transaction, so it can never miss a submission.
        await this.activity.record(tx, {
          enrollmentId: ctx.enrollmentId,
          type: ActivityType.SUBMISSION_SENT,
          refKey: `version:${version.id}`,
          occurredAt: version.createdAt,
          details: { assignmentId, assignmentTitle: assignment.title, version: versionCount + 1, files: saved.length, late: decision.isLate },
        });

        await this.audit.record(
          {
            actorId: user.id,
            action: 'submission.submitted',
            entityType: 'submission',
            entityId: submissionId,
            metadata: { assignmentId, version: versionCount + 1, late: decision.isLate, files: saved.length },
            ipAddress: requestContext.ipAddress,
          },
          tx,
        );
      });
    } catch (error) {
      await this.discard(saved); // nothing is left behind when something fails
      throw error;
    }

    // Sending work can earn badges (first submission, on time, feedback loop). This never affects the submission.
    await this.badges.syncQuietly(ctx.enrollmentId, ['FIRST_SUBMISSION', 'ON_TIME', 'FEEDBACK_LOOP']);

    return { submission: await this.fullView(ctx.enrollmentId, assignmentId, user.id, ctx.contentId) };
  }

  // ------------------------------------------------------------------- views

  /** One short line per submission, for the assignment list (one query). */
  async summaries(enrollmentId: string): Promise<Map<string, SubmissionSummary>> {
    const rows = await this.prisma.submission.findMany({
      where: { enrollmentId },
      select: {
        assignmentId: true,
        reference: true,
        status: true,
        revisionOpenUntil: true,
        _count: { select: { versions: true } },
        versions: {
          orderBy: { number: 'desc' },
          take: 1,
          select: { number: true, isLate: true, createdAt: true, review: { select: { outcome: true, createdAt: true, editedAt: true } } },
        },
      },
    });

    return new Map(
      rows.flatMap((row) => {
        const latest = row.versions[0];
        if (!latest) return []; // a row that never got a version is not a submission
        return [
          [
            row.assignmentId,
            {
              reference: row.reference,
              status: row.status,
              revisionOpenUntil: row.revisionOpenUntil,
              version: latest.number,
              versionCount: row._count.versions,
              isLate: latest.isLate,
              submittedAt: latest.createdAt,
              review: latest.review ? { outcome: latest.review.outcome, reviewedAt: latest.review.createdAt, editedAt: latest.review.editedAt } : null,
            },
          ] as const,
        ];
      }),
    );
  }

  /**
   * The whole submission - every version with its files (fresh short-lived links made for
   * `viewerId`) and the instructor's feedback on it, as a STUDENT may see it (see feedback-view.ts).
   */
  async fullView(enrollmentId: string, assignmentId: string, viewerId: string, contentId: string) {
    const submission = await this.prisma.submission.findUnique({
      where: { enrollmentId_assignmentId: { enrollmentId, assignmentId } },
      select: {
        reference: true,
        status: true,
        revisionOpenUntil: true,
        versions: {
          orderBy: { number: 'asc' },
          select: {
            number: true,
            isLate: true,
            courseVersion: true,
            linkUrl: true,
            note: true,
            createdAt: true,
            files: {
              orderBy: { position: 'asc' },
              select: { file: { select: { id: true, originalName: true, contentType: true, sizeBytes: true, storageKey: true } } },
            },
            review: true,
          },
        },
      },
    });
    if (!submission || submission.versions.length === 0) return null;

    // Who wrote the reviews (names only).
    const reviewerIds = [...new Set(submission.versions.flatMap((version) => (version.review ? [version.review.reviewerId] : [])))];
    const reviewers = reviewerIds.length
      ? await this.prisma.user.findMany({ where: { id: { in: reviewerIds } }, select: { id: true, fullName: true } })
      : [];
    const reviewerName = new Map(reviewers.map((reviewer) => [reviewer.id, reviewer.fullName]));

    const versions = await Promise.all(
      submission.versions.map(async (version) => {
        let feedback: ReturnType<typeof toStudentFeedback> | null = null;
        if (version.review) {
          // The rubric as it was when she answered (the course version recorded on this version).
          const snapshot = await this.published.get(contentId, version.courseVersion).catch(() => null);
          const assignment = snapshot?.weeks.map((week) => week.assignment).find((candidate) => candidate?.id === assignmentId) ?? null;
          feedback = toStudentFeedback(
            version.review,
            reviewerName.get(version.review.reviewerId) ?? 'Your instructor',
            assignment?.rubric ?? null,
            assignment?.rubricVisible ?? false,
          );
        }

        return {
          number: version.number,
          submittedAt: version.createdAt,
          isLate: version.isLate,
          courseVersion: version.courseVersion,
          linkUrl: version.linkUrl,
          note: version.note,
          files: version.files.map(({ file }) => ({
            id: file.id,
            name: file.originalName,
            contentType: file.contentType,
            sizeBytes: file.sizeBytes,
            url: this.files.linkFor(file, viewerId), // made for this person only; works for a few minutes
          })),
          /** The instructor's feedback on this version, or null while it waits for review. */
          feedback,
        };
      }),
    );

    return {
      reference: submission.reference,
      status: submission.status,
      revisionOpenUntil: submission.revisionOpenUntil,
      versions,
    };
  }

  // ----------------------------------------------------------------- helpers

  private async discard(saved: readonly StoredFileView[]): Promise<void> {
    for (const file of saved) {
      try {
        await this.files.remove(file.id);
      } catch {
        // Best effort: a leftover file nobody refers to is harmless and can be swept later.
      }
    }
  }
}