import { getHollowHost } from "./host";

/** Host-provided image cache. The Bun host downloads remote images; QuickJS has no network host yet. */
export function getCachedImagePath(url: string): string | undefined {
  return getHollowHost().getCachedImagePath?.(url);
}

export function preloadImage(url: string, onReady: () => void): void {
  getHollowHost().preloadImage?.(url, onReady);
}

export function preloadImages(nodes: any[], onReady: () => void): void {
  const visit = (node: any) => {
    if (!node || typeof node !== "object") return;
    if (node.type === "img" && typeof node.props?.src === "string") {
      preloadImage(node.props.src, onReady);
    }
    if (Array.isArray(node.children)) node.children.forEach(visit);
  };
  nodes.forEach(visit);
}
