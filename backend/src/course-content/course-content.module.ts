/**
 * course-content.module.ts
 * ---------------------------------------------------------------------------
 * Building a course: its master template, each cohort's own copy, the weeks,
 * lessons and blocks inside them (the draft content), publishing them as numbered
 * versions, going back (restore / discard), each week's assignment and live class,
 * the admin's course catalog, and keeping cohort copies in step with the course template:
 * pulling an update into a copy (preview, then apply to the draft), an admin pushing an update
 * to chosen cohorts, the list of cohorts with an update waiting, and instructors' suggestions
 * for the template (sent from a copy, accepted or declined by an admin).
 *
 * It also owns the two course settings ("instructors publish without admin review" and the
 * weekly admin summary), the optional extras of publishing (notify the students, suggest to the
 * template), and the weekly summary email.
 *
 * It also REGISTERS the ownership rule "who may open / edit a course copy" with
 * the permission framework (deny by default):
 *   - an admin: any template or cohort copy;
 *   - an instructor: only the copy of a cohort assigned to her;
 *   - everyone else: nothing.
 * The rule is checked against the database on EVERY request, never remembered.
 */
import { Module, OnModuleInit } from '@nestjs/common';
import { ContentKind, Role } from '@prisma/client';

import { AuthModule } from '../auth/auth.module';
import { PolicyService } from '../auth/policy/policy.service';
import { SettingsRegistry } from '../platform/settings/settings.registry';
import { PrismaService } from '../prisma/prisma.service';
import { AnnouncementsModule } from '../web/announcements/announcements.module';
import { ContentEditor, ManageResource } from './content-editor.service';
import { COURSE_CONTENT_MANAGE } from './course-content.constants';
import { COURSE_SETTINGS } from './courses.settings';
import { CourseCatalogController } from './course-catalog.controller';
import { CourseCatalogService } from './course-catalog.service';
import { CourseContentController } from './course-content.controller';
import { CourseContentService } from './course-content.service';
import { CoursePlanningController } from './course-planning.controller';
import { CoursePlanningService } from './course-planning.service';
import { CourseRestoreController } from './course-restore.controller';
import { CourseRestoreService } from './course-restore.service';
import { CourseStructureService } from './course-structure.service';
import { CourseVersionsService } from './course-versions.service';
import { LessonBlocksService } from './lesson-blocks.service';
import { PublishExtrasService } from './publish-extras.service';
import { PublishPolicyService } from './publish-policy.service';
import { SuggestionCreditsService } from './suggestion-credits.service';
import { TemplateAvailabilityController } from './template-availability.controller';
import { TemplateAvailabilityService } from './template-availability.service';
import { TemplatePushController } from './template-push.controller';
import { TemplatePushService } from './template-push.service';
import { TemplateSuggestionsAdminController } from './template-suggestions-admin.controller';
import { TemplateSuggestionsController } from './template-suggestions.controller';
import { TemplateSuggestionsService } from './template-suggestions.service';
import { TemplateUpdateController } from './template-update.controller';
import { TemplateUpdateService } from './template-update.service';
import { WeeklySummaryService } from './weekly-summary.service';

@Module({
  imports: [AuthModule, AnnouncementsModule],
  controllers: [
    CourseContentController,
    CourseRestoreController,
    CoursePlanningController,
    CourseCatalogController,
    TemplateUpdateController,
    TemplatePushController,
    TemplateAvailabilityController,
    TemplateSuggestionsController,
    TemplateSuggestionsAdminController,
  ],
  providers: [
    ContentEditor,
    CourseContentService,
    CourseStructureService,
    LessonBlocksService,
    CourseVersionsService,
    CourseRestoreService,
    CoursePlanningService,
    CourseCatalogService,
    TemplateUpdateService,
    TemplatePushService,
    TemplateAvailabilityService,
    TemplateSuggestionsService,
    SuggestionCreditsService,
    PublishPolicyService,
    PublishExtrasService,
    WeeklySummaryService,
  ],
  exports: [ContentEditor, CourseVersionsService],
})
export class CourseContentModule implements OnModuleInit {
  constructor(
    private readonly policy: PolicyService,
    private readonly prisma: PrismaService,
    private readonly settingsRegistry: SettingsRegistry,
  ) {}

  onModuleInit(): void {
    // The two course settings appear in the admin settings screens.
    this.settingsRegistry.register(COURSE_SETTINGS);

    this.policy.register<ManageResource>(COURSE_CONTENT_MANAGE, async (user, resource) => {
      if (user.role === Role.ADMIN) return true;
      if (user.role !== Role.INSTRUCTOR) return false;

      // An instructor works only on a cohort's copy, and only for a cohort assigned to her.
      if (resource.kind !== ContentKind.COHORT_COPY || !resource.cohortId) return false;
      const assignments = await this.prisma.cohortInstructor.count({
        where: { cohortId: resource.cohortId, instructorId: user.id },
      });
      return assignments > 0;
    });
  }
}