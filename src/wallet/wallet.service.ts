import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  DeliveryOfferStatus,
  OrderStatus,
  Prisma,
  ReferralRewardStatus,
  RefundRequestStatus,
  WalletEntryType,
} from '@prisma/client';
import { randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  CREDIT_DELAY_MS,
  NEW_CUSTOMER_DELIVERY_ORDERS,
  REFERRAL_RATE_PERCENT,
  REFUND_WINDOW_MS,
  deliveryDiscountFor,
  eligibleGoodsValue,
  naira,
  referralRewardAmount,
} from './wallet.util';

type Tx = Prisma.TransactionClient;

@Injectable()
export class WalletService {
  private readonly logger = new Logger(WalletService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  async getSummary(customerId: string) {
    const customer = await this.prisma.customer.findUnique({
      where: { id: customerId },
      select: {
        walletBalance: true,
        points: true,
        referralCode: true,
        _count: { select: { referrals: true } },
      },
    });
    if (!customer) throw new NotFoundException('Customer not found');

    const [pending, credited, redeemed] = await Promise.all([
      this.prisma.referralReward.aggregate({
        where: { referrerId: customerId, status: ReferralRewardStatus.pending },
        _sum: { amount: true },
      }),
      this.prisma.walletEntry.aggregate({
        where: {
          customerId,
          type: WalletEntryType.referral_credit,
          status: 'posted',
        },
        _sum: { amount: true },
      }),
      this.prisma.walletEntry.aggregate({
        where: {
          customerId,
          type: {
            in: [WalletEntryType.redemption, WalletEntryType.redemption_reversal],
          },
          status: 'posted',
        },
        _sum: { amount: true },
      }),
    ]);

    const creditUsed = Math.max(0, naira(-Number(redeemed._sum.amount ?? 0)));

    return {
      walletBalance: Number(customer.walletBalance),
      pendingReferral: Number(pending._sum.amount ?? 0),
      totalEarned: Number(credited._sum.amount ?? 0),
      totalRedeemed: creditUsed,
      frozenPoints: customer.points,
      referralCode: customer.referralCode,
      referralCount: customer._count.referrals,
    };
  }

  async getEntries(customerId: string, page = 1, pageSize = 5) {
    const safePage = Math.max(1, page);
    const safePageSize = Math.min(50, Math.max(1, pageSize));
    const skip = (safePage - 1) * safePageSize;

    const [items, total] = await Promise.all([
      this.prisma.walletEntry.findMany({
        where: { customerId },
        orderBy: { createdAt: 'desc' },
        skip,
        take: safePageSize,
      }),
      this.prisma.walletEntry.count({ where: { customerId } }),
    ]);

    return {
      items: items.map((entry) => ({
        id: entry.id,
        date: entry.createdAt.toISOString().slice(0, 10),
        description: entry.description,
        type: Number(entry.amount) < 0 ? 'redeemed' : 'earned',
        status: entry.status === 'void' ? 'failed' : 'successful',
        amount: Number(entry.amount),
      })),
      page: safePage,
      pageSize: safePageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / safePageSize)),
    };
  }

  /**
   * A customer who already completed an order before this programme started
   * does not get the new-customer delivery offer. Customers already inside
   * the programme keep any unused slots from their first three completions.
   */
  async deliveryOfferFor(customerId: string, deliveryFee: number) {
    const [delivered, uses] = await Promise.all([
      this.prisma.order.count({
        where: { customerId, status: OrderStatus.delivered },
      }),
      this.prisma.deliveryOfferUse.count({
        where: {
          customerId,
          status: { in: [DeliveryOfferStatus.reserved, DeliveryOfferStatus.consumed] },
        },
      }),
    ]);

    if (delivered > 0 && uses === 0) {
      return { eligible: false, discount: 0, remaining: 0 };
    }

    const remaining = Math.max(0, NEW_CUSTOMER_DELIVERY_ORDERS - delivered - (
      await this.prisma.deliveryOfferUse.count({
        where: { customerId, status: DeliveryOfferStatus.reserved },
      })
    ));
    if (remaining <= 0) {
      return { eligible: false, discount: 0, remaining: 0 };
    }

    const discount = deliveryDiscountFor(deliveryFee);
    return {
      eligible: discount > 0,
      discount,
      remaining,
      originalFee: deliveryFee,
    };
  }

  async checkoutPreview(customerId: string, goodsTotal: number, cheapestLine: number) {
    const summary = await this.getSummary(customerId);
    const balance = summary.walletBalance;
    const canRedeem = balance > 0 && cheapestLine > 0 && balance >= cheapestLine;
    const applicable = canRedeem ? naira(Math.min(balance, Math.max(goodsTotal, 0))) : 0;
    return {
      walletBalance: balance,
      canRedeem,
      applicable,
      cheapestLine,
    };
  }

  async reserveCheckout(input: {
    customerId: string;
    orderId: string;
    deliveryDiscount: number;
    walletAmount: number;
  }) {
    await this.prisma.$transaction(async (tx) => {
      if (input.deliveryDiscount > 0) {
        await tx.deliveryOfferUse.create({
          data: {
            customerId: input.customerId,
            orderId: input.orderId,
            amount: new Prisma.Decimal(input.deliveryDiscount.toFixed(2)),
            status: DeliveryOfferStatus.reserved,
          },
        });
      }
      if (input.walletAmount > 0) {
        await this.postEntry(tx, {
          customerId: input.customerId,
          orderId: input.orderId,
          type: WalletEntryType.redemption,
          amount: -input.walletAmount,
          description: `Wallet credit used on order ${input.orderId.slice(0, 8).toUpperCase()}`,
          reference: `redeem:${input.orderId}`,
        });
      }
    });
  }

  async onOrderPlaced(orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { customer: { select: { id: true, referredById: true } } },
    });
    if (!order?.customer.referredById) return;

    const eligible = eligibleGoodsValue(Number(order.subtotal), Number(order.discountAmount));
    const amount = referralRewardAmount(eligible);
    if (amount <= 0) return;

    try {
      await this.prisma.referralReward.create({
        data: {
          referrerId: order.customer.referredById,
          referredCustomerId: order.customerId,
          orderId: order.id,
          eligibleGoods: new Prisma.Decimal(eligible.toFixed(2)),
          ratePercent: new Prisma.Decimal(REFERRAL_RATE_PERCENT.toFixed(2)),
          amount: new Prisma.Decimal(amount.toFixed(2)),
          status: ReferralRewardStatus.pending,
        },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return;
      }
      this.logger.error(`Could not record pending referral reward for ${orderId}`, err as Error);
    }
  }

  async onOrderCancelled(orderId: string) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order) return;

    await this.prisma.$transaction(async (tx) => {
      await tx.referralReward.updateMany({
        where: { orderId, status: ReferralRewardStatus.pending },
        data: { status: ReferralRewardStatus.void },
      });

      const offer = await tx.deliveryOfferUse.findUnique({ where: { orderId } });
      if (offer && offer.status === DeliveryOfferStatus.reserved) {
        await tx.deliveryOfferUse.update({
          where: { id: offer.id },
          data: { status: DeliveryOfferStatus.released },
        });
      }

      await this.reverseRedemption(tx, order.customerId, orderId, Number(order.walletAmount));
    });
  }

  async onOrderDelivered(orderId: string) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order || order.status !== OrderStatus.delivered) return;

    const deliveredAt = order.deliveredAt ?? new Date();
    if (!order.deliveredAt) {
      await this.prisma.order.update({
        where: { id: orderId },
        data: { deliveredAt },
      });
    }

    const offer = await this.prisma.deliveryOfferUse.findUnique({ where: { orderId } });
    if (offer && offer.status === DeliveryOfferStatus.reserved) {
      await this.prisma.deliveryOfferUse.update({
        where: { id: offer.id },
        data: { status: DeliveryOfferStatus.consumed },
      });
    }

    const reward = await this.prisma.referralReward.findUnique({ where: { orderId } });
    if (!reward || reward.status !== ReferralRewardStatus.pending) return;

    const eligible = eligibleGoodsValue(Number(order.subtotal), Number(order.discountAmount));
    const amount = referralRewardAmount(eligible);
    await this.prisma.referralReward.update({
      where: { id: reward.id },
      data: {
        eligibleGoods: new Prisma.Decimal(eligible.toFixed(2)),
        amount: new Prisma.Decimal(amount.toFixed(2)),
        creditDueAt: new Date(deliveredAt.getTime() + CREDIT_DELAY_MS),
        status: amount > 0 ? ReferralRewardStatus.pending : ReferralRewardStatus.void,
      },
    });
  }

  async creditDueRewards(now = new Date()) {
    const due = await this.prisma.referralReward.findMany({
      where: {
        status: ReferralRewardStatus.pending,
        creditDueAt: { lte: now },
      },
      include: { order: { select: { status: true } } },
    });

    for (const reward of due) {
      if (reward.order.status !== OrderStatus.delivered) {
        await this.prisma.referralReward.update({
          where: { id: reward.id },
          data: { status: ReferralRewardStatus.void },
        });
        continue;
      }

      const openRefund = await this.prisma.refundRequest.findFirst({
        where: { orderId: reward.orderId, status: RefundRequestStatus.pending },
        select: { id: true },
      });
      if (openRefund) continue;

      const amount = Number(reward.amount);
      if (amount <= 0) {
        await this.prisma.referralReward.update({
          where: { id: reward.id },
          data: { status: ReferralRewardStatus.void },
        });
        continue;
      }

      try {
        await this.prisma.$transaction(async (tx) => {
          const current = await tx.referralReward.findUnique({ where: { id: reward.id } });
          if (!current || current.status !== ReferralRewardStatus.pending) return;

          await this.postEntry(tx, {
            customerId: reward.referrerId,
            orderId: reward.orderId,
            type: WalletEntryType.referral_credit,
            amount,
            description: `Referral reward for order ${reward.orderId.slice(0, 8).toUpperCase()}`,
            reference: `referral:${reward.orderId}`,
          });
          await tx.referralReward.update({
            where: { id: reward.id },
            data: { status: ReferralRewardStatus.credited, creditedAt: new Date() },
          });
        });

        await this.notifications.create(
          reward.referrerId,
          'promotion',
          'Referral reward added',
          `₦${amount.toLocaleString('en-NG')} store credit was added to your wallet for order ${reward.orderId.slice(0, 8).toUpperCase()}.`,
        );
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          continue;
        }
        this.logger.error(`Could not credit referral reward ${reward.id}`, err as Error);
      }
    }
  }

  async submitRefund(customerId: string, orderId: string, reason: string) {
    const trimmed = reason.trim();
    if (trimmed.length < 8) {
      throw new BadRequestException('Please give a clear reason for the refund request.');
    }

    const order = await this.prisma.order.findFirst({
      where: { id: orderId, customerId },
    });
    if (!order) throw new NotFoundException('Order not found');
    if (order.status !== OrderStatus.delivered || !order.deliveredAt) {
      throw new BadRequestException('You can request a refund only after the order is delivered.');
    }

    const existing = await this.prisma.refundRequest.findFirst({
      where: { orderId, status: { in: [RefundRequestStatus.pending, RefundRequestStatus.approved] } },
    });
    if (existing) {
      throw new BadRequestException('A refund request for this order is already open or approved.');
    }

    const late = Date.now() - order.deliveredAt.getTime() > REFUND_WINDOW_MS;
    const request = await this.prisma.refundRequest.create({
      data: {
        customerId,
        orderId,
        reason: trimmed,
        late,
        receiptAt: order.deliveredAt,
      },
    });

    await this.notifications.create(
      customerId,
      'order',
      'Refund request received',
      `We received your refund request for order ${orderId.slice(0, 8).toUpperCase()} and will review it.`,
    );

    return this.serializeRefund(request);
  }

  async listRefunds(status?: RefundRequestStatus) {
    const rows = await this.prisma.refundRequest.findMany({
      where: status ? { status } : undefined,
      orderBy: { requestedAt: 'desc' },
      include: {
        customer: { select: { name: true, whatsappNumber: true } },
        order: { select: { id: true, subtotal: true, total: true, status: true } },
      },
      take: 100,
    });
    return rows.map((row) => ({
      ...this.serializeRefund(row),
      customerName: row.customer.name,
      customerPhone: row.customer.whatsappNumber,
      orderShortId: row.order.id.slice(0, 8).toUpperCase(),
      orderSubtotal: Number(row.order.subtotal),
      orderTotal: Number(row.order.total),
      orderStatus: row.order.status,
    }));
  }

  async reviewRefund(
    id: string,
    decision: 'approved' | 'rejected',
    reviewNote: string | undefined,
    refundAmount?: number,
  ) {
    const request = await this.prisma.refundRequest.findUnique({
      where: { id },
      include: { order: true },
    });
    if (!request) throw new NotFoundException('Refund request not found');
    if (request.status !== RefundRequestStatus.pending) {
      throw new BadRequestException('This refund request has already been reviewed.');
    }

    if (decision === 'rejected') {
      const updated = await this.prisma.refundRequest.update({
        where: { id },
        data: {
          status: RefundRequestStatus.rejected,
          reviewedAt: new Date(),
          reviewNote: reviewNote?.trim() || null,
        },
      });
      await this.notifications.create(
        request.customerId,
        'order',
        'Refund request update',
        `Your refund request for order ${request.orderId.slice(0, 8).toUpperCase()} was not approved.`,
      );
      return this.serializeRefund(updated);
    }

    const goods = eligibleGoodsValue(
      Number(request.order.subtotal),
      Number(request.order.discountAmount),
    );
    const amount = naira(refundAmount ?? goods);
    if (amount <= 0 || amount > goods) {
      throw new BadRequestException('Refund amount must be within the goods value of the order.');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.refundRequest.update({
        where: { id },
        data: {
          status: RefundRequestStatus.approved,
          reviewedAt: new Date(),
          reviewNote: reviewNote?.trim() || null,
          refundAmount: new Prisma.Decimal(amount.toFixed(2)),
        },
      });

      const walletPaid = Number(request.order.walletAmount);
      if (walletPaid > 0) {
        const restore = naira(Math.min(walletPaid, amount));
        await this.postEntry(tx, {
          customerId: request.customerId,
          orderId: request.orderId,
          type: WalletEntryType.redemption_reversal,
          amount: restore,
          description: `Wallet credit restored for refunded order ${request.orderId.slice(0, 8).toUpperCase()}`,
          reference: `refund-wallet:${request.id}`,
        });
      }

      await this.adjustReferralForRefund(tx, request.orderId, goods - amount);
    });

    await this.notifications.create(
      request.customerId,
      'order',
      'Refund approved',
      `Your refund request for order ${request.orderId.slice(0, 8).toUpperCase()} was approved.`,
    );

    const updated = await this.prisma.refundRequest.findUniqueOrThrow({ where: { id } });
    return this.serializeRefund(updated);
  }

  async listReferralRewards() {
    const rows = await this.prisma.referralReward.findMany({
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        referrer: { select: { name: true, whatsappNumber: true, referralCode: true } },
        referredCustomer: { select: { name: true, whatsappNumber: true } },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      orderShortId: row.orderId.slice(0, 8).toUpperCase(),
      referrerName: row.referrer.name,
      referrerPhone: row.referrer.whatsappNumber,
      referrerCode: row.referrer.referralCode,
      referredName: row.referredCustomer.name,
      referredPhone: row.referredCustomer.whatsappNumber,
      eligibleGoods: Number(row.eligibleGoods),
      amount: Number(row.amount),
      status: row.status,
      creditDueAt: row.creditDueAt,
      creditedAt: row.creditedAt,
      createdAt: row.createdAt,
    }));
  }

  async adjustWallet(customerId: string, amount: number, reason: string) {
    const value = naira(amount);
    if (value === 0) throw new BadRequestException('Adjustment amount cannot be zero.');
    if (reason.trim().length < 4) {
      throw new BadRequestException('Give a reason for this wallet adjustment.');
    }
    const customer = await this.prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer) throw new NotFoundException('Customer not found');

    await this.prisma.$transaction(async (tx) => {
      await this.postEntry(tx, {
        customerId,
        type: WalletEntryType.admin_adjustment,
        amount: value,
        description: reason.trim(),
        reference: `admin:${customerId}:${randomBytes(6).toString('hex')}`,
      });
    });
    return this.getSummary(customerId);
  }

  private async adjustReferralForRefund(tx: Tx, orderId: string, retainedGoods: number) {
    const reward = await tx.referralReward.findUnique({ where: { orderId } });
    if (!reward || reward.status === ReferralRewardStatus.void) return;

    const nextAmount = referralRewardAmount(Math.max(retainedGoods, 0));
    const previous = Number(reward.amount);

    if (reward.status === ReferralRewardStatus.pending) {
      await tx.referralReward.update({
        where: { id: reward.id },
        data: {
          eligibleGoods: new Prisma.Decimal(Math.max(retainedGoods, 0).toFixed(2)),
          amount: new Prisma.Decimal(nextAmount.toFixed(2)),
          status: nextAmount > 0 ? ReferralRewardStatus.pending : ReferralRewardStatus.void,
        },
      });
      return;
    }

    const delta = naira(nextAmount - previous);
    if (delta === 0) return;
    await this.postEntry(tx, {
      customerId: reward.referrerId,
      orderId,
      type: WalletEntryType.reward_adjustment,
      amount: delta,
      description: `Referral reward adjusted after refund on order ${orderId.slice(0, 8).toUpperCase()}`,
      reference: `referral-adjust:${orderId}:${randomBytes(4).toString('hex')}`,
    });
    await tx.referralReward.update({
      where: { id: reward.id },
      data: {
        eligibleGoods: new Prisma.Decimal(Math.max(retainedGoods, 0).toFixed(2)),
        amount: new Prisma.Decimal(nextAmount.toFixed(2)),
      },
    });
  }

  private async reverseRedemption(
    tx: Tx,
    customerId: string,
    orderId: string,
    walletAmount: number,
  ) {
    if (walletAmount <= 0) return;
    const existing = await tx.walletEntry.findUnique({
      where: { reference: `redeem-reverse:${orderId}` },
    });
    if (existing) return;
    const redeemed = await tx.walletEntry.findUnique({
      where: { reference: `redeem:${orderId}` },
    });
    if (!redeemed) return;

    await this.postEntry(tx, {
      customerId,
      orderId,
      type: WalletEntryType.redemption_reversal,
      amount: walletAmount,
      description: `Wallet credit restored for cancelled order ${orderId.slice(0, 8).toUpperCase()}`,
      reference: `redeem-reverse:${orderId}`,
    });
  }

  private async postEntry(
    tx: Tx,
    input: {
      customerId: string;
      orderId?: string;
      type: WalletEntryType;
      amount: number;
      description: string;
      reference: string;
    },
  ) {
    const amount = naira(input.amount);
    const customer = await tx.customer.findUnique({
      where: { id: input.customerId },
      select: { walletBalance: true },
    });
    if (!customer) throw new NotFoundException('Customer not found');

    const next = naira(Number(customer.walletBalance) + amount);
    if (amount < 0 && next < 0 && input.type === WalletEntryType.redemption) {
      throw new BadRequestException('Your wallet balance is not enough for this order.');
    }

    await tx.walletEntry.create({
      data: {
        customerId: input.customerId,
        orderId: input.orderId,
        type: input.type,
        amount: new Prisma.Decimal(amount.toFixed(2)),
        description: input.description,
        reference: input.reference,
      },
    });
    await tx.customer.update({
      where: { id: input.customerId },
      data: { walletBalance: new Prisma.Decimal(next.toFixed(2)) },
    });
  }

  private serializeRefund(request: {
    id: string;
    orderId: string;
    reason: string;
    status: RefundRequestStatus;
    late: boolean;
    receiptAt: Date;
    requestedAt: Date;
    reviewedAt: Date | null;
    reviewNote: string | null;
    refundAmount: Prisma.Decimal | null;
  }) {
    return {
      id: request.id,
      orderId: request.orderId,
      reason: request.reason,
      status: request.status,
      late: request.late,
      receiptAt: request.receiptAt,
      requestedAt: request.requestedAt,
      reviewedAt: request.reviewedAt,
      reviewNote: request.reviewNote,
      refundAmount: request.refundAmount != null ? Number(request.refundAmount) : null,
    };
  }
}
