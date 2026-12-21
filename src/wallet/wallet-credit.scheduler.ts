import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { WalletService } from './wallet.service';

@Injectable()
export class WalletCreditScheduler {
  private readonly logger = new Logger(WalletCreditScheduler.name);

  constructor(private readonly wallet: WalletService) {}

  @Cron(CronExpression.EVERY_10_MINUTES)
  async creditDueRewards() {
    try {
      await this.wallet.creditDueRewards();
    } catch (err) {
      this.logger.error('Referral wallet credit run failed', err as Error);
    }
  }
}
