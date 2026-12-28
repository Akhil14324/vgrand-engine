"use client";

/**
 * Records your reaction with the camera while the creator's clip plays, so the
 * two line up from the first second.
 */
import { useEffect, useRef, useState } from "react";
import { Circle, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toaster";

const TYPES = ["video/webm;codecs=vp8,opus", "video/webm", "video/mp4"];

export function ReactionRecorder({ clipUrl, fromSec, toSec, onRecorded, onClose }: { clipUrl: string; fromSec: number; toSec: number; onRecorded: (file: File) => void; onClose: () => void }) {
  const camera = useRef<HTMLVideoElement>(null);
  const clip = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const [ready, setReady] = useState(false);
  const [recording, setRecording] = useState(false);

  useEffect(() => {
    let gone = false;
    navigator.mediaDevices
      ?.getUserMedia({ video: { facingMode: "user", width: { ideal: 1280 } }, audio: { echoCancellation: true, noiseSuppression: true } })
      .then((s) => {
        if (gone) return s.getTracks().forEach((t) => t.stop());
        stream.current = s;
        if (camera.current) camera.current.srcObject = s;
        setReady(true);
      })
      .catch(() => toast.error("Allow the camera and microphone to record, or upload a video instead."));
    return () => {
      gone = true;
      // Leaving the recorder discards an unfinished take.
      if (recorder.current?.state === "recording") {
        recorder.current.onstop = null;
        recorder.current.stop();
      }
      stream.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const stop = () => {
    clip.current?.pause();
    if (recorder.current?.state === "recording") recorder.current.stop();
    setRecording(false);
  };

  const record = async () => {
    const video = clip.current;
    if (!stream.current || !video) return;
    const mimeType = TYPES.find((t) => MediaRecorder.isTypeSupported(t));
    const rec = new MediaRecorder(stream.current, mimeType ? { mimeType } : undefined);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = () => {
      const type = rec.mimeType || "video/webm";
      onRecorded(new File(chunks, type.includes("mp4") ? "reaction.mp4" : "reaction.webm", { type }));
    };
    recorder.current = rec;
    video.currentTime = fromSec;
    try {
      await video.play();
    } catch {
      toast.error("The clip could not be played.");
      return;
    }
    rec.start();
    setRecording(true);
  };

  return (
    <div className="space-y-2 rounded-lg border p-2">
      <div className="grid grid-cols-2 gap-2">
        <video ref={clip} src={clipUrl} playsInline className="aspect-[9/16] w-full rounded bg-black object-contain" onTimeUpdate={(e) => recording && e.currentTarget.currentTime >= toSec && stop()} onEnded={stop} />
        <video ref={camera} autoPlay muted playsInline className="aspect-[9/16] w-full -scale-x-100 rounded bg-black object-cover" />
      </div>
      <p className="text-xs text-muted-foreground">Wear headphones, or your microphone will record the clip&apos;s sound a second time.</p>
      <div className="flex gap-2">
        {recording ? (
          <Button size="sm" variant="destructive" onClick={stop}><Square className="mr-1.5 h-4 w-4" />Stop</Button>
        ) : (
          <Button size="sm" disabled={!ready} onClick={() => void record()}><Circle className="mr-1.5 h-4 w-4" />Record reaction</Button>
        )}
        <Button size="sm" variant="ghost" disabled={recording} onClick={onClose}>Close</Button>
      </div>
    </div>
  );
}
