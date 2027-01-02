import { z } from "zod";

export const US_TIMEZONES = {
  "America/New_York": "Eastern",
  "America/Chicago": "Central",
  "America/Denver": "Mountain",
  "America/Phoenix": "Arizona",
  "America/Los_Angeles": "Pacific",
  "America/Anchorage": "Alaska",
  "Pacific/Honolulu": "Hawaii",
} as const;

const optional = (max: number) => z.string().trim().max(max).transform((v) => v || null);

export const companyInput = z.object({
  name: z.string().trim().min(1, "Enter your company's name.").max(120),
  senderName: z.string().trim().min(1, "Enter your name.").max(80),
  phone: optional(40),
  address: optional(200),
  timezone: z.enum(Object.keys(US_TIMEZONES) as [keyof typeof US_TIMEZONES]),
});
