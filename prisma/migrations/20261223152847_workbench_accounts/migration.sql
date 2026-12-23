-- CreateEnum
CREATE TYPE "Role" AS ENUM ('officer', 'team_lead', 'admin');

-- CreateEnum
CREATE TYPE "WorkflowState" AS ENUM ('none', 'awaiting_documents', 'pending_signoff', 'referred');

-- AlterTable
ALTER TABLE "Claim" ADD COLUMN     "assignedAt" TIMESTAMP(3),
ADD COLUMN     "assignedToId" TEXT,
ADD COLUMN     "intimatedAt" TIMESTAMP(3),
ADD COLUMN     "workflowState" "WorkflowState" NOT NULL DEFAULT 'none';

-- AlterTable
ALTER TABLE "OfficerAction" ADD COLUMN     "details" JSONB,
ADD COLUMN     "reasonCategory" TEXT;

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "employeeId" TEXT,
    "role" "Role" NOT NULL DEFAULT 'officer',
    "approvalLimitPaise" INTEGER,
    "passwordHash" TEXT,
    "inviteTokenHash" TEXT,
    "inviteExpiresAt" TIMESTAMP(3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sessionVersion" INTEGER NOT NULL DEFAULT 0,
    "preferences" JSONB NOT NULL DEFAULT '{}',
    "tourSeenAt" TIMESTAMP(3),
    "lastSignInAt" TIMESTAMP(3),
    "lastActiveAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "User_inviteTokenHash_key" ON "User"("inviteTokenHash");

-- CreateIndex
CREATE INDEX "Claim_assignedToId_status_idx" ON "Claim"("assignedToId", "status");

-- AddForeignKey
ALTER TABLE "Claim" ADD CONSTRAINT "Claim_assignedToId_fkey" FOREIGN KEY ("assignedToId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
