import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { AuthModule } from '../auth/auth.module';
import { WalletService } from './wallet.service';
import { WalletCreditScheduler } from './wallet-credit.scheduler';
import { ProgrammeSettingsService } from './programme-settings.service';
import { CustomerWalletController } from './customer-wallet.controller';
import { AdminWalletController } from './admin-wallet.controller';

@Module({
  imports: [NotificationsModule, AuthModule],
  controllers: [CustomerWalletController, AdminWalletController],
  providers: [WalletService, WalletCreditScheduler, ProgrammeSettingsService],
  exports: [WalletService],
})
export class WalletModule {}
