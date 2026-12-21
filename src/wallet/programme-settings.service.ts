import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuthAdmin } from '../auth/current-admin.decorator';
import { naira } from './wallet.util';

export type ProgrammeSettingsView = {
  referralEnabled: boolean;
  referralRatePercent: number;
  deliveryDiscountAmount: number;
  deliveryDiscountOrders: number;
  updatedAt: Date;
  updatedByEmail: string | null;
};

@Injectable()
export class ProgrammeSettingsService {
  constructor(private readonly prisma: PrismaService) {}

  async get(): Promise<ProgrammeSettingsView> {
    const row = await this.prisma.programmeSettings.upsert({
      where: { id: 'default' },
      update: {},
      create: { id: 'default' },
    });
    return this.serialize(row);
  }

  async listChanges() {
    const rows = await this.prisma.programmeSettingChange.findMany({
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return rows.map((row) => ({
      id: row.id,
      adminEmail: row.adminEmail,
      field: row.field,
      previousValue: row.previousValue,
      newValue: row.newValue,
      reason: row.reason,
      createdAt: row.createdAt,
    }));
  }

  async update(
    admin: AuthAdmin,
    input: {
      referralEnabled?: boolean;
      referralRatePercent?: number;
      deliveryDiscountAmount?: number;
      deliveryDiscountOrders?: number;
      reason: string;
    },
  ) {
    const reason = input.reason.trim();
    if (reason.length < 4) {
      throw new BadRequestException('Give a reason for this settings change.');
    }

    const current = await this.get();
    const next = {
      referralEnabled: input.referralEnabled ?? current.referralEnabled,
      referralRatePercent:
        input.referralRatePercent == null
          ? current.referralRatePercent
          : naira(input.referralRatePercent),
      deliveryDiscountAmount:
        input.deliveryDiscountAmount == null
          ? current.deliveryDiscountAmount
          : naira(input.deliveryDiscountAmount),
      deliveryDiscountOrders:
        input.deliveryDiscountOrders ?? current.deliveryDiscountOrders,
    };

    if (next.referralRatePercent < 0 || next.referralRatePercent > 100) {
      throw new BadRequestException('Referral rate must be between 0 and 100.');
    }
    if (next.deliveryDiscountAmount < 0) {
      throw new BadRequestException('Delivery discount cannot be negative.');
    }
    if (
      !Number.isInteger(next.deliveryDiscountOrders) ||
      next.deliveryDiscountOrders < 0 ||
      next.deliveryDiscountOrders > 20
    ) {
      throw new BadRequestException('Delivery offer count must be a whole number from 0 to 20.');
    }

    const changes: Array<{ field: string; previousValue: string; newValue: string }> = [];
    const record = (field: string, previousValue: string, newValue: string) => {
      if (previousValue !== newValue) {
        changes.push({ field, previousValue, newValue });
      }
    };
    record('referralEnabled', String(current.referralEnabled), String(next.referralEnabled));
    record(
      'referralRatePercent',
      current.referralRatePercent.toFixed(2),
      next.referralRatePercent.toFixed(2),
    );
    record(
      'deliveryDiscountAmount',
      current.deliveryDiscountAmount.toFixed(2),
      next.deliveryDiscountAmount.toFixed(2),
    );
    record(
      'deliveryDiscountOrders',
      String(current.deliveryDiscountOrders),
      String(next.deliveryDiscountOrders),
    );

    if (changes.length === 0) {
      throw new BadRequestException('No programme settings changed.');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.programmeSettings.update({
        where: { id: 'default' },
        data: {
          referralEnabled: next.referralEnabled,
          referralRatePercent: new Prisma.Decimal(next.referralRatePercent.toFixed(2)),
          deliveryDiscountAmount: new Prisma.Decimal(next.deliveryDiscountAmount.toFixed(2)),
          deliveryDiscountOrders: next.deliveryDiscountOrders,
          updatedByAdminId: admin.id,
          updatedByEmail: admin.email,
        },
      });
      await tx.programmeSettingChange.createMany({
        data: changes.map((change) => ({
          adminId: admin.id,
          adminEmail: admin.email,
          field: change.field,
          previousValue: change.previousValue,
          newValue: change.newValue,
          reason,
        })),
      });
    });

    return this.get();
  }

  private serialize(row: {
    referralEnabled: boolean;
    referralRatePercent: Prisma.Decimal;
    deliveryDiscountAmount: Prisma.Decimal;
    deliveryDiscountOrders: number;
    updatedAt: Date;
    updatedByEmail: string | null;
  }): ProgrammeSettingsView {
    return {
      referralEnabled: row.referralEnabled,
      referralRatePercent: Number(row.referralRatePercent),
      deliveryDiscountAmount: Number(row.deliveryDiscountAmount),
      deliveryDiscountOrders: row.deliveryDiscountOrders,
      updatedAt: row.updatedAt,
      updatedByEmail: row.updatedByEmail,
    };
  }
}
