/**
 * public-forms.controller.ts
 * ---------------------------------------------------------------------------
 * The public forms of the website (no sign-in). Every POST is limited to 8 a visitor address per hour
 * (stricter than the rest of the API) and has a hidden "trap" field for robots.
 *
 *   GET  /api/v1/public/forms/config            the choices for the drop-downs (roles, volunteer roles, tracks ...)
 *   POST /api/v1/public/forms/contact           Contact form
 *   POST /api/v1/public/forms/volunteer         Volunteer form
 *   POST /api/v1/public/forms/partner           Partnership form
 *   POST /api/v1/public/notify-me               "Notify me when applications open"
 *   POST /api/v1/public/notify-me/unsubscribe   { "token": "..." } from the link in the email
 *
 * Every form answers { ok: true, message } whatever happened behind the scenes (a double click, too
 * many tries, an address already on the list), so a form never reveals who has used it.
 */
import { Body, Controller, Get, Header, HttpCode, Post } from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';

import { Public } from '../../auth/decorators/public.decorator';
import { ContactFormDto } from './dto/contact-form.dto';
import { NotifyMeDto } from './dto/notify-me.dto';
import { PartnerFormDto } from './dto/partner-form.dto';
import { UnsubscribeDto } from './dto/unsubscribe.dto';
import { VolunteerFormDto } from './dto/volunteer-form.dto';
import { FORM_RATE_LIMIT } from './form.constants';
import { FormsService } from './forms.service';
import { NotifyMeService } from './notify-me.service';

@Public()
@Controller('public')
export class PublicFormsController {
  constructor(
    private readonly forms: FormsService,
    private readonly notifyMe: NotifyMeService,
  ) {}

  @Get('forms/config')
  @SkipThrottle()
  @Header('Cache-Control', 'public, max-age=300, stale-while-revalidate=600')
  config() {
    return this.forms.config();
  }

  @Post('forms/contact')
  @HttpCode(200)
  @Throttle({ default: FORM_RATE_LIMIT })
  contact(@Body() dto: ContactFormDto) {
    return this.forms.submitContact(dto);
  }

  @Post('forms/volunteer')
  @HttpCode(200)
  @Throttle({ default: FORM_RATE_LIMIT })
  volunteer(@Body() dto: VolunteerFormDto) {
    return this.forms.submitVolunteer(dto);
  }

  @Post('forms/partner')
  @HttpCode(200)
  @Throttle({ default: FORM_RATE_LIMIT })
  partner(@Body() dto: PartnerFormDto) {
    return this.forms.submitPartner(dto);
  }

  @Post('notify-me')
  @HttpCode(200)
  @Throttle({ default: FORM_RATE_LIMIT })
  subscribe(@Body() dto: NotifyMeDto) {
    return this.notifyMe.subscribe(dto);
  }

  @Post('notify-me/unsubscribe')
  @HttpCode(200)
  @Throttle({ default: FORM_RATE_LIMIT })
  unsubscribe(@Body() dto: UnsubscribeDto) {
    return this.notifyMe.unsubscribe(dto.token);
  }
}