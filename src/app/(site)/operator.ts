/** Who runs the service. Fill these in before the terms and privacy pages take effect. */
export const OPERATOR: {
  legalName: string | null;
  address: string | null;
  governingLaw: string | null;
  effectiveDate: string | null;
} = { legalName: null, address: null, governingLaw: null, effectiveDate: null };

/** Baked into the static pages, so set SUPPORT_EMAIL for the build too. */
export const SUPPORT_EMAIL = process.env.SUPPORT_EMAIL || "support@localhost.test";
