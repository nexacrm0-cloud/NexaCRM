'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Pencil, Plus, Trash2, X } from 'lucide-react';
import { api } from '@/lib/api-client';
import { cn } from '@/lib/utils';
import { toast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';

export type Category = {
  id: string;
  name: string;
  slug: string;
  color: string | null;
  _count: { products: number };
};

const COLORS: Array<{ value: string; label: string }> = [
  { value: '#ff6b35', label: 'Naranja' },
  { value: '#d9a404', label: 'Amarillo' },
  { value: '#2f9e6e', label: 'Verde' },
  { value: '#2563c9', label: 'Azul' },
  { value: '#8b5cf6', label: 'Violeta' },
  { value: '#c8372d', label: 'Rojo' },
  { value: '#8a857d', label: 'Gris' },
];
const DEFAULT_COLOR = COLORS[0]!.value;

export function useCategories() {
  const { data } = useQuery<{ data: Category[] }>({
    queryKey: ['categories'],
    queryFn: () => api.get('/inventory/products/categories'),
    staleTime: 5 * 60 * 1000,
  });
  return data?.data ?? [];
}

function useCategoryMutation<TInput, TResult>(
  mutationFn: (input: TInput) => Promise<TResult>,
  successTitle: string,
  onSuccess?: (result: TResult) => void,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: (result) => {
      toast({ title: successTitle, variant: 'success' });
      queryClient.invalidateQueries({ queryKey: ['categories'] });
      queryClient.invalidateQueries({ queryKey: ['products'] });
      queryClient.invalidateQueries({ queryKey: ['inventory-dashboard'] });
      onSuccess?.(result);
    },
    onError: (err: Error) => {
      toast({ title: 'Error', description: err.message, variant: 'destructive' });
    },
  });
}

export function CategoryDot({ color }: { color: string | null }) {
  return (
    <span
      aria-hidden
      className="ring-ink/10 inline-block h-2 w-2 shrink-0 rounded-full ring-1"
      style={{ backgroundColor: color ?? '#9ca3af' }}
    />
  );
}

function ColorPicker({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  return (
    <div className="flex items-center gap-1.5" role="group" aria-label="Color">
      {COLORS.map((c) => (
        <button
          key={c.value}
          type="button"
          title={c.label}
          aria-label={c.label}
          aria-pressed={value === c.value}
          onClick={() => onChange(c.value)}
          className={cn(
            'ring-offset-background h-5 w-5 rounded-full ring-offset-2 transition-shadow',
            value === c.value ? 'ring-ink ring-2' : 'hover:ring-ink/30 hover:ring-2',
          )}
          style={{ backgroundColor: c.value }}
        />
      ))}
    </div>
  );
}

/**
 * Name + color + save. It is a <div>, not a <form>, because it is also used
 * inside the product form and HTML does not allow nested forms.
 */
export function CategoryFields({
  initial,
  pending,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial?: { name: string; color: string | null };
  pending: boolean;
  submitLabel: string;
  onSubmit: (values: { name: string; color: string }) => void;
  onCancel?: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [color, setColor] = useState(initial?.color ?? DEFAULT_COLOR);
  const canSubmit = name.trim().length > 0 && !pending;
  const submit = () => canSubmit && onSubmit({ name: name.trim(), color });

  return (
    <div className="border-ink/14 space-y-3 rounded-md border p-3">
      <Input
        autoFocus
        aria-label="Nombre de la categoría"
        placeholder="Ej: Bebidas, Repuestos, Servicios"
        maxLength={100}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            submit();
          }
        }}
      />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <ColorPicker value={color} onChange={setColor} />
        <div className="flex gap-2">
          {onCancel && (
            <Button type="button" variant="outline" size="sm" onClick={onCancel}>
              Cancelar
            </Button>
          )}
          <Button type="button" size="sm" disabled={!canSubmit} onClick={submit}>
            {pending ? 'Guardando...' : submitLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function useCreateCategory(onCreated?: (category: Category) => void) {
  return useCategoryMutation(
    (body: { name: string; color: string }) =>
      api.post<Category>('/inventory/products/categories', body),
    'Categoría creada',
    onCreated,
  );
}

export function CategoryManagerDialog({
  open,
  onOpenChange,
  onDeleted,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted?: (id: string) => void;
}) {
  const categories = useCategories();
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const create = useCreateCategory(() => setCreating(false));
  const update = useCategoryMutation(
    ({ id, ...body }: { id: string; name: string; color: string }) =>
      api.patch(`/inventory/products/categories/${id}`, body),
    'Categoría actualizada',
    () => setEditingId(null),
  );
  const remove = useCategoryMutation(
    async (id: string) => {
      await api.delete(`/inventory/products/categories/${id}`);
      return id;
    },
    'Categoría eliminada',
    (id) => {
      setDeletingId(null);
      onDeleted?.(id);
    },
  );

  const startEditing = (id: string) => {
    setCreating(false);
    setDeletingId(null);
    setEditingId(id);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-display">Categorías</DialogTitle>
        </DialogHeader>

        {categories.length === 0 && !creating && (
          <p className="text-muted-foreground text-sm">
            Todavía no hay categorías. Creá la primera para ordenar tus productos.
          </p>
        )}

        <ul className="divide-ink/10 divide-y">
          {categories.map((cat) => {
            if (editingId === cat.id) {
              return (
                <li key={cat.id} className="py-2">
                  <CategoryFields
                    initial={cat}
                    pending={update.isPending}
                    submitLabel="Guardar"
                    onSubmit={(values) => update.mutate({ id: cat.id, ...values })}
                    onCancel={() => setEditingId(null)}
                  />
                </li>
              );
            }
            const count = cat._count.products;
            const products = `${count} producto${count === 1 ? '' : 's'}`;
            if (deletingId === cat.id) {
              return (
                <li key={cat.id} className="flex items-center justify-between gap-3 py-2">
                  <p className="text-sm">
                    ¿Eliminar “{cat.name}”?
                    {count > 0 && ` ${products} queda${count === 1 ? '' : 'n'} sin categoría.`}
                  </p>
                  <div className="flex shrink-0 gap-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="No eliminar"
                      onClick={() => setDeletingId(null)}
                    >
                      <X className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Confirmar eliminación"
                      disabled={remove.isPending}
                      onClick={() => remove.mutate(cat.id)}
                    >
                      <Check className="text-destructive h-4 w-4" />
                    </Button>
                  </div>
                </li>
              );
            }
            return (
              <li key={cat.id} className="flex items-center gap-3 py-2">
                <CategoryDot color={cat.color} />
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{cat.name}</span>
                <span className="text-muted-foreground shrink-0 text-xs">{products}</span>
                <div className="flex shrink-0">
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Editar ${cat.name}`}
                    onClick={() => startEditing(cat.id)}
                  >
                    <Pencil className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Eliminar ${cat.name}`}
                    onClick={() => setDeletingId(cat.id)}
                  >
                    <Trash2 className="text-destructive h-4 w-4" />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>

        {creating ? (
          <CategoryFields
            pending={create.isPending}
            submitLabel="Crear"
            onSubmit={(values) => create.mutate(values)}
            onCancel={() => setCreating(false)}
          />
        ) : (
          <Button
            variant="outline"
            onClick={() => {
              setEditingId(null);
              setCreating(true);
            }}
          >
            <Plus className="mr-2 h-4 w-4" />
            Nueva categoría
          </Button>
        )}
      </DialogContent>
    </Dialog>
  );
}
