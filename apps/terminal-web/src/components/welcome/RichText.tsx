import Link from "next/link";
import { Fragment } from "react";
import type { Rich } from "@/content/guide";

/** A paragraph of the content module's runs: a page of Aviary's own by Next's Link, anywhere else by a plain link. */
export function RichText({ runs }: { runs: Rich }) {
  return runs.map((run, i) =>
    typeof run === "string" ? (
      <Fragment key={i}>{run}</Fragment>
    ) : run.href.startsWith("/") ? (
      <Link key={i} href={run.href}>
        {run.text}
      </Link>
    ) : (
      <a key={i} href={run.href}>
        {run.text}
      </a>
    ),
  );
}
