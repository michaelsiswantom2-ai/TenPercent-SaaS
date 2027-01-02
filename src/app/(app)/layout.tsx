import type { Metadata } from "next";
import { accessFor } from "@/domain/plans";
import { requireCompany } from "@/server/session";
import { Brand } from "@/ui/brand";
import { AppNav } from "./nav";
import Link from "next/link";

/** Never built ahead of time: every page is one company's data, and builds run without secrets. */
export const dynamic = "force-dynamic";
export const metadata: Metadata = { robots: { index: false } };

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const co = await requireCompany();
  const access = accessFor(co);
  return (
    <>
      <a href="#main" className="skip">Skip to content</a>
      <header className="app-head">
        <div className="wrap">
          <Brand href="/jobs" />
          <AppNav />
        </div>
      </header>
      {access.state === "past_due" && (
        <p className="note stop wrap">Your last payment didn&apos;t go through. <Link href="/billing">Update your card</Link> to keep your requests going out.</p>
      )}
      {access.state === "ended" && (
        <p className="note warn wrap">Your trial has ended, so no requests are going out. <Link href="/billing">Choose a plan</Link> to start them again.</p>
      )}
      <main id="main" className="wrap app-main">{children}</main>
    </>
  );
}
