import type { Metadata } from "next";
import { Brand } from "@/ui/brand";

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
