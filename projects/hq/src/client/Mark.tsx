export function Mark({ path }: { path?: string }) {
  if (!path)
    return (
      <strong className="monogram" aria-hidden="true">
        H
      </strong>
    );
  return (
    <svg
      viewBox="0 0 16 16"
      width="20"
      height="20"
      fill="currentColor"
      className="mark"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}
