import type { Metadata } from "next";
import { ApiPage } from "@/components/apiPage/ApiPage";
import { API_PAGE_TEXT } from "@/content/api";

export const metadata: Metadata = { title: API_PAGE_TEXT.title, description: API_PAGE_TEXT.lead };

/**
 * The public API page (#276; docs/spec/pipescope-screens.md, "Public API page"): every read in the API's
 * own catalog, with its parameters, an example request on the hosted deployment and the answer recorded
 * there. It reads nothing with the page.
 */
export default function Api() {
  return <ApiPage />;
}
