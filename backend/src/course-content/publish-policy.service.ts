/**
 * publish-policy.service.ts
 * ---------------------------------------------------------------------------
 * "May this person make a course version LIVE right now?"
 *
 * Admins always may. An instructor may unless an admin switched off the setting
 * "Instructors can publish without admin review" - then she can still edit drafts, discard changes,
 * pull template updates and send suggestions, but publishing and restoring (both make a version
 * live for students) are for admins only.
 *
 * The setting is read on every request, so turning it off takes effect at once.
 */
import { ForbiddenException, Injectable } from '@nestjs/common';
import { Role } from '@prisma/client';

import type { AuthenticatedUser } from '../auth/auth.types';
import { SettingsService } from '../platform/settings/settings.service';
import { COURSE_SETTING_KEYS } from './courses.settings';

export const PUBLISH_NEEDS_ADMIN_MESSAGE =
  'An admin needs to publish this course. Your changes are saved as a draft, so ask an admin to review and publish them.';

@Injectable()
export class PublishPolicyService {
  constructor(private readonly settings: SettingsService) {}

  /** Throws a plain 403 when this person may not make a version live. */
  async assertMayPublish(user: AuthenticatedUser): Promise<void> {
    if (user.role === Role.ADMIN) return;
    const allowed = await this.settings.getValue<boolean>(COURSE_SETTING_KEYS.publishWithoutReview);
    if (!allowed) throw new ForbiddenException(PUBLISH_NEEDS_ADMIN_MESSAGE);
  }
}
