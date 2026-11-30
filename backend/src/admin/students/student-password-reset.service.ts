/**
 * student-password-reset.service.ts
 * ---------------------------------------------------------------------------
 * An admin sends a student the normal "reset your password" email.
 *
 *  - The student gets the usual one-time link at HER OWN email address. The admin never sees
 *    the link or the new password, so the admin cannot sign in as her.
 *  - Only for an ACTIVE student account (a suspended or still-invited account cannot use it).
 *  - The request is written to the audit log (who asked, for which student).
 */
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AccountStatus, Role } from '@prisma/client';

import type { AuthenticatedUser, RequestContext } from '../../auth/auth.types';
import { AuthService } from '../../auth/auth.service';
import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';

@Injectable()
export class StudentPasswordResetService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
  ) {}

  async send(admin: AuthenticatedUser, studentId: string, context: RequestContext) {
    const student = await this.prisma.user.findFirst({
      where: { id: studentId, role: Role.STUDENT },
      select: { id: true, email: true, status: true },
    });
    if (!student) throw new NotFoundException('Student not found.');
    if (student.status !== AccountStatus.ACTIVE) {
      throw new ConflictException('A password reset link can only be sent to an active account.');
    }

    await this.auth.requestPasswordReset(student.email, context);

    await this.audit.record({
      actorId: admin.id,
      action: 'admin.student_password_reset_requested',
      entityType: 'user',
      entityId: student.id,
      ipAddress: context.ipAddress,
    });

    return { sent: true as const, message: 'A password reset link was emailed to the student. It works once and expires soon.' };
  }
}
