import { sha256 } from "@noble/hashes/sha2.js";

self.onmessage = async (event: MessageEvent<File>) => {
  const reader = event.data.stream().getReader();
  const hash = sha256.create();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    hash.update(value);
  }
  postMessage(hash.digest().buffer);
};
