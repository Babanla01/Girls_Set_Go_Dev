/**
 * form-settings.definitions.ts
 * ---------------------------------------------------------------------------
 * What an admin can change about the public forms (PATCH /api/v1/admin/settings):
 * the choices in each drop-down, and which inbox receives which message.
 *
 *   Where a message goes (first match wins):
 *     contact form:   forms.contact_routes[<"I am a..." answer>]  ->  forms.inbox_default  ->  site.contact_email
 *     volunteer form: forms.inbox_volunteer  ->  forms.inbox_default  ->  site.contact_email
 *     partner form:   forms.inbox_partner    ->  forms.inbox_default  ->  site.contact_email
 *   With no inbox at all the message is still saved (admins see it in the admin area) and the
 *   sender still gets her copy.
 */
import { z } from 'zod';

import { defineSetting } from '../../platform/settings/settings.registry';

const GROUP = 'forms';
const choice = z.string().trim().min(2).max(60);
const inbox = z.email().max(254).nullable();

export const FORM_SETTING_DEFINITIONS = [
  defineSetting<string[]>({
    key: 'forms.contact_roles',
    group: GROUP,
    label: 'Contact form: "I am a..." choices',
    schema: z.array(choice).min(1).max(12),
    defaultValue: ['Student', 'Parent or guardian', 'Teacher or school', 'Volunteer or mentor', 'Funder or sponsor', 'Media', 'Other'],
    isPublic: false,
  }),
  defineSetting<Record<string, string>>({
    key: 'forms.contact_routes',
    group: GROUP,
    label: 'Contact form: inbox for each "I am a..." choice',
    description: 'Optional. For example {"Parent or guardian": "families@yourdomain.org"}. Choices not listed use the default inbox.',
    schema: z.record(choice, z.email().max(254)),
    defaultValue: {},
    isPublic: false,
  }),
  defineSetting<string | null>({
    key: 'forms.inbox_default',
    group: GROUP,
    label: 'Default inbox for form messages',
    description: 'Empty = the website contact email (site.contact_email).',
    schema: inbox,
    defaultValue: null,
    isPublic: false,
  }),
  defineSetting<string | null>({
    key: 'forms.inbox_volunteer',
    group: GROUP,
    label: 'Inbox for volunteer sign-ups',
    schema: inbox,
    defaultValue: null,
    isPublic: false,
  }),
  defineSetting<string | null>({
    key: 'forms.inbox_partner',
    group: GROUP,
    label: 'Inbox for partnership enquiries',
    schema: inbox,
    defaultValue: null,
    isPublic: false,
  }),
  defineSetting<{ name: string; commitment: string }[]>({
    key: 'forms.volunteer_roles',
    group: GROUP,
    label: 'Volunteer roles (and the time each asks for)',
    description: 'Shown on the volunteer form. "commitment" is a short line such as "About 2 hours a month".',
    schema: z.array(z.strictObject({ name: choice, commitment: z.string().trim().max(120) })).min(1).max(12),
    defaultValue: [
      { name: 'Mentor', commitment: '' },
      { name: 'Workshop educator', commitment: '' },
      { name: 'Project reviewer', commitment: '' },
      { name: 'Career speaker', commitment: '' },
    ],
    isPublic: false,
  }),
  defineSetting<string[]>({
    key: 'forms.partner_types',
    group: GROUP,
    label: 'Partnership form: "who you are" choices',
    schema: z.array(choice).min(1).max(12),
    defaultValue: ['Schools and community groups', 'Companies', 'Funders and sponsors'],
    isPublic: false,
  }),
  defineSetting<string[]>({
    key: 'forms.notify_me_roles',
    group: GROUP,
    label: 'Notify-me form: "I am a..." choices',
    schema: z.array(choice).min(1).max(12),
    defaultValue: ['Student', 'Parent or guardian', 'Teacher or educator', 'Other'],
    isPublic: false,
  }),
];