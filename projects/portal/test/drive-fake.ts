type Metadata = {
  name: string;
  parents: string[];
  appProperties: Record<string, string>;
  mimeType?: string;
};
type FileData = Metadata & { id: string; trashed: boolean };

// Drive v3 contracts exercised by probe.ts: session status, private identity and file lifecycle.
export function driveFake(committed: () => void) {
  const files = new Map<string, FileData>();
  const sessions = new Map<string, { meta: Metadata; offset: number; size: number }>();
  const writes: string[] = [];
  const lookups: string[] = [];
  const controls = {
    reject: 0,
    drop: false,
    interruptChunk: false,
    before: undefined as undefined | (() => Promise<void>),
  };
  function create(meta: Metadata) {
    const id = crypto.randomUUID();
    files.set(id, { ...meta, id, trashed: false });
    return Response.json({ id });
  }
  function complete(response: Response) {
    committed();
    if (controls.drop) {
      controls.drop = false;
      throw Error("Dropped Drive response");
    }
    return response;
  }
  async function fetch(url: string, init: RequestInit = {}) {
    const { pathname, searchParams: q } = new URL(url);
    const method = init.method ?? "GET";
    const headers = new Headers(init.headers);
    if (url === "https://oauth2.googleapis.com/token")
      return Response.json({ access_token: "drive" });
    if (headers.get("Authorization") !== "Bearer drive") throw Error("Missing Drive token");
    if (method !== "GET") {
      await controls.before?.();
      if (controls.reject) {
        const status = controls.reject;
        controls.reject = 0;
        return new Response(null, { status });
      }
    }
    if (pathname === "/upload/drive/v3/files") return upload(url, method, init, headers, q);
    if (pathname === "/drive/v3/files") return collection(method, init, q);
    return resource(pathname, method, init, headers, q);
  }
  async function upload(
    url: string,
    method: string,
    init: RequestInit,
    headers: Headers,
    q: URLSearchParams,
  ) {
    if (method === "POST" && q.get("uploadType") === "resumable") {
      const location =
        "https://www.googleapis.com/upload/drive/v3/files?upload_id=" + crypto.randomUUID();
      sessions.set(location, {
        meta: { ...JSON.parse(String(init.body)), mimeType: headers.get("X-Upload-Content-Type") },
        size: Number(headers.get("X-Upload-Content-Length")),
        offset: 0,
      });
      return new Response(null, { headers: { location } });
    }
    const session = sessions.get(url);
    if (!session) return new Response(null, { status: 404 });
    const range = headers.get("Content-Range") ?? "";
    writes.push(range);
    const chunk = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
    if (chunk) {
      const [, from, to, size] = chunk.map(Number);
      if (session.offset !== from || session.size !== size || to >= size)
        return new Response(null, { status: 400 });
      const bytes = await new Response(init.body).arrayBuffer();
      if (bytes.byteLength !== to - from + 1) throw Error("Chunk length mismatch");
      session.offset = to + 1;
      if (session.offset === size) {
        sessions.delete(url);
        return complete(create(session.meta));
      }
      if (controls.interruptChunk) {
        controls.interruptChunk = false;
        return new Response(null, { status: 503 });
      }
    } else if (range !== "bytes */" + session.size) throw Error("Bad probe");
    return new Response(null, {
      status: 308,
      headers: session.offset ? { Range: "bytes=0-" + (session.offset - 1) } : {},
    });
  }
  function collection(method: string, init: RequestInit, q: URLSearchParams) {
    if (method === "POST") {
      const meta = JSON.parse(String(init.body));
      if (meta.mimeType !== "application/vnd.google-apps.folder") throw Error("Expected folder");
      writes.push(String(init.body));
      return complete(create(meta));
    }
    const filter = q.get("q") ?? "";
    const matches = Array.from(files.values());
    const property = /appProperties has \{ key='portalId' and value='([^']+)' \}/.exec(filter);
    const parent = /^'([^']+)' in parents( and trashed=false)?$/.exec(filter);
    let rows: FileData[];
    if (property) {
      lookups.push(property[1]);
      rows = matches.filter((f) => f.appProperties.portalId === property[1]);
    } else if (parent)
      rows = matches.filter((f) => (!parent[2] || !f.trashed) && f.parents.includes(parent[1]));
    else if (
      filter ===
      "mimeType='application/vnd.google-apps.folder' and trashed=false and appProperties has { key='portalKind' and value='folder' }"
    )
      rows = matches.filter(
        (f) =>
          f.mimeType === "application/vnd.google-apps.folder" &&
          !f.trashed &&
          f.appProperties.portalKind === "folder",
      );
    else throw Error("Unexpected Drive filter");
    const fields =
      q
        .get("fields")
        ?.match(/files\(([^)]+)\)/)?.[1]
        .split(",") ?? [];
    const start = Number(q.get("pageToken") ?? 0);
    const end = start + Number(q.get("pageSize"));
    return Response.json({
      nextPageToken: end < rows.length ? String(end) : undefined,
      files: rows
        .slice(start, end)
        .map((row) =>
          Object.fromEntries(Object.entries(row).filter(([field]) => fields.includes(field))),
        ),
    });
  }
  function resource(
    pathname: string,
    method: string,
    init: RequestInit,
    headers: Headers,
    q: URLSearchParams,
  ) {
    const key = pathname.split("/").at(-1) ?? "";
    const file = files.get(key);
    if (!file) return new Response(null, { status: 404 });
    if (method === "DELETE") {
      files.delete(key);
      writes.push("DELETE");
      return complete(new Response(null, { status: 204 }));
    }
    if (method === "PATCH") {
      const patch = JSON.parse(String(init.body));
      if (q.has("addParents")) {
        if (q.get("removeParents") !== file.parents[0]) throw Error("Wrong source");
        file.parents = [String(q.get("addParents"))];
      }
      if (typeof patch.trashed === "boolean") file.trashed = patch.trashed;
      writes.push(String(init.body));
      return complete(Response.json({ id: key }));
    }
    if (q.get("alt") === "media") {
      if (headers.get("Range") === "bytes=1-2")
        return new Response("bc", {
          status: 206,
          headers: { "Content-Range": "bytes 1-2/262145" },
        });
      return new Response(null);
    }
    const fields = q.get("fields")?.split(",") ?? [];
    return Response.json(
      Object.fromEntries(Object.entries(file).filter(([k]) => fields.includes(k))),
    );
  }
  return { files, sessions, controls, lookups, writes, fetch };
}
