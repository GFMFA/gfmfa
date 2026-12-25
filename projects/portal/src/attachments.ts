import { Hono } from "hono";
import { z } from "zod";
import { deny, type Portal, streamMediaResponse } from "./core.ts";
import { installation } from "./github.ts";
import { flattenContributions, thread } from "./upstream.ts";

export async function signed(html: string) {
  const links: string[] = [];
  const handler = {
    element(element: Element) {
      const raw = element.getAttribute("src") ?? element.getAttribute("href") ?? "";
      if (
        !/^https:\/\/(private-user-images\.githubusercontent\.com|github-production-user-asset-6210df\.s3\.amazonaws\.com|user-attachments\.githubusercontent\.com)\//i.test(
          raw,
        )
      ) {
        return;
      }
      const url = raw.replaceAll("&amp;", "&");
      if (!links.includes(url)) links.push(url);
    },
  };
  await new HTMLRewriter()
    .on("img,video,audio,source,a", handler)
    .transform(new Response(html))
    .text();
  return links;
}

export const attachments = new Hono<Portal>();
attachments.get("/attachments/:kind/:number/:node/:index", async (c) => {
  const { kind, number, node, index } = z
    .object({
      kind: z.enum(["issues", "discussions"]),
      number: z.coerce.number().int().positive(),
      node: z.string(),
      index: z.coerce.number().int().nonnegative(),
    })
    .parse(c.req.param());
  const token = await installation(c.env);
  for (let attempt = 0; attempt < 2; attempt++) {
    const item = await thread(c.env, token, kind, number);
    if (!item) deny(404);
    const contribution = flattenContributions(item).find((p) => p.id === node);
    if (!contribution) deny(404);
    const url = (await signed(contribution.bodyHTML))[index];
    if (!url) deny(404);
    const range = c.req.header("Range");
    const result = await fetch(url, { redirect: "manual", headers: range ? { Range: range } : {} });
    if (result.ok || result.status === 416) {
      return streamMediaResponse(
        result,
        result.headers.get("content-type") ?? "",
        "attachment",
        false,
      );
    }
    if (![401, 403, 404].includes(result.status)) break;
  }
  deny(502);
});
