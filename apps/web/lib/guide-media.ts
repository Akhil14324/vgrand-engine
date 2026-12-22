/** Turns an uploaded image, or one frame of an uploaded video, into a small JPEG data URL. */
export async function fileToReference(file: File, maxDim = 720): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    let src: CanvasImageSource;
    let w: number;
    let h: number;
    if (file.type.startsWith("video/")) {
      const v = document.createElement("video");
      v.muted = true;
      v.playsInline = true;
      v.src = url;
      await new Promise<void>((res, rej) => {
        v.onloadeddata = () => res();
        v.onerror = () => rej(new Error("That video could not be read"));
      });
      v.currentTime = Math.min(1, (v.duration || 1) / 3);
      await new Promise<void>((res) => {
        v.onseeked = () => res();
        setTimeout(res, 3000);
      });
      src = v;
      w = v.videoWidth;
      h = v.videoHeight;
    } else if (file.type.startsWith("image/")) {
      const im = new Image();
      im.src = url;
      await im.decode().catch(() => {
        throw new Error("That image could not be read");
      });
      src = im;
      w = im.naturalWidth;
      h = im.naturalHeight;
    } else throw new Error("Upload an image or a video");
    if (!w || !h) throw new Error("That file has no picture in it");
    const k = Math.min(1, maxDim / Math.max(w, h));
    const cv = document.createElement("canvas");
    cv.width = Math.round(w * k);
    cv.height = Math.round(h * k);
    cv.getContext("2d")!.drawImage(src, 0, 0, cv.width, cv.height);
    return cv.toDataURL("image/jpeg", 0.8);
  } finally {
    URL.revokeObjectURL(url);
  }
}
