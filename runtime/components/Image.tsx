import type { HollowChild } from "../jsx-runtime";
import { useEffect, useRef, useState } from "../hooks";
import { getImageInfo, getImageState, subscribeImages } from "../images";
import type { ImageInfo } from "../image-info";

/** How the picture fits its box (CSS object-fit aliases accepted). */
export type ImageResizeMode = "stretch" | "contain" | "cover" | "none" | "center" | "scale-down" | "fill";

export interface ImageProps {
  /**
   * Image source. On Windows, Linux and Android (QuickJS) this accepts
   *   - a bundled asset:  import logo from "./logo.png" with { type: "file" }
   *   - an absolute path: "/home/me/pic.png", "C:\\pics\\pic.png" or a .svg file
   *   - a remote URL:     "https://example.com/pic.png" (Bun host, disk-cached)
   *   - a data URL:       "data:image/png;base64,..." (SVG data URLs are rasterized)
   */
  src: string;
  /** Box width in pixels. Default 160. */
  width?: number;
  /** Box height in pixels. Default 120. */
  height?: number;
  /**
   * How the image fits the box. "stretch" (default, also "fill") fills the box;
   * "contain" letterboxes, "cover" fills and crops, "none"/"center" keep the
   * intrinsic size, "scale-down" picks contain or none. CSS `object-fit` works too.
   */
  resizeMode?: ImageResizeMode;
  /** CSS alias for resizeMode. */
  objectFit?: ImageResizeMode;
  /** Alternative text, passed to the styling engine as the alt attribute. */
  alt?: string;
  className?: string;
  id?: string;
  /** Called once when the image resolves (with intrinsic dimensions when known). */
  onLoad?: (info: ImageInfo | null) => void;
  /** Called once when loading or decoding fails; the reason is also reported as a diagnostic. */
  onError?: (message: string) => void;
  /** Extra box styles, e.g. border or background behind a transparent image. */
  style?: Record<string, unknown>;
}

/**
 * Draws a picture into a fixed-size box.
 *
 *   import logo from "./assets/logo.png" with { type: "file" };
 *   <Image src={logo} width={120} height={48} resizeMode="contain" alt="Logo" />
 *
 * The picture is drawn over the node's background, so a box style such as
 * `{ background: "#ffffff", borderWidth: 1, borderColor: "#334155" }` gives
 * it a frame. Set `borderRadius` in `style` to clip the image to rounded corners
 * (intersected with any surrounding clip).
 */
export function Image({
  src, width = 160, height = 120, resizeMode, objectFit, alt = "", className, id, onLoad, onError, style,
}: ImageProps): HollowChild {
  const [, setVersion] = useState(0);
  const lastSignature = useRef<string>("");
  const callbacks = useRef({ onLoad, onError });
  callbacks.current = { onLoad, onError };

  useEffect(() => subscribeImages(() => setVersion((value) => value + 1)), []);

  const state = getImageState(src);
  const signature = state.status === "loaded"
    ? "loaded:" + (state.path ?? "")
    : state.status === "error" ? "error:" + (state.error ?? "") : state.status;

  useEffect(() => {
    const key = src + "\u0000" + signature;
    if (lastSignature.current === key) return;
    lastSignature.current = key;
    if (state.status === "loaded") {
      const info = state.path ? getImageInfo(state.path) : null;
      callbacks.current.onLoad?.(info);
    } else if (state.status === "error") {
      callbacks.current.onError?.(state.error ?? "Unable to load image");
    }
  }, [src, signature, state.status, state.path, state.error]);

  const fit = resizeMode ?? objectFit;
  return (
    <img
      id={id}
      src={src}
      alt={alt}
      className={className}
      {...(fit ? { resizeMode: fit, objectFit: fit } : {})}
      style={{
        width,
        height,
        ...(fit ? { objectFit: fit } : {}),
        ...(style ?? {}),
      }}
    />
  );
}
