type Metadata = {
  name: string;
  parents: string[];
  appProperties: Record<string, string>;
  mimeType?: string;
};
type FileData = Metadata & { id: string; trashed: boolean; data: Uint8Array };

// Flat Drive v3 byte store contract: resumable chunks, appProperties lookup, Range stream, DELETE -> 404.
export function driveFake(committed: () => void) {
  const files = new Map<string, FileData>();
  const sessions = new Map<
    string,
    { meta: Metadata; offset: number; size: number; data: Uint8Array }
  >();
  const writes: string[] = [];
  const lookups: string[] = [];
  const controls = {
    reject: 0,
    drop: false,
    interruptChunk: false,
    before: undefined as undefined | (() => Promise<void>),
  };

  function create(meta: Metadata, data: Uint8Array) {
    const id = crypto.randomUUID();
    files.set(id, { ...meta, id, trashed: false, data });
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
    if (url === "https://oauth2.googleapis.com/token") {
      return Response.json({ access_token: "drive" });
    }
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
    if (pathname === "/drive/v3/files") return collection(method, q);
    return resource(pathname, method, headers, q);
  }

  async function applyChunk(
    url: string,
    session: { meta: Metadata; offset: number; size: number; data: Uint8Array },
    match: RegExpExecArray,
    init: RequestInit,
  ) {
    const [, from, to, size] = match.map(Number);
    if (session.offset !== from || session.size !== size || to >= size) {
      return new Response(null, { status: 400 });
    }
    const bytes = new Uint8Array(await new Response(init.body).arrayBuffer());
    if (bytes.byteLength !== to - from + 1) throw Error("Chunk length mismatch");
    session.data.set(bytes, from);
    session.offset = to + 1;
    if (session.offset === size) {
      sessions.delete(url);
      return complete(create(session.meta, session.data));
    }
    if (controls.interruptChunk) {
      controls.interruptChunk = false;
      return new Response(null, { status: 503 });
    }
    return null;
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
      const size = Number(headers.get("X-Upload-Content-Length"));
      sessions.set(location, {
        meta: {
          ...JSON.parse(String(init.body)),
          mimeType: headers.get("X-Upload-Content-Type") ?? undefined,
        },
        size,
        offset: 0,
        data: new Uint8Array(size),
      });
      return new Response(null, { headers: { location } });
    }
    const session = sessions.get(url);
    if (!session) return new Response(null, { status: 404 });
    const range = headers.get("Content-Range") ?? "";
    writes.push(range);
    const chunk = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
    if (chunk) {
      const finished = await applyChunk(url, session, chunk, init);
      if (finished) return finished;
    } else if (range !== "bytes */" + session.size) {
      throw Error("Bad probe");
    }
    return new Response(null, {
      status: 308,
      headers: session.offset ? { Range: "bytes=0-" + (session.offset - 1) } : {},
    });
  }

  function collection(method: string, q: URLSearchParams) {
    if (method !== "GET") throw Error("Unexpected Drive collection write: " + method);
    const filter = q.get("q") ?? "";
    const property = /appProperties has \{ key='portalId' and value='([^']+)' \}/.exec(filter);
    if (!property) throw Error("Unexpected Drive filter: " + filter);
    lookups.push(property[1]);
    const rows = Array.from(files.values()).filter((f) => f.appProperties.portalId === property[1]);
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

  function resource(pathname: string, method: string, headers: Headers, q: URLSearchParams) {
    const key = pathname.split("/").at(-1) ?? "";
    const file = files.get(key);
    if (!file) return new Response(null, { status: 404 });
    if (method === "DELETE") {
      files.delete(key);
      writes.push("DELETE");
      return complete(new Response(null, { status: 204 }));
    }
    if (method !== "GET") throw Error("Unexpected Drive resource mutation: " + method);
    if (q.get("alt") === "media") {
      const range = /^bytes=(\d+)-(\d+)$/.exec(headers.get("Range") ?? "");
      if (range) {
        const start = Number(range[1]);
        const end = Math.min(Number(range[2]), file.data.byteLength - 1);
        const slice = file.data.slice(start, end + 1);
        return new Response(slice, {
          status: 206,
          headers: {
            "Content-Range": `bytes ${start}-${end}/${file.data.byteLength}`,
            "Content-Length": String(slice.byteLength),
          },
        });
      }
      return new Response(new Uint8Array(file.data), {
        status: 200,
        headers: { "Content-Length": String(file.data.byteLength) },
      });
    }
    const fields = q.get("fields")?.split(",") ?? [];
    return Response.json(
      Object.fromEntries(Object.entries(file).filter(([k]) => fields.includes(k))),
    );
  }

  return { files, sessions, controls, lookups, writes, fetch };
}
