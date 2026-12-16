import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  pageInput,
  pageNextOffset,
  pageOutput,
  paginate,
} from "./pagination.js";

const input = z.object(pageInput({ defaultLimit: 50, maxLimit: 200 }));
const output = z.object({ items: z.array(z.number()), ...pageOutput });
const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

describe("pagination", () => {
  it("Default page size applies", () => {
    const page = paginate(range(120), input.parse({}));
    expect(page).toStrictEqual({
      items: range(50),
      total: 120,
      nextOffset: 50,
    });
    expect(output.parse(page)).toStrictEqual(page);
  });

  it("Offset past the end", () => {
    const page = paginate(range(3), input.parse({ offset: 10 }));
    expect(page).toStrictEqual({ items: [], total: 3, nextOffset: null });
    expect(output.parse(page)).toStrictEqual(page);
  });

  it("returns the last page with nextOffset null", () => {
    expect(paginate(range(3), { limit: 2, offset: 2 })).toStrictEqual({
      items: [3],
      total: 3,
      nextOffset: null,
    });
    expect(paginate(range(4), { limit: 2, offset: 0 }).nextOffset).toBe(2);
    expect(paginate(range(4), { limit: 2, offset: 2 }).nextOffset).toBeNull();
  });

  it("pageInput applies the defaults", () => {
    expect(input.parse({})).toStrictEqual({ limit: 50, offset: 0 });
  });

  it("pageInput rejects a limit above the maximum or below 1", () => {
    expect(input.safeParse({ limit: 201 }).success).toBe(false);
    expect(input.safeParse({ limit: 0 }).success).toBe(false);
    expect(input.safeParse({ limit: 1.5 }).success).toBe(false);
    expect(input.safeParse({ offset: -1 }).success).toBe(false);
    expect(input.safeParse({ limit: 200, offset: 0 }).success).toBe(true);
  });

  it("pageInput describes the bounds and the default", () => {
    const fields = pageInput({ defaultLimit: 10, maxLimit: 50 });
    expect(fields.limit.description).toBe(
      "Maximum number of items to return (1-50, default 10).",
    );
    expect(fields.offset.description).toBe(
      "Number of items to skip; pass nextOffset from the previous result.",
    );
  });
});

describe("pageNextOffset", () => {
  it.each([
    [120, 50, 50, 100],
    [100, 50, 50, null],
    [3, 50, 10, null],
  ])(
    "for total %i, limit %i and offset %i is %s",
    (total, limit, offset, expected) => {
      expect(pageNextOffset(total, { limit, offset })).toBe(expected);
    },
  );
});
