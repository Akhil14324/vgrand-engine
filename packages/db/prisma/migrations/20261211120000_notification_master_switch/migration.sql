-- Adds the "All notifications" master switch. Existing rows stay switched on.
ALTER TABLE "NotificationPreference" ADD COLUMN "enabled" BOOLEAN NOT NULL DEFAULT true;
