import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService, Prisma } from '@nexa/database';

@Injectable()
export class ProductsService {
  constructor(private prisma: PrismaService) {}

  slugify(input: string): string {
    return (
      input
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60) || 'cat'
    );
  }

  async listCategories(organizationId: string) {
    const data = await this.prisma.category.findMany({
      where: { organizationId },
      orderBy: { name: 'asc' },
      include: { _count: { select: { products: true } } },
    });
    return { data };
  }

  /** Two names that differ only in case/accents are the same category. */
  private async assertCategoryNameFree(organizationId: string, slug: string, exceptId?: string) {
    const dup = await this.prisma.category.findFirst({
      where: { organizationId, slug, ...(exceptId && { NOT: { id: exceptId } }) },
    });
    if (dup) throw new BadRequestException(`Ya existe la categoría "${dup.name}"`);
  }

  private async assertCategoryExists(organizationId: string, id: string) {
    const category = await this.prisma.category.findFirst({ where: { id, organizationId } });
    if (!category) throw new NotFoundException('Categoría no encontrada');
    return category;
  }

  async createCategory(organizationId: string, name: string, color?: string) {
    const trimmed = name.trim();
    if (!trimmed) throw new BadRequestException('El nombre es requerido');
    const slug = this.slugify(trimmed);
    await this.assertCategoryNameFree(organizationId, slug);
    return this.prisma.category.create({
      data: { organizationId, name: trimmed, slug, color: color || null },
    });
  }

  async updateCategory(
    organizationId: string,
    id: string,
    data: { name?: string; color?: string },
  ) {
    await this.assertCategoryExists(organizationId, id);
    const payload: Prisma.CategoryUpdateInput = {};
    if (data.name !== undefined) {
      const name = data.name.trim();
      if (!name) throw new BadRequestException('El nombre es requerido');
      const slug = this.slugify(name);
      await this.assertCategoryNameFree(organizationId, slug, id);
      payload.name = name;
      payload.slug = slug;
    }
    if (data.color !== undefined) payload.color = data.color || null;
    return this.prisma.category.update({ where: { id }, data: payload });
  }

  /** Products of the category are kept; the FK sets their category to null. */
  async removeCategory(organizationId: string, id: string) {
    await this.assertCategoryExists(organizationId, id);
    await this.prisma.category.delete({ where: { id } });
  }

  async findAll(
    organizationId: string,
    params: {
      search?: string;
      categoryId?: string;
      status?: 'all' | 'active' | 'lowStock';
      page?: number;
      limit?: number;
    } = {},
  ) {
    const { search, categoryId, status = 'all' } = params;
    const page = Math.max(1, params.page ?? 1);
    const limit = Math.max(1, params.limit ?? 20);

    const where: Prisma.ProductWhereInput = { organizationId };
    const and: Prisma.ProductWhereInput[] = [];
    if (search) {
      and.push({
        OR: [
          { name: { contains: search, mode: 'insensitive' } },
          { sku: { contains: search, mode: 'insensitive' } },
          { description: { contains: search, mode: 'insensitive' } },
        ],
      });
    }
    if (categoryId) {
      and.push({ categoryId });
    }
    // Filter in the query, not after paging: otherwise each page only shows the
    // matches that happened to fall in it and the total is wrong.
    if (status === 'active') and.push({ isActive: true });
    if (status === 'lowStock') {
      and.push({
        trackStock: true,
        OR: [
          { minStock: null, stock: { lte: 0 } },
          { stock: { lte: this.prisma.product.fields.minStock } },
        ],
      });
    }
    if (and.length) where.AND = and;

    const [items, total] = await Promise.all([
      this.prisma.product.findMany({
        where,
        include: { category: true, variants: true, _count: { select: { movements: true } } },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.product.count({ where }),
    ]);

    return { data: items, meta: { total, page, limit, totalPages: Math.ceil(total / limit) } };
  }

  async dashboard(organizationId: string) {
    const products = await this.prisma.product.findMany({
      where: { organizationId },
      select: {
        id: true,
        sku: true,
        name: true,
        price: true,
        cost: true,
        stock: true,
        minStock: true,
        trackStock: true,
        isActive: true,
        categoryId: true,
        category: { select: { name: true, color: true } },
      },
    });

    const total = products.length;
    const activeProducts = products.filter((p) => p.isActive).length;
    const trackedProducts = products.filter((p) => p.trackStock);

    const allLowStock = trackedProducts.filter((p) => p.minStock != null && p.stock <= p.minStock);
    const lowStock = allLowStock
      .map((p) => ({
        id: p.id,
        sku: p.sku,
        name: p.name,
        stock: p.stock,
        minStock: p.minStock,
        deficit: (p.minStock ?? 0) - p.stock,
      }))
      .sort((a, b) => b.deficit - a.deficit)
      .slice(0, 8);

    const inventoryValue = trackedProducts.reduce((sum, p) => sum + p.stock * Number(p.cost), 0);
    // A product without cost adds 0 to the value: surface how many there are.
    const withoutCost = trackedProducts.filter((p) => p.stock > 0 && Number(p.cost) === 0).length;

    const categoryTotals = new Map<
      string | null,
      {
        id: string | null;
        name: string;
        color: string | null;
        products: number;
        units: number;
        value: number;
      }
    >();
    for (const p of products) {
      const row = categoryTotals.get(p.categoryId) ?? {
        id: p.categoryId,
        name: p.category?.name ?? 'Sin categoría',
        color: p.category?.color ?? null,
        products: 0,
        units: 0,
        value: 0,
      };
      row.products += 1;
      if (p.trackStock) {
        row.units += p.stock;
        row.value += p.stock * Number(p.cost);
      }
      categoryTotals.set(p.categoryId, row);
    }
    const byCategory = [...categoryTotals.values()]
      .map((c) => ({ ...c, value: Math.round(c.value * 100) / 100 }))
      .sort((a, b) => b.value - a.value);

    const potentialRevenue = trackedProducts.reduce(
      (sum, p) => sum + Number(p.stock ?? 0) * Number(p.price),
      0,
    );

    const unitsOnHand = trackedProducts.reduce((sum, p) => sum + Number(p.stock ?? 0), 0);

    const sinStock = trackedProducts.filter((p) => p.stock <= 0).length;

    // Top movers from last 30 days: count OUT movements weighted by quantity
    const since = new Date();
    since.setDate(since.getDate() - 30);
    const movements = await this.prisma.stockMovement.findMany({
      where: {
        organizationId,
        type: 'OUT',
        createdAt: { gte: since },
      },
      select: { productId: true, quantity: true },
    });
    const counts = new Map<string, number>();
    for (const m of movements) {
      counts.set(m.productId, (counts.get(m.productId) ?? 0) + m.quantity);
    }
    const topMovers = Array.from(counts.entries())
      .map(([productId, qty]) => {
        const p = products.find((x) => x.id === productId);
        return {
          id: productId,
          sku: p?.sku ?? '',
          name: p?.name ?? '(eliminado)',
          movedQuantity: qty,
        };
      })
      .sort((a, b) => b.movedQuantity - a.movedQuantity)
      .slice(0, 5);

    return {
      summary: {
        totalProducts: total,
        activeProducts,
        trackedProducts: trackedProducts.length,
        unitsOnHand,
        sinStock,
        lowStock: allLowStock.length,
        inventoryValue: Math.round(inventoryValue * 100) / 100,
        potentialRevenue: Math.round(potentialRevenue * 100) / 100,
        withoutCost,
      },
      byCategory,
      lowStock,
      topMovers,
    };
  }

  async findOne(organizationId: string, id: string) {
    const product = await this.prisma.product.findFirst({
      where: { id, organizationId },
      include: {
        category: true,
        variants: { orderBy: { createdAt: 'asc' } },
        movements: {
          orderBy: { createdAt: 'desc' },
          take: 20,
          include: {
            createdBy: { select: { id: true, firstName: true, lastName: true } },
          },
        },
      },
    });
    if (!product) throw new NotFoundException('Producto no encontrado');
    return product;
  }

  async create(
    organizationId: string,
    data: {
      sku: string;
      name: string;
      description?: string;
      imageUrl?: string;
      price: number;
      cost?: number;
      unit?: string;
      trackStock?: boolean;
      stock?: number;
      minStock?: number;
      maxStock?: number;
      categoryId?: string | null;
      isActive?: boolean;
      variants?: Array<{
        sku?: string;
        name?: string;
        attributes?: Prisma.JsonValue;
        price?: number;
        stock?: number;
        minStock?: number;
        maxStock?: number;
      }>;
    },
    userId: string,
  ) {
    const existing = await this.prisma.product.findFirst({
      where: { organizationId, sku: data.sku },
    });
    if (existing) {
      throw new BadRequestException(`Ya existe un producto con SKU ${data.sku}`);
    }

    if (data.categoryId) await this.assertCategoryExists(organizationId, data.categoryId);

    const hasVariants = (data.variants?.length ?? 0) > 0;
    const initialQty = hasVariants
      ? (data.variants ?? []).reduce((acc, v) => acc + Number(v.stock ?? 0), 0)
      : Number(data.stock ?? 0);

    return this.prisma.$transaction(async (tx) => {
      const product = await tx.product.create({
        data: {
          organizationId,
          sku: data.sku,
          name: data.name,
          description: data.description ?? null,
          imageUrl: data.imageUrl ?? null,
          price: new Prisma.Decimal(data.price ?? 0),
          cost: new Prisma.Decimal(data.cost ?? 0),
          unit: data.unit ?? null,
          trackStock: data.trackStock ?? true,
          stock: initialQty,
          minStock: data.minStock ?? null,
          maxStock: data.maxStock ?? null,
          categoryId: data.categoryId || null,
          isActive: data.isActive ?? true,
        },
      });

      if (hasVariants) {
        for (const v of data.variants ?? []) {
          await tx.productVariant.create({
            data: {
              productId: product.id,
              sku: v.sku ?? null,
              name: v.name ?? null,
              attributes: (v.attributes ?? Prisma.JsonNull) as Prisma.InputJsonValue,
              price: v.price != null ? new Prisma.Decimal(v.price) : null,
              stock: Number(v.stock ?? 0),
              minStock: v.minStock ?? null,
              maxStock: v.maxStock ?? null,
            },
          });
        }
      }

      // Initial stock movement if any
      if (initialQty > 0) {
        await tx.stockMovement.create({
          data: {
            organizationId,
            productId: product.id,
            productVariantId: null,
            type: 'IN',
            quantity: initialQty,
            previousStock: 0,
            newStock: initialQty,
            reason: 'Inventario inicial',
            reference: 'manual',
            createdById: userId,
          },
        });
      }

      return product;
    });
  }

  async update(
    organizationId: string,
    id: string,
    data: {
      sku?: string;
      name?: string;
      description?: string | null;
      imageUrl?: string | null;
      price?: number;
      cost?: number;
      unit?: string | null;
      trackStock?: boolean;
      minStock?: number | null;
      maxStock?: number | null;
      categoryId?: string | null;
      isActive?: boolean;
    },
  ) {
    const existing = await this.prisma.product.findFirst({ where: { id, organizationId } });
    if (!existing) throw new NotFoundException('Producto no encontrado');

    if (data.sku && data.sku !== existing.sku) {
      const dup = await this.prisma.product.findFirst({
        where: { organizationId, sku: data.sku, NOT: { id } },
      });
      if (dup) throw new BadRequestException(`Ya existe un producto con SKU ${data.sku}`);
    }

    if (data.categoryId) await this.assertCategoryExists(organizationId, data.categoryId);

    const payload: Prisma.ProductUpdateInput = {};
    if (data.sku !== undefined) payload.sku = data.sku;
    if (data.name !== undefined) payload.name = data.name;
    if (data.description !== undefined) payload.description = data.description ?? null;
    if (data.imageUrl !== undefined) payload.imageUrl = data.imageUrl ?? null;
    if (data.price !== undefined) payload.price = new Prisma.Decimal(data.price);
    if (data.cost !== undefined) payload.cost = new Prisma.Decimal(data.cost);
    if (data.unit !== undefined) payload.unit = data.unit ?? null;
    if (data.trackStock !== undefined) payload.trackStock = data.trackStock;
    if (data.minStock !== undefined) payload.minStock = data.minStock ?? null;
    if (data.maxStock !== undefined) payload.maxStock = data.maxStock ?? null;
    if (data.categoryId !== undefined) {
      payload.category = data.categoryId
        ? { connect: { id: data.categoryId } }
        : { disconnect: true };
    }
    if (data.isActive !== undefined) payload.isActive = data.isActive;

    return this.prisma.product.update({ where: { id }, data: payload });
  }

  async remove(organizationId: string, id: string) {
    const existing = await this.prisma.product.findFirst({ where: { id, organizationId } });
    if (!existing) throw new NotFoundException('Producto no encontrado');
    await this.prisma.product.delete({ where: { id } });
  }

  async addVariant(
    organizationId: string,
    productId: string,
    data: {
      sku?: string;
      name?: string;
      attributes?: Prisma.JsonValue;
      price?: number;
      stock?: number;
      minStock?: number;
      maxStock?: number;
    },
    userId: string,
  ) {
    const product = await this.prisma.product.findFirst({
      where: { id: productId, organizationId },
    });
    if (!product) throw new NotFoundException('Producto no encontrado');

    return this.prisma.$transaction(async (tx) => {
      const variant = await tx.productVariant.create({
        data: {
          productId,
          sku: data.sku ?? null,
          name: data.name ?? null,
          attributes: (data.attributes ?? Prisma.JsonNull) as Prisma.InputJsonValue,
          price: data.price != null ? new Prisma.Decimal(data.price) : null,
          stock: Number(data.stock ?? 0),
          minStock: data.minStock ?? null,
          maxStock: data.maxStock ?? null,
        },
      });
      const stock = Number(data.stock ?? 0);
      if (stock > 0) {
        await tx.stockMovement.create({
          data: {
            organizationId,
            productId: product.id,
            productVariantId: variant.id,
            type: 'IN',
            quantity: stock,
            previousStock: 0,
            newStock: stock,
            reason: 'Stock inicial de variante',
            reference: 'manual',
            createdById: userId,
          },
        });
      }
      return variant;
    });
  }

  async removeVariant(organizationId: string, productId: string, variantId: string) {
    const variant = await this.prisma.productVariant.findFirst({
      where: { id: variantId, product: { id: productId, organizationId } },
    });
    if (!variant) throw new NotFoundException('Variante no encontrada');
    await this.prisma.productVariant.delete({ where: { id: variantId } });
  }

  async recordMovement(
    organizationId: string,
    productId: string,
    data: {
      type: 'IN' | 'OUT' | 'ADJUST';
      quantity: number;
      variantId?: string | null;
      reason?: string;
      reference?: string;
    },
    userId: string,
  ) {
    // ADJUST sets the final stock, so 0 is valid there.
    const minQuantity = data.type === 'ADJUST' ? 0 : 1;
    if (!Number.isInteger(data.quantity) || data.quantity < minQuantity) {
      throw new BadRequestException('La cantidad debe ser un entero positivo');
    }
    const product = await this.prisma.product.findFirst({
      where: { id: productId, organizationId },
    });
    if (!product) throw new NotFoundException('Producto no encontrado');

    return this.prisma.$transaction(async (tx) => {
      if (data.variantId) {
        const variant = await tx.productVariant.findFirst({
          where: { id: data.variantId, productId },
        });
        if (!variant) throw new NotFoundException('Variante no encontrada');

        const nextStock =
          data.type === 'IN'
            ? variant.stock + data.quantity
            : data.type === 'OUT'
              ? variant.stock - data.quantity
              : data.quantity; // ADJUST sets to exact

        if (nextStock < 0) {
          throw new BadRequestException(
            `Stock insuficiente para variante (${variant.sku ?? variant.name ?? variant.id}): hay ${variant.stock}, intentás restar ${data.quantity}.`,
          );
        }
        await tx.productVariant.update({
          where: { id: variant.id },
          data: { stock: nextStock },
        });

        await tx.stockMovement.create({
          data: {
            organizationId,
            productId,
            productVariantId: variant.id,
            type: data.type,
            quantity: data.quantity,
            previousStock: variant.stock,
            newStock: nextStock,
            reason: data.reason ?? null,
            reference: data.reference ?? null,
            createdById: userId,
          },
        });

        // Roll up to product totals
        const all = await tx.productVariant.findMany({
          where: { productId },
          select: { stock: true, reservedStock: true },
        });
        const totalStock = all.reduce((acc, v) => acc + v.stock, 0);
        await tx.product.update({
          where: { id: productId },
          data: { stock: totalStock },
        });
        // Note: not updating reservedStock totals unless reserved stock changes; here it's fine.
      } else {
        const nextStock =
          data.type === 'IN'
            ? product.stock + data.quantity
            : data.type === 'OUT'
              ? product.stock - data.quantity
              : data.quantity;

        if (nextStock < 0) {
          throw new BadRequestException(
            `Stock insuficiente para el producto (hay ${product.stock}, intentás restar ${data.quantity}).`,
          );
        }
        await tx.product.update({
          where: { id: productId },
          data: { stock: nextStock },
        });
        await tx.stockMovement.create({
          data: {
            organizationId,
            productId,
            productVariantId: null,
            type: data.type,
            quantity: data.quantity,
            previousStock: product.stock,
            newStock: nextStock,
            reason: data.reason ?? null,
            reference: data.reference ?? null,
            createdById: userId,
          },
        });
      }

      return tx.product.findFirst({
        where: { id: productId },
        include: { variants: true },
      });
    });
  }

  /** A product with variants holds the sum of ALL its variants. */
  private async syncProductStock(tx: Prisma.TransactionClient, productId: string) {
    const { _sum } = await tx.productVariant.aggregate({
      where: { productId },
      _sum: { stock: true },
    });
    await tx.product.update({ where: { id: productId }, data: { stock: _sum.stock ?? 0 } });
  }

  /**
   * Atomically drain the stock sold by an invoice. A line points either at a
   * variant or, for products without variants, at the product itself.
   * Throws BadRequest if any item has insufficient stock.
   */
  async drainForInvoice(
    organizationId: string,
    items: Array<{
      productId?: string | null;
      productVariantId?: string | null;
      quantity: number;
      description: string;
    }>,
    invoiceId: string,
    userId?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const byVariant = new Map<string, number>();
      const byProduct = new Map<string, number>();
      for (const i of items) {
        if (i.productVariantId) {
          byVariant.set(i.productVariantId, (byVariant.get(i.productVariantId) ?? 0) + i.quantity);
        } else if (i.productId) {
          byProduct.set(i.productId, (byProduct.get(i.productId) ?? 0) + i.quantity);
        }
      }

      const movement = {
        organizationId,
        type: 'OUT' as const,
        reason: 'Venta — factura',
        reference: invoiceId,
        relatedInvoiceId: invoiceId,
        createdById: userId ?? null,
      };

      const touchedProducts = new Set<string>();
      for (const [variantId, qty] of byVariant) {
        const variant = await tx.productVariant.findUnique({
          where: { id: variantId },
          include: { product: true },
        });
        if (!variant) {
          throw new BadRequestException(`Variante ${variantId} no encontrada en factura`);
        }
        if (variant.product.organizationId !== organizationId) {
          throw new BadRequestException('Variante no pertenece a la organización');
        }
        if (!variant.product.trackStock) continue;

        // Conditional decrement: two invoices issued at once cannot oversell.
        const { count } = await tx.productVariant.updateMany({
          where: { id: variantId, stock: { gte: qty } },
          data: { stock: { decrement: qty } },
        });
        if (count === 0) {
          const label = variant.sku ?? variant.name ?? variant.id;
          throw new BadRequestException(
            `Stock insuficiente para ${variant.product.name} (${label}): hay ${variant.stock}, factura pide ${qty}.`,
          );
        }
        const { stock } = await tx.productVariant.findUniqueOrThrow({
          where: { id: variantId },
          select: { stock: true },
        });
        await tx.stockMovement.create({
          data: {
            ...movement,
            productId: variant.productId,
            productVariantId: variantId,
            quantity: qty,
            previousStock: stock + qty,
            newStock: stock,
          },
        });
        touchedProducts.add(variant.productId);
      }
      for (const productId of touchedProducts) await this.syncProductStock(tx, productId);

      for (const [productId, qty] of byProduct) {
        const product = await tx.product.findFirst({
          where: { id: productId, organizationId },
          include: { _count: { select: { variants: true } } },
        });
        if (!product) throw new BadRequestException('Producto de la factura no encontrado');
        if (!product.trackStock) continue;
        if (product._count.variants > 0) {
          throw new BadRequestException(
            `Elegí la variante de ${product.name} antes de emitir la factura.`,
          );
        }

        const { count } = await tx.product.updateMany({
          where: { id: productId, stock: { gte: qty } },
          data: { stock: { decrement: qty } },
        });
        if (count === 0) {
          throw new BadRequestException(
            `Stock insuficiente para ${product.name} (${product.sku}): hay ${product.stock}, factura pide ${qty}.`,
          );
        }
        const { stock } = await tx.product.findUniqueOrThrow({
          where: { id: productId },
          select: { stock: true },
        });
        await tx.stockMovement.create({
          data: {
            ...movement,
            productId,
            productVariantId: null,
            quantity: qty,
            previousStock: stock + qty,
            newStock: stock,
          },
        });
      }
    });
  }

  /**
   * Devuelve el stock drenado por una factura: emision fiscal (AFIP) fallida,
   * cancelacion o borrado. Devuelve el NETO (salidas menos devoluciones
   * previas), asi que llamarla dos veces no duplica stock.
   */
  async releaseForInvoice(
    invoiceId: string,
    organizationId: string,
    options: { userId?: string; reason?: string } = {},
  ) {
    return this.prisma.$transaction(async (tx) => {
      const movements = await tx.stockMovement.findMany({
        where: {
          relatedInvoiceId: invoiceId,
          organizationId,
          type: { in: ['OUT', 'RELEASE'] },
        },
      });

      const net = new Map<string, { productId: string; variantId: string | null; qty: number }>();
      for (const mv of movements) {
        const key = `${mv.productId}:${mv.productVariantId ?? ''}`;
        const row = net.get(key) ?? {
          productId: mv.productId,
          variantId: mv.productVariantId,
          qty: 0,
        };
        row.qty += mv.type === 'OUT' ? mv.quantity : -mv.quantity;
        net.set(key, row);
      }

      const touchedProducts = new Set<string>();
      for (const { productId, variantId, qty } of net.values()) {
        if (qty <= 0) continue;

        let stock: number;
        if (variantId) {
          ({ stock } = await tx.productVariant.update({
            where: { id: variantId },
            data: { stock: { increment: qty } },
          }));
          touchedProducts.add(productId);
        } else {
          // The sold variant was deleted since: there is nowhere to return it.
          const variants = await tx.productVariant.count({ where: { productId } });
          if (variants > 0) continue;
          ({ stock } = await tx.product.update({
            where: { id: productId },
            data: { stock: { increment: qty } },
          }));
        }

        await tx.stockMovement.create({
          data: {
            organizationId,
            productId,
            productVariantId: variantId,
            type: 'RELEASE',
            quantity: qty,
            previousStock: stock - qty,
            newStock: stock,
            reason: options.reason ?? 'Compensacion — emision fiscal fallida',
            reference: invoiceId,
            relatedInvoiceId: invoiceId,
            createdById: options.userId ?? null,
          },
        });
      }
      for (const productId of touchedProducts) await this.syncProductStock(tx, productId);
    });
  }
}
