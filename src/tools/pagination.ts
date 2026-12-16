// limit/offset pagination (design.md S4). Most of Mopidy has no server-side
// paging, so a tool fetches the full list and slices it here; the tracklist
// pages on the server and uses only pageNextOffset.
import { z } from "zod";

/** The `limit` and `offset` input fields, to spread into a tool's input schema. */
export function pageInput({
  defaultLimit,
  maxLimit,
}: {
  defaultLimit: number;
  maxLimit: number;
}) {
  return {
    limit: z
      .number()
      .int()
      .min(1)
      .max(maxLimit)
      .default(defaultLimit)
      .describe(
        `Maximum number of items to return (1-${String(maxLimit)}, default ${String(defaultLimit)}).`,
      ),
    offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe(
        "Number of items to skip; pass nextOffset from the previous result.",
      ),
  };
}

/**
 * The `total` and `nextOffset` output fields. An output key named `total` is
 * always a number; a group of counts uses another name (search's `totals`).
 */
export const pageOutput = {
  total: z
    .number()
    .int()
    .nonnegative()
    .describe("Number of items in the full list."),
  nextOffset: z
    .number()
    .int()
    .nullable()
    .describe(
      "Offset of the next page; pass it as offset. Null when there are no more items.",
    ),
};

/** The offset of the page after this one, or null when it is the last. */
export function pageNextOffset(
  total: number,
  { limit, offset }: { limit: number; offset: number },
): number | null {
  const next = offset + limit;
  return next < total ? next : null;
}

/** One page of `items`. An offset past the end is an empty page, not an error. */
export function paginate<T>(
  items: readonly T[],
  { limit, offset }: { limit: number; offset: number },
): { items: T[]; total: number; nextOffset: number | null } {
  const total = items.length;
  return {
    items: items.slice(offset, offset + limit),
    total,
    nextOffset: pageNextOffset(total, { limit, offset }),
  };
}
