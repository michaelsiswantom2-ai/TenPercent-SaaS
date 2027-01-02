import type { Metadata } from "next";

export const metadata: Metadata = { title: "Finish signing in", referrer: "no-referrer" };

/**
 * The emailed link lands here, not on the verify endpoint. Mail scanners such as
 * Outlook Safe Links open every link, which would use up the one-time token.
 */
export default async function Confirm({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const params = await searchParams;
  return (
    <div className="stack">
      <h1>Finish signing in</h1>
      <p>One more click, so we know it&apos;s you and not an email scanner.</p>
      <form method="get" action="/api/auth/magic-link/verify">
        {["token", "callbackURL", "newUserCallbackURL", "errorCallbackURL"].map(
          (k) => params[k] && <input key={k} type="hidden" name={k} value={params[k]} />,
        )}
        <button className="btn">Sign in to TenPercent</button>
      </form>
    </div>
  );
}
