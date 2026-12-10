/**
 * categories.service.ts
 * ---------------------------------------------------------------------------
 * The shop's product categories (Course kits, Robotics kits ...). Six are created by the migration;
 * admins can add, rename and reorder them. A category that still has products cannot be deleted.
 * The address word (slug) is made once from the name and never changes, so links never break.
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import type { AuthenticatedUser, RequestContext } from '../../auth/auth.types';
import { AuditService } from '../../common/audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { slugify } from '../cms/media/media.constants';
import type { CreateCategoryDto, UpdateCategoryDto } from './dto/category.dto';

const ENTITY = 'shop_category';
const select = { id: true, name: true, slug: true, displayOrder: true, _count: { select: { products: true } } } satisfies Prisma.ShopCategorySelect;
type Row = Prisma.ShopCategoryGetPayload<{ select: typeof select }>;
const view = (row: Row) => ({ id: row.id, name: row.name, slug: row.slug, displayOrder: row.displayOrder, productCount: row._count.products });

@Injectable()
export class CategoriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list() {
    const rows = await this.prisma.shopCategory.findMany({ orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }], select });
    return { categories: rows.map(view) };
  }

  async create(admin: AuthenticatedUser, dto: CreateCategoryDto, context: RequestContext) {
    const base = slugify(dto.name);
    if (!base) throw new BadRequestException('Please use letters or numbers in the name.');

    const row = await this.prisma.$transaction(async (tx) => {
      const taken = new Set((await tx.shopCategory.findMany({ where: { slug: { startsWith: base } }, select: { slug: true } })).map((c) => c.slug));
      let slug = base;
      for (let n = 2; taken.has(slug); n += 1) slug = `${base}-${n}`;

      const last = await tx.shopCategory.aggregate({ _max: { displayOrder: true } });
      const created = await tx.shopCategory.create({ data: { name: dto.name, slug, displayOrder: dto.displayOrder ?? (last._max.displayOrder ?? -1) + 1 }, select });
      await this.audit.record({ actorId: admin.id, action: 'shop.category_created', entityType: ENTITY, entityId: created.id, ipAddress: context.ipAddress }, tx);
      return created;
    });
    return { category: view(row) };
  }

  async update(admin: AuthenticatedUser, id: string, dto: UpdateCategoryDto, context: RequestContext) {
    if (dto.name === undefined && dto.displayOrder === undefined) throw new BadRequestException('Nothing to update.');
    const exists = await this.prisma.shopCategory.count({ where: { id } });
    if (!exists) throw new NotFoundException('Category not found.');

    const row = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.shopCategory.update({ where: { id }, data: { name: dto.name, displayOrder: dto.displayOrder }, select });
      await this.audit.record({ actorId: admin.id, action: 'shop.category_updated', entityType: ENTITY, entityId: id, ipAddress: context.ipAddress }, tx);
      return updated;
    });
    return { category: view(row) };
  }

  async remove(admin: AuthenticatedUser, id: string, context: RequestContext): Promise<void> {
    const row = await this.prisma.shopCategory.findUnique({ where: { id }, select });
    if (!row) throw new NotFoundException('Category not found.');
    if (row._count.products > 0) throw new ConflictException(`This category still has ${row._count.products} product(s). Move them first.`);

    await this.prisma.$transaction(async (tx) => {
      await tx.shopCategory.delete({ where: { id } });
      await this.audit.record({ actorId: admin.id, action: 'shop.category_deleted', entityType: ENTITY, entityId: id, ipAddress: context.ipAddress }, tx);
    });
  }
}