-- Prospects to visit, their visits, and the daily research suggestions.
CREATE TABLE "prospect_suggestions" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT,
    "area" TEXT,
    "address" TEXT,
    "phone" TEXT,
    "mapsUrl" TEXT,
    "source" TEXT,
    "why" TEXT,
    "day" DATE NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'new',
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "prospect_suggestions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "prospect_suggestions_day_idx" ON "prospect_suggestions"("day");

CREATE TABLE "prospects" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT,
    "area" TEXT,
    "contact" TEXT,
    "phone" TEXT,
    "assignedTo" TEXT,
    "status" TEXT NOT NULL DEFAULT 'to_visit',
    "nextVisit" DATE,
    "notes" TEXT,
    "suggestionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "prospects_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "prospects_suggestionId_key" ON "prospects"("suggestionId");

ALTER TABLE "prospects" ADD CONSTRAINT "prospects_suggestionId_fkey" FOREIGN KEY ("suggestionId") REFERENCES "prospect_suggestions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "prospect_visits" (
    "id" TEXT NOT NULL,
    "prospectId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "by" TEXT,
    "status" TEXT NOT NULL,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "prospect_visits_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "prospect_visits_prospectId_idx" ON "prospect_visits"("prospectId");

ALTER TABLE "prospect_visits" ADD CONSTRAINT "prospect_visits_prospectId_fkey" FOREIGN KEY ("prospectId") REFERENCES "prospects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
