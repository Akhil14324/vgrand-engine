"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

export const rupees = (usd: number, rate: number) => `₹${(usd * rate).toFixed(usd * rate < 10 ? 1 : 0)}`;

/** A paid button: the first press shows the estimate, the second spends. */
export function Paid({ label, cost, onConfirm, disabled }: { label: string; cost: string; onConfirm: () => void; disabled?: boolean }) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => setAsking(true)}>
        {label}
      </Button>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-2 text-sm">
      Paid AI call, {cost.startsWith("up to") ? "" : "about "}
      {cost}.
      <Button
        type="button"
        size="sm"
        disabled={disabled}
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        Yes, {label.toLowerCase()}
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => setAsking(false)}>
        Cancel
      </Button>
    </span>
  );
}
