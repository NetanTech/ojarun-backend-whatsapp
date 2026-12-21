import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { RefundRequestStatus } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { WalletService } from './wallet.service';
import { AdjustWalletDto, ReviewRefundDto } from './dto/wallet.dto';

@Controller('admin-wallet')
@UseGuards(JwtAuthGuard)
export class AdminWalletController {
  constructor(private readonly wallet: WalletService) {}

  @Get('referrals')
  referrals() {
    return this.wallet.listReferralRewards();
  }

  @Get('refunds')
  refunds(@Query('status') status?: RefundRequestStatus) {
    return this.wallet.listRefunds(status);
  }

  @Post('refunds/:id/review')
  review(@Param('id') id: string, @Body() dto: ReviewRefundDto) {
    return this.wallet.reviewRefund(id, dto.decision, dto.reviewNote, dto.refundAmount);
  }

  @Post('customers/:id/adjust')
  adjust(@Param('id') id: string, @Body() dto: AdjustWalletDto) {
    return this.wallet.adjustWallet(id, dto.amount, dto.reason);
  }
}
