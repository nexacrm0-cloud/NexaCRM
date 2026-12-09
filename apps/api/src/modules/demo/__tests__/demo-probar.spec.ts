import { HttpException } from '@nestjs/common';
import { isProspectDemoSlug } from '@nexa/database';
import type { PrismaService } from '@nexa/database';
import type { JwtService } from '@nestjs/jwt';
import type { AuthService } from '../../auth/auth.service';
import { DemoAccessService, PUBLIC_DEMO_EMAIL_DOMAIN } from '../demo-access.service';
import { DemoExpiryService } from '../demo-expiry.service';
import type { DemoService } from '../demo.service';

describe('Link fijo de demo (/probar)', () => {
  const build = (openedToday = 0) => {
    const prisma = { organization: { count: jest.fn().mockResolvedValue(openedToday) } };
    const service = new DemoAccessService(
      prisma as unknown as PrismaService,
      {} as JwtService,
      {} as AuthService,
    );
    const createDemoAccess = jest.spyOn(service, 'createDemoAccess').mockResolvedValue({
      url: 'https://nexa.test/demo/tok',
      path: '/demo/tok',
      email: 'x',
      password: 'secreto',
      organizationId: 'org-1',
      slug: 'demo-p-instagram-abcd1234',
      expiresAt: '2026-12-16T12:00:00.000Z',
    });
    return { service, prisma, createDemoAccess };
  };

  afterEach(() => {
    delete process.env.DEMO_PUBLIC_DAILY_LIMIT;
  });

  it('abre una demo nueva y devuelve solo el link de un clic (nunca la contraseña)', async () => {
    const { service, createDemoAccess } = build();

    const result = await service.createPublicDemo({ origen: 'instagram', usuario: '@cafe.centro' });

    expect(result).toEqual({ path: '/demo/tok', expiresAt: '2026-12-16T12:00:00.000Z' });
    const request = createDemoAccess.mock.calls[0]![0];
    expect(request.name).toBe('Prospecto · Instagram @cafe.centro');
    expect(request.slugBase).toBe('p-instagram');
    expect(request.email.endsWith(`@${PUBLIC_DEMO_EMAIL_DOMAIN}`)).toBe(true);
  });

  it('cada visita usa un usuario distinto (una demo por persona)', async () => {
    const { service, createDemoAccess } = build();

    await service.createPublicDemo({});
    await service.createPublicDemo({});

    const [a, b] = createDemoAccess.mock.calls.map((call) => call[0].email);
    expect(a).not.toBe(b);
    expect(createDemoAccess.mock.calls[0]![0].name).toBe('Prospecto · Web');
  });

  it('respeta el tope diario de demos públicas', async () => {
    process.env.DEMO_PUBLIC_DAILY_LIMIT = '5';
    const { service, createDemoAccess } = build(5);

    await expect(service.createPublicDemo({ origen: 'instagram' })).rejects.toBeInstanceOf(
      HttpException,
    );
    expect(createDemoAccess).not.toHaveBeenCalled();
  });
});

describe('Vencimiento de demos', () => {
  it('distingue demos de prospecto de la demo compartida', () => {
    expect(isProspectDemoSlug('demo-p-instagram-abcd1234')).toBe(true);
    expect(isProspectDemoSlug('demo-cafe-del-centro-1a2b3c4d')).toBe(true);
    expect(isProspectDemoSlug('nexa-demo')).toBe(false);
    expect(isProspectDemoSlug('mi-empresa')).toBe(false);
  });

  it('borra las demos de prospecto vencidas y resetea la compartida', async () => {
    const demoService = {
      findExpiredDemoOrganizations: jest.fn().mockResolvedValue([
        { id: 'org-p', slug: 'demo-p-instagram-abcd1234', demoExpiresAt: new Date() },
        { id: 'org-shared', slug: 'nexa-demo', demoExpiresAt: new Date() },
      ]),
      deleteProspectDemo: jest.fn().mockResolvedValue(true),
      resetDemoTenant: jest.fn().mockResolvedValue({}),
    };

    await new DemoExpiryService(demoService as unknown as DemoService).expireDemoTenants();

    expect(demoService.deleteProspectDemo).toHaveBeenCalledWith('org-p');
    expect(demoService.deleteProspectDemo).toHaveBeenCalledTimes(1);
    expect(demoService.resetDemoTenant).toHaveBeenCalledWith({ slug: 'nexa-demo' });
    expect(demoService.resetDemoTenant).toHaveBeenCalledTimes(1);
  });
});
