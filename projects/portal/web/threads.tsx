import { ArrowLeft, Check, MessageSquare, Plus, Search } from "lucide-react";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import Markdown from "react-markdown";
import { nativeMentions } from "../src/codec.ts";
import type { Form as Template, TemplateDiagnostic } from "../src/forms.ts";
import { Status } from "./boards.tsx";
import type { FolderItem } from "./files.tsx";
import { Editor, Media } from "./media.tsx";
import {
  Avatar,
  api,
  type Directory,
  Field,
  Form,
  go,
  Heading,
  type Person,
  refresh,
  run,
  Skeleton,
  t,
  term,
  useData,
  warn,
} from "./shared.tsx";

type Kind = "issues" | "discussions";
type Term = {
  id: string;
  name: string;
  description?: string;
  slug?: string;
  isAnswerable?: boolean;
};
type Options = {
  forms: Template[];
  blank: boolean;
  diagnostics?: TemplateDiagnostic[];
  labels: { nodes: Term[] };
  issueTypes: { nodes: Term[] };
  discussionCategories: { nodes: Term[] };
};
type ContributionItem = {
  id: string;
  body: string;
  author?: Person;
  canEdit: boolean;
  updatedAt: string;
  replies?: ContributionItem[];
  isAnswer?: boolean;
};
type Thread = ContributionItem & {
  title: string;
  number: number;
  comments: ContributionItem[];
  count: number;
  labels: { nodes: Term[] };
  category?: Term;
  issueType?: Term;
  state?: string;
  isAnswered?: boolean;
  poll?: {
    question: string;
    options: { nodes: { id: string; option: string; totalVoteCount: number }[] };
  };
  assignees: Person[];
  url: string;
};

const date = (s: string) =>
  new Date(s).toLocaleDateString(document.documentElement.lang, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

export function Threads({
  kind,
  detail,
  source,
}: {
  kind: Kind;
  detail?: string;
  source?: string;
}) {
  const people = useData<Directory>("/members");
  const options = useData<Options>("/options");
  if (!people || !options) {
    return <Skeleton variant={detail === "new" ? "form" : detail ? "detail" : "threads"} />;
  }
  if (detail === "new") {
    return <New kind={kind} source={source} people={people} options={options} />;
  }
  if (detail) return <Read kind={kind} detail={detail} people={people} />;
  return <Browse kind={kind} people={people} options={options} />;
}

function Browse({ kind, people, options }: { kind: Kind; people: Directory; options: Options }) {
  const issue = kind === "issues";
  const [items, set] = useState<Thread[]>();
  const [query, search] = useState("");
  const [filter, pick] = useState("");
  const [label, tag] = useState("");
  const [person, assign] = useState("");
  const [status, state] = useState("OPEN");

  useEffect(() => {
    let active = true;
    async function load() {
      let cursor = "";
      do {
        const page: { nodes: Thread[]; pageInfo: { hasNextPage: boolean; endCursor: string } } =
          await api(`/${kind}${cursor}`);
        if (!active) return;
        set((rows) => [...(rows ?? []), ...page.nodes]);
        cursor = page.pageInfo.hasNextPage
          ? `?cursor=${encodeURIComponent(page.pageInfo.endCursor)}`
          : "";
      } while (cursor);
    }
    load().catch(warn);
    return () => {
      active = false;
    };
  }, [kind]);

  const terms = issue ? options.issueTypes : options.discussionCategories;
  const visible = items?.filter(
    (item) =>
      (!filter || filter === (item.issueType ?? item.category)?.name) &&
      (!issue || status === item.state) &&
      (!label || item.labels.nodes.some((l) => l.name === label)) &&
      (!person || item.assignees.some((a) => a.id === person)) &&
      `${item.title} ${item.body}`.toLowerCase().includes(query.toLowerCase()),
  );

  return (
    <>
      <Heading label={issue ? "Issues" : "Discussions"}>
        <a className="primary" href={`#${kind}/new`}>
          <Plus size={17} />
          {t(issue ? "New issue" : "New discussion")}
        </a>
      </Heading>
      <div className="segmented">
        {[{ name: "", id: "all", description: "" }, ...terms.nodes].map((f) => (
          <button
            type="button"
            aria-pressed={filter === f.name}
            key={f.id}
            title={term(f.description)}
            onClick={() => pick(f.name)}
          >
            {term(f.name) || t("All")}
          </button>
        ))}
      </div>
      <div className="tools">
        <label className="search">
          <Search size={16} />
          <input placeholder={t("Search")} value={query} onChange={(e) => search(e.target.value)} />
        </label>
        {issue && (
          <>
            <select aria-label={t("State")} value={status} onChange={(e) => state(e.target.value)}>
              <option value="OPEN">{t("Open")}</option>
              <option value="CLOSED">{t("Closed")}</option>
            </select>
            <select
              aria-label={t("Assignee")}
              value={person}
              onChange={(e) => assign(e.target.value)}
            >
              <option value="">{t("Assignee")}</option>
              {people.members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </>
        )}
        <select aria-label={t("Label")} value={label} onChange={(e) => tag(e.target.value)}>
          <option value="">{t("Label")}</option>
          {options.labels.nodes.map((l) => (
            <option key={l.id} value={l.name}>
              {term(l.name)}
            </option>
          ))}
        </select>
      </div>
      {!visible ? (
        <Skeleton variant="rows" />
      ) : (
        <div className="sheet">
          {!visible.length ? (
            <p className="empty-state">{t("No matching threads")}</p>
          ) : (
            visible.map((item) => (
              <a key={item.id} className="entry" href={`#${kind}/${item.number}`}>
                <Avatar person={item.author ?? {}} />
                <div className="grow">
                  <span className="entry-title">{item.title}</span>
                  <div className="entry-meta">
                    <span className="tabular">#{item.number}</span>
                    <span>{item.author?.name ?? item.author?.login}</span>
                    <span className="tabular">{date(item.updatedAt)}</span>
                    {(item.issueType ?? item.category)?.name && (
                      <span className="meta-kind">
                        {term((item.issueType ?? item.category)?.name)}
                      </span>
                    )}
                    {item.labels.nodes.map((l) => (
                      <span className="tag" key={l.name}>
                        {term(l.name)}
                      </span>
                    ))}
                    {item.assignees.length > 0 && (
                      <span>{item.assignees.map((a) => a.name).join(", ")}</span>
                    )}
                  </div>
                </div>
                {item.isAnswered && <Check size={16} className="status-open" />}
                <span className="entry-count">
                  <MessageSquare size={15} />
                  {item.count}
                </span>
              </a>
            ))
          )}
        </div>
      )}
    </>
  );
}

function Assignees({
  people,
  selected = [],
  showLegend = true,
}: {
  people: Directory;
  selected?: Person[];
  showLegend?: boolean;
}) {
  const selectedIds = new Set(selected.map((p) => p.id));
  return (
    <fieldset className="chip-group">
      {showLegend && <legend>{t("Assignee")}</legend>}
      <div className="chips">
        {people.members.map((m) => (
          <label className="chip" key={m.id}>
            <input
              type="checkbox"
              name="assigned"
              value={m.id}
              defaultChecked={selectedIds.has(m.id)}
            />
            <span>{m.name}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function TemplateDiagnostics({ diagnostics }: { diagnostics?: TemplateDiagnostic[] }) {
  if (!diagnostics?.length) return null;
  return (
    <aside className="notice" role="status">
      <strong>{t("Skipped issue templates")}</strong>
      <ul>
        {diagnostics.map((d) => (
          <li key={d.file}>
            {d.file}: {d.reason}
          </li>
        ))}
      </ul>
    </aside>
  );
}

function New({
  kind,
  source,
  people,
  options,
}: {
  kind: Kind;
  source?: string;
  people: Directory;
  options: Options;
}) {
  const issue = kind === "issues";
  const [file, select] = useState(() => {
    if (!issue) return "";
    const task = options.forms.find((form) => form.type === "Task");
    if (task) return task.file;
    return !options.blank && options.forms.length ? options.forms[0].file : "";
  });
  const original = useData<Thread>(source ? `/discussions/${source}` : "/me");
  if (source && !original) return <Skeleton variant="form" />;
  const ref = source ? (original?.url ?? "") : "";
  const form = options.forms.find((candidate) => candidate.file === file);
  const first = form?.fields.findIndex((f) => ["input", "textarea"].includes(f.kind));

  const header = (
    <>
      <a className="back-link" href={`#${kind}`}>
        <ArrowLeft size={15} />
        {t(issue ? "Issues" : "Discussions")}
      </a>
      <Heading label={issue ? "New issue" : "New discussion"} />
      {issue && (
        <p className="meta">
          <a href="#discussions/new">{t("Still exploring? Start a discussion")}</a>
        </p>
      )}
      {issue && <TemplateDiagnostics diagnostics={options.diagnostics} />}
      {issue && options.forms.length > 0 && (
        <div className="template-picker">
          <label>
            {t("Template")}
            <select
              aria-label={t("Template")}
              value={file}
              onChange={(e) => select(e.target.value)}
            >
              {!options.blank && !file && (
                <option value="" disabled>
                  {t("Choose a template")}
                </option>
              )}
              {options.forms.map((f) => (
                <option value={f.file} key={f.file}>
                  {f.name}
                </option>
              ))}
              {options.blank && <option value="">{t("Free form")}</option>}
            </select>
          </label>
        </div>
      )}
    </>
  );

  if (issue && !form && !options.blank) return header;

  return (
    <>
      {header}
      <Form
        key={file}
        submit={async (data, requestId) => {
          const body = {
            ...Object.fromEntries(data),
            assigned: data.getAll("assigned"),
            labels: data.getAll("labels"),
            form: form?.file,
            reference: first === -1 && ref ? ref : undefined,
            values: form?.fields.map((_, i) => data.getAll(`field${i}`)),
          };
          const result = await api<{ number: number }>(`/${kind}`, { ...body, requestId });
          go(`${kind}/${result.number}`);
        }}
      >
        {first === -1 && ref && <a href={ref}>{ref}</a>}
        <Field label="Title" name="title" value={source ? original?.title : form?.title} required />
        {issue ? (
          <label>
            {t("Type")}
            <select name="type" defaultValue={form?.type ?? "Task"}>
              {options.issueTypes.nodes.map((type) => (
                <option key={type.id} value={type.name}>
                  {term(type.name)}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label>
            {t("Category")}
            <select name="category" required>
              {options.discussionCategories.nodes
                .filter((c) => c.slug !== "polls")
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {term(c.name)}
                  </option>
                ))}
            </select>
          </label>
        )}
        {form ? (
          form.fields.map((f, i) => {
            const name = `field${i}`;
            const value = i === first && ref ? ref : f.value;
            if (f.kind === "markdown") return <p key={name}>{f.label}</p>;
            if (f.kind === "textarea") {
              return (
                <div key={name}>
                  {f.description && <small>{f.description}</small>}
                  <Editor
                    people={people}
                    name={name}
                    label={f.label}
                    required={f.required}
                    initial={value}
                  />
                </div>
              );
            }
            if (f.kind === "checkboxes") {
              return (
                <fieldset key={name}>
                  <legend>{f.label}</legend>
                  {f.options.map((o) => (
                    <label className="inline-check" key={o}>
                      <input
                        type="checkbox"
                        name={name}
                        value={o}
                        required={f.mandatory.includes(o)}
                      />
                      {o}
                    </label>
                  ))}
                </fieldset>
              );
            }
            return (
              <label htmlFor={name} key={name}>
                {f.label}
                {f.description && <small>{f.description}</small>}
                {f.kind === "input" ? (
                  <input
                    id={name}
                    name={name}
                    placeholder={f.placeholder}
                    defaultValue={value}
                    required={f.required}
                  />
                ) : (
                  <select id={name} multiple={f.multiple} name={name} required={f.required}>
                    {!f.multiple && <option value="">-</option>}
                    {f.options.map((o) => (
                      <option key={o}>{o}</option>
                    ))}
                  </select>
                )}
              </label>
            );
          })
        ) : (
          <Editor people={people} initial={ref} />
        )}
        {options.labels.nodes.length > 0 && (
          <fieldset className="chip-group">
            <legend>{t("Label")}</legend>
            <div className="chips">
              {options.labels.nodes.map((l) => (
                <label className="chip" key={l.name}>
                  <input type="checkbox" name="labels" value={l.name} />
                  <span>{term(l.name)}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {issue && <Assignees people={people} />}
        <button className="primary" type="submit">
          {t("Publish")}
        </button>
      </Form>
    </>
  );
}

type BodyMediaContext = {
  path: string;
  contributionId: string;
  writableFolders: FolderItem[];
  attachments: Map<string, number>;
};

const BodyContext = createContext<BodyMediaContext | null>(null);

function renderMediaLink(ctx: BodyMediaContext | null, src: string, name: string) {
  if (!ctx) return null;
  const prefix = `${location.origin}/assets/`;
  if (src.startsWith(prefix)) {
    const assetId = src.slice(prefix.length).split(/[?#]/, 1)[0];
    return <Media src={src} name={name} assetId={assetId} writableFolders={ctx.writableFolders} />;
  }
  if (src.startsWith("https://github.com/user-attachments/")) {
    if (!ctx.attachments.has(src)) ctx.attachments.set(src, ctx.attachments.size);
    return (
      <Media
        src={`/attachments${ctx.path}/${ctx.contributionId}/${ctx.attachments.get(src)}`}
        name={name}
      />
    );
  }
  return null;
}

// Keep Markdown element renderers module-scoped so thread UI state changes do not remount <Media>.
function MarkdownImg({ src, alt }: { src?: string; alt?: string }) {
  const ctx = useContext(BodyContext);
  if (typeof src !== "string") return null;
  return renderMediaLink(ctx, src, alt ?? "") ?? <a href={src}>{alt}</a>;
}

function MarkdownLink({ href, children }: { href?: string; children?: ReactNode }) {
  const ctx = useContext(BodyContext);
  return (
    renderMediaLink(ctx, href ?? "", String(children)) ?? (
      <a href={href} rel="noreferrer">
        {children}
      </a>
    )
  );
}

const markdownComponents = { img: MarkdownImg, a: MarkdownLink };

function Body({
  contribution,
  path,
  people,
  writableFolders,
}: {
  contribution: ContributionItem;
  path: string;
  people: Directory;
  writableFolders: FolderItem[];
}) {
  const attachments = new Map<string, number>();
  const { body } = nativeMentions(contribution.body, people.members);
  return (
    <div className="prose">
      <BodyContext.Provider
        value={{ path, contributionId: contribution.id, writableFolders, attachments }}
      >
        <Markdown components={markdownComponents}>{body}</Markdown>
      </BodyContext.Provider>
    </div>
  );
}

function Read({ kind, detail, people }: { kind: Kind; detail: string; people: Directory }) {
  const path = `/${kind}/${detail}`;
  const item = useData<Thread>(path);
  const lib = useData<{ folders: FolderItem[] }>("/files");
  const issue = kind === "issues";
  const [editing, edit] = useState("");
  const [replying, reply] = useState("");
  const [assigning, setAssigning] = useState(false);
  if (!item) return <Skeleton variant="detail" />;
  const writableFolders = lib?.folders.filter((f) => !!f.canWrite) ?? [];

  async function change(data: object) {
    await api(path, data);
    refresh();
  }

  function render(contribution: ContributionItem, level: number) {
    const act = (action: string, extra = {}) =>
      run(() => change({ node: contribution.id, action, ...extra }));
    return (
      <article className="post" key={contribution.id}>
        <div className="post-head">
          <Avatar person={contribution.author ?? {}} small />
          <strong>{contribution.author?.name ?? contribution.author?.login}</strong>
          <small className="tabular">{date(contribution.updatedAt)}</small>
          {contribution.isAnswer && <span className="badge badge-open">{t("Answer")}</span>}
        </div>
        {editing === contribution.id ? (
          <Form
            submit={async (f) =>
              change({ action: "edit", node: contribution.id, ...Object.fromEntries(f) })
            }
          >
            {level === 0 && <Field name="title" label="Title" value={item?.title} required />}
            <Editor initial={contribution.body} people={people} />
            <div className="row">
              <button className="primary" type="submit">
                {t("Save")}
              </button>
              <button type="button" onClick={() => edit("")}>
                {t("Cancel")}
              </button>
            </div>
          </Form>
        ) : (
          <Body
            contribution={contribution}
            path={path}
            people={people}
            writableFolders={writableFolders}
          />
        )}
        {!item?.poll && (
          <div className="row">
            {contribution.canEdit && (
              <>
                <button
                  type="button"
                  onClick={() => edit(editing === contribution.id ? "" : contribution.id)}
                >
                  {t("Edit")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (confirm(t("Delete this post?"))) {
                      run(async () => {
                        await api(path, { action: "delete", node: contribution.id });
                        if (level) refresh();
                        else go(kind);
                      });
                    }
                  }}
                >
                  {t("Delete")}
                </button>
              </>
            )}
            {!issue && level === 1 && (
              <button
                type="button"
                onClick={() => reply(replying === contribution.id ? "" : contribution.id)}
              >
                {t("Reply")}
              </button>
            )}
            {item?.canEdit && item.category?.isAnswerable && level > 0 && (
              <button
                type="button"
                onClick={() => act("answer", { remove: contribution.isAnswer })}
              >
                {t(contribution.isAnswer ? "Unmark answer" : "Mark answer")}
              </button>
            )}
          </div>
        )}
        {replying === contribution.id && (
          <Form
            submit={async (f, requestId) =>
              change({ action: "comment", requestId, node: contribution.id, body: f.get("body") })
            }
          >
            <Editor people={people} />
            <button className="primary" type="submit">
              {t("Reply")}
            </button>
          </Form>
        )}
        {contribution.replies?.map((r) => (
          <div className="reply-branch" key={r.id}>
            {render(r, 2)}
          </div>
        ))}
      </article>
    );
  }

  return (
    <>
      <a className="back-link" href={`#${kind}`}>
        <ArrowLeft size={15} />
        {t(issue ? "Issues" : "Discussions")}
      </a>
      <h1>{item.title}</h1>
      <div className="thread-bar">
        <span className="meta tabular">#{item.number}</span>
        {issue ? (
          <>
            {item.state === "OPEN" ? (
              <span className="status-indicator">{t("Open")}</span>
            ) : (
              <span className="badge badge-closed">{t("Closed")}</span>
            )}
            {item.issueType?.name && (
              <span className="meta meta-kind">{term(item.issueType.name)}</span>
            )}
            {item.labels.nodes.map((l) => (
              <span className="tag" key={l.name}>
                {term(l.name)}
              </span>
            ))}
            {item.assignees.length > 0 && (
              <span className="meta">
                {t("Assignee")}: {item.assignees.map((p) => p.name).join(", ")}
              </span>
            )}
          </>
        ) : (
          <>
            {item.category?.name && (
              <span className="meta meta-kind">{term(item.category.name)}</span>
            )}
            {item.labels.nodes.map((l) => (
              <span className="tag" key={l.name}>
                {term(l.name)}
              </span>
            ))}
            {!item.poll && item.canEdit && (
              <a href={`#issues/new/${detail}`}>{t("Convert to issue")}</a>
            )}
          </>
        )}
      </div>
      {item.poll && (
        <section className="sheet member-row">
          <p>{item.poll.question}</p>
          {item.poll.options.nodes.map((o) => (
            <div className="row" key={o.id}>
              <span>{o.option}</span>
              <span className="meta tabular">{o.totalVoteCount}</span>
            </div>
          ))}
        </section>
      )}
      {issue && item.canEdit && (
        <>
          <div className="row action-bar">
            <button
              type="button"
              onClick={() =>
                run(() =>
                  change({ action: "state", state: item.state === "OPEN" ? "CLOSED" : "OPEN" }),
                )
              }
            >
              {t(item.state === "OPEN" ? "Close issue" : "Reopen")}
            </button>
            <button
              type="button"
              aria-expanded={assigning}
              onClick={() => setAssigning((open) => !open)}
            >
              {t("Assignee")}
            </button>
            <Status number={item.number} />
          </div>
          {assigning && (
            <div className="inline-panel">
              <Form
                submit={async (f) => {
                  await change({ action: "assign", assigned: f.getAll("assigned") });
                  setAssigning(false);
                }}
              >
                <Assignees selected={item.assignees} people={people} showLegend={false} />
                <div className="row" style={{ margin: 0 }}>
                  <button className="primary" type="submit">
                    {t("Save")}
                  </button>
                  <button type="button" onClick={() => setAssigning(false)}>
                    {t("Cancel")}
                  </button>
                </div>
              </Form>
            </div>
          )}
        </>
      )}
      {render(item, 0)}
      {item.comments.map((p) => render(p, 1))}
      {!item.poll && (
        <Form
          submit={async (f, requestId) =>
            change({ action: "comment", requestId, body: f.get("body") })
          }
        >
          <Editor people={people} />
          <button className="primary" type="submit">
            {t("Comment")}
          </button>
        </Form>
      )}
    </>
  );
}
