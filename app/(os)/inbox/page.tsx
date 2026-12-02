import type { Metadata } from "next";
import { InboxPage } from "@/components/inbox/inbox-page";

export const metadata: Metadata = { title: "Inbox" };

/** The list of conversations (and, on a wide screen, "pick one" beside it). */
export default function Page({ searchParams }: PageProps<"/inbox">) {
  return <InboxPage searchParams={searchParams} params={null} />;
}
