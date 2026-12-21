import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { WalletService } from './wallet.service';
import { WalletCreditScheduler } from './wallet-credit.scheduler';
import { CustomerWalletController } from './customer-wallet.controller';
import { AdminWalletController } from './admin-wallet.controller';

@Module({
  imports: [NotificationsModule],
  controllers: [CustomerWalletController, AdminWalletController],
  providers: [WalletService, WalletCreditScheduler],
  exports: [WalletService],
})
export class WalletModule {}
