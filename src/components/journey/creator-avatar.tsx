"use client";

import Image from "next/image";
import { useState } from "react";

export function CreatorAvatar({ name, src, size = "default" }: { name: string; src: string | null; size?: "default" | "phone" | "profile" }) {
  const [failed, setFailed] = useState(false);
  return <span className={`relative flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-inset font-semibold text-accent ${size === "profile" ? "h-20 w-20 text-xl" : size === "phone" ? "h-13 w-13 border-2 border-line text-lg" : "h-11 w-11 text-sm"}`}>{src && !failed ? <Image src={src} alt="" fill unoptimized onError={() => setFailed(true)} className="object-cover"/> : name.split(" ").slice(0, size === "phone" ? 1 : 2).map((part) => part[0]).join("").toUpperCase()}</span>;
}
