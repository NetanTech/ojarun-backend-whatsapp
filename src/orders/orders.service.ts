import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'crypto';
import { Channel, OrderStatus, PaymentStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import { PaystackService } from '../paystack/paystack.service';
import { AdminNotificationService } from '../admins/admin-notification.service';
import { PromoCodesService } from '../promo-codes/promo-codes.service';
import { NotificationsService } from '../notifications/notifications.service';
import { RewardsService } from '../rewards/rewards.service';
import { WalletService } from '../wallet/wallet.service';
import { naira } from '../wallet/wallet.util';
import { DeliveryPricingService } from '../delivery/delivery-pricing.service';
import { AssignmentsService } from '../assignments/assignments.service';
import { serviceFeeFor, serviceFeeRuleFrom } from '../common/service-fee.util';
import { AuthAdmin } from '../auth/current-admin.decorator';
import { formatRun, resolveDeliveryRun } from '../webhooks/delivery.util';
import {
  CreateOrderDto,
  ListOrdersQueryDto,
  UpdateOrderStatusDto,
} from './dto/order.dto';

// The shopper/service fee is tiered by cart value (common/service-fee.util) and applies
// to WhatsApp and web alike. The checkout UI must display the same figure
// (src/app/(Marketplace)/checkout/components/OrderSummary.tsx) so the amount
// charged always matches what the customer was shown. Delivery is no longer
// flat: it's quoted per-address by DeliveryPricingService.

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly email: EmailService,
    private readonly paystack: PaystackService,
    private readonly adminNotification: AdminNotificationService,
    private readonly promoCodes: PromoCodesService,
    private readonly notifications: NotificationsService,
    private readonly rewards: RewardsService,
    private readonly wallet: WalletService,
    private readonly deliveryPricing: DeliveryPricingService,
    private readonly assignments: AssignmentsService,
  ) {}

  /** Tiered service fee for an items subtotal (see common/service-fee.util). */
  private serviceFeeFor(subtotal: number): number {
    return serviceFeeFor(subtotal, serviceFeeRuleFrom(this.config));
  }

  /** Creates a real order from the web checkout for a logged-in customer. */
  async createFromWeb(customerId: string, dto: CreateOrderDto) {
    const customer = await this.prisma.customer.findUnique({
      where: { id: customerId },
    });
    if (!customer) throw new NotFoundException('Customer not found');

    // Never trust the client-supplied price for anything that matches a real
    // catalog product — re-price it server-side from the current product
    // price so a tampered request can't under-charge (or over-charge) an
    // order. Items with no productId (e.g. meal bundles, which aren't real
    // Product rows yet) fall back to the client-supplied price.
    const productIds = dto.items
      .map((item) => item.productId)
      .filter((id): id is string => !!id);
    const products = productIds.length
      ? await this.prisma.product.findMany({ where: { id: { in: productIds } } })
      : [];
    const priceByProductId = new Map(
      products.map((p) => [p.id, Number(p.currentPrice)]),
    );
    const pricedItems = dto.items.map((item) => {
      const realPrice = item.productId
        ? priceByProductId.get(item.productId)
        : undefined;
      return {
        ...item,
        price: realPrice ?? item.price,
      };
    });

    // ₦500 floor per line (price × quantity), checked on the server prices so
    // it can't be bypassed. The website warns about these lines before submit.
    const minLineTotal =
      this.config.get<number>('fees.minLineTotalNaira') ?? 500;
    if (minLineTotal > 0) {
      const tooSmall = pricedItems.filter(
        (item) => item.price > 0 && item.price * item.quantity < minLineTotal,
      );
      if (tooSmall.length) {
        throw new BadRequestException(
          `Each item must come to at least ₦${minLineTotal.toLocaleString('en-NG')}. ` +
            `Please increase the quantity of: ${tooSmall.map((i) => i.name).join(', ')}.`,
        );
      }
    }

    const subtotal = pricedItems.reduce(
      (sum, item) => sum + item.price * item.quantity,
      0,
    );

    let promoCodeId: string | null = null;
    let discountAmount = 0;
    if (dto.promoCode) {
      const result = await this.promoCodes.validate(
        dto.promoCode,
        customerId,
        subtotal,
      );
      promoCodeId = result.promoCode.id;
      discountAmount = result.discountAmount;
    }

    // Always re-quoted server-side from the pin. The checkout UI shows a
    // preview fee, but that number is never trusted for billing.
    const deliveryQuote = await this.deliveryPricing.quoteForCoords(
      dto.lat,
      dto.lng,
      dto.deliveryAddress,
    );
    if (!deliveryQuote.serviceable) {
      this.logger.warn(
        `Rejected order for customer ${customerId}: pin outside delivery area — ${dto.lat},${dto.lng} "${dto.deliveryAddress}"`,
      );
      throw new BadRequestException(
        'We only deliver within Ibadan for now. Move the pin to your drop-off point inside Ibadan.',
      );
    }
    // New-customer ₦500 delivery offer takes priority over the older launch percent.
    const newCustomerOffer = await this.wallet.deliveryOfferFor(
      customerId,
      deliveryQuote.fee,
    );
    const launchDiscount = newCustomerOffer.eligible
      ? null
      : await this.deliveryPricing.launchDiscountFor(customerId);
    const deliveryDiscount = newCustomerOffer.eligible ? newCustomerOffer.discount : 0;
    const deliveryFee = newCustomerOffer.eligible
      ? naira(deliveryQuote.fee - deliveryDiscount)
      : launchDiscount
        ? this.deliveryPricing.discountedFee(deliveryQuote.fee, launchDiscount.percent)
        : deliveryQuote.fee;
    // Based on the items' value before any promo discount.
    const serviceFee = this.serviceFeeFor(subtotal);

    const goodsTotal = Math.max(subtotal - discountAmount, 0);
    const cheapestLine = Math.min(
      ...pricedItems.map((item) => item.price * item.quantity),
    );
    let walletAmount = 0;
    if (dto.useWallet) {
      const preview = await this.wallet.checkoutPreview(
        customerId,
        goodsTotal,
        cheapestLine,
      );
      if (!preview.canRedeem) {
        throw new BadRequestException(
          'Your wallet balance needs to cover at least one item before you can use it.',
        );
      }
      walletAmount = preview.applicable;
    }

    const total = Math.max(
      subtotal + serviceFee + deliveryFee - discountAmount - walletAmount,
      0,
    );
    const paystackRef = `oja_${randomBytes(8).toString('hex')}`;
    // Taken at the moment of ordering, so a run that passed its cutoff while
    // the customer sat on checkout falls back to the earliest one.
    const { run: deliveryRun } = resolveDeliveryRun(dto.deliveryAt);
    const deliveryNote = dto.note
      ? `${dto.deliveryAddress}\n\nNote: ${dto.note}`
      : dto.deliveryAddress;

    const created = await this.prisma.$transaction(async (tx) => {
      const order = await tx.order.create({
        data: {
          customerId,
          channel: Channel.web,
          status: OrderStatus.pending,
          paymentStatus: PaymentStatus.unpaid,
          total: new Prisma.Decimal(total.toFixed(2)),
          subtotal: new Prisma.Decimal(subtotal.toFixed(2)),
          agentFee: new Prisma.Decimal(serviceFee.toFixed(2)),
          deliveryFee: new Prisma.Decimal(deliveryFee.toFixed(2)),
          deliveryDistanceKm:
            deliveryQuote.distanceKm != null
              ? new Prisma.Decimal(deliveryQuote.distanceKm.toFixed(2))
              : null,
          deliveryLat: deliveryQuote.lat,
          deliveryLng: deliveryQuote.lng,
          customerNotes: deliveryNote,
          deliveryAt: deliveryRun.at,
          paystackReference: paystackRef,
          promoCodeId,
          discountAmount: new Prisma.Decimal(discountAmount.toFixed(2)),
          walletAmount: new Prisma.Decimal(walletAmount.toFixed(2)),
          deliveryDiscountAmount: new Prisma.Decimal(deliveryDiscount.toFixed(2)),
        },
      });

      for (const item of pricedItems) {
        await tx.orderItem.create({
          data: {
            orderId: order.id,
            productId: item.productId,
            productNameSnapshot: item.name,
            unitSnapshot: item.unit,
            unitPriceSnapshot: new Prisma.Decimal(item.price.toFixed(2)),
            quantity: new Prisma.Decimal(item.quantity),
          },
        });
      }

      return order;
    });

    try {
      await this.wallet.reserveCheckout({
        customerId,
        orderId: created.id,
        deliveryDiscount,
        walletAmount,
      });
    } catch (err) {
      await this.prisma.order.update({
        where: { id: created.id },
        data: {
          status: OrderStatus.cancelled,
          cancelReason: 'Wallet or delivery offer could not be reserved',
        },
      });
      throw err;
    }
    await this.wallet.onOrderPlaced(created.id);

    const fullOrder = await this.prisma.order.findUniqueOrThrow({
      where: { id: created.id },
      include: { customer: true, items: true },
    });

    let paymentUrl: string | null = null;
    let paymentError: string | null = null;

    if (dto.paymentMethod === 'card') {
      const payEmail =
        customer.email ||
        `${customer.whatsappNumber.replace(/\D/g, '')}@web.ojarun.ng`;
      const webAppUrl = this.config.get<string>('webAppUrl') || '';

      const payment = await this.paystack.initializeTransaction({
        email: payEmail,
        amountNaira: total,
        reference: paystackRef,
        callbackUrl: webAppUrl
          ? `${webAppUrl}/order-history/${created.id}`
          : undefined,
        metadata: { orderId: created.id, customerId, source: 'web' },
      });

      if (payment.ok && payment.authorizationUrl) {
        await this.prisma.order.update({
          where: { id: created.id },
          data: {
            status: OrderStatus.awaiting_payment,
            paymentStatus: PaymentStatus.pending,
            paymentUrl: payment.authorizationUrl,
          },
        });
        paymentUrl = payment.authorizationUrl;
      } else {
        paymentError =
          payment.error ||
          'Could not start card payment. You can retry payment from your order.';
        this.logger.warn(
          `Paystack init failed for web order ${created.id}: ${paymentError}`,
        );
      }
    }

    try {
      await this.adminNotification.notifyAdminsOfNewOrder(
        fullOrder,
        fullOrder.items,
      );
    } catch (err) {
      this.logger.error(
        `Admin WhatsApp notification failed for order ${created.id}`,
        err as Error,
      );
    }

    try {
      await this.email.sendNewOrderNotification({
        orderId: fullOrder.id,
        customerName: fullOrder.customer.name,
        whatsappNumber: fullOrder.customer.whatsappNumber,
        channel: 'web',
        items: pricedItems.map((item) => ({
          name: item.name,
          quantity: item.quantity,
          unit: item.unit,
          lineTotal: item.price * item.quantity,
        })),
        deliveryAddress: dto.deliveryAddress,
        deliveryAt: deliveryRun.at,
        paymentLabel:
          dto.paymentMethod === 'cash'
            ? 'Pay on delivery'
            : paymentUrl
              ? 'Card (Paystack) — awaiting payment'
              : 'Card — payment link failed, follow up with the customer',
        note: dto.note ?? null,
        subtotal,
        serviceFee,
        deliveryFee,
        discount: discountAmount,
        total,
        createdAt: fullOrder.createdAt,
      });
    } catch (err) {
      this.logger.error(
        `Order notification email failed for order ${created.id}`,
        err as Error,
      );
    }

    const initialStatus = paymentUrl ? OrderStatus.awaiting_payment : OrderStatus.pending;
    const shortId = created.id.slice(0, 8).toUpperCase();
    await this.notifications.notifyOrderStatus(customerId, shortId, initialStatus);

    return {
      id: created.id,
      shortId,
      subtotal,
      agentFee: serviceFee,
      deliveryFee,
      deliveryDistanceKm: deliveryQuote.distanceKm,
      total,
      discountAmount,
      walletAmount,
      deliveryDiscountAmount: deliveryDiscount,
      status: initialStatus,
      paymentMethod: dto.paymentMethod,
      paymentUrl,
      paymentError,
    };
  }

  /** Order history list for the logged-in customer (web app). */
  async findMineList(customerId: string) {
    const orders = await this.prisma.order.findMany({
      where: { customerId },
      include: { items: { include: { product: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return orders.map((order) => this.serializeForCustomer(order));
  }

  /** Single order detail for the logged-in customer — 404s if it's not theirs. */
  async findMineOne(customerId: string, id: string) {
    const order = await this.prisma.order.findFirst({
      where: { id, customerId },
      include: { items: { include: { product: true } } },
    });
    if (!order) throw new NotFoundException('Order not found');
    return this.serializeForCustomer(order);
  }

  /** Customer cancels their own order — blocked once it's already delivered or cancelled. */
  async cancelMine(customerId: string, id: string, reason?: string) {
    const order = await this.prisma.order.findFirst({ where: { id, customerId } });
    if (!order) throw new NotFoundException('Order not found');
    if (
      order.status === OrderStatus.delivered ||
      order.status === OrderStatus.cancelled
    ) {
      throw new BadRequestException('This order can no longer be cancelled.');
    }

    const updated = await this.prisma.order.update({
      where: { id },
      data: {
        status: OrderStatus.cancelled,
        cancelReason: reason?.trim() || null,
      },
      include: { items: { include: { product: true } } },
    });
    await this.notifications.notifyOrderStatus(
      customerId,
      id.slice(0, 8).toUpperCase(),
      OrderStatus.cancelled,
    );
    await this.assignments.markReleasedForOrder(id);
    await this.wallet.onOrderCancelled(id);
    return this.serializeForCustomer(updated);
  }

  /** Customer confirms they've received their order. */
  async confirmMine(customerId: string, id: string) {
    const order = await this.prisma.order.findFirst({ where: { id, customerId } });
    if (!order) throw new NotFoundException('Order not found');
    if (order.status === OrderStatus.cancelled) {
      throw new BadRequestException(
        'This order was cancelled and cannot be marked as delivered.',
      );
    }
    // Only let a customer confirm receipt once it's actually out for
    // delivery — otherwise a never-shopped, never-paid order could be
    // self-confirmed straight to "delivered" and farm loyalty points.
    if (order.status !== OrderStatus.dispatched) {
      throw new BadRequestException(
        'This order is not out for delivery yet, so it can\'t be confirmed as received.',
      );
    }

    const updated = await this.prisma.order.update({
      where: { id },
      data: { status: OrderStatus.delivered, deliveredAt: new Date() },
      include: { items: { include: { product: true } } },
    });
    await this.notifications.notifyOrderStatus(
      customerId,
      id.slice(0, 8).toUpperCase(),
      OrderStatus.delivered,
    );
    await this.assignments.markCompletedForOrder(id);
    await this.wallet.onOrderDelivered(id);
    return this.serializeForCustomer(updated);
  }

  private serializeForCustomer(order: {
    id: string;
    status: OrderStatus;
    paymentStatus: PaymentStatus;
    channel: string;
    total: Prisma.Decimal;
    subtotal: Prisma.Decimal;
    agentFee: Prisma.Decimal;
    deliveryFee: Prisma.Decimal;
    deliveryDistanceKm: Prisma.Decimal | null;
    deliveryLat: number | null;
    deliveryLng: number | null;
    discountAmount: Prisma.Decimal;
    walletAmount?: Prisma.Decimal;
    deliveryDiscountAmount?: Prisma.Decimal;
    deliveredAt?: Date | null;
    cancelReason: string | null;
    customerNotes: string | null;
    deliveryAt: Date | null;
    paymentUrl: string | null;
    createdAt: Date;
    items: Array<{
      id: string;
      productId: string | null;
      productNameSnapshot: string;
      unitSnapshot: string;
      unitPriceSnapshot: Prisma.Decimal;
      quantity: Prisma.Decimal;
      product: { imageUrl: string | null } | null;
    }>;
  }) {
    const items = order.items.map((item) => ({
      id: item.id,
      // Lets the website's "Reorder" put the same product back in the cart.
      productId: item.productId,
      name: item.productNameSnapshot,
      quantity: Number(item.quantity),
      unit: item.unitSnapshot,
      price: Number(item.unitPriceSnapshot),
      image: item.product?.imageUrl || undefined,
    }));

    // Prefer the snapshot taken at checkout; fall back to summing line items
    // for orders placed before the breakdown was stored.
    const storedSubtotal = Number(order.subtotal);
    const subtotal =
      storedSubtotal > 0
        ? storedSubtotal
        : items.reduce((sum, i) => sum + i.price * i.quantity, 0);

    let status: 'in progress' | 'successful' | 'failed' = 'in progress';
    if (order.status === OrderStatus.cancelled) status = 'failed';
    else if (order.status === OrderStatus.delivered) status = 'successful';

    const progressedPastConfirm = ([
      OrderStatus.confirmed,
      OrderStatus.shopping,
      OrderStatus.purchased,
      OrderStatus.dispatched,
      OrderStatus.delivered,
    ] as OrderStatus[]).includes(order.status);
    const readyForPickup = ([
      OrderStatus.purchased,
      OrderStatus.dispatched,
      OrderStatus.delivered,
    ] as OrderStatus[]).includes(order.status);

    return {
      orderId: order.id,
      date: order.createdAt.toISOString().slice(0, 10),
      status,
      items,
      subtotal,
      agentFee: Number(order.agentFee),
      deliveryFee: Number(order.deliveryFee),
      deliveryDistanceKm:
        order.deliveryDistanceKm != null
          ? Number(order.deliveryDistanceKm)
          : null,
      discount: Number(order.discountAmount),
      walletAmount: Number(order.walletAmount ?? 0),
      deliveryDiscountAmount: Number(order.deliveryDiscountAmount ?? 0),
      deliveredAt: order.deliveredAt ?? null,
      total: Number(order.total),
      cancelReason: order.cancelReason || undefined,
      payment: {
        method: order.paymentUrl ? 'Card (Paystack)' : 'Pay on Delivery',
      },
      delivery: {
        method: 'Ojarun delivery',
        address: order.customerNotes || 'Not provided',
        estimatedTime: order.deliveryAt
          ? formatRun(order.deliveryAt)
          : 'To be confirmed',
        deliveryAt: order.deliveryAt,
      },
      timeline: {
        orderReceived: true,
        shoppingInProgress: progressedPastConfirm,
        readyForPickup,
        delivered: order.status === OrderStatus.delivered,
      },
      market: 'Ojarun Market',
      // Drives the order tracking map. There is no live rider GPS yet, so the
      // map shows the market, the delivery pin and how far along the order is.
      tracking: {
        stage: this.trackingStage(order.status),
        pickup: {
          name:
            this.config.get<string>('delivery.originName') ??
            'Bodija Market, Ibadan',
          lat: this.config.get<number>('delivery.originLat') ?? 7.4359015,
          lng: this.config.get<number>('delivery.originLng') ?? 3.9157404,
        },
        destination:
          order.deliveryLat != null && order.deliveryLng != null
            ? { lat: order.deliveryLat, lng: order.deliveryLng }
            : null,
      },
    };
  }

  private trackingStage(
    status: OrderStatus,
  ):
    | 'received'
    | 'shopping'
    | 'ready'
    | 'on_the_way'
    | 'delivered'
    | 'cancelled' {
    switch (status) {
      case OrderStatus.confirmed:
      case OrderStatus.shopping:
        return 'shopping';
      case OrderStatus.purchased:
        return 'ready';
      case OrderStatus.dispatched:
        return 'on_the_way';
      case OrderStatus.delivered:
        return 'delivered';
      case OrderStatus.cancelled:
        return 'cancelled';
      default:
        return 'received';
    }
  }

  async findAll(query: ListOrdersQueryDto) {
    const where: Prisma.OrderWhereInput = {};

    if (query.status) {
      where.status = query.status;
    }

    if (query.deliveryAt) {
      where.deliveryAt = new Date(query.deliveryAt);
    } else if (query.deliveryDate) {
      // A WAT calendar day (UTC+1): 00:00 WAT is 23:00 UTC the day before.
      const start = new Date(`${query.deliveryDate}T00:00:00+01:00`);
      const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
      where.deliveryAt = { gte: start, lt: end };
    }

    if (query.search?.trim()) {
      const q = query.search.trim();
      where.OR = [
        { customer: { name: { contains: q, mode: 'insensitive' } } },
        { customer: { whatsappNumber: { contains: q, mode: 'insensitive' } } },
        { customerNotes: { contains: q, mode: 'insensitive' } },
      ];
    }

    const orders = await this.prisma.order.findMany({
      where,
      include: {
        customer: true,
        items: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    return orders.map((order) => this.serializeListItem(order));
  }

  async findOne(id: string) {
    const order = await this.prisma.order.findUnique({
      where: { id },
      include: {
        customer: true,
        items: {
          include: { product: true },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    const detail = this.serializeDetail(order);
    const claim = await this.assignments.getActiveClaim(id);
    return { ...detail, assignment: claim };
  }

  async updateStatus(
    id: string,
    dto: UpdateOrderStatusDto,
    admin?: AuthAdmin,
  ) {
    await this.ensureExists(id);
    if (admin) {
      await this.assignments.assertCanUpdateOrder(id, admin);
    }
    const order = await this.prisma.order.update({
      where: { id },
      data: {
        status: dto.status,
        ...(dto.status === OrderStatus.delivered ? { deliveredAt: new Date() } : {}),
      },
      include: {
        customer: true,
        items: {
          include: { product: true },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    await this.notifications.notifyOrderStatus(
      order.customerId,
      order.id.slice(0, 8).toUpperCase(),
      order.status,
    );
    if (
      order.status === OrderStatus.shopping ||
      order.status === OrderStatus.purchased ||
      order.status === OrderStatus.dispatched
    ) {
      await this.assignments.markInProgressForOrder(order.id);
    }
    if (order.status === OrderStatus.delivered) {
      await this.assignments.markCompletedForOrder(order.id);
      await this.wallet.onOrderDelivered(order.id);
    }
    if (order.status === OrderStatus.cancelled) {
      await this.assignments.markReleasedForOrder(order.id);
      await this.wallet.onOrderCancelled(order.id);
    }
    const claim = await this.assignments.getActiveClaim(order.id);
    return { ...this.serializeDetail(order), assignment: claim };
  }

  async cancel(id: string, admin?: AuthAdmin) {
    return this.updateStatus(id, { status: OrderStatus.cancelled }, admin);
  }

  private async ensureExists(id: string) {
    const exists = await this.prisma.order.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!exists) throw new NotFoundException('Order not found');
  }

  private serializeListItem(order: {
    id: string;
    status: OrderStatus;
    paymentStatus: PaymentStatus;
    paidAt: Date | null;
    total: Prisma.Decimal;
    createdAt: Date;
    customerNotes: string | null;
    deliveryAt: Date | null;
    customer: { name: string | null; whatsappNumber: string };
    items: unknown[];
  }) {
    return {
      id: order.id,
      shortId: order.id.slice(0, 8).toUpperCase(),
      itemsCount: order.items.length,
      total: Number(order.total),
      status: order.status,
      paymentStatus: order.paymentStatus,
      paidAt: order.paidAt,
      uiStatus: this.toUiStatus(order.status, order.paymentStatus),
      createdAt: order.createdAt,
      customerName: order.customer.name,
      customerPhone: order.customer.whatsappNumber,
      deliveryAddress: order.customerNotes,
      deliveryAt: order.deliveryAt,
      deliveryRun: order.deliveryAt ? formatRun(order.deliveryAt) : null,
    };
  }

  private serializeDetail(order: {
    id: string;
    status: OrderStatus;
    paymentStatus: PaymentStatus;
    paidAt: Date | null;
    total: Prisma.Decimal;
    subtotal: Prisma.Decimal;
    agentFee: Prisma.Decimal;
    deliveryFee: Prisma.Decimal;
    deliveryDistanceKm: Prisma.Decimal | null;
    discountAmount?: Prisma.Decimal;
    walletAmount?: Prisma.Decimal;
    deliveryDiscountAmount?: Prisma.Decimal;
    createdAt: Date;
    updatedAt: Date;
    channel: string;
    customerNotes: string | null;
    deliveryAt: Date | null;
    customer: { name: string | null; whatsappNumber: string };
    items: Array<{
      id: string;
      productId: string | null;
      productNameSnapshot: string;
      unitSnapshot: string;
      unitPriceSnapshot: Prisma.Decimal;
      quantity: Prisma.Decimal;
      product: { imageUrl: string | null } | null;
    }>;
  }) {
    const orderItems = order.items.map((item) => {
      const qty = Number(item.quantity);
      const unitPrice = Number(item.unitPriceSnapshot);
      const lineTotal = qty * unitPrice;
      return {
        id: item.id,
        productId: item.productId,
        name: item.productNameSnapshot,
        quantity: qty,
        unit: item.unitSnapshot,
        unitPrice,
        lineTotal,
        image: item.product?.imageUrl || '/assets/tomato-paste.png',
      };
    });

    const storedSubtotal = Number(order.subtotal);
    const subtotal =
      storedSubtotal > 0
        ? storedSubtotal
        : orderItems.reduce((sum, item) => sum + item.lineTotal, 0);
    const total = Number(order.total) || subtotal;

    return {
      id: order.id,
      shortId: order.id.slice(0, 8).toUpperCase(),
      status: order.status,
      paymentStatus: order.paymentStatus,
      paidAt: order.paidAt,
      uiStatus: this.toUiStatus(order.status, order.paymentStatus),
      detailStatus: this.toDetailStatus(order.status),
      channel: order.channel,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
      customerName: order.customer.name || 'Customer',
      customerPhone: order.customer.whatsappNumber,
      deliveryMethod: 'Ojarun delivery',
      deliveryAddress: order.customerNotes || 'Not provided',
      deliveryAt: order.deliveryAt,
      deliveryRun: order.deliveryAt ? formatRun(order.deliveryAt) : null,
      itemsCount: orderItems.length,
      orderItems,
      subtotal,
      agentFee: Number(order.agentFee),
      deliveryFee: Number(order.deliveryFee),
      deliveryDistanceKm:
        order.deliveryDistanceKm != null
          ? Number(order.deliveryDistanceKm)
          : null,
      discountAmount: Number(order.discountAmount ?? 0),
      walletAmount: Number(order.walletAmount ?? 0),
      deliveryDiscountAmount: Number(order.deliveryDiscountAmount ?? 0),
      total,
    };
  }

  /** Compact badge for the orders table */
  private toUiStatus(
    status: OrderStatus,
    paymentStatus: PaymentStatus,
  ): 'Pending' | 'Confirmed' | 'Active' | 'Delivered' | 'Cancelled' {
    if (status === OrderStatus.cancelled) return 'Cancelled';
    if (status === OrderStatus.delivered) return 'Delivered';
    if (
      status === OrderStatus.shopping ||
      status === OrderStatus.purchased ||
      status === OrderStatus.dispatched
    ) {
      return 'Active';
    }
    if (status === OrderStatus.confirmed || paymentStatus === PaymentStatus.paid) {
      return 'Confirmed';
    }
    // pending, awaiting_payment — not paid yet
    return 'Pending';
  }

  /** Timeline status for the details modal */
  private toDetailStatus(
    status: OrderStatus,
  ): 'received' | 'confirmed' | 'shopping' | 'ready' | 'delivered' {
    switch (status) {
      case OrderStatus.confirmed:
        return 'confirmed';
      case OrderStatus.shopping:
      case OrderStatus.purchased:
        return 'shopping';
      case OrderStatus.dispatched:
        return 'ready';
      case OrderStatus.delivered:
        return 'delivered';
      default:
        return 'received';
    }
  }
}
