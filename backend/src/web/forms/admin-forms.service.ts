/**
 * admin-forms.service.ts
 * ---------------------------------------------------------------------------
 * The admin's view of the messages sent through the Contact, Volunteer and Partner forms.
 * Personal data: only admins ever see it, and it is never written to a log.
 *
 *   status NEW        nobody has looked yet
 *          READ       seen
 *          ARCHIVED   dealt with
 * An admin may delete a message (a privacy request); this is audited without its content.
 */
import { Injectable, NotFoundException } from '@nestjs/common';
import { FormSubmissionStatus, FormSubmissionType, Prisma } from '@prisma/client';

import type { AuthenticatedUser, RequestContext } from '../../auth/auth.types';
import { AuditService } from '../../common/audit/audit.service';
import { buildPage, toSkipTake } from '../../common/pagination/pagination';
import { PrismaService } from '../../prisma/prisma.service';
import type { ListSubmissionsQuery } from './dto/list-submissions.query';
import { escapeLike } from '../../common/search/escape-like';

const ENTITY = 'form_submission';

const listSelect = {
  id: true,
  type: true,
  status: true,
  senderName: true,
  senderEmail: true,
  summary: true,
  routedTo: true,
  handledAt: true,
  createdAt: true,
} satisfies Prisma.FormSubmissionSelect;

@Injectable()
export class AdminFormsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(query: ListSubmissionsQuery) {
    const where: Prisma.FormSubmissionWhereInput = {
      ...(query.type ? { type: query.type } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.search
        ? {
            OR: [
              { senderName: { contains: escapeLike(query.search), mode: 'insensitive' } },
              { senderEmail: { contains: escapeLike(query.search.toLowerCase()) } },
              { summary: { contains: escapeLike(query.search), mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [total, rows, unread] = await Promise.all([
      this.prisma.formSubmission.count({ where }),
      this.prisma.formSubmission.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], ...toSkipTake(query), select: listSelect }),
      this.prisma.formSubmission.groupBy({ by: ['type'], where: { status: FormSubmissionStatus.NEW }, _count: { _all: true } }),
    ]);

    const newByType = Object.fromEntries(Object.values(FormSubmissionType).map((type) => [type, 0])) as Record<FormSubmissionType, number>;
    for (const group of unread) newByType[group.type] = group._count._all;

    return {
      ...buildPage(rows, total, query),
      /** How many are still NEW, in total and per form (for the badge on the admin menu). */
      newCount: { total: Object.values(newByType).reduce((sum, n) => sum + n, 0), ...newByType },
    };
  }

  async getOne(id: string) {
    const row = await this.prisma.formSubmission.findUnique({
      where: { id },
      select: { ...listSelect, payload: true, handledBy: { select: { id: true, fullName: true } } },
    });
    if (!row) throw new NotFoundException('Message not found.');
    return { submission: row };
  }

  async updateStatus(admin: AuthenticatedUser, id: string, status: FormSubmissionStatus, context: RequestContext) {
    const current = await this.prisma.formSubmission.findUnique({ where: { id }, select: { status: true } });
    if (!current) throw new NotFoundException('Message not found.');

    if (current.status !== status) {
      await this.prisma.$transaction(async (tx) => {
        await tx.formSubmission.update({
          where: { id },
          data: status === FormSubmissionStatus.NEW ? { status, handledById: null, handledAt: null } : { status, handledById: admin.id, handledAt: new Date() },
        });
        await this.audit.record(
          { actorId: admin.id, action: 'form.status_changed', entityType: ENTITY, entityId: id, previousValue: { status: current.status }, newValue: { status }, ipAddress: context.ipAddress },
          tx,
        );
      });
    }
    return this.getOne(id);
  }

  /** Deletes a message completely. The audit entry records only that it happened. */
  async remove(admin: AuthenticatedUser, id: string, context: RequestContext): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const row = await tx.formSubmission.findUnique({ where: { id }, select: { type: true } });
      if (!row) throw new NotFoundException('Message not found.');
      await tx.formSubmission.delete({ where: { id } });
      await this.audit.record({ actorId: admin.id, action: 'form.deleted', entityType: ENTITY, entityId: id, metadata: { type: row.type }, ipAddress: context.ipAddress }, tx);
    });
  }
}