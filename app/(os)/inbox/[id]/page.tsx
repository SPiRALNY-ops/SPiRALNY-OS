import type { Metadata } from "next";
import { InboxPage } from "@/components/inbox/inbox-page";

export const metadata: Metadata = { title: "Inbox" };

/** One conversation: beside the list on a wide screen, on its own on a phone. */
export default function Page({ searchParams, params }: PageProps<"/inbox/[id]">) {
  return <InboxPage searchParams={searchParams} params={params} />;
}
