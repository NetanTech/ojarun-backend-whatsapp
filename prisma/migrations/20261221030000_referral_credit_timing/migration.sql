-- Referral rewards are credited 24h after purchase placement (not delivery).
-- Re-time rewards that are still pending so they follow the same rule.
UPDATE "referral_rewards" AS r
SET "credit_due_at" = o."created_at" + INTERVAL '24 hours'
FROM "orders" AS o
WHERE r."order_id" = o."id"
  AND r."status" = 'pending';
