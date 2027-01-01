import { test } from "node:test";

test("verify must reject a failing browser group", () => {
  throw new Error("Intentional failure for the isolated CI check");
});
