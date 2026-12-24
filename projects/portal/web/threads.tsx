import { ArrowLeft, Check, MessageSquare, Plus, Search } from "lucide-react";
import { useEffect, useState } from "react";
import Markdown from "react-markdown";
import { nativeMentions } from "../src/codec.ts";
import type { Form as Template } from "../src/forms.ts";
import { collectionBody, description, readReference } from "../src/reference.ts";
import { Status } from "./boards.tsx";
import { Editor, Media } from "./files.tsx";
import { Collection, ReferenceForm } from "./references.tsx";
import {
  Avatar,
  api,
  type Directory,
  Field,
  Form,
  go,
  Heading,
  Loading,
  type Person,
  refresh,
  run,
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
  labels: { nodes: Term[] };
  issueTypes: { nodes: Term[] };
  discussionCategories: { nodes: Term[] };
};
export type Post = {
  id: string;
  body: string;
  author?: Person;
  canEdit: boolean;
  updatedAt: string;
  replies?: Post[];
  isAnswer?: boolean;
  upvoteCount?: number;
  reactionGroups?: { content: string; users: { totalCount: number } }[];
};
type Thread = Post & {
  title: string;
  number: number;
  comments: Post[];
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
  if (!people || !options) return <Loading />;
  if (detail === "new")
    return <New kind={kind} source={source} people={people} options={options} />;
  if (detail) return <Read kind={kind} detail={detail} people={people} selected={source} />;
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
          <Plus size={18} />
          {t(issue ? "New issue" : "New discussion")}
        </a>
      </Heading>
      <div className="filters">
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
          <Search size={17} />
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
        <Loading />
      ) : !visible.length ? (
        <p>{t("No matching threads")}</p>
      ) : (
        visible.map((item) => (
          <a key={item.id} className="entry" href={`#${kind}/${item.number}`}>
            <Avatar person={item.author ?? {}} />
            <div className="grow">
              <strong>{item.title}</strong>
              {!issue && !item.poll && description(item.body) !== null && (
                <span className="tag">{t("Reference collection")}</span>
              )}
              <small>
                {item.author?.name ?? item.author?.login} · {date(item.updatedAt)} ·{" "}
                {term((item.issueType ?? item.category)?.name)}{" "}
                {item.labels.nodes.map((l) => (
                  <span className="tag" key={l.name}>
                    {term(l.name)}
                  </span>
                ))}
              </small>
            </div>
            {item.isAnswered && <Check />}
            <MessageSquare size={17} />
            {item.count}
          </a>
        ))
      )}
    </>
  );
}
function Assignees({ people, selected = [] }: { people: Directory; selected?: Person[] }) {
  return (
    <label>
      {t("Assignee")}
      <select name="assigned" multiple defaultValue={selected.map((p) => p.id)}>
        {people.members.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </select>
    </label>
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
  const [index, select] = useState(() =>
    issue ? options.forms.findIndex((form) => form.type === "Task") : -1,
  );
  const original = useData<Thread>(source ? `/discussions/${source}` : "/me");
  if (source && !original) return <Loading />;
  const ref = source ? (original?.url ?? "") : "";
  const form = options.forms[index];
  const first = form?.fields.findIndex((f) => ["input", "textarea"].includes(f.kind));
  const header = (
    <>
      <Heading label={issue ? "New issue" : "New discussion"} />
      {issue && (
        <p>
          <a href="#discussions/new">{t("Still exploring? Start a discussion")}</a>
        </p>
      )}
      {issue && options.forms.length > 0 && (
        <select
          aria-label={t("Template")}
          value={index}
          onChange={(e) => select(Number(e.target.value))}
        >
          {!options.blank && index === -1 && (
            <option value="-1" disabled>
              {t("Choose a template")}
            </option>
          )}
          {options.forms.map((f, i) => (
            <option value={i} key={f.name}>
              {f.name}
            </option>
          ))}
          {options.blank && <option value="-1">{t("Free form")}</option>}
        </select>
      )}
    </>
  );
  if (issue && !form && !options.blank) return header;
  return (
    <>
      {header}
      <Form
        key={index}
        submit={async (data, requestId) => {
          if (!issue && data.has("collection")) {
            data.set("body", collectionBody(String(data.get("body"))));
            data.delete("collection");
          }
          const body = {
            ...Object.fromEntries(data),
            assigned: data.getAll("assigned"),
            labels: data.getAll("labels"),
            form: form ? index : undefined,
            reference: first === -1 && ref ? ref : undefined,
            values: form?.fields.map((_, i) => data.getAll(`field${i}`)),
          };
          const result = await api<{ number: number }>(`/${kind}`, { ...body, requestId });
          go(`${kind}/${result.number}`);
        }}
      >
        {first === -1 && ref && <a href={ref}>{ref}</a>}
        <Field label="Title" name="title" value={source ? original?.title : form?.title} required />
        {!issue && (
          <label>
            <input type="checkbox" name="collection" />
            {t("Reference collection")}
          </label>
        )}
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
            if (f.kind === "textarea")
              return (
                <div key={name}>
                  <small>{f.description}</small>
                  <Editor
                    people={people}
                    name={name}
                    label={f.label}
                    required={f.required}
                    initial={value}
                  />
                </div>
              );
            if (f.kind === "checkboxes")
              return (
                <fieldset key={name}>
                  <legend>{f.label}</legend>
                  {f.options.map((o) => (
                    <label key={o}>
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
            return (
              <label htmlFor={name} key={name}>
                {f.label}
                <small>{f.description}</small>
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
                    {!f.multiple && <option value="">—</option>}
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
        <label>
          {t("Label")}
          <select multiple name="labels">
            {options.labels.nodes.map((l) => (
              <option key={l.name} value={l.name}>
                {term(l.name)}
              </option>
            ))}
          </select>
        </label>
        {issue && <Assignees people={people} />}
        <button className="primary" type="submit">
          {t("Publish")}
        </button>
      </Form>
    </>
  );
}
function Body({ post, path, people }: { post: Post; path: string; people: Directory }) {
  const attachments = new Map<string, number>();
  const media = (src: string, name: string) => {
    if (src.startsWith(`${location.origin}/assets/`)) return <Media src={src} name={name} />;
    if (src.startsWith("https://github.com/user-attachments/")) {
      if (!attachments.has(src)) attachments.set(src, attachments.size);
      return <Media src={`/attachments${path}/${post.id}/${attachments.get(src)}`} name={name} />;
    }
    return null;
  };
  const { body } = nativeMentions(post.body, people.members);
  return (
    <div className="prose">
      <Markdown
        components={{
          img: ({ src, alt }) =>
            typeof src === "string" ? (media(src, alt ?? "") ?? <a href={src}>{alt}</a>) : null,
          a: ({ href, children }) =>
            media(href ?? "", String(children)) ?? (
              <a href={href} rel="noreferrer">
                {children}
              </a>
            ),
        }}
      >
        {body}
      </Markdown>
    </div>
  );
}
const icons: Record<string, string> = {
  THUMBS_UP: "👍",
  THUMBS_DOWN: "👎",
  LAUGH: "😄",
  HOORAY: "🎉",
  CONFUSED: "😕",
  HEART: "❤️",
  ROCKET: "🚀",
  EYES: "👀",
};
function Read({
  kind,
  detail,
  people,
  selected,
}: {
  kind: Kind;
  detail: string;
  people: Directory;
  selected?: string;
}) {
  const path = `/${kind}/${detail}`;
  const item = useData<Thread>(path);
  const identity = useData<{ access: string }>("/identity");
  const issue = kind === "issues";
  const [editing, edit] = useState("");
  const [replying, reply] = useState("");
  if (!item) return <Loading />;
  const intro = !issue && !item.poll ? description(item.body) : null;
  const collection = intro !== null;
  async function change(data: object) {
    await api(path, data);
    refresh();
  }
  const direct = identity?.access === "write";
  function render(post: Post, level: number) {
    const record = collection && level === 1 ? readReference(post.body, location.origin) : null;
    const text = level === 0 && collection ? intro : post.body;
    const act = (action: string, extra = {}) =>
      run(() => change({ node: post.id, action, ...extra }));
    return (
      <article key={post.id}>
        <div className="row">
          <Avatar person={post.author ?? {}} />
          <strong>{post.author?.name ?? post.author?.login}</strong>
          <small>{date(post.updatedAt)}</small>
          {post.isAnswer && <span className="tag">{t("Answer")}</span>}
        </div>
        {editing === post.id && record ? (
          <ReferenceForm
            initial={record}
            cancel={() => edit("")}
            save={(body) => change({ action: "edit", node: post.id, body })}
          />
        ) : editing === post.id ? (
          <Form
            submit={async (f) => {
              if (level === 0 && collection) f.set("body", collectionBody(String(f.get("body"))));
              await change({ action: "edit", node: post.id, ...Object.fromEntries(f) });
            }}
          >
            {level === 0 && <Field name="title" label="Title" value={item?.title} required />}
            <Editor initial={text} people={people} />
            <button type="submit">{t("Save")}</button>
          </Form>
        ) : (
          <Body post={{ ...post, body: text }} path={path} people={people} />
        )}
        {!item?.poll && (
          <div className="row">
            {post.canEdit && (
              <>
                <button type="button" onClick={() => edit(editing ? "" : post.id)}>
                  {t("Edit")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (confirm(t("Delete this post?")))
                      run(async () => {
                        await api(path, { action: "delete", node: post.id });
                        if (level) refresh();
                        else go(kind);
                      });
                  }}
                >
                  {t("Delete")}
                </button>
              </>
            )}
            {!issue && level === 1 && (
              <button type="button" onClick={() => reply(replying ? "" : post.id)}>
                {t("Reply")}
              </button>
            )}
            {item?.canEdit && item.category?.isAnswerable && level > 0 && (
              <button type="button" onClick={() => act("answer", { remove: post.isAnswer })}>
                {t(post.isAnswer ? "Unmark answer" : "Mark answer")}
              </button>
            )}
            {direct && !issue && (
              <>
                <button type="button" onClick={() => act("vote")}>
                  ↑ {post.upvoteCount}
                </button>
                <button type="button" onClick={() => act("vote", { remove: true })}>
                  {t("Undo vote")}
                </button>
              </>
            )}
            {post.reactionGroups
              ?.filter((g) => g.users.totalCount)
              .map((g) => (
                <span key={g.content}>
                  {icons[g.content]} {g.users.totalCount}
                </span>
              ))}
            {direct && (
              <select
                aria-label={t("Reaction")}
                value=""
                onChange={(e) =>
                  act("reaction", {
                    reaction: e.target.value.slice(1),
                    remove: e.target.value.startsWith("-"),
                  })
                }
              >
                <option value="">{t("Reaction")}</option>
                {Object.entries(icons).flatMap(([name, emoji]) =>
                  ["+", "-"].map((sign) => (
                    <option key={sign + name} value={sign + name}>
                      {sign} {emoji}
                    </option>
                  )),
                )}
              </select>
            )}
          </div>
        )}
        {replying === post.id && (
          <Form
            submit={async (f, requestId) =>
              change({ action: "comment", requestId, node: post.id, body: f.get("body") })
            }
          >
            <Editor people={people} />
            <button type="submit">{t("Reply")}</button>
          </Form>
        )}
        {post.replies?.map((r) => (
          <div className="reply" key={r.id}>
            {render(r, 2)}
          </div>
        ))}
      </article>
    );
  }
  const entry = collection && selected ? item.comments.find((p) => p.id === selected) : null;
  if (entry)
    return (
      <>
        <a href={`#discussions/${detail}`}>
          <ArrowLeft size={16} />
          {t("All references")}
        </a>
        <h1>{item.title}</h1>
        {render(entry, 1)}
      </>
    );
  return (
    <>
      <a href={`#${kind}`}>
        <ArrowLeft size={16} />
        {t(issue ? "Issues" : "Discussions")}
      </a>
      <h1>{item.title}</h1>
      {item.poll && (
        <section>
          <p>{item.poll.question}</p>
          {item.poll.options.nodes.map((o) => (
            <div key={o.id}>
              {o.option} · {o.totalVoteCount}
            </div>
          ))}
        </section>
      )}
      {!issue && !item.poll && <a href={`#issues/new/${detail}`}>{t("Convert to issue")}</a>}
      {issue && (
        <>
          <p>
            {term(item.issueType?.name)} · {t(item.state === "OPEN" ? "Open" : "Closed")} ·{" "}
            {item.assignees.map((p) => p.name).join(", ")}
          </p>
          {item.canEdit && (
            <div className="row">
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
              <details>
                <summary>{t("Assignee")}</summary>
                <Form
                  submit={async (f) => change({ action: "assign", assigned: f.getAll("assigned") })}
                >
                  <Assignees selected={item.assignees} people={people} />
                  <button type="submit">{t("Save")}</button>
                </Form>
              </details>
              <Status number={item.number} />
            </div>
          )}
        </>
      )}
      {render(item, 0)}
      {collection ? (
        <Collection
          comments={item.comments}
          number={item.number}
          render={(post) => render(post, 1)}
          add={(body, requestId) => change({ action: "comment", body, requestId })}
        />
      ) : (
        item.comments.map((p) => render(p, 1))
      )}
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
