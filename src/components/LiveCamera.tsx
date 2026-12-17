import { useRef, useState, useCallback, useImperativeHandle, forwardRef } from "react";
import Webcam from "react-webcam";
import { SwitchCamera, Loader2, Camera } from "lucide-react";
import { cn } from "@/lib/utils";
import { AnimatePresence, motion } from "framer-motion";

interface LiveCameraProps {
  isAutoCapturing: boolean;
  isAnalyzing: boolean;
  priority: number;
}

export interface LiveCameraRef {
  capture: () => string | null;
  getVideoElement: () => HTMLVideoElement | null;
}
 
export const LiveCamera = forwardRef<LiveCameraRef, LiveCameraProps>(({
  isAutoCapturing,
  isAnalyzing,
  priority,
}, ref) => {
  const webcamRef = useRef<Webcam>(null);
  // Default to "user" on desktop (MacBook etc.), "environment" on mobile
  const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  const [facingMode, setFacingMode] = useState<"user" | "environment">(isMobile ? "environment" : "user");
  const [cameraKey, setCameraKey] = useState(0);
  const [isFlipping, setIsFlipping] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  useImperativeHandle(ref, () => ({
    capture: () => webcamRef.current?.getScreenshot() ?? null,
    getVideoElement: () => webcamRef.current?.video ?? null,
  }), []);

  const flipCamera = useCallback(async () => {
    if (isFlipping) return;
    setIsFlipping(true);
    // Don't manually stop tracks — iOS Safari doesn't reliably release
    // the camera if you kill the stream before the new getUserMedia call.
    // Just change facingMode + key to force a clean Webcam remount.
    setFacingMode(prev => prev === "user" ? "environment" : "user");
    setCameraKey(prev => prev + 1);
    setCameraError(null);
    // iOS needs extra time to release the old camera and initialize the new one
    setTimeout(() => setIsFlipping(false), 1500);
  }, [isFlipping]);

  const handleCameraError = useCallback((err: string | DOMException) => {
    console.error("Camera error:", err);
    const msg = typeof err === "string" ? err : err.message;
    if (msg.includes("NotAllowed") || msg.includes("Permission denied")) {
      setCameraError("Camera access denied. Go to Settings → Safari → Camera and allow this site.");
    } else if (msg.includes("NotFound") || msg.includes("Requested device not found")) {
      setCameraError("No camera found on this device.");
    } else {
      setCameraError(`Camera error: ${msg}`);
    }
  }, []);
 
  const videoConstraints = {
    facingMode,
    width: { ideal: 1280 },
    height: { ideal: 720 },
  };
 
  return (
    <>
    <div className="fixed inset-0 z-0">
      {/* Mount the webcam only after a user gesture on iOS Safari */}
      {isAutoCapturing ? (
        <Webcam
          key={`camera-${cameraKey}-${facingMode}`}
          ref={webcamRef}
          audio={false}
          screenshotFormat="image/jpeg"
          videoConstraints={videoConstraints}
          playsInline
          onUserMedia={() => setCameraError(null)}
          onUserMediaError={handleCameraError}
          className="absolute inset-0 w-full h-full object-cover"
        />
      ) : (
        <div className="absolute inset-0 bg-black" />
      )}

      {/* Flip transition overlay */}
      <AnimatePresence>
        {isFlipping && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 bg-black/50 flex items-center justify-center z-20"
          >
            <Loader2 className="w-8 h-8 text-white animate-spin" />
          </motion.div>
        )}
      </AnimatePresence>

      {/* Red flash for hazards */}
      <div
        className={cn(
          "absolute inset-0 pointer-events-none transition-opacity duration-100",
          priority >= 9 ? "bg-ios-red/30 animate-pulse" : "opacity-0"
        )}
      />

      {/* Analyzing indicator */}
      <AnimatePresence>
        {isAnalyzing && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute top-4 right-4 z-10 px-3 py-2 rounded-full bg-surface/80 backdrop-blur-xl border border-glass-border flex items-center gap-2"
          >
            <Loader2 className="w-4 h-4 text-ios-blue animate-spin" />
            <span className="text-xs font-medium text-muted-foreground">Reading...</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Recording indicator */}
      <AnimatePresence>
        {isAutoCapturing && !isAnalyzing && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute top-4 right-4 z-10 flex items-center gap-2 px-3 py-2 rounded-full bg-surface/80 backdrop-blur-xl border border-glass-border"
          >
            <div className="w-3 h-3 rounded-full bg-ios-red animate-pulse" />
            <span className="text-xs font-medium text-foreground">LIVE</span>
          </motion.div>
        )}
      </AnimatePresence>
    </div>

    {/* Interactive controls live outside the z-0 container (position: fixed creates a stacking
        context), so they sit above the full-screen PushToTalkOverlay (z-20) and stay clickable. */}
    <AnimatePresence>
      {isAutoCapturing && cameraError && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          role="alert"
          className="fixed inset-0 bg-black/90 flex flex-col items-center justify-center z-30 px-8"
        >
          <Camera className="w-12 h-12 text-muted-foreground mb-4" />
          <p className="text-foreground text-center text-sm font-medium mb-2">Camera Unavailable</p>
          <p className="text-muted-foreground text-center text-xs leading-relaxed">{cameraError}</p>
          <button
            onClick={() => {
              setCameraError(null);
              setCameraKey(prev => prev + 1);
            }}
            className="mt-6 px-6 py-2 rounded-full bg-surface border border-glass-border text-foreground text-sm"
          >
            Try Again
          </button>
        </motion.div>
      )}
    </AnimatePresence>

    {/* Camera flip button */}
    <button
      onClick={flipCamera}
      disabled={isFlipping}
      className={cn(
        "fixed top-4 left-4 z-30 w-12 h-12 rounded-full bg-surface/80 backdrop-blur-xl border border-glass-border flex items-center justify-center tactile-button",
        isFlipping && "opacity-50"
      )}
      aria-label="Switch camera"
    >
      <SwitchCamera className={cn("w-6 h-6 text-foreground", isFlipping && "animate-spin")} />
    </button>
    </>
  );
});

LiveCamera.displayName = "LiveCamera";
