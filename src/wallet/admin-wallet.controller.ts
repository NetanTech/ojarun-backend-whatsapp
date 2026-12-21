import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { AdminRole, RefundRequestStatus } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { CurrentAdmin, AuthAdmin } from '../auth/current-admin.decorator';
import { WalletService } from './wallet.service';
import { ProgrammeSettingsService } from './programme-settings.service';
import {
  AdjustWalletDto,
  CostReportQueryDto,
  ReviewRefundDto,
  SearchWalletCustomersDto,
  UpdateProgrammeSettingsDto,
} from './dto/wallet.dto';

@Controller('admin-wallet')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(
  AdminRole.admin,
  AdminRole.superadmin,
  AdminRole.customer_care,
  AdminRole.customer_support,
)
export class AdminWalletController {
  constructor(
    private readonly wallet: WalletService,
    private readonly settings: ProgrammeSettingsService,
  ) {}

  @Get('referrals')
  referrals() {
    return this.wallet.listReferralRewards();
  }

  @Get('refunds')
  refunds(@Query('status') status?: RefundRequestStatus) {
    return this.wallet.listRefunds(status);
  }

  @Post('refunds/:id/review')
  review(
    @Param('id') id: string,
    @Body() dto: ReviewRefundDto,
    @CurrentAdmin() admin: AuthAdmin,
  ) {
    return this.wallet.reviewRefund(id, dto.decision, dto.reviewNote, dto.refundAmount, admin);
  }

  @Get('customers')
  customers(@Query() query: SearchWalletCustomersDto) {
    return this.wallet.searchCustomers(query.q);
  }

  @Get('customers/:id')
  customer(@Param('id') id: string) {
    return this.wallet.getCustomerLedger(id);
  }

  @Post('customers/:id/adjust')
  @Roles(AdminRole.admin, AdminRole.superadmin)
  adjust(
    @Param('id') id: string,
    @Body() dto: AdjustWalletDto,
    @CurrentAdmin() admin: AuthAdmin,
  ) {
    return this.wallet.adjustWallet(id, dto.amount, dto.reason, admin);
  }

  @Get('settings')
  programmeSettings() {
    return this.settings.get();
  }

  @Get('settings/changes')
  settingChanges() {
    return this.settings.listChanges();
  }

  @Patch('settings')
  @Roles(AdminRole.admin, AdminRole.superadmin)
  updateSettings(
    @Body() dto: UpdateProgrammeSettingsDto,
    @CurrentAdmin() admin: AuthAdmin,
  ) {
    return this.settings.update(admin, dto);
  }

  @Get('report')
  report(@Query() query: CostReportQueryDto) {
    return this.wallet.costReport(query.from, query.to);
  }
}
