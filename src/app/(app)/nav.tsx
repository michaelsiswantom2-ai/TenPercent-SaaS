"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  ["/jobs", "Jobs"],
  ["/contractors", "GCs"],
  ["/import", "Import"],
  ["/accounting", "QuickBooks"],
  ["/billing", "Plan"],
  ["/settings", "Settings"],
] as const;

export function AppNav() {
  const path = usePathname();
  return (
    <nav className="app-nav" aria-label="Main">
      {LINKS.map(([href, label]) => (
        <Link key={href} href={href} aria-current={path === href || path.startsWith(`${href}/`) ? "page" : undefined}>
          {label}
        </Link>
      ))}
    </nav>
  );
}
