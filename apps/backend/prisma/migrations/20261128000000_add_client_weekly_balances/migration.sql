-- Weekly balance history: each client's balance at the end of each week (Sunday).
CREATE TABLE "client_weekly_balances" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "weekEnding" DATE NOT NULL,
    "balance" DECIMAL(14,2) NOT NULL,
    "currency" "Currency" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "client_weekly_balances_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "client_weekly_balances_clientId_weekEnding_key" ON "client_weekly_balances"("clientId", "weekEnding");

CREATE INDEX "client_weekly_balances_weekEnding_idx" ON "client_weekly_balances"("weekEnding");

ALTER TABLE "client_weekly_balances" ADD CONSTRAINT "client_weekly_balances_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;
