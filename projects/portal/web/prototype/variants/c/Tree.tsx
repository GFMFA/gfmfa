import { Folder } from "lucide-react";
import type { ReactNode } from "react";
import { useStudio } from "./studio.tsx";

export function Tree({
  spaceId,
  current,
  select,
  exclude,
}: {
  spaceId: string;
  current: string | null;
  select: (id: string | null) => void;
  exclude?: string;
}) {
  const { state: s } = useStudio();
  function branch(parent: string | null, level: number): ReactNode {
    return s.folders
      .filter(
        (f) =>
          f.spaceId === spaceId && f.status === "live" && f.parentId === parent && f.id !== exclude,
      )
      .map((f) => (
        <div key={f.id}>
          <button
            type="button"
            style={{ paddingLeft: 12 + level * 16 }}
            aria-current={current === f.id}
            onClick={() => select(f.id)}
          >
            <Folder />
            {f.name}
          </button>
          {branch(f.id, level + 1)}
        </div>
      ));
  }
  return (
    <div className="vc-branches">
      <button type="button" aria-current={!current} onClick={() => select(null)}>
        根目录
      </button>
      {branch(null, 0)}
    </div>
  );
}
