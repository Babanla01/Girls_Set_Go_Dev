/**
 * admin-categories.controller.ts
 * ---------------------------------------------------------------------------
 * Admin-only shop categories (class-level @Roles(ADMIN)).
 *
 *   GET    /api/v1/admin/shop/categories        all categories with their product counts
 *   POST   /api/v1/admin/shop/categories        new category
 *   PATCH  /api/v1/admin/shop/categories/:id    rename / reorder
 *   DELETE /api/v1/admin/shop/categories/:id    delete one with no products
 */
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Req } from '@nestjs/common';
import { Role } from '@prisma/client';
import type { Request } from 'express';

import { AuthenticatedUser, getRequestContext } from '../../auth/auth.types';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { Roles } from '../../auth/decorators/roles.decorator';
import { CategoriesService } from './categories.service';
import { CreateCategoryDto, UpdateCategoryDto } from './dto/category.dto';

@Roles(Role.ADMIN)
@Controller('admin/shop/categories')
export class AdminCategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get()
  list() {
    return this.categories.list();
  }

  @Post()
  create(@CurrentUser() admin: AuthenticatedUser, @Body() dto: CreateCategoryDto, @Req() req: Request) {
    return this.categories.create(admin, dto, getRequestContext(req));
  }

  @Patch(':id')
  update(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: UpdateCategoryDto, @Req() req: Request) {
    return this.categories.update(admin, id, dto, getRequestContext(req));
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@CurrentUser() admin: AuthenticatedUser, @Param('id', new ParseUUIDPipe()) id: string, @Req() req: Request): Promise<void> {
    await this.categories.remove(admin, id, getRequestContext(req));
  }
}