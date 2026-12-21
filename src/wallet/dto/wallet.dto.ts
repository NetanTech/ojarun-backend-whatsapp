import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class ListWalletEntriesQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  pageSize?: number;
}

export class CheckoutPreviewQueryDto {
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  goodsTotal!: number;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  cheapestLine!: number;
}

export class SubmitRefundDto {
  @IsString()
  @MinLength(8)
  @MaxLength(1000)
  reason!: string;
}

export class ReviewRefundDto {
  @IsIn(['approved', 'rejected'])
  decision!: 'approved' | 'rejected';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reviewNote?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  refundAmount?: number;
}

export class AdjustWalletDto {
  @Type(() => Number)
  @IsNumber()
  amount!: number;

  @IsString()
  @MinLength(4)
  @MaxLength(300)
  reason!: string;
}

export class SearchWalletCustomersDto {
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  q!: string;
}

export class CostReportQueryDto {
  @IsOptional()
  @IsString()
  from?: string;

  @IsOptional()
  @IsString()
  to?: string;
}

export class UpdateProgrammeSettingsDto {
  @IsOptional()
  @IsBoolean()
  referralEnabled?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  referralRatePercent?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  deliveryDiscountAmount?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  deliveryDiscountOrders?: number;

  @IsString()
  @MinLength(4)
  @MaxLength(300)
  reason!: string;
}
