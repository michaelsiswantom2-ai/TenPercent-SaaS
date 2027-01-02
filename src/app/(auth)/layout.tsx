import type { Metadata } from "next";
import { Brand } from "@/ui/brand";

/** Never built ahead of time: builds run without secrets. */
export const dynamic = "force-dynamic";

export const metadata: Metadata = { robots: { index: false } };

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <header className="app-head">
        <div className="wrap">
          <Brand />
        </div>
      </header>
      <main className="narrow app-main">{children}</main>
    </>
  );
}
