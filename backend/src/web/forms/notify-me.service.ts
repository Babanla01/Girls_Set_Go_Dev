/**
 * notify-me.service.ts
 * ---------------------------------------------------------------------------
 * The "Notify me when applications open" list.
 *
 *  - SUBSCRIBE (public): saves the address with her "I am a..." answer and track interest, and
 *    queues a confirmation email with an unsubscribe link. Someone already on the list gets the
 *    same "thank you" and no second email, so the form never reveals who is subscribed.
 *  - UNSUBSCRIBE (public): the signed link in each email switches that one address off.
 *  - ADMIN: see the list and its counts, download it as a spreadsheet, email everyone that
 *    applications are open (only while applications ARE open, and only after a confirmation),
 *    and delete an address entirely (a privacy request).
 *  - A person who is under 18 ticks "my parent or guardian knows"; the answer is kept with the sign-up.
 * Every email is queued through the learning portal's outbox, with an unsubscribe link.
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FormNotifyMeStatus, Prisma, TrackStatus } from '@prisma/client';

import type { AuthenticatedUser, RequestContext } from '../../auth/auth.types';
import { AuditService } from '../../common/audit/audit.service';
import { OutboxService } from '../../common/outbox/outbox.service';
import { buildPage, toSkipTake } from '../../common/pagination/pagination';
import type { Env } from '../../config/env.validation';
import { SettingsService } from '../../platform/settings/settings.service';
import { PrismaService } from '../../prisma/prisma.service';
import { toCsv } from './csv';
import type { ListSignupsQuery } from './dto/list-signups.query';
import type { NotifyMeDto } from './dto/notify-me.dto';
import type { NotifyOpeningDto } from './dto/notify-opening.dto';
import { APPLY_PATH, NOT_SURE_YET, UNSUBSCRIBE_PATH } from './form.constants';
import { NotifyMeTokenService } from './notify-me-token.service';
import { escapeLike } from '../../common/search/escape-like';

const ENTITY = 'notify_me';
const BATCH = 200;
/** A person who just signed up is not emailed a second confirmation within this many minutes. */
const RESEND_GUARD_MINUTES = 5;

export const NOTIFY_ME_THANKS = {
  ok: true as const,
  message: "Thank you! You're on the list. We'll email you when applications open.",
};

type SignupRow = Prisma.FormNotifyMeSignupGetPayload<{ select: typeof signupSelect }>;

const signupSelect = {
  id: true,
  email: true,
  roleLabel: true,
  interestedIn: true,
  guardianKnows: true,
  status: true,
  subscribedAt: true,
  unsubscribedAt: true,
  lastNotifiedAt: true,
} satisfies Prisma.FormNotifyMeSignupSelect;

const toView = (row: SignupRow) => ({
  id: row.id,
  email: row.email,
  role: row.roleLabel,
  interestedIn: row.interestedIn,
  guardianKnows: row.guardianKnows,
  status: row.status,
  subscribedAt: row.subscribedAt,
  unsubscribedAt: row.unsubscribedAt,
  lastNotifiedAt: row.lastNotifiedAt,
});

@Injectable()
export class NotifyMeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly tokens: NotifyMeTokenService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  // ------------------------------------------------------------------- public

  async subscribe(dto: NotifyMeDto) {
    if (dto.companyWebsite && dto.companyWebsite.trim() !== '') return NOTIFY_ME_THANKS; // a robot filled the hidden field

    const roles = await this.settings.getValue<string[]>('forms.notify_me_roles');
    if (!roles.includes(dto.role)) throw new BadRequestException('Please choose one of the listed options for "I am a...".');

    const tracks = await this.prisma.track.findMany({ where: { status: TrackStatus.ACTIVE }, select: { name: true } });
    if (dto.interestedIn !== NOT_SURE_YET && !tracks.some((track) => track.name === dto.interestedIn)) {
      throw new BadRequestException('Please choose one of the listed options for "Interested in".');
    }

    const existing = await this.prisma.formNotifyMeSignup.findUnique({ where: { email: dto.email }, select: { id: true, status: true, updatedAt: true } });
    if (existing?.status === FormNotifyMeStatus.SUBSCRIBED) return NOTIFY_ME_THANKS; // already on the list: nothing more to do
    if (existing && Date.now() - existing.updatedAt.getTime() < RESEND_GUARD_MINUTES * 60_000) return NOTIFY_ME_THANKS;

    await this.prisma.$transaction(async (tx) => {
      const data = { roleLabel: dto.role, interestedIn: dto.interestedIn, guardianKnows: dto.guardianKnows ?? false };
      const row = existing
        ? await tx.formNotifyMeSignup.update({
            where: { id: existing.id },
            data: { ...data, status: FormNotifyMeStatus.SUBSCRIBED, subscribedAt: new Date(), unsubscribedAt: null, lastNotifiedAt: null },
            select: { id: true },
          })
        : await tx.formNotifyMeSignup.create({ data: { email: dto.email, ...data }, select: { id: true } });

      await this.outbox.enqueue(
        {
          toEmail: dto.email,
          template: 'notify-me-confirmation',
          payload: { unsubscribeUrl: this.unsubscribeUrl(row.id) },
          entityType: 'notify_me_signup',
          entityId: row.id,
        },
        tx,
      );
    });
    return NOTIFY_ME_THANKS;
  }

  /** Switches one address off, using the signed link from an email. Doing it twice is harmless. */
  async unsubscribe(token: string) {
    const id = this.tokens.verify(token);
    if (!id) throw new BadRequestException('This unsubscribe link is not valid.');

    await this.prisma.formNotifyMeSignup.updateMany({
      where: { id, status: FormNotifyMeStatus.SUBSCRIBED },
      data: { status: FormNotifyMeStatus.UNSUBSCRIBED, unsubscribedAt: new Date() },
    });
    return { ok: true as const, message: 'You have been unsubscribed. We will not email you again.' };
  }

  // -------------------------------------------------------------------- admin

  async list(query: ListSignupsQuery) {
    const where: Prisma.FormNotifyMeSignupWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.search ? { email: { contains: escapeLike(query.search) } } : {}),
    };
    const [total, rows, subscribed, unsubscribed] = await Promise.all([
      this.prisma.formNotifyMeSignup.count({ where }),
      this.prisma.formNotifyMeSignup.findMany({ where, orderBy: [{ subscribedAt: 'desc' }, { id: 'asc' }], ...toSkipTake(query), select: signupSelect }),
      this.prisma.formNotifyMeSignup.count({ where: { status: FormNotifyMeStatus.SUBSCRIBED } }),
      this.prisma.formNotifyMeSignup.count({ where: { status: FormNotifyMeStatus.UNSUBSCRIBED } }),
    ]);
    return { ...buildPage(rows.map(toView), total, query), summary: { subscribed, unsubscribed, total: subscribed + unsubscribed } };
  }

  /** The whole list as a spreadsheet file (CSV). Cells are made safe against spreadsheet formulas. */
  async exportCsv(admin: AuthenticatedUser, context: RequestContext): Promise<string> {
    const rows = await this.prisma.formNotifyMeSignup.findMany({ orderBy: [{ subscribedAt: 'asc' }, { id: 'asc' }], take: 100_000, select: signupSelect });
    await this.audit.record(
      { actorId: admin.id, action: 'notify_me.exported', entityType: ENTITY, metadata: { count: rows.length }, ipAddress: context.ipAddress },
    );

    return toCsv([
      ['Email', 'I am a', 'Interested in', 'Parent or guardian knows', 'Status', 'Subscribed on', 'Unsubscribed on', 'Last emailed'],
      ...rows.map((row) => [row.email, row.roleLabel, row.interestedIn, row.guardianKnows ? 'yes' : 'no', row.status, row.subscribedAt, row.unsubscribedAt, row.lastNotifiedAt]),
    ]);
  }

  /**
   * Emails everyone who is still subscribed that applications are open. Only while applications ARE
   * open (the website setting), and only with "confirm": true. By default people who were already told
   * are skipped; "renotify": true emails everyone again. Returns how many emails were queued.
   */
  async notifyOpening(admin: AuthenticatedUser, dto: NotifyOpeningDto, context: RequestContext) {
    if (!(await this.settings.getValue<boolean>('site.applications_open'))) {
      throw new ConflictException('Applications are closed right now. Open them in the website settings first.');
    }
    const nextCohortStart = (await this.settings.getValue<string | null>('site.next_cohort_start')) ?? '';

    let queued = 0;
    let lastId: string | null = null;
    for (;;) {
      const batch: { id: string; email: string }[] = await this.prisma.formNotifyMeSignup.findMany({
        where: {
          status: FormNotifyMeStatus.SUBSCRIBED,
          ...(dto.renotify ? {} : { lastNotifiedAt: null }),
          ...(lastId ? { id: { gt: lastId } } : {}), // the first batch starts from the beginning
        },
        orderBy: { id: 'asc' },
        take: BATCH,
        select: { id: true, email: true },
      });
      if (batch.length === 0) break;

      await this.prisma.$transaction(async (tx) => {
        for (const person of batch) {
          await this.outbox.enqueue(
            {
              toEmail: person.email,
              template: 'applications-open',
              payload: { applyUrl: this.siteUrl(APPLY_PATH), unsubscribeUrl: this.unsubscribeUrl(person.id), nextCohortStart },
              entityType: 'notify_me_signup',
              entityId: person.id,
            },
            tx,
          );
        }
        await tx.formNotifyMeSignup.updateMany({ where: { id: { in: batch.map((person) => person.id) } }, data: { lastNotifiedAt: new Date() } });
      });

      queued += batch.length;
      lastId = batch[batch.length - 1].id;
    }

    await this.audit.record({ actorId: admin.id, action: 'notify_me.opening_queued', entityType: ENTITY, metadata: { queued, renotify: dto.renotify ?? false }, ipAddress: context.ipAddress });
    return { queued };
  }

  /** Deletes an address completely (a privacy request). */
  async remove(admin: AuthenticatedUser, id: string, context: RequestContext): Promise<void> {
    const result = await this.prisma.formNotifyMeSignup.deleteMany({ where: { id } });
    if (result.count === 0) throw new NotFoundException('Sign-up not found.');
    await this.audit.record({ actorId: admin.id, action: 'notify_me.deleted', entityType: ENTITY, entityId: id, ipAddress: context.ipAddress });
  }

  // ----------------------------------------------------------------- helpers

  private siteUrl(path: string): string {
    return `${this.config.get('APP_URL', { infer: true }).replace(/\/+$/, '')}${path}`;
  }

  private unsubscribeUrl(signupId: string): string {
    return `${this.siteUrl(UNSUBSCRIBE_PATH)}?token=${encodeURIComponent(this.tokens.create(signupId))}`;
  }
}