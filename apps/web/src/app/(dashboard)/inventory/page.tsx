'use client';

import { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api-client';
import { toast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle, CardEyebrow } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/empty-state';
import { PageHeader } from '@/components/layout/page-header';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { useFormatCurrency } from '@/hooks/use-format-currency';
import { usePermissions } from '@/hooks/use-permissions';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useForm, type UseFormReturn } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  Plus,
  Search,
  Trash2,
  Edit,
  Package,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Sliders,
  Tags,
} from 'lucide-react';
import { StockAdjustDialog } from '@/components/inventory/stock-adjust-dialog';
import {
  CategoryDot,
  CategoryManagerDialog,
  useCategories,
} from '@/components/inventory/category-manager';
import { CategorySelect } from '@/components/inventory/category-select';

const MAX = 1_000_000_000;
const money = (label: string) =>
  z
    .number({ invalid_type_error: `${label} requerido`, required_error: `${label} requerido` })
    .min(0, `${label} debe ser >= 0`)
    .max(MAX);
const units = z.number().int('Debe ser un número entero').min(0, 'Debe ser >= 0').max(MAX);

const productFormSchema = z.object({
  sku: z.string().trim().min(1, 'SKU requerido').max(100),
  name: z.string().trim().min(1, 'Nombre requerido').max(255),
  description: z.string().max(5000),
  price: money('Precio'),
  cost: money('Costo').nullable(),
  unit: z.string().max(50),
  trackStock: z.boolean(),
  stock: units.nullable(),
  minStock: units.nullable(),
  maxStock: units.nullable(),
  categoryId: z.string(),
  isActive: z.boolean(),
});

type ProductForm = z.infer<typeof productFormSchema>;

const EMPTY_PRODUCT: Partial<ProductForm> = {
  sku: '',
  name: '',
  description: '',
  price: undefined,
  cost: null,
  unit: '',
  trackStock: true,
  stock: 0,
  minStock: null,
  maxStock: null,
  categoryId: '',
  isActive: true,
};

/** An empty number input means "not set", never NaN. */
const toNumberOrNull = (value: unknown) =>
  value === '' || value === null || value === undefined ? null : Number(value);

type Product = {
  id: string;
  sku: string;
  name: string;
  description: string | null;
  // Decimals travel as strings.
  price: number | string;
  cost: number | string;
  unit: string | null;
  trackStock: boolean;
  stock: number;
  minStock: number | null;
  maxStock: number | null;
  categoryId: string | null;
  isActive: boolean;
  category: { id: string; name: string; color: string | null } | null;
  variants: Array<{
    id: string;
    name: string | null;
    sku: string | null;
    attributes: Record<string, string> | null;
    price: number | null;
    stock: number;
    reservedStock: number;
    minStock: number | null;
    maxStock: number | null;
    isActive: boolean;
  }>;
};

type ProductsResponse = {
  data: Product[];
  meta: { total: number; page: number; limit: number; totalPages: number };
};

type DashboardData = {
  summary: {
    totalProducts: number;
    activeProducts: number;
    trackedProducts: number;
    unitsOnHand: number;
    sinStock: number;
    lowStock: number;
    inventoryValue: number;
    potentialRevenue: number;
    withoutCost: number;
  };
  byCategory: Array<{
    id: string | null;
    name: string;
    color: string | null;
    products: number;
    units: number;
    value: number;
  }>;
  lowStock: Array<{
    id: string;
    sku: string;
    name: string;
    stock: number;
    minStock: number;
    deficit: number;
  }>;
  topMovers: Array<{ id: string; sku: string; name: string; movedQuantity: number }>;
};

function InventoryDashboard({
  dashboard,
  formatCurrency,
}: {
  dashboard: DashboardData;
  formatCurrency: (n: number) => string;
}) {
  const { summary, lowStock, topMovers, byCategory } = dashboard;
  const hasCategories = byCategory.some((c) => c.id !== null);
  return (
    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
      <Card className="p-4">
        <CardEyebrow>Valor en stock (costo)</CardEyebrow>
        <p className="font-fraunces text-ink tabular mt-1 text-[28px] leading-none">
          {formatCurrency(summary.inventoryValue)}
        </p>
        <p className="eyebrow text-ink-3 mt-2">
          Revenue potencial {formatCurrency(summary.potentialRevenue)}
          {summary.withoutCost > 0 && ` · ${summary.withoutCost} sin costo cargado`}
        </p>
      </Card>
      <Card className="p-4">
        <CardEyebrow>Unidades en mano</CardEyebrow>
        <p className="font-fraunces text-ink tabular mt-1 text-[28px] leading-none">
          {summary.unitsOnHand}
        </p>
        <p className="eyebrow text-ink-3 mt-2">
          {summary.trackedProducts} trackeado{summary.trackedProducts === 1 ? '' : 's'}
          {summary.sinStock > 0 && ` · ${summary.sinStock} sin stock`}
        </p>
      </Card>
      <Card className="p-4">
        <CardEyebrow>Productos</CardEyebrow>
        <p className="font-fraunces text-ink tabular mt-1 text-[28px] leading-none">
          {summary.totalProducts}
        </p>
        <p className="eyebrow text-ink-3 mt-2">
          {summary.activeProducts} activo{summary.activeProducts === 1 ? '' : 's'}
        </p>
      </Card>
      <Card className="p-4">
        <CardEyebrow>Alertas de stock</CardEyebrow>
        <p
          className={`font-fraunces tabular mt-1 text-[28px] leading-none ${
            summary.lowStock > 0 ? 'text-alizarin' : 'text-verde'
          }`}
        >
          {summary.lowStock}
        </p>
        <p className="eyebrow text-ink-3 mt-2">por debajo del mínimo</p>
      </Card>

      {(lowStock.length > 0 || topMovers.length > 0 || hasCategories) && (
        <div className="grid gap-3 md:col-span-2 md:grid-cols-2 xl:col-span-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Stock bajo (a reponer)</CardTitle>
            </CardHeader>
            <CardContent className="pt-0">
              {lowStock.length === 0 ? (
                <p className="text-muted-foreground eyebrow text-sm">Todo en orden · 0 alertas</p>
              ) : (
                <table className="tabular w-full text-sm">
                  <tbody>
                    {lowStock.map((p) => (
                      <tr key={p.id} className="border-ink/8 border-t first:border-t-0">
                        <td className="max-w-[260px] truncate py-2 pr-2">{p.name}</td>
                        <td className="text-ink-3 px-2 py-2 font-mono text-xs">{p.sku}</td>
                        <td className="px-2 py-2 text-right">
                          <span className="text-ink-3">{p.stock}</span>
                          <span className="text-ink-3 mx-1">/</span>
                          <span className="font-medium">{p.minStock}</span>
                        </td>
                        <td className="text-alizarin px-2 py-2 text-right font-medium">
                          −{p.deficit}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Top movers (últimos 30 días)</CardTitle>
            </CardHeader>
            <CardContent className="pt-0">
              {topMovers.length === 0 ? (
                <p className="text-muted-foreground eyebrow text-sm">
                  Sin movimientos de salida aún
                </p>
              ) : (
                <ol className="space-y-2">
                  {topMovers.map((p, i) => (
                    <li key={p.id} className="flex items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="numeral bg-ink text-paper tabular inline-flex h-6 w-6 shrink-0 items-center justify-center text-[11px]">
                          {i + 1}
                        </span>
                        <span className="truncate text-sm">{p.name}</span>
                      </div>
                      <span className="font-fraunces tabular text-lg">{p.movedQuantity}</span>
                    </li>
                  ))}
                </ol>
              )}
            </CardContent>
          </Card>

          {hasCategories && (
            <Card className="md:col-span-2">
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Stock por categoría (a costo)</CardTitle>
              </CardHeader>
              <CardContent className="pt-0">
                <table className="tabular w-full text-sm">
                  <tbody>
                    {byCategory.map((c) => (
                      <tr key={c.id ?? 'none'} className="border-ink/8 border-t first:border-t-0">
                        <td className="py-2 pr-2">
                          <span className="flex items-center gap-2">
                            <CategoryDot color={c.color} />
                            {c.name}
                          </span>
                        </td>
                        <td className="text-ink-3 px-2 py-2 text-right">
                          {c.products} producto{c.products === 1 ? '' : 's'}
                        </td>
                        <td className="text-ink-3 px-2 py-2 text-right">{c.units} u.</td>
                        <td className="py-2 pl-2 text-right font-medium">
                          {formatCurrency(c.value)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}

function FieldError({ message }: { message?: string }) {
  if (!message) return null;
  return <p className="text-destructive text-sm">{message}</p>;
}

/** Fields shared by the create and edit dialogs. */
function ProductFields({
  form,
  idPrefix,
  stockField,
}: {
  form: UseFormReturn<ProductForm>;
  idPrefix: string;
  stockField: React.ReactNode;
}) {
  const { errors } = form.formState;
  const id = (name: string) => `${idPrefix}-${name}`;

  const text = (name: 'sku' | 'name' | 'description' | 'unit', label: string, className = '') => (
    <div className={`space-y-2 ${className}`}>
      <Label htmlFor={id(name)}>{label}</Label>
      <Input id={id(name)} {...form.register(name)} />
      <FieldError message={errors[name]?.message} />
    </div>
  );
  const number = (
    name: 'price' | 'cost' | 'minStock' | 'maxStock',
    label: string,
    step: string,
  ) => (
    <div className="space-y-2">
      <Label htmlFor={id(name)}>{label}</Label>
      <Input
        id={id(name)}
        type="number"
        step={step}
        min="0"
        {...form.register(name, { setValueAs: toNumberOrNull })}
      />
      <FieldError message={errors[name]?.message} />
    </div>
  );
  const checkbox = (name: 'trackStock' | 'isActive', label: string) => (
    <div className="flex items-center gap-2">
      <Input id={id(name)} type="checkbox" {...form.register(name)} className="h-4 w-4" />
      <Label htmlFor={id(name)}>{label}</Label>
    </div>
  );

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {text('sku', 'SKU *')}
      {text('name', 'Nombre *')}
      {text('description', 'Descripción', 'sm:col-span-2')}
      <div className="space-y-2 sm:col-span-2">
        <Label htmlFor={id('categoryId')}>Categoría</Label>
        <CategorySelect
          id={id('categoryId')}
          value={form.watch('categoryId')}
          onChange={(v) => form.setValue('categoryId', v, { shouldDirty: true })}
        />
      </div>
      {number('price', 'Precio *', '0.01')}
      {number('cost', 'Costo', '0.01')}
      {text('unit', 'Unidad')}
      {stockField}
      {number('minStock', 'Stock mínimo', '1')}
      {number('maxStock', 'Stock máximo', '1')}
      {checkbox('trackStock', 'Seguir stock')}
      {checkbox('isActive', 'Activo')}
    </div>
  );
}

export default function InventoryPage() {
  return (
    <Suspense fallback={null}>
      <Inventory />
    </Suspense>
  );
}

function Inventory() {
  const [open, setOpen] = useState(false);
  const [managingCategories, setManagingCategories] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [adjustingProduct, setAdjustingProduct] = useState<Product | null>(null);
  const [page, setPage] = useState(1);
  const [filterStatus, setFilterStatus] = useState<'all' | 'active' | 'lowStock'>('all');
  const [search, setSearch] = useState('');
  const queryClient = useQueryClient();
  const formatCurrency = useFormatCurrency();
  // The API only lets Admin/Owner write inventory.
  const { isAdmin: canManage } = usePermissions();
  const categories = useCategories();

  // The URL holds the category filter, so the sidebar links and this page agree.
  const router = useRouter();
  const categoryId = useSearchParams().get('categoryId');
  const [pagedCategory, setPagedCategory] = useState(categoryId);
  if (pagedCategory !== categoryId) {
    setPagedCategory(categoryId);
    setPage(1);
  }
  const filterByCategory = (id: string | null) =>
    router.replace(id ? `/inventory?categoryId=${id}` : '/inventory', { scroll: false });

  const { data, isLoading, isError, error, refetch } = useQuery<ProductsResponse>({
    queryKey: ['products', page, filterStatus, search, categoryId],
    queryFn: () =>
      api.get('/inventory/products', {
        page: String(page),
        limit: '20',
        status: filterStatus === 'all' ? undefined : filterStatus,
        search: search || undefined,
        categoryId: categoryId || undefined,
      }),
  });

  const { data: dashboard } = useQuery<DashboardData>({
    queryKey: ['inventory-dashboard'],
    queryFn: () => api.get<DashboardData>('/inventory/products/dashboard'),
    refetchInterval: 60_000,
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['products'] });
    queryClient.invalidateQueries({ queryKey: ['inventory-dashboard'] });
    queryClient.invalidateQueries({ queryKey: ['categories'] });
    queryClient.invalidateQueries({ queryKey: ['movements'] });
  };

  const createMutation = useMutation({
    mutationFn: (values: ProductForm) =>
      api.post('/inventory/products', {
        ...values,
        cost: values.cost ?? 0,
        stock: values.stock ?? 0,
        minStock: values.minStock ?? undefined,
        maxStock: values.maxStock ?? undefined,
      }),
    onSuccess: () => {
      toast({ title: 'Producto creado', variant: 'success' });
      invalidate();
      setOpen(false);
      form.reset(EMPTY_PRODUCT);
    },
    onError: (err: Error) => {
      toast({ title: 'Error', description: err.message, variant: 'destructive' });
    },
  });

  const updateMutation = useMutation({
    // The current stock is not sent: it only changes through movements.
    mutationFn: ({
      id,
      values: { stock: _stock, ...values },
    }: {
      id: string;
      values: ProductForm;
    }) => api.patch(`/inventory/products/${id}`, { ...values, cost: values.cost ?? 0 }),
    onSuccess: () => {
      toast({ title: 'Producto actualizado', variant: 'success' });
      invalidate();
      setEditingProduct(null);
    },
    onError: (err: Error) => {
      toast({ title: 'Error', description: err.message, variant: 'destructive' });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/inventory/products/${id}`),
    onSuccess: () => {
      toast({ title: 'Producto eliminado', variant: 'success' });
      invalidate();
    },
    onError: (err: Error) => {
      toast({ title: 'Error', description: err.message, variant: 'destructive' });
    },
  });

  const form = useForm<ProductForm>({
    resolver: zodResolver(productFormSchema),
    defaultValues: EMPTY_PRODUCT,
  });
  const editForm = useForm<ProductForm>({ resolver: zodResolver(productFormSchema) });

  const products = data?.data ?? [];
  const meta = data?.meta;

  const openEdit = (product: Product) => {
    editForm.reset({
      sku: product.sku,
      name: product.name,
      description: product.description ?? '',
      price: Number(product.price),
      cost: Number(product.cost),
      unit: product.unit ?? '',
      trackStock: product.trackStock,
      stock: null,
      minStock: product.minStock,
      maxStock: product.maxStock,
      categoryId: product.categoryId ?? '',
      isActive: product.isActive,
    });
    setEditingProduct(product);
  };

  const getStockStatus = (product: Product) => {
    if (!product.trackStock) return { label: 'Sin seguimiento', variant: 'secondary' as const };
    if (product.minStock !== null && product.stock <= product.minStock)
      return { label: 'Stock bajo', variant: 'destructive' as const };
    if (product.maxStock !== null && product.stock >= product.maxStock)
      return { label: 'Stock alto', variant: 'warning' as const };
    return { label: 'OK', variant: 'default' as const };
  };

  if (isError) {
    return (
      <div className="p-6">
        <div className="rounded-lg border border-red-200 bg-red-50 p-4">
          <p className="text-red-800">Error cargando productos: {error?.message}</p>
          <Button onClick={() => refetch()} className="mt-2" variant="outline">
            Reintentar
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 p-6">
      <PageHeader
        eyebrow="Stock"
        title="Inventario"
        description="Gestiona productos, variantes y stock"
        actions={
          canManage && (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => setManagingCategories(true)}>
                <Tags className="mr-2 h-4 w-4" />
                Categorías
              </Button>
              <Button onClick={() => setOpen(true)}>
                <Plus className="mr-2 h-4 w-4" />
                Nuevo producto
              </Button>
            </div>
          )
        }
      />

      <CategoryManagerDialog
        open={managingCategories}
        onOpenChange={setManagingCategories}
        onDeleted={(id) => id === categoryId && filterByCategory(null)}
      />

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Crear producto</DialogTitle>
          </DialogHeader>
          <form
            onSubmit={form.handleSubmit((values) => createMutation.mutate(values))}
            className="space-y-4 p-4"
          >
            <ProductFields
              form={form}
              idPrefix="create"
              stockField={
                <div className="space-y-2">
                  <Label htmlFor="create-stock">Stock inicial</Label>
                  <Input
                    id="create-stock"
                    type="number"
                    min="0"
                    step="1"
                    {...form.register('stock', { setValueAs: toNumberOrNull })}
                  />
                  <FieldError message={form.formState.errors.stock?.message} />
                </div>
              }
            />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancelar
              </Button>
              <Button type="submit" disabled={createMutation.isPending}>
                {createMutation.isPending ? 'Creando...' : 'Crear producto'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <div className="flex flex-col gap-4 sm:flex-row">
        <div className="relative max-w-md flex-1">
          <Search className="text-muted-foreground absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2" />
          <Input
            placeholder="Buscar productos..."
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            className="pl-10"
          />
        </div>
        <Select
          value={filterStatus}
          onValueChange={(value) => {
            setFilterStatus(value as 'all' | 'active' | 'lowStock');
            setPage(1);
          }}
        >
          <SelectTrigger className="w-[200px]">
            <SelectValue placeholder="Filtrar estado" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Todos</SelectItem>
            <SelectItem value="active">Activos</SelectItem>
            <SelectItem value="lowStock">Stock bajo</SelectItem>
          </SelectContent>
        </Select>
        {categories.length > 0 && (
          <Select
            value={categoryId ?? 'all'}
            onValueChange={(value) => filterByCategory(value === 'all' ? null : value)}
          >
            <SelectTrigger className="w-[200px]" aria-label="Filtrar por categoría">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todas las categorías</SelectItem>
              {categories.map((cat) => (
                <SelectItem key={cat.id} value={cat.id}>
                  <span className="flex items-center gap-2">
                    <CategoryDot color={cat.color} />
                    {cat.name}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>

      {dashboard && dashboard.summary.totalProducts > 0 && (
        <InventoryDashboard dashboard={dashboard} formatCurrency={formatCurrency} />
      )}

      {isLoading ? (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <Card key={i} className="p-4">
              <Skeleton className="mb-2 h-8 w-3/4" />
              <Skeleton className="mb-4 h-4 w-1/2" />
              <Skeleton className="mb-2 h-4 w-1/4" />
              <Skeleton className="h-4 w-1/3" />
            </Card>
          ))}
        </div>
      ) : products.length === 0 ? (
        search || categoryId || filterStatus !== 'all' ? (
          <EmptyState
            title="Sin resultados"
            description="Ningún producto coincide con los filtros elegidos"
          />
        ) : (
          <EmptyState
            title="No hay productos"
            description="Crea tu primer producto para empezar a gestionar el inventario"
            action={
              canManage && (
                <Button onClick={() => setOpen(true)}>
                  <Plus className="mr-2 h-4 w-4" />
                  Crear producto
                </Button>
              )
            }
          />
        )
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {products.map((product) => {
              const status = getStockStatus(product);
              return (
                <Card key={product.id} className="flex flex-col p-4">
                  <div className="mb-2 flex items-start justify-between">
                    <div className="min-w-0 flex-1">
                      <CardTitle className="truncate">{product.name}</CardTitle>
                      <CardEyebrow className="mt-1 text-xs">{product.sku}</CardEyebrow>
                      {product.category && (
                        <p className="text-muted-foreground mt-1 flex items-center gap-1.5 text-xs">
                          <CategoryDot color={product.category.color} />
                          <span className="truncate">{product.category.name}</span>
                        </p>
                      )}
                    </div>
                    <Badge variant={status.variant}>{status.label}</Badge>
                  </div>

                  <div className="mb-3 flex items-center justify-between">
                    <div className="font-fraunces text-xl font-bold">
                      {formatCurrency(Number(product.price))}
                    </div>
                    <div className="text-muted-foreground text-sm">
                      {product.trackStock ? (
                        <>
                          <Package className="mr-1 inline h-4 w-4" />
                          {product.stock}
                        </>
                      ) : (
                        <>
                          <AlertTriangle className="mr-1 inline h-4 w-4" />
                          Sin seguimiento
                        </>
                      )}
                    </div>
                  </div>

                  {product.variants && product.variants.length > 0 && (
                    <div className="text-muted-foreground mb-3 border-t pt-3 text-sm">
                      {product.variants.length} variante{product.variants.length > 1 ? 's' : ''}
                    </div>
                  )}

                  <div className="mt-auto flex items-center gap-1">
                    {canManage && (
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => openEdit(product)}
                        title="Editar"
                      >
                        <Edit className="h-4 w-4" />
                      </Button>
                    )}
                    {canManage && product.trackStock && (
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => setAdjustingProduct(product)}
                        title="Ajustar stock"
                      >
                        <Sliders className="h-4 w-4" />
                      </Button>
                    )}
                    {canManage && (
                      <AlertDialog>
                        <AlertDialogTrigger asChild>
                          <Button variant="ghost" size="icon" title="Eliminar">
                            <Trash2 className="text-destructive h-4 w-4" />
                          </Button>
                        </AlertDialogTrigger>
                        <AlertDialogContent>
                          <AlertDialogHeader>
                            <AlertDialogTitle>Eliminar producto</AlertDialogTitle>
                            <AlertDialogDescription>
                              Esta acción no se puede deshacer. ¿Estás seguro?
                            </AlertDialogDescription>
                          </AlertDialogHeader>
                          <AlertDialogFooter>
                            <AlertDialogCancel>Cancelar</AlertDialogCancel>
                            <AlertDialogAction
                              onClick={() => deleteMutation.mutate(product.id)}
                              className="bg-destructive hover:bg-destructive/90"
                            >
                              Eliminar
                            </AlertDialogAction>
                          </AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                    )}
                  </div>
                </Card>
              );
            })}
          </div>

          {meta && meta.totalPages > 1 && (
            <div className="flex items-center justify-center gap-2">
              <Button
                variant="outline"
                size="icon"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page === 1}
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <span className="text-muted-foreground text-sm">
                Página {page} de {meta.totalPages}
              </span>
              <Button
                variant="outline"
                size="icon"
                onClick={() => setPage((p) => Math.min(meta.totalPages, p + 1))}
                disabled={page === meta.totalPages}
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          )}
        </>
      )}

      <Dialog open={!!editingProduct} onOpenChange={(o) => !o && setEditingProduct(null)}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Editar producto</DialogTitle>
          </DialogHeader>
          {editingProduct && (
            <form
              onSubmit={editForm.handleSubmit((values) =>
                updateMutation.mutate({ id: editingProduct.id, values }),
              )}
              className="space-y-4 p-4"
            >
              <ProductFields
                form={editForm}
                idPrefix="edit"
                stockField={
                  <div className="space-y-2">
                    <Label>Stock actual</Label>
                    <div className="flex h-9 items-center justify-between gap-2">
                      <span className="tabular font-medium">{editingProduct.stock}</span>
                      {editingProduct.trackStock && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setAdjustingProduct(editingProduct);
                            setEditingProduct(null);
                          }}
                        >
                          <Sliders className="mr-2 h-4 w-4" />
                          Ajustar stock
                        </Button>
                      )}
                    </div>
                  </div>
                }
              />
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setEditingProduct(null)}>
                  Cancelar
                </Button>
                <Button type="submit" disabled={updateMutation.isPending}>
                  {updateMutation.isPending ? 'Guardando...' : 'Guardar cambios'}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
      {adjustingProduct && (
        <StockAdjustDialog
          open={!!adjustingProduct}
          onOpenChange={(o) => !o && setAdjustingProduct(null)}
          productId={adjustingProduct.id}
          productName={adjustingProduct.name}
          currentStock={adjustingProduct.stock}
          variants={adjustingProduct.variants.map((v) => ({
            id: v.id,
            name: v.name,
            sku: v.sku,
            stock: v.stock,
            isActive: v.isActive,
          }))}
        />
      )}
    </div>
  );
}
