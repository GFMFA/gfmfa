export function stamp(time: number) {
  const date = new Date(time);
  const now = new Date();
  const hours = [date.getHours(), date.getMinutes()]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
  if (date.toDateString() === now.toDateString()) return `今天 ${hours}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return `昨天 ${hours}`;
  return (
    (now.getFullYear() === date.getFullYear() ? "" : `${date.getFullYear()} 年 `) +
    (date.getMonth() + 1) +
    " 月 " +
    date.getDate() +
    " 日"
  );
}
