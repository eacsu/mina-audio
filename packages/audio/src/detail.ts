import { useState, useEffect } from "react";
import type { FileStream } from "./file-stream.js";
import type { Interval } from "./scope.js";

/** Isolate manual browsing from the audio clock and its playback buffer. */
export function useFileDetail(file?: FileStream, view?: Interval) {
  const [detail, setDetail] = useState<FileStream>();
  const [error, fail] = useState("");
  const start = view?.start,
    end = view?.end;
  useEffect(() => {
    setDetail(undefined);
    fail("");
    if (!file || start === undefined || end === undefined) return;
    const h = file.session.history;
    if (end - start > h.format.seconds || (start >= h.start && end <= h.end)) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void file.inspect(start, end, controller.signal).then(
        (next) => {
          if (!controller.signal.aborted) setDetail(next);
        },
        (e) => {
          if (!controller.signal.aborted) fail(String(e));
        },
      );
    }, 150);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [file, start, end]);
  return { detail, error };
}
