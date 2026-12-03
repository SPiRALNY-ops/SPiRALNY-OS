"use client";

import type { Channel } from "@/lib/messaging/types";

/**
 * The lead page's Text and Email buttons open the composer on that channel (on a phone it's under
 * another tab): a small event the composer listens for, keyed by the lead so two pages never mix.
 */
const EVENT = "spiral:compose";

export function openComposer(personId: string, channel: Channel) {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { personId, channel } }));
}

export function onCompose(personId: string, fn: (channel: Channel) => void): () => void {
  const listener = (e: Event) => {
    const d = (e as CustomEvent<{ personId: string; channel: Channel }>).detail;
    if (d?.personId === personId) fn(d.channel);
  };
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
