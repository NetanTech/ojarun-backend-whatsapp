-- AlterTable
ALTER TABLE "wallet_entries"
  ADD COLUMN "admin_id" UUID,
  ADD COLUMN "admin_email" TEXT;

-- CreateTable
CREATE TABLE "programme_settings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "referral_enabled" BOOLEAN NOT NULL DEFAULT true,
    "referral_rate_percent" DECIMAL(5,2) NOT NULL DEFAULT 3,
    "delivery_discount_amount" DECIMAL(12,2) NOT NULL DEFAULT 500,
    "delivery_discount_orders" INTEGER NOT NULL DEFAULT 3,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by_admin_id" UUID,
    "updated_by_email" TEXT,

    CONSTRAINT "programme_settings_pkey" PRIMARY KEY ("id")
);

INSERT INTO "programme_settings" ("id") VALUES ('default');

-- CreateTable
CREATE TABLE "programme_setting_changes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "admin_id" UUID NOT NULL,
    "admin_email" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "previous_value" TEXT NOT NULL,
    "new_value" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "programme_setting_changes_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "programme_setting_changes_created_at_idx" ON "programme_setting_changes"("created_at");
