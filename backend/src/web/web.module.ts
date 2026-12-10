/**
 * web.module.ts
 * ---------------------------------------------------------------------------
 * Everything on the WEBSITE side of the product, in one place:
 *   cms            the website editor (site settings, pictures, people, pages, videos, banners)
 *   announcements  short updates from admins and instructors to a cohort, a track or all cohorts
 *   forms          the public Contact / Volunteer / Partner forms and the notify-me list
 *   shop           the shop: catalog, stock ledger, (later) checkout and orders
 *
 * app.module.ts imports THIS module once, so adding a new website feature never
 * means editing the app's main module again.
 */
import { Module } from '@nestjs/common';

import { AnnouncementsModule } from './announcements/announcements.module';
import { CmsModule } from './cms/cms.module';
import { FormsModule } from './forms/forms.module';
import { ShopModule } from './shop/shop.module';

@Module({
  imports: [CmsModule, AnnouncementsModule, FormsModule, ShopModule],
})
export class WebModule {}