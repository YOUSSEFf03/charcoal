-- Daily "did this driver work?" popup. Additive only.
ALTER TABLE "workers" ADD COLUMN "dailyAmount" DECIMAL(10,2);

CREATE TABLE "worker_day_answers" (
    "id" TEXT NOT NULL,
    "workerId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "worked" BOOLEAN NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "worker_day_answers_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "worker_day_answers_workerId_date_key" ON "worker_day_answers"("workerId", "date");

ALTER TABLE "worker_day_answers" ADD CONSTRAINT "worker_day_answers_workerId_fkey" FOREIGN KEY ("workerId") REFERENCES "workers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "worker_day_answers" ADD CONSTRAINT "worker_day_answers_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
