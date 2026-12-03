"use client";

import { useState } from "react";
import Image from "next/image";
import Wordmark from "./Wordmark";

// Product photo that degrades to a faint brand mark when the image is missing or fails to load,
// so a broken file never shows a broken-image icon or leaks alt text into the tile.
// `bleed` fills the whole box edge to edge (cropping to fit) with no padding, for a card whose photo spans its full width.
// `tight` uses minimal padding (thumbnails in compact cards); the default suits the large product tile.
export default function ProductImage({ src, alt, tight = false, bleed = false }) {
  const [failed, setFailed] = useState(false);

  if (!src || failed) {
    return (
      <span aria-hidden="true" className={`absolute inset-0 flex items-center justify-center opacity-20 ${tight ? "text-6xl" : "text-8xl"}`}>
        <Wordmark monogram className="leading-none" />
      </span>
    );
  }

  return (
    <Image
      src={src}
      alt={alt}
      fill
      unoptimized // backend media may live on a private host the Next optimizer cannot reach
      sizes="(min-width: 1024px) 22vw, (min-width: 640px) 30vw, 46vw"
      onError={() => setFailed(true)}
      className={`product-card__img ${bleed ? "object-cover" : `object-contain ${tight ? "p-1" : "p-3 sm:p-5"}`}`}
    />
  );
}
