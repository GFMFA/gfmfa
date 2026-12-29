import { type ComponentType, useContext, useEffect, useState } from "react";
import { ErrorText, FirstLoad, Loading, type LoadingLayout, PageOpenedAt } from "./Controls.tsx";

type Source<Props extends object> = {
  label: string;
  layout: LoadingLayout;
  load: () => Promise<{ default: ComponentType<Props> }>;
  component?: ComponentType<Props>;
};

export function onDemand<Props extends object>(
  load: Source<Props>["load"],
  layout: LoadingLayout = "rows",
  label = "页面",
): Source<Props> {
  return { load, layout, label };
}

// Cache only component code. Every visit loads its own authorized content.
export function Page<Props extends object>({
  source,
  params,
}: {
  source: Source<Props>;
  params: Props;
}) {
  const initial = useContext(PageOpenedAt);
  const [opened] = useState(() => initial ?? performance.now());
  const [loaded, setLoaded] = useState<{
    source: Source<Props>;
    View?: ComponentType<Props>;
  }>(() => ({ source, View: source.component }));
  const [failed, fail] = useState(false);
  const View = loaded.source === source ? loaded.View : source.component;
  useEffect(() => {
    if (source.component) {
      setLoaded({ source, View: source.component });
      fail(false);
      return;
    }
    let current = true;
    fail(false);
    source.load().then(
      ({ default: Component }) => {
        source.component = Component;
        if (current) setLoaded({ source, View: Component });
      },
      () => {
        if (current) fail(true);
      },
    );
    return () => {
      current = false;
    };
  }, [source]);
  if (failed)
    return (
      <ErrorText
        message={`无法打开${source.label}，请检查网络连接。`}
        retry={() => location.reload()}
      />
    );
  if (!View) return <Loading layout={source.layout} label={`正在加载${source.label}`} />;
  return (
    <FirstLoad opened={opened}>
      <View {...params} />
    </FirstLoad>
  );
}

// Keep Viewer.tsx + viewer.css out of cold/reading bundles until a Member opens a preview.
type ViewerModule = typeof import("./Viewer.tsx");
let viewerMod: ViewerModule | undefined;

function useViewerModule() {
  const [mod, setMod] = useState<ViewerModule | undefined>(() => viewerMod);
  useEffect(() => {
    if (viewerMod) return;
    let live = true;
    import("./Viewer.tsx").then((m) => {
      viewerMod = m;
      if (live) setMod(m);
    });
    return () => {
      live = false;
    };
  }, []);
  return mod;
}

export function Viewer(props: Parameters<ViewerModule["Viewer"]>[0]) {
  const mod = useViewerModule();
  return mod ? <mod.Viewer {...props} /> : null;
}

export function Inspect(props: Parameters<ViewerModule["Inspect"]>[0]) {
  const mod = useViewerModule();
  return mod ? <mod.Inspect {...props} /> : null;
}
