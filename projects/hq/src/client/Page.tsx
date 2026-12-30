import { type ComponentType, useContext, useEffect, useState } from "react";
import {
  Dialog,
  ErrorText,
  FirstLoad,
  Loading,
  type LoadingLayout,
  PageOpenedAt,
} from "./Controls.tsx";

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

// Keep Viewer.tsx + viewer.css out of cold/reading bundles until needed.
type ViewerModule = typeof import("./Viewer.tsx");
let viewerMod: ViewerModule | undefined;

export function preloadViewer() {
  if (!viewerMod) {
    import("./Viewer.tsx").then(
      (m) => {
        viewerMod = m;
      },
      () => {},
    );
  }
}

function useViewerModule() {
  const [mod, setMod] = useState(viewerMod);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (failed) return;
    if (viewerMod) {
      setMod(viewerMod);
      return;
    }
    let live = true;
    import("./Viewer.tsx").then(
      (m) => {
        viewerMod = m;
        if (live) setMod(m);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [failed]);
  return { mod, failed, retry: () => setFailed(false) };
}

function ViewerPending({
  close,
  failed,
  retry,
}: {
  close: () => void;
  failed: boolean;
  retry: () => void;
}) {
  return (
    <Dialog title="预览" dismissOnOutside close={close}>
      <div className="stack">
        {failed ? (
          <ErrorText message="无法打开预览，请检查网络连接。" retry={retry} />
        ) : (
          <Loading layout="compact" label="正在打开预览" />
        )}
        <button type="button" className="end" onClick={close}>
          关闭
        </button>
      </div>
    </Dialog>
  );
}

export function Viewer(props: Parameters<ViewerModule["Viewer"]>[0]) {
  const { mod, failed, retry } = useViewerModule();
  if (!mod) return <ViewerPending close={props.close} failed={failed} retry={retry} />;
  return <mod.Viewer {...props} />;
}

export function Inspect(props: Parameters<ViewerModule["Inspect"]>[0]) {
  const { mod, failed, retry } = useViewerModule();
  if (!mod) return <ViewerPending close={props.close} failed={failed} retry={retry} />;
  return <mod.Inspect {...props} />;
}
