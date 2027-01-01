import { test } from "node:test";

test("isolated browser gate probe", () => {
  throw new Error("Intentional browser group failure");
});
