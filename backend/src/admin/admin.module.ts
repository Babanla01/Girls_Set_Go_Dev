/**
 * admin.module.ts
 * ---------------------------------------------------------------------------
 * Everything an administrator does through the API lives under this module.
 * So far: instructors, the audit log, tracks, courses, cohorts, student
 * applications and students (list, detail, edit, suspend, withdraw, move).
 * Later batches add announcements here.
 */
import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module';
import { ApplicationsController } from './applications/applications.controller';
import { ApplicationsService } from './applications/applications.service';
import { AuditLogsController } from './audit-logs/audit-logs.controller';
import { AuditLogsService } from './audit-logs/audit-logs.service';
import { CohortsController } from './cohorts/cohorts.controller';
import { CohortsService } from './cohorts/cohorts.service';
import { CoursesController } from './courses/courses.controller';
import { CoursesService } from './courses/courses.service';
import { AdminDashboardController } from './dashboard/admin-dashboard.controller';
import { AdminDashboardService } from './dashboard/admin-dashboard.service';
import { InstructorsController } from './instructors/instructors.controller';
import { InstructorsService } from './instructors/instructors.service';
import { StudentManagementService } from './students/student-management.service';
import { StudentPasswordController } from './students/student-password.controller';
import { StudentPasswordResetService } from './students/student-password-reset.service';
import { StudentsExportController } from './students/students-export.controller';
import { StudentsExportService } from './students/students-export.service';
import { AdminStudentsController } from './students/students.controller';
import { AdminStudentsService } from './students/students.service';
import { TracksController } from './tracks/tracks.controller';
import { TracksService } from './tracks/tracks.service';

@Module({
  imports: [AuthModule],
  controllers: [
    InstructorsController,
    AuditLogsController,
    TracksController,
    CoursesController,
    CohortsController,
    ApplicationsController,
    // The export controller comes BEFORE the one with "students/:id", so "export" is never read as an id.
    StudentsExportController,
    AdminStudentsController,
    StudentPasswordController,
    AdminDashboardController,
  ],
  providers: [
    InstructorsService,
    AuditLogsService,
    TracksService,
    CoursesService,
    CohortsService,
    ApplicationsService,
    AdminStudentsService,
    StudentsExportService,
    StudentPasswordResetService,
    AdminDashboardService,
    StudentManagementService,
  ],
})
export class AdminModule {}