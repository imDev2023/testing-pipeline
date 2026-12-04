// "What your settings earn" on Aviary's create forms (#306; docs/spec/pipescope-screens.md, "What your
// settings earn"), as the local suite (./pages.spec.ts) and the deployed suite (./deployed.spec.ts) check it.
import { expect, type Page } from "@playwright/test";

/**
 * "What your settings earn" on a create form (#306): headed, saying where its daily volume starts, its
 * table of who receives what with each receiver named, Pipeline's fee, Aviary's and "In all"; a trade
 * size chosen renames the table's trade columns, and a volume typed is what the day and the month are
 * worked out at. `receivers` are the strategy's own receivers' names, in their order.
 */
export const earningsShown = async (page: Page, receivers: readonly string[], { quote = "SOL", lines = [] as readonly RegExp[] } = {}) => {
  const panel = page.getByRole("region", { name: "What your settings earn" });
  await expect(panel.getByText(/^An estimate at the daily volume you type, not a promise/)).toBeVisible();
  for (const line of lines) await expect(panel.getByText(line)).toBeVisible();
  await expect(panel.getByText(new RegExp(`^(The median day of this strategy's [\\d,]+ markets? that traded in ${quote}|None of this strategy's markets traded in ${quote})`))).toBeVisible();
  const table = panel.getByRole("table", { name: "Who receives what" });
  const names = [...receivers, "Pipeline's fee", "Aviary fee", "In all"];
  // A row with cells: at narrow widths the table's head is hidden, and each row is a block.
  const rows = table.getByRole("row").filter({ has: page.getByRole("cell") });
  await expect(rows).toHaveCount(names.length);
  for (const [i, name] of names.entries()) await expect(rows.nth(i).getByRole("cell").first()).toContainText(name);
  await panel.getByRole("radio", { name: quote === "SOL" ? "10 SOL" : "1000 USDC" }).check();
  await expect(table.locator(`td[data-label="Of a ${quote === "SOL" ? "10 SOL" : "1000 USDC"} buy"]`)).toHaveCount(names.length);
  await panel.getByLabel(`Daily volume, in ${quote}`).fill("250");
  await expect(rows.last().locator('td[data-label="A day"]')).toHaveText(new RegExp(`^(about )?[\\d.]+\\s${quote}$`));
  await panel.scrollIntoViewIfNeeded();
};
