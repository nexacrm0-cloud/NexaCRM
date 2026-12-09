import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { isProspectDemoSlug } from '@nexa/database';
import { DemoService } from './demo.service';

/**
 * Housekeeping for time-boxed sales demo tenants.
 *
 * The deadline itself is enforced on the request path, so a prospect loses
 * access the exact millisecond the window closes — regardless of whether this
 * cron ran. The cron only takes care of the housekeeping once the window is
 * over:
 *   - a PER-PROSPECT tenant (`demo-…`, one per link) is deleted for good —
 *     re-seeding it would keep every prospect tenant alive forever;
 *   - the SHARED demo tenant is wiped back to the seed fixture and a fresh
 *     7 day window is opened for the next prospect.
 */
@Injectable()
export class DemoExpiryService {
  private readonly logger = new Logger(DemoExpiryService.name);

  constructor(private demoService: DemoService) {}

  @Cron(CronExpression.EVERY_HOUR)
  async expireDemoTenants() {
    try {
      const expired = await this.demoService.findExpiredDemoOrganizations();

      for (const org of expired) {
        if (isProspectDemoSlug(org.slug)) {
          this.logger.log(
            `Demo de prospecto "${org.slug}" venció (${org.demoExpiresAt?.toISOString()}). Borrando...`,
          );
          const deleted = await this.demoService.deleteProspectDemo(org.id);
          if (!deleted) {
            this.logger.warn(`Demo "${org.slug}" ya está siendo borrada por otro proceso.`);
          }
          continue;
        }

        this.logger.log(
          `Demo "${org.slug}" venció (${org.demoExpiresAt?.toISOString()}). Reseteando...`,
        );

        const result = await this.demoService.resetDemoTenant({ slug: org.slug });

        if (!result) {
          this.logger.warn(`Demo "${org.slug}" ya está siendo reseteado por otro proceso.`);
        }
      }
    } catch (err) {
      this.logger.error(
        `Error expirando demos: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
