"use client";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="narrow app-main stack">
      <h1>This page didn&apos;t load</h1>
      <p>Your data is safe. Try again, and if it keeps happening, send us this code: {error.digest ?? "none"}.</p>
      <p><button className="btn" onClick={reset}>Try again</button></p>
    </main>
  );
}
