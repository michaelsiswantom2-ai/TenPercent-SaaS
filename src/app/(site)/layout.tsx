import Link from "next/link";
import { Brand } from "@/ui/brand";
import { SUPPORT_EMAIL } from "./operator";
import s from "./site.module.css";

export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <a href="#main" className="skip">Skip to content</a>
      <header className="app-head">
        <div className="wrap">
          <Brand />
          <nav className={`app-nav ${s.nav}`} aria-label="Main">
            <Link href="/guides">State guides</Link>
            <Link href="/#price">Price</Link>
            <Link href="/sign-in">Sign in</Link>
          </nav>
        </div>
      </header>
      <main id="main" className={s.main}>{children}</main>
      <footer className={s.foot}>
        <div className="wrap row between">
          <p className="small">TenPercent isn&apos;t a law firm. It doesn&apos;t give legal advice or file liens.</p>
          <nav className="row small" aria-label="Footer">
            <Link href="/guides">Guides</Link>
            <Link href="/terms">Terms</Link>
            <Link href="/privacy">Privacy</Link>
            <a href={`mailto:${SUPPORT_EMAIL}`}>Contact</a>
          </nav>
        </div>
      </footer>
    </>
  );
}
