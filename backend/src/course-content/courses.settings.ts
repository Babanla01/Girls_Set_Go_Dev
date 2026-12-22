/**
 * courses.settings.ts
 * ---------------------------------------------------------------------------
 * The two admin settings of the course area. They are registered by CourseContentModule when the
 * application starts, so they appear in the admin settings screens like any other setting.
 *
 *   courses.instructors_publish_without_review  (default ON)
 *       ON   an instructor can publish (or restore) her own cohort's course by herself.
 *       OFF  instructors can still edit drafts, but only admins can make a version live.
 *   courses.weekly_admin_summary  (default ON)
 *       ON   `npm run summary:weekly` emails the admins a summary of what instructors published.
 */
import { z } from 'zod';

import { defineSetting } from '../platform/settings/settings.registry';

export const COURSE_SETTING_KEYS = {
  publishWithoutReview: 'courses.instructors_publish_without_review',
  weeklySummary: 'courses.weekly_admin_summary',
} as const;

export const COURSE_SETTINGS = [
  defineSetting<boolean>({
    key: COURSE_SETTING_KEYS.publishWithoutReview,
    group: 'courses',
    label: 'Instructors can publish without admin review',
    description: 'When this is off, instructors can still edit drafts, but only admins can publish or restore a course version.',
    schema: z.boolean(),
    defaultValue: true,
    isPublic: false,
  }),
  defineSetting<boolean>({
    key: COURSE_SETTING_KEYS.weeklySummary,
    group: 'courses',
    label: 'Weekly email summary of instructor course changes',
    description: 'Once a week, email the admins what instructors published and how many template suggestions are waiting.',
    schema: z.boolean(),
    defaultValue: true,
    isPublic: false,
  }),
];
