/**
 * forms.module.ts
 * ---------------------------------------------------------------------------
 * The public forms of the website: Contact, Volunteer, Partnership, and the
 * "Notify me when applications open" list - with the admin screens for them.
 * Their emails go through the learning portal's outbox; their wording lives in
 * src/web/email/web-email.templates.ts.
 */
import { Module, OnModuleInit } from '@nestjs/common';

import { SettingsRegistry } from '../../platform/settings/settings.registry';
import { AdminFormsController } from './admin-forms.controller';
import { AdminFormsService } from './admin-forms.service';
import { AdminNotifyMeController } from './admin-notify-me.controller';
import { FORM_SETTING_DEFINITIONS } from './form-settings.definitions';
import { FormsService } from './forms.service';
import { NotifyMeService } from './notify-me.service';
import { NotifyMeTokenService } from './notify-me-token.service';
import { PublicFormsController } from './public-forms.controller';

@Module({
  controllers: [PublicFormsController, AdminFormsController, AdminNotifyMeController],
  providers: [FormsService, NotifyMeService, NotifyMeTokenService, AdminFormsService],
  exports: [FormsService, NotifyMeService],
})
export class FormsModule implements OnModuleInit {
  constructor(private readonly settings: SettingsRegistry) {}

  onModuleInit(): void {
    this.settings.register(FORM_SETTING_DEFINITIONS);
  }
}