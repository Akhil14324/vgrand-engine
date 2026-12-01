import { Suspense } from "react";
import { CrmView } from "@/components/crm/crm-view";

export default function CrmPage() {
  // CrmView reads ?brand=&lead= (reminder links), which needs a Suspense boundary.
  return (
    <Suspense>
      <CrmView />
    </Suspense>
  );
}
