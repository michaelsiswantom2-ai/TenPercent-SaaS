import { OPERATOR, SUPPORT_EMAIL } from "./operator";

export function DraftNotice() {
  if (OPERATOR.legalName) return null;
  return <p className="note warn">Draft: not in effect yet. The operator&apos;s legal details still have to be added.</p>;
}

export function OperatorDetails() {
  return (
    <p>
      {OPERATOR.legalName ?? "Legal name to be added"}
      <br />
      {OPERATOR.address ?? "Postal address to be added"}
      <br />
      <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
    </p>
  );
}
