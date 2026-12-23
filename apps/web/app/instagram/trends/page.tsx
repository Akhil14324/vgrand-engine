import { Suspense } from "react";
import { InstagramTrendsView } from "@/components/instagram-trends/trends-view";

export default function InstagramTrendsPage() {
  return (
    <Suspense>
      <InstagramTrendsView />
    </Suspense>
  );
}
