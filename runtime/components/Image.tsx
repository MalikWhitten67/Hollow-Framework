import type { HollowChild } from "../jsx-runtime";

export interface ImageProps {
  /**
   * Image source. On Windows and Linux this accepts
   *   - a bundled asset:  import logo from "./logo.png" with { type: "file" }
   *   - an absolute path: "/home/me/pic.png" or "C:\\pics\\pic.png"
   *   - a remote URL:     "https://example.com/pic.png" (Bun host, disk-cached)
   *   - a data URL:       "data:image/png;base64,..."
   * Android has no image decoder yet, so images are skipped there.
   */
  src: string;
  /** Box width in pixels (the image is stretched into the box). Default 160. */
  width?: number;
  /** Box height in pixels. Default 120. */
  height?: number;
  /** Alternative text, passed to the styling engine as the alt attribute. */
  alt?: string;
  className?: string;
  id?: string;
  /** Extra box styles, e.g. border or background behind a transparent image. */
  style?: Record<string, unknown>;
}

/**
 * Draws a picture stretched into a fixed-size box.
 *
 *   import logo from "./assets/logo.png" with { type: "file" };
 *   <Image src={logo} width={120} height={48} alt="Logo" />
 *
 * The picture is drawn over the node's background, so a box style such as
 * `{ background: "#ffffff", borderWidth: 1, borderColor: "#334155" }` gives
 * it a frame. Set `borderRadius` in `style` to clip the image to rounded corners
 * (intersected with any surrounding clip).
 */
export function Image({ src, width = 160, height = 120, alt = "", className, id, style }: ImageProps): HollowChild {
  return (
    <img
      id={id}
      src={src}
      alt={alt}
      className={className}
      style={{
        width,
        height,
        ...(style ?? {}),
      }}
    />
  );
}
