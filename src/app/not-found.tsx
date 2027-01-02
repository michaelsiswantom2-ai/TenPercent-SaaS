import Link from "next/link";

export default function NotFound() {
  return (
    <main className="narrow app-main stack">
      <h1>We can&apos;t find that page</h1>
      <p>The link may be old, or the job may have been deleted.</p>
      <p><Link className="btn" href="/">Go to the home page</Link></p>
    </main>
  );
}
