import { type ComponentType, useEffect, useState } from "react";
import { ErrorText, Loading } from "./Controls.tsx";

type Source<Props extends object> = {
  label: string;
  load: () => Promise<{ default: ComponentType<Props> }>;
  component?: ComponentType<Props>;
};

export function onDemand<Props extends object>(
  load: Source<Props>["load"],
  label = "页面",
): Source<Props> {
  return { load, label };
}

// Cache only component code. Every visit loads its own authorized content.
export function Page<Props extends object>({
  source,
  params,
}: {
  source: Source<Props>;
  params: Props;
}) {
  const [View, show] = useState(() => source.component);
  const [failed, fail] = useState(false);
  useEffect(() => {
    if (View) return;
    let current = true;
    source.load().then(
      ({ default: Component }) => {
        source.component = Component;
        if (current) show(() => Component);
      },
      () => {
        if (current) fail(true);
      },
    );
    return () => {
      current = false;
    };
  }, [View, source]);
  if (View) return <View {...params} />;
  if (failed)
    return (
      <ErrorText
        message={`无法打开${source.label}，请检查网络连接。`}
        retry={() => location.reload()}
      />
    );
  return <Loading label={`正在加载${source.label}`} />;
}

const writing = onDemand(() => import("./Composer.tsx"), "编辑器");
export function Composer(props: Parameters<typeof import("./Composer.tsx").default>[0]) {
  return <Page source={writing} params={props} />;
}
