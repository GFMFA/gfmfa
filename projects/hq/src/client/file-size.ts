const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
const units = ["字节", "KB", "MB", "GB", "TB"];

export function fileSize(bytes: number) {
  let size = bytes;
  let unit = 0;
  while (size >= 1000 && unit < units.length - 1) {
    size /= 1000;
    unit++;
  }
  return `${number.format(size)} ${units[unit]}`;
}
