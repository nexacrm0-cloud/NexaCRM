'use client';

import { useState } from 'react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { CategoryDot, CategoryFields, useCategories, useCreateCategory } from './category-manager';

const NONE = 'none';
const CREATE = 'create';

/** Category picker for the product form, with inline creation. */
export function CategorySelect({
  id,
  value,
  onChange,
}: {
  id: string;
  /** Category id, or '' for none. */
  value: string;
  onChange: (categoryId: string) => void;
}) {
  const categories = useCategories();
  const [creating, setCreating] = useState(false);
  const create = useCreateCategory((category) => {
    onChange(category.id);
    setCreating(false);
  });

  if (creating) {
    return (
      <CategoryFields
        pending={create.isPending}
        submitLabel="Crear"
        onSubmit={(values) => create.mutate(values)}
        onCancel={() => setCreating(false)}
      />
    );
  }

  return (
    <Select
      value={value || NONE}
      onValueChange={(v) => {
        if (v === CREATE) setCreating(true);
        else onChange(v === NONE ? '' : v);
      }}
    >
      <SelectTrigger id={id}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>Sin categoría</SelectItem>
        {categories.map((cat) => (
          <SelectItem key={cat.id} value={cat.id}>
            <span className="flex items-center gap-2">
              <CategoryDot color={cat.color} />
              {cat.name}
            </span>
          </SelectItem>
        ))}
        <SelectItem value={CREATE}>+ Nueva categoría</SelectItem>
      </SelectContent>
    </Select>
  );
}
