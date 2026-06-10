import fs from "fs";
import path from "path";

async function run() {
  const publicDir = path.join(process.cwd(), "public");
  if (!fs.existsSync(publicDir)) {
    fs.mkdirSync(publicDir, { recursive: true });
  }

  // 1. Download face_landmarker.task
  const url = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
  const dest = path.join(publicDir, "face_landmarker.task");

  console.log(`Downloading face_landmarker.task from ${url}...`);
  try {
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Failed to download: ${res.statusText}`);
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(dest, buffer);
    console.log(`Success! Saved to ${dest} (${(buffer.length / 1024 / 1024).toFixed(2)} MB)`);
  } catch (err) {
    console.error("Download failed:", err);
  }

  // 2. Copy and setup WASM folder
  const wasmDestDir = path.join(publicDir, "wasm");
  if (!fs.existsSync(wasmDestDir)) {
    fs.mkdirSync(wasmDestDir, { recursive: true });
  }

  const wasmSrcDir = path.join(process.cwd(), "node_modules", "@mediapipe", "tasks-vision", "wasm");
  if (fs.existsSync(wasmSrcDir)) {
    console.log(`Copying WASM files from local node_modules: ${wasmSrcDir}...`);
    try {
      const files = fs.readdirSync(wasmSrcDir);
      for (const file of files) {
        const srcFile = path.join(wasmSrcDir, file);
        const destFile = path.join(wasmDestDir, file);
        if (fs.statSync(srcFile).isFile()) {
          fs.copyFileSync(srcFile, destFile);
          console.log(`Copied ${file} to ${wasmDestDir}`);
        }
      }
      console.log("Local WASM files copied successfully.");
    } catch (err) {
      console.error("Fails to copy local WASM files, trying CDN fallback...", err);
      await downloadWasmFromCDN(wasmDestDir);
    }
  } else {
    console.log("Local node_modules WASM path not found. Downloading WASM files from jsdelivr CDN...");
    await downloadWasmFromCDN(wasmDestDir);
  }
}

async function downloadWasmFromCDN(wasmDestDir: string) {
  const filesToDownload = [
    "vision_wasm_internal_bin.js",
    "vision_wasm_internal_bin.wasm",
    "vision_wasm_internal.js",
    "vision_wasm_internal.wasm"
  ];
  const baseUrl = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.34/wasm";

  for (const file of filesToDownload) {
    const fileUrl = `${baseUrl}/${file}`;
    const fileDest = path.join(wasmDestDir, file);
    
    console.log(`Downloading ${file} from ${fileUrl}...`);
    try {
      const res = await fetch(fileUrl);
      if (!res.ok) {
        throw new Error(`Failed: ${res.statusText}`);
      }
      const buffer = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(fileDest, buffer);
      console.log(`Downloaded ${file} successfully.`);
    } catch (e) {
      console.warn(`Failed to download ${file}:`, e);
    }
  }
}

run();
