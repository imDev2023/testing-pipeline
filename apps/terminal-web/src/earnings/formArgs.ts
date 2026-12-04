// A metadata form's fee arguments for "What your settings earn" (#306): read as the form reads them
// (useFormFields' readings) and refused in the form's own words, so the calculator shows nothing the
// form would refuse to send.
import type { FormFields } from "@/components/forms/useFormFields";

/** The integers named, as the form reads them, or the form's reason for the first it cannot send. */
export function formIntegers<N extends string>(fields: Pick<FormFields, "readings">, names: readonly N[]): { values: Record<N, number> } | { missing: string } {
  const values = {} as Record<N, number>;
  for (const name of names) {
    const reading = fields.readings[name];
    if (!reading || reading.kind === "empty") return { missing: `Fill in ${name}.` };
    if (reading.kind === "invalid") return { missing: `${name}: ${reading.reason}` };
    values[name] = Number(reading.value);
  }
  return { values };
}

/** The address an argument holds, as typed, or null when it holds none yet. */
export function formAddress(fields: Pick<FormFields, "readings">, name: string): string | null {
  const reading = fields.readings[name];
  return reading?.kind === "ok" && typeof reading.value === "string" ? reading.value : null;
}
