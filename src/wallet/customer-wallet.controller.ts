import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { CustomerJwtAuthGuard } from '../customer-auth/customer-jwt-auth.guard';
import {
  AuthCustomer,
  CurrentCustomer,
} from '../customer-auth/current-customer.decorator';
import { WalletService } from './wallet.service';
import {
  CheckoutPreviewQueryDto,
  ListWalletEntriesQueryDto,
  SubmitRefundDto,
} from './dto/wallet.dto';

@Controller('customer-wallet')
@UseGuards(CustomerJwtAuthGuard)
export class CustomerWalletController {
  constructor(private readonly wallet: WalletService) {}

  @Get()
  summary(@CurrentCustomer() customer: AuthCustomer) {
    return this.wallet.getSummary(customer.id);
  }

  @Get('entries')
  entries(
    @CurrentCustomer() customer: AuthCustomer,
    @Query() query: ListWalletEntriesQueryDto,
  ) {
    return this.wallet.getEntries(customer.id, query.page, query.pageSize);
  }

  @Get('checkout-preview')
  preview(
    @CurrentCustomer() customer: AuthCustomer,
    @Query() query: CheckoutPreviewQueryDto,
  ) {
    return this.wallet.checkoutPreview(
      customer.id,
      query.goodsTotal,
      query.cheapestLine,
    );
  }

  @Post('orders/:id/refund')
  refund(
    @CurrentCustomer() customer: AuthCustomer,
    @Param('id') id: string,
    @Body() dto: SubmitRefundDto,
  ) {
    return this.wallet.submitRefund(customer.id, id, dto.reason);
  }
}
