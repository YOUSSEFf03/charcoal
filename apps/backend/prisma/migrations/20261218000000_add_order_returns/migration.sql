-- Returns / replacements on delivered orders. Additive only.
ALTER TYPE "OrderStatus" ADD VALUE 'returned';

CREATE TABLE "order_returns" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "replacementOrderId" TEXT,
    "kg" DECIMAL(10,3) NOT NULL,
    "bags" INTEGER,
    "damaged" BOOLEAN NOT NULL DEFAULT false,
    "goodsValue" DECIMAL(10,2) NOT NULL,
    "moneyBack" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "movedToReplacement" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "reason" TEXT,
    "before" JSONB NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_returns_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "order_returns_replacementOrderId_key" ON "order_returns"("replacementOrderId");
CREATE UNIQUE INDEX "order_returns_idempotencyKey_key" ON "order_returns"("idempotencyKey");
CREATE INDEX "order_returns_orderId_idx" ON "order_returns"("orderId");
CREATE INDEX "order_returns_createdAt_idx" ON "order_returns"("createdAt");

ALTER TABLE "order_returns" ADD CONSTRAINT "order_returns_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "client_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "order_returns" ADD CONSTRAINT "order_returns_replacementOrderId_fkey" FOREIGN KEY ("replacementOrderId") REFERENCES "client_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "order_returns" ADD CONSTRAINT "order_returns_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
