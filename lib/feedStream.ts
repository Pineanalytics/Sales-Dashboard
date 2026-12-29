/** A feed too big to hold whole, written part by part as it is read (the app ran out of memory building a year at once). */
export function csvByMonth<T>(parts: AsyncGenerator<T[]>, header: string, rowsText: (rows: T[]) => string, feedId: string): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let sentHeader = false;
  let cancelled = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (!sentHeader) {
          sentHeader = true;
          controller.enqueue(encoder.encode(header));
          return;
        }
        // A stream is asked again only once something has been sent, so a part with no rows must not end the turn.
        for (;;) {
          const next = await parts.next();
          // Excel hangs up part way whenever it only wants a preview: nothing failed, and nobody is there to send to.
          if (cancelled) return;
          if (next.done) return controller.close();
          const text = rowsText(next.value);
          if (text) return controller.enqueue(encoder.encode(text));
        }
      } catch (error) {
        if (cancelled) return;
        // Fail the download, never end it quietly short: a workbook would keep a partial year as if it were whole.
        console.error(`[feeds] ${feedId} stream failed`, error);
        controller.error(error);
      }
    },
    cancel() {
      cancelled = true;
      void parts.return(undefined).catch(() => undefined);
    },
  });
}
