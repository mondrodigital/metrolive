"use client";

import { useEffect, useRef, useState } from "react";
import type { TrafficCamera } from "@/lib/traffic-service";

interface LiveCameraPlayerProps {
  camera: TrafficCamera;
  onClose: () => void;
}

type StreamState = "connecting" | "video" | "snapshot";

export default function LiveCameraPlayer({ camera, onClose }: LiveCameraPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [streamState, setStreamState] = useState<StreamState>(
    camera.streamUrl || camera.iosStreamUrl ? "connecting" : "snapshot"
  );
  const [snapTick, setSnapTick] = useState<number>(() => Date.now());
  const [retryNonce, setRetryNonce] = useState(0);
  const [sourceNote, setSourceNote] = useState<string>("Connecting HLS…");

  useEffect(() => {
    const primaryUrl = camera.streamUrl || camera.iosStreamUrl;
    const altUrl = camera.iosStreamUrl && camera.iosStreamUrl !== primaryUrl ? camera.iosStreamUrl : undefined;
    const video = videoRef.current;

    if (!primaryUrl || !video) {
      setStreamState("snapshot");
      setSourceNote("Snapshot feed");
      return;
    }

    let cancelled = false;
    let hlsInstance: { destroy: () => void } | null = null;
    let fallbackTimer: number | null = null;

    setStreamState("connecting");
    setSourceNote("Connecting HLS…");

    const markPlaying = (label: string) => {
      if (cancelled) return;
      if (fallbackTimer) {
        window.clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      setStreamState("video");
      setSourceNote(label);
    };

    const fallBackToSnapshot = () => {
      if (cancelled) return;
      if (fallbackTimer) {
        window.clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      if (hlsInstance) {
        try {
          hlsInstance.destroy();
        } catch {
          // ignore
        }
        hlsInstance = null;
      }
      setStreamState("snapshot");
      setSourceNote("Live 4s refresh");
    };

    fallbackTimer = window.setTimeout(() => {
      if (!cancelled && video.readyState < 2) {
        fallBackToSnapshot();
      }
    }, 9000);

    const onPlaying = () => markPlaying("VDOT HLS Live");
    const onLoadedData = () => {
      if (video.readyState >= 2) markPlaying("VDOT HLS Live");
    };
    video.addEventListener("playing", onPlaying);
    video.addEventListener("loadeddata", onLoadedData);

    const canNativeHls = video.canPlayType("application/vnd.apple.mpegurl") !== "";
    if (canNativeHls) {
      video.src = camera.iosStreamUrl || primaryUrl;
      video.play().catch(() => {});
    } else {
      const candidates = [
        primaryUrl,
        ...(altUrl ? [altUrl] : []),
        `/api/cam-stream?url=${encodeURIComponent(primaryUrl)}`,
      ];

      import("hls.js")
        .then(({ default: Hls }) => {
          if (cancelled) return;
          if (!Hls.isSupported()) {
            fallBackToSnapshot();
            return;
          }

          let candidateIdx = 0;

          const startCandidate = (idx: number) => {
            if (cancelled) return;
            if (idx >= candidates.length) {
              fallBackToSnapshot();
              return;
            }
            if (hlsInstance) {
              try {
                hlsInstance.destroy();
              } catch {
                // ignore
              }
            }
            const hls = new Hls({
              enableWorker: true,
              lowLatencyMode: true,
              backBufferLength: 10,
              maxBufferLength: 12,
              manifestLoadingTimeOut: 6000,
              levelLoadingTimeOut: 6000,
              fragLoadingTimeOut: 6000,
            });
            hlsInstance = hls;

            hls.on(Hls.Events.MANIFEST_PARSED, () => {
              video.play().catch(() => {});
            });

            hls.on(Hls.Events.FRAG_BUFFERED, () => {
              if (!cancelled && video.readyState >= 2) {
                markPlaying(idx === candidates.length - 1 ? "VDOT HLS (Proxied)" : "VDOT HLS Live");
              }
            });

            hls.on(Hls.Events.ERROR, (_evt, data) => {
              if (data.fatal) {
                candidateIdx += 1;
                startCandidate(candidateIdx);
              }
            });

            hls.loadSource(candidates[idx]);
            hls.attachMedia(video);
          };

          startCandidate(0);
        })
        .catch(() => {
          fallBackToSnapshot();
        });
    }

    return () => {
      cancelled = true;
      if (fallbackTimer) window.clearTimeout(fallbackTimer);
      video.removeEventListener("playing", onPlaying);
      video.removeEventListener("loadeddata", onLoadedData);
      if (hlsInstance) {
        try {
          hlsInstance.destroy();
        } catch {
          // ignore
        }
      }
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [camera.id, camera.streamUrl, camera.iosStreamUrl, retryNonce]);

  useEffect(() => {
    if (streamState !== "snapshot") return;
    const id = window.setInterval(() => setSnapTick(Date.now()), 4000);
    return () => window.clearInterval(id);
  }, [streamState]);

  const snapTime = new Date(snapTick).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    timeZone: "America/New_York",
  });

  return (
    <section className="traffic-popover camera-popover" aria-label="Live VDOT traffic camera">
      <div className="tp-head">
        <div className="tp-title-wrap">
          <span className="tp-badge cam">{camera.corridor}</span>
          <span
            className={
              "cam-mode-pill " +
              (streamState === "video"
                ? "is-video"
                : streamState === "connecting"
                ? "is-connecting"
                : "is-snapshot")
            }
          >
            <span className="cam-mode-dot" />
            {streamState === "video"
              ? "LIVE VIDEO"
              : streamState === "connecting"
              ? "CONNECTING"
              : "LIVE SNAPSHOT"}
          </span>
        </div>
        <div className="tp-actions">
          <button
            type="button"
            className="tp-icon-btn"
            title={streamState === "snapshot" ? "Retry live video / refresh" : "Reconnect video"}
            onClick={() => {
              setSnapTick(Date.now());
              setRetryNonce((n) => n + 1);
            }}
          >
            ↻
          </button>
          <button
            type="button"
            className="tp-icon-btn"
            aria-label="Close camera"
            onClick={onClose}
          >
            ×
          </button>
        </div>
      </div>

      <div className="cam-img-wrap">
        <video
          ref={videoRef}
          className="cam-video"
          autoPlay
          muted
          playsInline
          controls
          poster={camera.imageUrl}
          style={{ display: streamState === "snapshot" ? "none" : "block" }}
        />
        {streamState === "snapshot" && (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              key={`${camera.id}-${snapTick}`}
              src={`${camera.imageUrl}?t=${snapTick}`}
              alt={camera.description}
              className="cam-img"
            />
            <span className="cam-snap-ticker">{snapTime} ET</span>
          </>
        )}
      </div>

      <div className="tp-foot">
        <div className="tp-loc">{camera.description}</div>
        <div className="tp-sub">
          {camera.route}
          {camera.mileMarker ? ` · MM ${camera.mileMarker}` : ""} · {camera.jurisdiction} · {sourceNote}
        </div>
      </div>
    </section>
  );
}
