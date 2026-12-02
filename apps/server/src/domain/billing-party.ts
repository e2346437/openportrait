import { eq } from "drizzle-orm";
import { tables } from "@openportrait/db";
import type { ServiceContext } from "./context.js";

const { shoot, household } = tables;

export interface BillingParty {
  /** The company the document is billed to, exactly as saved. */
  name: string;
  /** The company's address on one line, when it has one. */
  address: string | null;
}

/**
 * The company a quote, invoice or contract is billed to, or null when it goes to the person.
 * Taken from the shoot's family or company, and only a company is billed by name: a family is billed through the person who arranged it.
 */
export function billingParty(ctx: ServiceContext, shootId: string | null | undefined): BillingParty | null {
  if (!shootId) return null;
  const row = ctx.db
    .select({ name: household.name, kind: household.kind, a1: household.addressLine1, a2: household.addressLine2, city: household.city, region: household.region, zip: household.postalCode, country: household.country })
    .from(shoot)
    .innerJoin(household, eq(household.id, shoot.householdId))
    .where(eq(shoot.id, shootId))
    .get();
  if (!row || row.kind !== "company") return null;
  const address = [row.a1, row.a2, [row.city, row.region].filter(Boolean).join(", "), row.zip, row.country].filter(Boolean).join(", ");
  return { name: row.name, address: address || null };
}
