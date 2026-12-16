import { describe, expect, it } from "vitest";
import { ConnectionError, Mopidy, ServerError } from "./lib.js";

describe("mopidy.js runtime exports", () => {
  it("exposes the error classes the type definitions omit", () => {
    expect(typeof Mopidy).toBe("function");
    expect(new ConnectionError("x")).toBeInstanceOf(Error);
    expect(new ConnectionError("x").name).toBe("ConnectionError");
    expect(new ServerError("y").name).toBe("ServerError");
  });
});
