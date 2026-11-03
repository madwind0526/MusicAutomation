import { spawn } from "node:child_process";

const VIDEO_SIZE = 1024;

// The picture is shown whole and centred over a blurred, enlarged copy of itself, so photos of any
// shape fill the square frame without stretching or black bars.
const FILTER =
  `[0:v]split=2[a][b];` +
  `[a]scale=${VIDEO_SIZE}:${VIDEO_SIZE}:force_original_aspect_ratio=increase,crop=${VIDEO_SIZE}:${VIDEO_SIZE},boxblur=30:5[bg];` +
  `[b]scale=${VIDEO_SIZE}:${VIDEO_SIZE}:force_original_aspect_ratio=decrease[fg];` +
  `[bg][fg]overlay=(W-w)/2:(H-h)/2,format=yuv420p[v]`;

export function composeArgs({ imagePath, audioPath, outputPath }) {
  return [
    "-v", "error", "-y",
    "-loop", "1", "-framerate", "10", "-i", imagePath,
    "-i", audioPath,
    "-filter_complex", FILTER,
    "-map", "[v]", "-map", "1:a",
    "-c:v", "libx264", "-preset", "veryfast", "-tune", "stillimage", "-crf", "23", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "256k",
    "-shortest", "-movflags", "+faststart",
    outputPath,
  ];
}

/** Turns a finished song and its cover picture into the mp4 video that YouTube accepts. */
export function composeVideo({ imagePath, audioPath, outputPath, ffmpeg = "ffmpeg", spawnImpl = spawn }) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(ffmpeg, composeArgs({ imagePath, audioPath, outputPath }), { windowsHide: true });
    let stderr = "";
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
    });
    child.once("error", reject);
    child.once("close", (code) => (code === 0 ? resolve(outputPath) : reject(new Error(`ffmpeg 영상 합성 실패 (${code}): ${stderr.slice(-300)}`))));
  });
}
