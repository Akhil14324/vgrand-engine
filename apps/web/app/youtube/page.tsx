import { Suspense } from "react";
import { YoutubeDashboard } from "@/components/youtube/youtube-dashboard";

export default function YoutubePage() {
  return (
    <Suspense>
      <YoutubeDashboard />
    </Suspense>
  );
}
