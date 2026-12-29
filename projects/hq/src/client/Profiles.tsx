import { useRef, useState } from "react";
import type { Member } from "../records.ts";
import { useLoad, useTask } from "./api.ts";
import { Dialog, ErrorText } from "./Controls.tsx";
import { hash, send } from "./upload.ts";
import { useMedia } from "./Viewer.tsx";

function Photo({ id, name }: { id: string; name: string }) {
  const { origin } = useMedia();
  const [failed, hide] = useState(false);
  if (!origin || failed) return Array.from(name)[0];
  return <img alt={`${name}的头像`} src={`${origin}/m/${id}`} onError={() => hide(true)} />;
}

export function Avatar({ name, id }: { name: string; id?: string }) {
  return (
    <span className="portrait">
      {id ? <Photo id={id} key={id} name={name} /> : Array.from(name)[0]}
    </span>
  );
}

function Card({ member, close }: { member: string; close: () => void }) {
  const people = useLoad("directory", {});
  const person = people.data?.find((row) => row.id === member);
  return (
    <Dialog title="成员资料" close={close}>
      <div className="stack">
        <ErrorText message={people.error} retry={people.reload} />
        {people.data && !person && <p>已停用</p>}
        {person && (
          <>
            <div className="row">
              <Avatar id={person.avatar} name={person.displayName || person.realName} />
              <strong>{person.displayName || person.realName}</strong>
              {person.displayName && <span>{person.realName}</span>}
              {person.orgAdmin && <small>组织管理员</small>}
            </div>
            {person.bio && <p>{person.bio}</p>}
            {person.contacts && <p>{person.contacts}</p>}
          </>
        )}
        <button className="end" type="button" onClick={close}>
          关闭
        </button>
      </div>
    </Dialog>
  );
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
      <button type="button" className="row byline" onClick={() => show(true)}>
        {author.avatar && <Avatar id={author.avatar} name={author.name} />}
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

export function ProfilePhoto({ me, update }: { me: Member; update: (m: Member) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const task = useTask();
  return (
    <div className="row wrap">
      <Avatar name={me.displayName || me.realName} id={me.avatar} />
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
            update({ ...me, avatar: result.handle });
          });
        }}
      />
      <button
        type="button"
        className="link"
        disabled={task.busy}
        onClick={() => input.current?.click()}
      >
        更换头像
      </button>
      <ErrorText message={task.error} />
    </div>
  );
}
