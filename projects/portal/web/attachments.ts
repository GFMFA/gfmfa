export const githubUploads = "https://github.com/user-attachments/";

// The attachment proxy indexes distinct files in reading order, including non-images.
export function attachmentResolver(path: string, contributionId: string) {
  const indices = new Map<string, number>();
  return (url: string) => {
    if (!url.startsWith(githubUploads)) return;
    if (!indices.has(url)) indices.set(url, indices.size);
    return `/attachments${path}/${contributionId}/${indices.get(url)}`;
  };
}
