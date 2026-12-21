-- AlterTable
ALTER TABLE "refund_requests"
  ADD COLUMN "reviewed_by_admin_id" UUID,
  ADD COLUMN "reviewed_by_email" TEXT;
