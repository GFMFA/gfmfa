import { useRef, useState } from "react";
import type { Member } from "../records.ts";
import { useLoad, useTask } from "./api.ts";
import { Dialog, ErrorText } from "./Controls.tsx";
import { useMedia, useVisible } from "./media.tsx";
import { hash, send } from "./upload.ts";

function Photo({ id, name }: { id: string; name: string }) {
  const { origin } = useMedia();
  const [failed, hide] = useState(false);
  if (!origin || failed) return Array.from(name)[0];
  return (
    <img
      fetchPriority="low"
      alt={`${name}的头像`}
      src={`${origin}/m/${id}`}
      onError={() => hide(true)}
    />
  );
}

export function Avatar({ name, id }: { name: string; id?: string }) {
  if (!id) return <span className="portrait">{Array.from(name)[0]}</span>;
  return <LazyAvatar name={name} id={id} />;
}

function LazyAvatar({ name, id }: { name: string; id: string }) {
  const { ref, visible } = useVisible<HTMLSpanElement>();
  return (
    <span className="portrait" ref={ref}>
      {visible ? <Photo id={id} key={id} name={name} /> : Array.from(name)[0]}
    </span>
  );
}

type Details = Pick<Member, "realName" | "displayName" | "orgAdmin" | "bio" | "avatar">;

export function Identity({
  person,
  contacts,
  children,
}: {
  person: Details;
  contacts?: string;
  children?: React.ReactNode;
}) {
  const name = person.displayName || person.realName;
  return (
    <span className="person">
      <span aria-hidden="true">
        <Avatar id={person.avatar} name={name} />
      </span>
      <span className="person-details">
        <span className="person-name">
          <strong>{name}</strong>
          {person.displayName && <span>{person.realName}</span>}
          {children ?? (person.orgAdmin && <small>组织管理员</small>)}
        </span>
        {person.bio && <span className="person-bio">{person.bio}</span>}
        {contacts && <span className="person-contacts">{contacts}</span>}
      </span>
    </span>
  );
}

function Card({ member, close }: { member: string; close: () => void }) {
  const people = useLoad("directory", { member });
  const person = people.data?.[0];
  return (
    <Dialog dismissOnOutside title="成员资料" close={close}>
      <div className="stack">
        <ErrorText message={people.error} retry={people.reload} />
        {!people.data && !people.error && (
          <p className="muted" role="status">
            正在读取成员资料…
          </p>
        )}
        {people.data && !person && <p>已停用</p>}
        {person && <Identity person={person} contacts={person.contacts} />}
        <button className="end" type="button" onClick={close}>
          关闭
        </button>
      </div>
    </Dialog>
  );
}

export function historicalName(name: string, active: boolean) {
  return active ? name : `${name}（已停用）`;
}

export function Byline({
  id,
  author,
}: {
  id: string;
  author: { name: string; avatar?: string; active: boolean };
}) {
  const [open, show] = useState(false);
  if (!author.active)
    return (
      <>
        <strong>{author.name}</strong>
        <span className="cap">已停用</span>
      </>
    );
  return (
    <>
      <button
        type="button"
        aria-label={author.name}
        className="row byline"
        onClick={() => show(true)}
      >
        <Avatar id={author.avatar} name={author.name} />
        <strong>{author.name}</strong>
      </button>
      {open && <Card member={id} close={() => show(false)} />}
    </>
  );
}

async function resize(file: File) {
  const photo = await createImageBitmap(file).catch(() => {
    throw new Error("无法读取图片，请重新选择。");
  });
  const canvas = document.createElement("canvas");
  const ratio = Math.min(1, 512 / Math.max(photo.width, photo.height));
  canvas.width = Math.max(1, Math.round(photo.width * ratio));
  canvas.height = Math.max(1, Math.round(photo.height * ratio));
  canvas.getContext("2d")?.drawImage(photo, 0, 0, canvas.width, canvas.height);
  photo.close();
  const image = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("头像处理失败，请重新选择。"))),
      "image/webp",
      0.9,
    ),
  );
  return new File([image], "头像.webp", { type: image.type });
}

export function ProfilePhoto({
  me,
  update,
}: {
  me: Member;
  update: React.Dispatch<React.SetStateAction<Member>>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const task = useTask();
  return (
    <div className="row wrap profile-photo">
      <Avatar name={me.displayName || me.realName} id={me.avatar} />
      <div className="grow">
        <strong>{me.realName}</strong>
        <p className="muted">实名由组织管理员更正</p>
      </div>
      <input
        hidden
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/avif,image/gif"
        aria-label="上传头像"
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (!file) return;
          task.run(async () => {
            const photo = await resize(file);
            const result = await send(
              photo,
              {
                name: photo.name,
                kind: "avatar",
                id: crypto.randomUUID(),
                batch: crypto.randomUUID(),
                space: "commons",
                bytes: photo.size,
                sha256: await hash(photo),
              },
              () => {},
            );
            update((current) => ({ ...current, avatar: result.handle }));
          });
        }}
      />
      <button
        type="button"
        className="link"
        disabled={task.busy}
        aria-busy={task.busy}
        onClick={() => input.current?.click()}
      >
        {task.busy ? "正在更新头像…" : "更换头像"}
      </button>
      <ErrorText message={task.error} />
    </div>
  );
}
