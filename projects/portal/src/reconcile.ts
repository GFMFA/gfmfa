import { retryPending } from "./confirmations.ts";
import { type Bindings, now } from "./core.ts";
import { reconcileStorage } from "./storage.ts";

async function pruneTransient(e: Bindings) {
  await e.DB.batch([
    e.DB.prepare("DELETE FROM sessions WHERE expires<?").bind(now()),
    e.DB.prepare("DELETE FROM oauth WHERE expires<?").bind(now()),
    e.DB.prepare("DELETE FROM challenges WHERE expires<?").bind(now()),
    e.DB.prepare("DELETE FROM limits WHERE until<?").bind(now()),
    e.DB.prepare("DELETE FROM deliveries WHERE received<?").bind(now() - 604800),
  ]);
}

export async function scheduled(_controller: unknown, e: Bindings) {
  const repairs = await Promise.allSettled([reconcileStorage(e), retryPending(e)]);
  const failures = repairs.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : [],
  );
  try {
    await pruneTransient(e);
  } catch (error) {
    failures.push(error);
  }
  if (failures.length) throw new AggregateError(failures, "Incomplete Portal reconciliation");
}
