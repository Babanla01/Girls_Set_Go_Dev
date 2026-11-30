/**
 * forms.service.ts
 * ---------------------------------------------------------------------------
 * The public Contact, Volunteer and Partnership forms.
 *
 * What happens to a message:
 *   1. Robots are caught by a hidden "trap" field (companyWebsite): if it is filled in, the
 *      request gets the normal "thank you" and nothing else happens.
 *   2. The choices (role, partner type ...) must be among the ones an admin configured.
 *   3. Text must be plain: no HTML, no hidden characters.
 *   4. A double click (the same message again within 10 minutes) and a flood from one address
 *      (more than 3 an hour) are quietly ignored, with the normal "thank you", so nobody can use
 *      the form to bombard one inbox or to find out which addresses exist.
 *   5. The message is SAVED for the admin area, and - in the same database transaction - two
 *      emails are queued: the team copy (to the right inbox, see form-settings.definitions.ts)
 *      and a copy for the sender. If the message is not saved, no email is queued, and the other
 *      way round.
 * The visitor always gets the same answer, so the form reveals nothing about the system.
 */
import { BadRequestException, Injectable } from '@nestjs/common';
import { FormSubmissionType, Prisma, TrackStatus } from '@prisma/client';
import { createHash } from 'node:crypto';

import { OutboxService } from '../../common/outbox/outbox.service';
import { SettingsService } from '../../platform/settings/settings.service';
import { PrismaService } from '../../prisma/prisma.service';
import type { ContactFormDto } from './dto/contact-form.dto';
import type { PartnerFormDto } from './dto/partner-form.dto';
import type { VolunteerFormDto } from './dto/volunteer-form.dto';
import {
  DUPLICATE_WINDOW_MINUTES,
  MAX_SUBMISSIONS_PER_EMAIL_PER_HOUR,
  NOT_SURE_YET,
  REPLY_TIME_TEXT,
  typedTextProblem,
} from './form.constants';

interface Prepared {
  type: FormSubmissionType;
  /** "Contact message", "Volunteer sign-up" ... used in the emails. */
  formLabel: string;
  honeypot?: string;
  firstName: string;
  senderName: string;
  email: string;
  /** Short "Label: value" lines for the emails. */
  fields: { label: string; value: string }[];
  /** The free text of the message (may be empty). */
  message: string;
  /** Every typed value, to check for HTML and hidden characters. */
  texts: { label: string; value: string; multiline: boolean }[];
  inbox: string | null;
  /** Exactly what is saved for the admin area. */
  payload: Record<string, unknown>;
}

const oneLine = (value: string) => value.replace(/\s+/g, ' ').trim();

export const FORM_THANKS = {
  ok: true as const,
  message: `Thank you! Your message is on its way. We reply within ${REPLY_TIME_TEXT}.`,
  repliesWithin: REPLY_TIME_TEXT,
};

@Injectable()
export class FormsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    private readonly settings: SettingsService,
  ) {}

  // ------------------------------------------------------------------- config

  /** The choices the website shows in its forms. */
  async config() {
    const [contactRoles, volunteerRoles, partnerTypes, notifyMeRoles, tracks] = await Promise.all([
      this.settings.getValue<string[]>('forms.contact_roles'),
      this.settings.getValue<{ name: string; commitment: string }[]>('forms.volunteer_roles'),
      this.settings.getValue<string[]>('forms.partner_types'),
      this.settings.getValue<string[]>('forms.notify_me_roles'),
      this.prisma.track.findMany({ where: { status: TrackStatus.ACTIVE }, orderBy: { name: 'asc' }, select: { name: true } }),
    ]);

    return {
      contact: { roles: contactRoles, messageMaxLength: 2000 },
      volunteer: { roles: volunteerRoles },
      partner: { types: partnerTypes },
      notifyMe: { roles: notifyMeRoles, interests: [...tracks.map((track) => track.name), NOT_SURE_YET] },
      repliesWithin: REPLY_TIME_TEXT,
    };
  }

  // ------------------------------------------------------------------ the forms

  async submitContact(dto: ContactFormDto) {
    const roles = await this.settings.getValue<string[]>('forms.contact_roles');
    this.requireChoice('"I am a..."', dto.role, roles);

    const routes = await this.settings.getValue<Record<string, string>>('forms.contact_routes');
    return this.process({
      type: FormSubmissionType.CONTACT,
      formLabel: 'Contact message',
      honeypot: dto.companyWebsite,
      firstName: dto.firstName,
      senderName: `${dto.firstName} ${dto.lastName}`,
      email: dto.email,
      fields: [{ label: 'I am a', value: dto.role }, ...(dto.phone ? [{ label: 'Phone', value: dto.phone }] : [])],
      message: dto.message,
      texts: [
        { label: 'First name', value: dto.firstName, multiline: false },
        { label: 'Last name', value: dto.lastName, multiline: false },
        { label: 'Message', value: dto.message, multiline: true },
      ],
      inbox: routes[dto.role] ?? (await this.defaultInbox()),
      payload: { firstName: dto.firstName, lastName: dto.lastName, phone: dto.phone ?? null, role: dto.role, message: dto.message },
    });
  }

  async submitVolunteer(dto: VolunteerFormDto) {
    const roles = (await this.settings.getValue<{ name: string }[]>('forms.volunteer_roles')).map((role) => role.name);
    this.requireChoice('Volunteer role', dto.role, roles);

    const parts = [
      dto.experience ? `Experience: ${dto.experience}` : '',
      dto.availability ? `Availability: ${dto.availability}` : '',
      dto.message ? `Anything else: ${dto.message}` : '',
    ].filter(Boolean);

    return this.process({
      type: FormSubmissionType.VOLUNTEER,
      formLabel: 'Volunteer sign-up',
      honeypot: dto.companyWebsite,
      firstName: dto.firstName,
      senderName: `${dto.firstName} ${dto.lastName}`,
      email: dto.email,
      fields: [{ label: 'Role', value: dto.role }, ...(dto.phone ? [{ label: 'Phone', value: dto.phone }] : [])],
      message: parts.join('\n\n'),
      texts: [
        { label: 'First name', value: dto.firstName, multiline: false },
        { label: 'Last name', value: dto.lastName, multiline: false },
        { label: 'Experience', value: dto.experience ?? '', multiline: true },
        { label: 'Availability', value: dto.availability ?? '', multiline: true },
        { label: 'Message', value: dto.message ?? '', multiline: true },
      ],
      inbox: (await this.settings.getValue<string | null>('forms.inbox_volunteer')) ?? (await this.defaultInbox()),
      payload: {
        firstName: dto.firstName,
        lastName: dto.lastName,
        phone: dto.phone ?? null,
        role: dto.role,
        experience: dto.experience ?? null,
        availability: dto.availability ?? null,
        message: dto.message ?? null,
      },
    });
  }

  async submitPartner(dto: PartnerFormDto) {
    const types = await this.settings.getValue<string[]>('forms.partner_types');
    this.requireChoice('Who you are', dto.whoYouAre, types);

    return this.process({
      type: FormSubmissionType.PARTNER,
      formLabel: 'Partnership enquiry',
      honeypot: dto.companyWebsite,
      firstName: dto.name.split(' ')[0],
      senderName: dto.name,
      email: dto.email,
      fields: [
        { label: 'Organisation', value: dto.organisation },
        { label: 'Who they are', value: dto.whoYouAre },
        { label: 'How they would like to help', value: dto.howHelp },
      ],
      message: dto.message,
      texts: [
        { label: 'Name', value: dto.name, multiline: false },
        { label: 'Organisation', value: dto.organisation, multiline: false },
        { label: 'How you would like to help', value: dto.howHelp, multiline: false },
        { label: 'Your idea', value: dto.message, multiline: true },
      ],
      inbox: (await this.settings.getValue<string | null>('forms.inbox_partner')) ?? (await this.defaultInbox()),
      payload: { name: dto.name, organisation: dto.organisation, whoYouAre: dto.whoYouAre, howHelp: dto.howHelp, message: dto.message },
    });
  }

  // ------------------------------------------------------------------- the core

  private async process(form: Prepared) {
    // 1) A robot filled in the hidden trap field: say thank you and do nothing.
    if (form.honeypot && form.honeypot.trim() !== '') return FORM_THANKS;

    // 2) Plain text only.
    for (const text of form.texts) {
      const problem = typedTextProblem(text.label, text.value, text.multiline);
      if (problem) throw new BadRequestException(problem);
    }

    // 3) A double click, or too many from one address: quietly ignored.
    const hash = createHash('sha256').update(`${form.type}|${form.email}|${oneLine(form.message).toLowerCase()}`).digest('hex');
    const duplicate = await this.prisma.formSubmission.findFirst({
      where: { contentHash: hash, createdAt: { gte: new Date(Date.now() - DUPLICATE_WINDOW_MINUTES * 60_000) } },
      select: { id: true },
    });
    if (duplicate) return FORM_THANKS;

    const fromSender = await this.prisma.formSubmission.count({
      where: { senderEmail: form.email, createdAt: { gte: new Date(Date.now() - 60 * 60_000) } },
    });
    if (fromSender >= MAX_SUBMISSIONS_PER_EMAIL_PER_HOUR) return FORM_THANKS;

    // 4) Save it, and queue the two emails, together.
    await this.prisma.$transaction(async (tx) => {
      const saved = await tx.formSubmission.create({
        data: {
          type: form.type,
          senderName: form.senderName,
          senderEmail: form.email,
          payload: form.payload as Prisma.InputJsonObject,
          summary: oneLine(form.message || form.fields.map((field) => field.value).join(' · ')).slice(0, 200),
          routedTo: form.inbox,
          contentHash: hash,
        },
        select: { id: true },
      });

      const link = { entityType: 'form_submission', entityId: saved.id };
      if (form.inbox) {
        await this.outbox.enqueue(
          {
            toEmail: form.inbox,
            template: 'form-submission-team',
            payload: { formLabel: form.formLabel, senderName: form.senderName, senderEmail: form.email, fields: form.fields, message: form.message },
            ...link,
          },
          tx,
        );
      }
      await this.outbox.enqueue(
        {
          toEmail: form.email,
          template: 'form-submission-copy',
          payload: { formLabel: form.formLabel, firstName: form.firstName, fields: form.fields, message: form.message },
          ...link,
        },
        tx,
      );
    });

    return FORM_THANKS;
  }

  // ----------------------------------------------------------------- helpers

  private requireChoice(label: string, value: string, allowed: string[]): void {
    if (!allowed.includes(value)) throw new BadRequestException(`Please choose one of the listed options for ${label}.`);
  }

  /** The inbox used when no more specific one is set: forms.inbox_default, else the website contact email. */
  private async defaultInbox(): Promise<string | null> {
    return (await this.settings.getValue<string | null>('forms.inbox_default')) ?? (await this.settings.getValue<string | null>('site.contact_email'));
  }
}