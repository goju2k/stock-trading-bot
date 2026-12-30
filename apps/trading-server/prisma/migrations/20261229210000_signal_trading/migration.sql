-- AlterTable
ALTER TABLE "trading_config" ADD COLUMN     "surgeStrategyEnabled" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "signal_strategies" (
    "key" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "budgetPct" DOUBLE PRECISION NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "signal_strategies_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "signal_days" (
    "date" TEXT NOT NULL,
    "isBusinessDay" BOOLEAN NOT NULL,
    "info" JSONB NOT NULL,
    "equity" INTEGER,
    "tasks" JSONB NOT NULL DEFAULT '{}',
    "plan" JSONB,
    "breadth" DOUBLE PRECISION,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "signal_days_pkey" PRIMARY KEY ("date")
);

-- CreateTable
CREATE TABLE "signal_positions" (
    "id" SERIAL NOT NULL,
    "strategy" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "entryDate" TEXT NOT NULL,
    "dueDate" TEXT NOT NULL,
    "dueAt" TEXT NOT NULL,
    "stopPct" DOUBLE PRECISION,
    "plannedQty" INTEGER NOT NULL,
    "qty" INTEGER NOT NULL DEFAULT 0,
    "entryPrice" DECIMAL(14,4),
    "exitQty" INTEGER NOT NULL DEFAULT 0,
    "exitPrice" DECIMAL(14,4),
    "exitReason" TEXT,
    "returnPct" DOUBLE PRECISION,
    "pnl" INTEGER,
    "meta" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "signal_positions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "signal_orders" (
    "id" SERIAL NOT NULL,
    "positionId" INTEGER NOT NULL,
    "side" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "phase" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "qty" INTEGER NOT NULL,
    "orderNo" TEXT,
    "status" TEXT NOT NULL,
    "filledQty" INTEGER NOT NULL DEFAULT 0,
    "avgPrice" DECIMAL(14,4),
    "message" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "signal_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "signal_daily_bars" (
    "code" TEXT NOT NULL,
    "asOf" TEXT NOT NULL,
    "bars" JSONB NOT NULL,

    CONSTRAINT "signal_daily_bars_pkey" PRIMARY KEY ("code")
);

-- CreateIndex
CREATE INDEX "signal_positions_status_idx" ON "signal_positions"("status");

-- CreateIndex
CREATE INDEX "signal_positions_strategy_entryDate_idx" ON "signal_positions"("strategy", "entryDate");

-- CreateIndex
CREATE INDEX "signal_orders_date_status_idx" ON "signal_orders"("date", "status");

-- AddForeignKey
ALTER TABLE "signal_orders" ADD CONSTRAINT "signal_orders_positionId_fkey" FOREIGN KEY ("positionId") REFERENCES "signal_positions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

