"use client";

import { useEffect, useState } from "react";
import type { AssetStore } from "./assets";

export type AssetImage = { state: "loading" | "failed"; image: null } | { state: "ready"; image: HTMLImageElement };

/** Loads a board picture for drawing. */
export function useAssetImage(src: string, assets: AssetStore): AssetImage {
  const [loaded, setLoaded] = useState<{ src: string; result: AssetImage } | null>(null);
  useEffect(() => {
    let cancelled = false;
    const done = (result: AssetImage) => !cancelled && setLoaded({ src, result });
    assets
      .resolve(src)
      .then((url) => {
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.onload = () => done({ state: "ready", image: img });
        img.onerror = () => done({ state: "failed", image: null });
        img.src = url;
      })
      .catch(() => done({ state: "failed", image: null }));
    return () => {
      cancelled = true;
    };
  }, [src, assets]);
  return loaded?.src === src ? loaded.result : { state: "loading", image: null };
}
