-- A person marks one of THEIR OWN repetitive-task alerts as noticed. The alert and its history stay; the alert only leaves their active list. NEW TABLE ONLY.
CREATE TABLE "repetition_flag_acks" (
    "flagId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "repetition_flag_acks_pkey" PRIMARY KEY ("flagId", "userId"),
    CONSTRAINT "repetition_flag_acks_flagId_fkey" FOREIGN KEY ("flagId") REFERENCES "repetition_flags"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "repetition_flag_acks_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
