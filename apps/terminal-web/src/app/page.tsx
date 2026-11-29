import { Feed } from "@/components/feed/Feed";
import { Welcome } from "@/components/welcome/Welcome";
import { filtersFrom } from "@/feedFilters";
import { readOverview } from "@/serverReads";

/**
 * The feed's page: markets by default, strategies on `?tab=strategies`, so a tab can be linked, and
 * the markets' filters read from the address, so a filtered feed can be linked too; above it, the
 * welcome for a first-time visitor (#233, PIPESCOPE-189), which carries the page's heading and, since
 * #261, Pipeline's live numbers, read with the page.
 */
export default async function FeedPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [params, overview] = await Promise.all([searchParams, readOverview()]);
  return (
    <>
      <Welcome overview={overview} />
      <Feed tab={params.tab === "strategies" ? "strategies" : "markets"} filters={filtersFrom(params)} />
    </>
  );
}
