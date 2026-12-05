import { Suspense } from "react";
import { NotificationCenter } from "@/components/notifications/notification-center";

export const metadata = { title: "Notifications — CatGPT" };

export default function NotificationsPage() {
  return (
    <Suspense>
      <NotificationCenter />
    </Suspense>
  );
}
