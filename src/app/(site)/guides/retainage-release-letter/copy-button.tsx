"use client";

import { useState } from "react";

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [status, setStatus] = useState("");

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("Copied.");
    } catch {
      setStatus("Couldn't copy. Select the text and copy it yourself.");
    }
  }

  return (
    <div className="row">
      <button type="button" className="btn quiet slim" onClick={copy}>
        {label}
      </button>
      <span role="status" className="small muted">
        {status}
      </span>
    </div>
  );
}
