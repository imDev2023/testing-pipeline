// What #244 found in Canary's sentences, as a check any suite can run on the words a page shows: a
// number written raw ("277002.875954", "999983673010"), a mint named by its place ("mint 0"), and a
// range whose two ends read alike ("97.3% to 97.3%"). Identifiers set as code and whole addresses,
// which the pages show by the token's name and short address, are not prose and are left out.

const ADDRESS = /(?<![1-9A-Za-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![1-9A-Za-z])/g;

/** The faults in one sentence, each as a short description; none for a sentence written as the site writes. */
export function sentenceFaults(sentence: string): string[] {
  const prose = sentence.replace(/`[^`]*`/g, "`code`").replace(ADDRESS, "ADDRESS");
  const faults: string[] = [];
  // "mint 0" names a mint by its place; "to mint 100 times" is the verb.
  if (/\bmints? \d+\b(?! times)/.test(prose)) faults.push("a mint named by its place");
  for (const range of prose.match(/\d[\d.,]*%? to \d[\d.,]*%?/g) ?? []) {
    const [low, high] = range.split(" to ");
    if (low === high) faults.push(`a range from a value to itself, "${range}"`);
  }
  for (const m of prose.matchAll(/(?<![\w.])(\d[\d,]*(?:\.\d+)?)(?!\w)/g)) {
    const n = m[1]!;
    // An error's number ("Custom(6023)", "DestinationOwnerCanChange (6023)", "error 32343") is an identifier, not an amount.
    if (/^\d+$/.test(n) && /(\(|\berror )$/.test(prose.slice(0, m.index))) continue;
    const ungrouped = !n.includes(",") && Number(n.split(".")[0]) >= 10_000;
    const significant = n.includes(".") ? n.replace(/[,.]/g, "").replace(/^0+/, "").replace(/0+$/, "").length : 0;
    if (ungrouped || significant > 4) faults.push(`a raw number, "${n}"`);
  }
  return faults;
}
