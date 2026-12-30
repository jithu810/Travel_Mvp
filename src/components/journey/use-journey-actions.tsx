"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { LoginDialog } from "@/components/auth/login-dialog";
import { useJourneyActionState } from "./use-journey-action-state";
import { shareJourneyUrl } from '@/lib/seo/site';

export type JourneyActionProps = { id: string; title: string; isPublic: boolean; viewerId: string | null; initialLikes: number; initialLiked: boolean; initialSaved: boolean };

/** Like, save, remix and share for one journey. Shared by the website and phone layouts. */
export function useJourneyActions({ id, title, isPublic, initialLikes }: JourneyActionProps) {
  const router = useRouter();
  const { state, setState, loading, error: stateError, refresh } = useJourneyActionState(id);
  const user = state?.user?.id || null;
  const liked = state?.liked === true;
  const saved = !!user && state?.saved === true;
  const likes = state?.likes ?? initialLikes;
  const [busy, setBusy] = useState(false);
  const [login, setLogin] = useState(false);
  const [intent, setIntent] = useState<'like' | 'save' | 'copy'>('save');
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);

  async function act(action: "like" | "save" | "copy") {
    setIntent(action);
    if (!user) { setLogin(true); return; }
    setBusy(true); setMessage(""); setFailed(false);
    try {
      const response = await fetch(`/api/journeys/${id}/actions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...(action === "like" ? { enabled: !liked } : action === "save" ? { enabled: !saved } : {}) }) });
      const data = await response.json();
      if (response.status === 401) { setState(null); setLogin(true); return; }
      if (!response.ok) throw new Error(data.error || "Could not complete this action.");
      if (action === "copy") { router.push(`/create?draft=${data.copiedId}&copied=1`); return; }
      setState(previous => previous?.user?.id === user ? { ...data, user: previous.user } : previous);
      setMessage(action === "like" ? (data.liked ? "Journey liked" : "Like removed") : (data.saved ? "Journey saved" : "Removed from saved journeys"));
      if (action === "save") router.refresh(); // Going back to Saved then shows the current list.
    } catch (error) { setFailed(true); setMessage(error instanceof Error ? error.message : "Please try again."); }
    finally { setBusy(false); }
  }

  async function share() {
    const url = shareJourneyUrl(id, window.location.origin);
    setMessage(""); setFailed(false);
    try {
      if (navigator.share && (!navigator.canShare || navigator.canShare({ url }))) {
        try { await navigator.share({ title, url }); setMessage("Journey shared"); return; }
        catch (error) { if (error instanceof Error && error.name === "AbortError") return; }
      }
      await navigator.clipboard.writeText(url); setMessage("Link copied");
    } catch { setFailed(true); setMessage(`Sharing is unavailable. Copy this public URL: ${url}`); }
  }

  return { liked, saved, likes, busy, stateError, message, failed, act, share, clearMessage: () => setMessage(""),
    disabled: busy || loading || !!stateError || !isPublic,
    dialog: login && <LoginDialog intent={intent} onClose={() => setLogin(false)} onLogin={() => { setLogin(false); refresh(); router.refresh(); }}/> };
}
