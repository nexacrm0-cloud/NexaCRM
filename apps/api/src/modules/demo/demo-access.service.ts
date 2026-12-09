import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomBytes } from 'crypto';
import { PrismaService } from '@nexa/database';
import {
  DEMO_ACCOUNTS,
  DemoAccount,
  PROSPECT_DEMO_SLUG_PREFIX,
  demoExpiryFromNow,
  resetDemoTenant,
} from '@nexa/database';
import { DEMO_EXPIRED_MESSAGE, isDemoExpired } from '@nexa/shared';
import { AuthService } from '../auth/auth.service';

export type DemoAccessRequest = {
  /** Email of the prospect: it becomes the OWNER login of their own tenant. */
  email: string;
  /** Company / prospect name, shown in the org and used in the URL slug. */
  name?: string;
  /** Contact name of the prospect (defaults to the email local part). */
  contactName?: string;
  /** Base of the tenant slug (defaults to the company name). */
  slugBase?: string;
};

export type PublicDemoRequest = {
  /** Campaign / channel the prospect came from (e.g. "instagram", "sabueso"). */
  origen?: string;
  /** Instagram (or other) handle of the prospect, when the link carries it. */
  usuario?: string;
};

/** Every tenant opened from the public link shares this slug prefix. */
export const PUBLIC_DEMO_SLUG_PREFIX = `${PROSPECT_DEMO_SLUG_PREFIX}p-`;
/** Login domain of the anonymous owner of a public demo: never deliverable. */
export const PUBLIC_DEMO_EMAIL_DOMAIN = 'demo.nexacrm.invalid';
const DEFAULT_PUBLIC_DAILY_LIMIT = 40;

export type DemoAccessGrant = {
  /** One-click URL the prospect opens. */
  url: string;
  /** Path of that URL on the web (`/demo/<token>`). */
  path: string;
  email: string;
  password: string;
  organizationId: string;
  slug: string;
  expiresAt: string;
};

/**
 * Grants a PROSPECT its own demo tenant and a one-click link.
 *
 * Every prospect gets a SEPARATE organization (a separate tenant), so the
 * Row Level Security policies isolate them completely: the prospect only ever
 * sees their own demo data, and whatever they create stays in their tenant.
 *
 * The link carries a signed token that the web exchanges for a normal
 * session (`GET /demo/session/:token`), so the prospect does not have to type
 * credentials. The token expires with the demo window.
 */
@Injectable()
export class DemoAccessService {
  private readonly logger = new Logger(DemoAccessService.name);

  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
    private authService: AuthService,
  ) {}

  /**
   * Creates (or re-opens) the demo tenant of a prospect and mints the
   * one-click link.
   */
  async createDemoAccess(request: DemoAccessRequest): Promise<DemoAccessGrant> {
    const email = request.email.trim().toLowerCase();
    const companyName = (request.name ?? 'Nexa Demo').trim();
    const contactName = (request.contactName ?? email.split('@')[0]).trim();

    // The prospect may already have a demo from a previous conversation: in
    // that case we REOPEN the same tenant (fresh window, fresh seed) instead
    // of creating a second one — the email is unique across the platform.
    const existingUser = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true, organizationId: true, organization: { select: { slug: true } } },
    });

    const slug = existingUser?.organization.slug ?? this.buildSlug(request.slugBase ?? companyName);
    const demoExpiresAt = demoExpiryFromNow();

    // Support accounts for the tenant: unique emails (the shared demo
    // logins belong to the shared demo tenant only).
    const accounts: DemoAccount[] = [
      {
        id: `demo-${slug}-owner`,
        email,
        password: this.buildPassword(),
        firstName: this.firstName(contactName),
        lastName: this.lastName(contactName),
        role: 'OWNER',
      },
      ...DEMO_ACCOUNTS.filter((account) => account.role !== 'OWNER').map((account, index) => ({
        ...account,
        id: `demo-${slug}-${index + 1}`,
        email: `demo-${slug}-${index + 1}@nexacrm.com`,
      })),
    ];

    const result = await resetDemoTenant(this.prisma, {
      slug,
      name: companyName,
      plan: 'pro',
      isDemo: true,
      demoExpiresAt,
      accounts,
    });

    if (!result) {
      throw new UnauthorizedException(
        'Otro proceso está reseteando esta demo. Reintentá en un momento.',
      );
    }

    const owner = result.accounts.find((account) => account.email === email);
    if (!owner) {
      throw new UnauthorizedException('No se pudo crear la cuenta de la demo.');
    }

    const token = await this.jwtService.signAsync(
      {
        sub: owner.id,
        organizationId: result.organizationId,
        email,
        type: 'demo-access',
      },
      {
        secret: this.demoSecret(),
        expiresIn: Math.max(60, Math.floor((demoExpiresAt.getTime() - Date.now()) / 1000)),
      },
    );

    const frontendUrl = (process.env.FRONTEND_URL || 'http://localhost:3000').replace(/\/$/, '');

    this.logger.log(`Demo creada para ${email} (${slug}) hasta ${demoExpiresAt.toISOString()}`);

    const path = `/demo/${token}`;
    return {
      url: `${frontendUrl}${path}`,
      path,
      email,
      password: owner.password,
      organizationId: result.organizationId,
      slug: result.slug,
      expiresAt: demoExpiresAt.toISOString(),
    };
  }

  /**
   * Opens a brand-new demo for an ANONYMOUS visitor of the public link
   * (`/probar`). Nobody has to mint a link by hand any more: the fixed link
   * never expires, every visit gets its own 7 day tenant.
   *
   * Abuse guard: besides the per-IP throttle of the controller, at most
   * `DEMO_PUBLIC_DAILY_LIMIT` public demos (default 40) are opened in any
   * rolling 24 h window; expired ones are deleted by the hourly cron.
   */
  async createPublicDemo(request: PublicDemoRequest): Promise<{ path: string; expiresAt: string }> {
    const limit = Number(process.env.DEMO_PUBLIC_DAILY_LIMIT) || DEFAULT_PUBLIC_DAILY_LIMIT;
    const openedToday = await this.prisma.organization.count({
      where: {
        isDemo: true,
        slug: { startsWith: PUBLIC_DEMO_SLUG_PREFIX },
        createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
      },
    });
    if (openedToday >= limit) {
      this.logger.warn(`Tope diario de demos públicas alcanzado (${openedToday}/${limit}).`);
      throw new HttpException(
        'Hoy se abrieron muchas demos. Escribinos y te la activamos al toque.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const origen = request.origen ?? 'web';
    const usuario = request.usuario?.replace(/^@/, '');
    const label = origen.charAt(0).toUpperCase() + origen.slice(1);
    const name = `Prospecto · ${label}${usuario ? ` @${usuario}` : ''}`;
    const email = `prospecto-${randomBytes(6).toString('hex')}@${PUBLIC_DEMO_EMAIL_DOMAIN}`;

    const grant = await this.createDemoAccess({
      email,
      name,
      contactName: 'Prospecto Nexa',
      // buildSlug() adds the "demo-" prefix: "p-<origen>" → "demo-p-<origen>-<hex>".
      slugBase: `p-${origen}`,
    });

    this.logger.log(`Demo pública abierta: ${name} (${grant.slug})`);
    return { path: grant.path, expiresAt: grant.expiresAt };
  }

  /**
   * Per-prospect demos that are still open (sales tool): who tried NEXA,
   * from which campaign, and until when.
   */
  async listProspectDemos() {
    const orgs = await this.prisma.organization.findMany({
      where: { isDemo: true, slug: { startsWith: PROSPECT_DEMO_SLUG_PREFIX } },
      select: { name: true, slug: true, createdAt: true, demoExpiresAt: true },
      orderBy: { createdAt: 'desc' },
    });
    return orgs.map((org) => ({
      ...org,
      publica: org.slug.startsWith(PUBLIC_DEMO_SLUG_PREFIX),
    }));
  }

  /**
   * Exchanges a demo link token for a regular session.
   *
   * The demo deadline is enforced HERE as well: a link whose tenant already
   * expired cannot be exchanged, even if the token itself is still valid.
   */
  async exchangeDemoToken(token: string) {
    let payload: { sub: string; organizationId: string; email: string; type?: string };
    try {
      payload = await this.jwtService.verifyAsync(token, { secret: this.demoSecret() });
    } catch {
      throw new UnauthorizedException('Link de demo inválido o vencido.');
    }

    if (payload.type !== 'demo-access') {
      throw new UnauthorizedException('Link de demo inválido o vencido.');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      include: {
        organization: { select: { name: true, plan: true, isDemo: true, demoExpiresAt: true } },
      },
    });

    if (!user || !user.isActive) {
      throw new UnauthorizedException('La demo ya no está disponible.');
    }

    if (isDemoExpired(user.organization)) {
      throw new UnauthorizedException(DEMO_EXPIRED_MESSAGE);
    }

    const { accessToken, refreshToken } = await this.authService.issueSession({
      id: user.id,
      email: user.email,
      organizationId: user.organizationId,
      role: user.role,
    });

    return {
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        avatarUrl: user.avatarUrl,
        phone: user.phone,
        role: user.role,
        organizationId: user.organizationId,
        organizationName: user.organization.name,
        organizationPlan: user.organization.plan,
        isDemo: user.organization.isDemo,
        demoExpiresAt: user.organization.demoExpiresAt,
      },
    };
  }

  private demoSecret(): string {
    return process.env.JWT_DEMO_ACCESS_SECRET || process.env.JWT_SECRET || 'nexa-demo-access';
  }

  private buildSlug(name: string): string {
    const base = name
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24);
    const suffix = randomBytes(4).toString('hex');
    return `demo-${base || 'prospect'}-${suffix}`;
  }

  private buildPassword(): string {
    return randomBytes(9).toString('base64url');
  }

  private firstName(contactName: string): string {
    return contactName.split(/\s+/)[0] || 'Demo';
  }

  private lastName(contactName: string): string {
    const parts = contactName.split(/\s+/);
    return parts.length > 1 ? parts.slice(1).join(' ') : 'Nexa';
  }
}
