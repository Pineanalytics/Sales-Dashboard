"use client";

import { useState } from "react";
import { InvoicedVsActualView } from "@/components/orderDelivery/InvoicedVsActualView";
import { OrderDeliveryView } from "@/components/orderDelivery/OrderDeliveryView";

type View = "delivery" | "invoiced";
const VIEWS: [View, string][] = [["delivery", "Orders vs delivery"], ["invoiced", "Invoiced vs actual sales"]];

/** Order vs Delivery and, beside it, Invoiced vs actual sales. */
export function OrderDeliveryShell() {
  const [view, setView] = useState<View>("delivery");
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-1.5">
        {VIEWS.map(([id, label]) => (
          <button key={id} type="button" onClick={() => setView(id)} className={`rounded-full px-4 py-1.5 text-xs font-semibold ${view === id ? "bg-dark-navy text-white" : "text-primary-blue ring-1 ring-border hover:bg-accent-blue-soft"}`}>
            {label}
          </button>
        ))}
      </div>
      {view === "delivery" ? <OrderDeliveryView /> : <InvoicedVsActualView />}
    </div>
  );
}
