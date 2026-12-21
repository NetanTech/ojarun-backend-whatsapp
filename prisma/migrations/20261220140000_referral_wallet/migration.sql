-- AlterTable
ALTER TABLE "customers" ADD COLUMN "wallet_balance" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "orders"
  ADD COLUMN "wallet_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN "delivery_discount_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN "delivered_at" TIMESTAMPTZ;

-- CreateEnum
CREATE TYPE "WalletEntryType" AS ENUM ('referral_credit', 'reward_adjustment', 'redemption', 'redemption_reversal', 'admin_adjustment');

-- CreateEnum
CREATE TYPE "WalletEntryStatus" AS ENUM ('posted', 'void');

-- CreateEnum
CREATE TYPE "ReferralRewardStatus" AS ENUM ('pending', 'credited', 'void');

-- CreateEnum
CREATE TYPE "DeliveryOfferStatus" AS ENUM ('reserved', 'consumed', 'released');

-- CreateEnum
CREATE TYPE "RefundRequestStatus" AS ENUM ('pending', 'approved', 'rejected');

-- CreateTable
CREATE TABLE "wallet_entries" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "customer_id" UUID NOT NULL,
    "order_id" UUID,
    "type" "WalletEntryType" NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "status" "WalletEntryStatus" NOT NULL DEFAULT 'posted',
    "description" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT "wallet_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "referral_rewards" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "referrer_id" UUID NOT NULL,
    "referred_customer_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "eligible_goods" DECIMAL(12,2) NOT NULL,
    "rate_percent" DECIMAL(5,2) NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "status" "ReferralRewardStatus" NOT NULL DEFAULT 'pending',
    "credit_due_at" TIMESTAMPTZ,
    "credited_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT "referral_rewards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_offer_uses" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "customer_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "status" "DeliveryOfferStatus" NOT NULL DEFAULT 'reserved',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT "delivery_offer_uses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refund_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "customer_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "RefundRequestStatus" NOT NULL DEFAULT 'pending',
    "late" BOOLEAN NOT NULL DEFAULT false,
    "receipt_at" TIMESTAMPTZ NOT NULL,
    "requested_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    "reviewed_at" TIMESTAMPTZ,
    "review_note" TEXT,
    "refund_amount" DECIMAL(12,2),

    CONSTRAINT "refund_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "wallet_entries_reference_key" ON "wallet_entries"("reference");

-- CreateIndex
CREATE INDEX "wallet_entries_customer_id_created_at_idx" ON "wallet_entries"("customer_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "referral_rewards_order_id_key" ON "referral_rewards"("order_id");

-- CreateIndex
CREATE INDEX "referral_rewards_referrer_id_status_idx" ON "referral_rewards"("referrer_id", "status");

-- CreateIndex
CREATE INDEX "referral_rewards_status_credit_due_at_idx" ON "referral_rewards"("status", "credit_due_at");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_offer_uses_order_id_key" ON "delivery_offer_uses"("order_id");

-- CreateIndex
CREATE INDEX "delivery_offer_uses_customer_id_status_idx" ON "delivery_offer_uses"("customer_id", "status");

-- CreateIndex
CREATE INDEX "refund_requests_status_requested_at_idx" ON "refund_requests"("status", "requested_at");

-- CreateIndex
CREATE INDEX "refund_requests_order_id_idx" ON "refund_requests"("order_id");

-- AddForeignKey
ALTER TABLE "wallet_entries" ADD CONSTRAINT "wallet_entries_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_entries" ADD CONSTRAINT "wallet_entries_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referral_rewards" ADD CONSTRAINT "referral_rewards_referrer_id_fkey" FOREIGN KEY ("referrer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referral_rewards" ADD CONSTRAINT "referral_rewards_referred_customer_id_fkey" FOREIGN KEY ("referred_customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referral_rewards" ADD CONSTRAINT "referral_rewards_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_offer_uses" ADD CONSTRAINT "delivery_offer_uses_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_offer_uses" ADD CONSTRAINT "delivery_offer_uses_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
