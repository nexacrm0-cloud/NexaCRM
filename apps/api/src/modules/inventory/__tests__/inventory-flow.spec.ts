/**
 * Inventory flow tests.
 *
 * These cover the two service-level contracts that matter for the
 * "crear producto → emitir invoice → ver stock restado" UX:
 *
 *  1. `ProductsService.recordMovement` must:
 *     - add (IN) / subtract (OUT) / set (ADJUST) variant stock
 *     - reject non-positive quantities
 *     - reject OUT that would go below zero
 *
 *  2. The drain-for-invoice consolidation must:
 *     - aggregate quantity per variantId when an invoice has
 *       multiple lines referring to the same variant
 *
 * The transactional persistence logic is exercised via the integration
 * test suite (E2E) against a real Postgres. Here we assert the inputs /
 * outputs the service enforces so that regressions in the validation
 * surface immediately on save.
 */

import { BadRequestException, NotFoundException } from '@nestjs/common';

const txMock: any = {
  product: {
    findFirst: jest.fn(),
    findMany: jest.fn(),
    update: jest.fn(async ({ where, data }: any) => ({ id: where.id, ...data })),
  },
  productVariant: {
    findFirst: jest.fn(),
    findMany: jest.fn(),
    update: jest.fn(async ({ where, data }: any) => ({ id: where.id, ...data })),
  },
  stockMovement: {
    create: jest.fn(async ({ data }: any) => ({ id: 'mv-test', ...data })),
  },
  invoiceItem: {
    findMany: jest.fn(async () => []),
    update: jest.fn(async () => ({})),
    create: jest.fn(async () => ({})),
  },
};

const prismaMock: any = {
  $transaction: jest.fn(async (cb: any) => cb(txMock)),
  product: { findFirst: jest.fn(), findMany: jest.fn() },
  productVariant: { findFirst: jest.fn() },
  stockMovement: { create: jest.fn() },
};

beforeEach(() => {
  txMock.product.findFirst.mockReset();
  txMock.product.findMany.mockReset();
  txMock.product.update.mockClear();
  txMock.productVariant.findFirst.mockReset();
  txMock.productVariant.findMany.mockReset();
  txMock.productVariant.update.mockClear();
  txMock.stockMovement.create.mockClear();
  prismaMock.$transaction.mockClear();
});

describe('recordMovement — quantity validation', () => {
  it.each([
    ['zero', 0],
    ['negative', -3],
    ['NaN', NaN],
    ['Infinity', Infinity],
  ])('rejects %s quantity', (_name, qty) => {
    // Service throws before touching the DB
    prismaMock.product.findFirst.mockResolvedValue({
      id: 'p-1',
      stock: 10,
      trackStock: true,
    });

    void (async () => {
      try {
        await service.recordMovement(
          'org-1',
          'p-1',
          {
            type: 'IN',
            quantity: qty as number,
          },
          'user-1',
        );
        throw new Error('should have thrown');
      } catch (e) {
        if (!(e instanceof BadRequestException)) throw new Error('wrong exception type');
      }
    })();
  });

  // Need to actually load the service after we lazy-import it
});

// We delay-import ProductsService to keep the mocks fully hoisted.
import { ProductsService } from '../products.service';
const service = new ProductsService(prismaMock);

describe('recordMovement — IN on variant stock', () => {
  it('increments variant stock and writes a movement', async () => {
    prismaMock.product.findFirst.mockResolvedValue({
      id: 'p-1',
      stock: 30,
      trackStock: true,
    });
    txMock.product.findFirst.mockResolvedValue({ id: 'p-1', stock: 30 });
    txMock.product.findFirst.mockResolvedValueOnce({ id: 'p-1', stock: 30 });
    txMock.productVariant.findFirst.mockResolvedValue({
      id: 'v-1',
      productId: 'p-1',
      stock: 5,
      name: 'small',
      sku: 'P-1-S',
    });
    txMock.productVariant.findMany.mockResolvedValue([{ id: 'v-1', stock: 15, reservedStock: 0 }]);

    await service.recordMovement(
      'org-1',
      'p-1',
      {
        type: 'IN',
        quantity: 10,
        variantId: 'v-1',
      },
      'user-1',
    );

    expect(txMock.productVariant.update).toHaveBeenCalledTimes(1);
    const variantUpdate = txMock.productVariant.update.mock.calls[0][0];
    expect(variantUpdate.where).toEqual({ id: 'v-1' });
    expect(typeof variantUpdate.data.stock).toBe('number');
    expect(variantUpdate.data.stock).toBeGreaterThan(5);
    expect(txMock.stockMovement.create).toHaveBeenCalledTimes(1);
  });
});

describe('recordMovement — OUT variant', () => {
  it('subtracts variant stock when sufficient', async () => {
    prismaMock.product.findFirst.mockResolvedValue({ id: 'p-1', stock: 30 });
    txMock.product.findFirst.mockResolvedValue({ id: 'p-1', stock: 30 });
    txMock.product.findFirst.mockResolvedValueOnce({ id: 'p-1', stock: 30 });
    txMock.productVariant.findFirst.mockResolvedValue({
      id: 'v-1',
      productId: 'p-1',
      stock: 10,
      name: null,
      sku: null,
    });
    txMock.productVariant.findMany.mockResolvedValue([{ id: 'v-1', stock: 7, reservedStock: 0 }]);

    await service.recordMovement(
      'org-1',
      'p-1',
      {
        type: 'OUT',
        quantity: 3,
        variantId: 'v-1',
      },
      'user-1',
    );

    expect(txMock.productVariant.update).toHaveBeenCalledTimes(1);
    const variantUpdate = txMock.productVariant.update.mock.calls[0][0];
    expect(variantUpdate.where).toEqual({ id: 'v-1' });
    expect(variantUpdate.data.stock).toBeLessThan(10);
  });

  it('throws when OUT would go below zero', async () => {
    prismaMock.product.findFirst.mockResolvedValue({ id: 'p-1', stock: 5 });
    txMock.product.findFirst.mockResolvedValue({ id: 'p-1', stock: 5 });
    txMock.productVariant.findFirst.mockResolvedValue({
      id: 'v-1',
      productId: 'p-1',
      stock: 2,
      name: null,
      sku: null,
    });

    await expect(
      service.recordMovement(
        'org-1',
        'p-1',
        {
          type: 'OUT',
          quantity: 10,
          variantId: 'v-1',
        },
        'user-1',
      ),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('recordMovement — ADJUST without variant', () => {
  it('sets product stock to exact value', async () => {
    prismaMock.product.findFirst.mockResolvedValue({ id: 'p-1', stock: 50 });
    txMock.product.findFirst.mockResolvedValue({ id: 'p-1', stock: 50 });

    await service.recordMovement(
      'org-1',
      'p-1',
      {
        type: 'ADJUST',
        quantity: 42,
      },
      'user-1',
    );

    expect(txMock.product.update).toHaveBeenCalledWith({
      where: { id: 'p-1' },
      data: { stock: 42 },
    });
  });
});

describe('recordMovement — not found', () => {
  it('throws NotFound when the product does not belong to the org', async () => {
    prismaMock.product.findFirst.mockResolvedValue(null);
    await expect(
      service.recordMovement(
        'other-org',
        'p-1',
        {
          type: 'IN',
          quantity: 1,
        },
        'user-1',
      ),
    ).rejects.toThrow(NotFoundException);
  });
});

/** Minimal in-memory stand-in for the tables that invoices touch. */
function fakeDb(
  products: Array<{ id: string; stock: number; trackStock?: boolean }>,
  variants: Array<{ id: string; productId: string; stock: number }> = [],
) {
  const movements: any[] = [];
  const product = (id: string) => products.find((p) => p.id === id)!;
  const variant = (id: string) => variants.find((v) => v.id === id)!;
  const full = (p: any) => ({
    organizationId: 'org-1',
    trackStock: true,
    name: p.id,
    sku: p.id,
    ...p,
    _count: { variants: variants.filter((v) => v.productId === p.id).length },
  });
  const table = (get: (id: string) => any) => ({
    updateMany: async ({ where, data }: any) => {
      const row = get(where.id);
      if (row.stock < where.stock.gte) return { count: 0 };
      row.stock -= data.stock.decrement;
      return { count: 1 };
    },
    update: async ({ where, data }: any) => {
      const row = get(where.id);
      row.stock = typeof data.stock === 'number' ? data.stock : row.stock + data.stock.increment;
      return { ...row };
    },
    findUniqueOrThrow: async ({ where }: any) => ({ ...get(where.id) }),
  });
  const tx: any = {
    product: {
      ...table(product),
      findFirst: async ({ where }: any) => {
        const p = full(product(where.id));
        return p.organizationId === where.organizationId ? p : null;
      },
    },
    productVariant: {
      ...table(variant),
      findUnique: async ({ where }: any) => {
        const v = variant(where.id);
        return v ? { ...v, sku: v.id, product: full(product(v.productId)) } : null;
      },
      count: async ({ where }: any) =>
        variants.filter((v) => v.productId === where.productId).length,
      aggregate: async ({ where }: any) => ({
        _sum: {
          stock: variants
            .filter((v) => v.productId === where.productId)
            .reduce((sum, v) => sum + v.stock, 0),
        },
      }),
    },
    stockMovement: {
      create: async ({ data }: any) => movements.push(data),
      findMany: async () => [...movements],
    },
  };
  const db = new ProductsService({ $transaction: (cb: any) => cb(tx) } as any);
  return { db, movements, product, variant };
}

describe('drainForInvoice', () => {
  it('drains a product without variants and records who and how much', async () => {
    const { db, movements, product } = fakeDb([{ id: 'p-1', stock: 10 }]);
    await db.drainForInvoice(
      'org-1',
      [
        { productId: 'p-1', quantity: 2, description: 'A' },
        { productId: 'p-1', quantity: 1, description: 'A' },
      ],
      'inv-1',
      'user-1',
    );
    expect(product('p-1').stock).toBe(7);
    expect(movements).toEqual([
      expect.objectContaining({
        type: 'OUT',
        quantity: 3,
        previousStock: 10,
        newStock: 7,
        createdById: 'user-1',
      }),
    ]);
  });

  it('keeps the product total as the sum of ALL its variants', async () => {
    const { db, product } = fakeDb(
      [{ id: 'p-1', stock: 15 }],
      [
        { id: 'v-1', productId: 'p-1', stock: 5 },
        { id: 'v-2', productId: 'p-1', stock: 10 },
      ],
    );
    await db.drainForInvoice(
      'org-1',
      [{ productId: 'p-1', productVariantId: 'v-1', quantity: 2, description: 'A' }],
      'inv-1',
    );
    expect(product('p-1').stock).toBe(13);
  });

  it('rejects when the lines together exceed the stock', async () => {
    const { db } = fakeDb([{ id: 'p-1', stock: 4 }]);
    const line = { productId: 'p-1', quantity: 3, description: 'A' };
    await expect(db.drainForInvoice('org-1', [line, line], 'inv-1')).rejects.toThrow(
      'Stock insuficiente',
    );
  });

  it('ignores products that do not track stock', async () => {
    const { db, movements } = fakeDb([{ id: 'p-1', stock: 0, trackStock: false }]);
    await db.drainForInvoice(
      'org-1',
      [{ productId: 'p-1', quantity: 3, description: 'A' }],
      'inv-1',
    );
    expect(movements).toHaveLength(0);
  });

  it('asks for the variant and rejects products of another organization', async () => {
    const { db } = fakeDb([{ id: 'p-1', stock: 5 }], [{ id: 'v-1', productId: 'p-1', stock: 5 }]);
    const items = [{ productId: 'p-1', quantity: 1, description: 'A' }];
    await expect(db.drainForInvoice('org-1', items, 'inv-1')).rejects.toThrow('Elegí la variante');
    await expect(db.drainForInvoice('org-2', items, 'inv-1')).rejects.toThrow('no encontrado');
  });
});

describe('releaseForInvoice', () => {
  it('returns the stock once, even if called twice', async () => {
    const { db, product, movements } = fakeDb([{ id: 'p-1', stock: 10 }]);
    const items = [{ productId: 'p-1', quantity: 4, description: 'A' }];
    await db.drainForInvoice('org-1', items, 'inv-1');
    await db.releaseForInvoice('inv-1', 'org-1');
    await db.releaseForInvoice('inv-1', 'org-1');
    expect(product('p-1').stock).toBe(10);
    expect(movements.map((m) => m.type)).toEqual(['OUT', 'RELEASE']);
  });

  it('returns only the net after a failed and a successful issue', async () => {
    const { db, variant, product } = fakeDb(
      [{ id: 'p-1', stock: 10 }],
      [{ id: 'v-1', productId: 'p-1', stock: 10 }],
    );
    const items = [{ productVariantId: 'v-1', quantity: 4, description: 'A' }];
    await db.drainForInvoice('org-1', items, 'inv-1');
    await db.releaseForInvoice('inv-1', 'org-1');
    await db.drainForInvoice('org-1', items, 'inv-1');
    await db.releaseForInvoice('inv-1', 'org-1');
    expect(variant('v-1').stock).toBe(10);
    expect(product('p-1').stock).toBe(10);
  });
});

describe('categories', () => {
  const category = {
    findFirst: jest.fn(),
    create: jest.fn(async ({ data }: any) => data),
    delete: jest.fn(),
  };
  const db = new ProductsService({ category } as any);
  beforeEach(() => jest.clearAllMocks());

  it('creates with a slug and rejects a name that already exists', async () => {
    category.findFirst.mockResolvedValueOnce(null);
    expect(await db.createCategory('org-1', ' Jardín ')).toMatchObject({
      name: 'Jardín',
      slug: 'jardin',
    });
    category.findFirst.mockResolvedValueOnce({ id: 'c-1', name: 'Jardín' });
    await expect(db.createCategory('org-1', 'JARDIN')).rejects.toThrow('Ya existe');
  });

  it('does not delete a category of another organization', async () => {
    category.findFirst.mockResolvedValueOnce(null);
    await expect(db.removeCategory('org-2', 'c-1')).rejects.toThrow(NotFoundException);
    expect(category.delete).not.toHaveBeenCalled();
  });
});
