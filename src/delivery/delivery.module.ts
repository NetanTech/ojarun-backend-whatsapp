import { Module } from '@nestjs/common';
import { WalletModule } from '../wallet/wallet.module';
import { AddressValidationService } from './address-validation.service';
import { DeliveryPricingService } from './delivery-pricing.service';
import { DeliveryController } from './delivery.controller';
import { OrsClient } from './ors.client';

/**
 * Location + delivery pricing. Deliberately depends on nothing in webhooks or
 * orders so both can import it without a circular reference.
 */
@Module({
  imports: [WalletModule],
  controllers: [DeliveryController],
  providers: [AddressValidationService, DeliveryPricingService, OrsClient],
  exports: [AddressValidationService, DeliveryPricingService, OrsClient],
})
export class DeliveryModule {}
