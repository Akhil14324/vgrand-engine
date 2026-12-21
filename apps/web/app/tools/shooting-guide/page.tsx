import { Suspense } from "react";
import { ShootingGuideView } from "@/components/shooting-guide/guide-view";

export default function ShootingGuidePage() {
  return (
    <Suspense fallback={null}>
      <ShootingGuideView />
    </Suspense>
  );
}
