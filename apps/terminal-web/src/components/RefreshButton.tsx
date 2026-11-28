"use client";

import { useRouter } from "next/navigation";
import type { ReactNode } from "react";

/** Reads the page again on the server, at the address it is at, query and all (a failure's "Try again" on a page read on the server). */
export function RefreshButton({ className, children }: { className?: string; children: ReactNode }) {
  const router = useRouter();
  return (
    <button type="button" className={className} onClick={() => router.refresh()}>
      {children}
    </button>
  );
}
