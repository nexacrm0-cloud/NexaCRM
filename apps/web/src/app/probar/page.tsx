'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2, ShieldCheck } from 'lucide-react';
import { API_BASE } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { AuthShell } from '@/components/auth/auth-shell';

/**
 * The FIXED public demo link: `/probar?origen=instagram&u=<handle>`.
 *
 * It never expires. Every visit asks the API for a brand-new, isolated 7 day
 * demo tenant and hands over to the one-click page (`/demo/<token>`), which
 * opens the session — so the link in the Instagram auto-DM and in the
 * campaigns never has to be replaced again.
 */
export default function ProbarNexaPage() {
  const router = useRouter();
  const [error, setError] = useState('');
  const started = useRef(false);

  useEffect(() => {
    // StrictMode mounts effects twice in dev: open ONE demo per visit.
    if (started.current) return;
    started.current = true;

    const query = new URLSearchParams(window.location.search);
    const origen = query.get('origen') ?? undefined;
    const usuario = query.get('u') ?? undefined;

    (async () => {
      try {
        const response = await fetch(`${API_BASE}/demo/probar`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ origen, usuario }),
        });
        const body = await response.json().catch(() => null);

        if (!response.ok || !body?.data?.path) {
          setError(
            response.status === 429
              ? 'Ya abriste varias demos hace un rato o hoy se abrieron muchas. Escribinos y te la activamos al toque.'
              : 'No pudimos abrir tu demo. Intentá de nuevo en un momento.',
          );
          return;
        }

        router.replace(body.data.path);
      } catch {
        setError('No pudimos abrir tu demo. Revisá tu conexión e intentá de nuevo.');
      }
    })();
  }, [router]);

  if (error) {
    return (
      <AuthShell eyebrow="Demo Nexa" title="No pudimos abrir tu demo">
        <p className="text-ink-3 text-sm">{error}</p>
        <Button className="mt-6 w-full" onClick={() => window.location.reload()}>
          Intentar de nuevo
        </Button>
      </AuthShell>
    );
  }

  return (
    <AuthShell eyebrow="Demo Nexa" title="Armando tu demo…">
      <div className="flex flex-col items-center gap-4 py-6 text-center">
        <Loader2 className="text-ink-3 h-6 w-6 animate-spin" strokeWidth={1.5} />
        <p className="text-ink-3 text-sm">
          Estamos creando tu cuenta de prueba con datos de ejemplo. Son unos segundos.
        </p>
        <p className="eyebrow text-ink-3 flex items-center justify-center gap-1.5">
          <ShieldCheck className="h-3.5 w-3.5" strokeWidth={1.5} />7 días gratis · sólo vos ves
          estos datos
        </p>
      </div>
    </AuthShell>
  );
}
