"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

/** A header link that marks itself as the current page, and as the current section on a page under it, as the guide's on the guide to choosing a strategy (#266). */
export function NavLink({ href, children }: { href: string; children: ReactNode }) {
  const path = usePathname();
  const current = path === href ? "page" : href !== "/" && path.startsWith(`${href}/`) ? "location" : undefined;
  return (
    <Link href={href} aria-current={current}>
      {children}
    </Link>
  );
}
