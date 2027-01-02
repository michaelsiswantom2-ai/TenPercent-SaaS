import Link from "next/link";

/** Ten cells, the last one still held back. */
export function Brand({ href = "/" }: { href?: string }) {
  return (
    <Link href={href} className="brand">
      <svg width="40" height="18" viewBox="0 0 40 18" aria-hidden="true">
        <rect x="1" y="1" width="38" height="16" rx="2" fill="none" stroke="currentColor" strokeWidth="2" />
        <rect x="1" y="1" width="30" height="16" rx="2" fill="currentColor" />
        <path d="M33 14l4-4M33 9l4-4" stroke="currentColor" strokeWidth="1.6" />
      </svg>
      TenPercent
    </Link>
  );
}
