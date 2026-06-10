import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Play, RotateCcw, Trophy, Image as ImageIcon, Loader2, Camera, CameraOff, Award, X, Lock, CheckCircle2, User, Sparkles, Send, RefreshCw, Music } from 'lucide-react';
import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import { motion, AnimatePresence } from 'motion/react';
import { getLeaderboard, submitScore, ensureSignedIn } from './lib/firebase';

const INITIAL_PLAYER_RADIUS = 15;
const MAX_PLAYER_RADIUS = 160;

type PowerUpType = 'speed' | 'shield' | 'magnet' | 'follower' | 'chest';

interface Follower {
  id: number;
  x: number;
  y: number;
  radius: number;
  color: string;
  isFacingLeft: boolean;
  mouthOpen: number;
  speed: number;
}

interface PowerUp {
  id: number;
  x: number;
  y: number;
  radius: number;
  type: PowerUpType;
  vy: number;
}

interface Entity {
  id: number;
  x: number;
  y: number;
  radius: number;
  vx: number;
  vy: number;
  baseVy: number;
  color: string;
  isFacingLeft: boolean;
  type: 'normal' | 'fast' | 'wavy' | 'tank' | 'ghost' | 'schooling' | 'predator' | 'boss';
  mouthOpen: number;
  spritesheetRow?: number;
  spritesheetStyle?: 'normal' | 'emperor' | 'scholar' | 'puffer' | 'mystic';
  isBoss?: boolean;
  bossType?: 'serpent' | 'shark';
  bossName?: string;
  hp?: number;
  maxHp?: number;
}

interface Bubble {
  x: number;
  y: number;
  radius: number;
  speed: number;
}

interface PowerUpEffect {
  id: number;
  x: number;
  y: number;
  radius: number;
  type: PowerUpType;
  life: number;
  maxLife: number;
}

let audioCtx: AudioContext | null = null;
let ambientSource: AudioBufferSourceNode | null = null;
let ambientLfo: OscillatorNode | null = null;
let ambientGainNode: GainNode | null = null;
let ambientCleanupTimeout: any = null;

const initAudio = () => {
  if (!audioCtx) {
    audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume();
  }
};

const startAmbientSound = () => {
  if (!audioCtx) return;
  
  if (ambientCleanupTimeout) {
    clearTimeout(ambientCleanupTimeout);
    ambientCleanupTimeout = null;
  }
  
  // Stop existing ambient sound if any
  try {
    if (ambientSource) {
      ambientSource.stop();
      ambientSource.disconnect();
    }
  } catch (e) {}
  try {
    if (ambientLfo) {
      ambientLfo.stop();
      ambientLfo.disconnect();
    }
  } catch (e) {}
  try {
    if (ambientGainNode) {
      ambientGainNode.disconnect();
    }
  } catch (e) {}
  
  ambientSource = null;
  ambientLfo = null;
  ambientGainNode = null;
  
  try {
    // 1. Create a 2-second white noise buffer
    const bufferSize = 2 * audioCtx.sampleRate;
    const noiseBuffer = audioCtx.createBuffer(1, bufferSize, audioCtx.sampleRate);
    const output = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      output[i] = Math.random() * 2 - 1;
    }
    
    ambientSource = audioCtx.createBufferSource();
    ambientSource.buffer = noiseBuffer;
    ambientSource.loop = true;
    
    // 2. Create a very soft lowpass filter to produce deep underwater ambient vibes
    const filter = audioCtx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 240; // Base cutoff frequency
    filter.Q.value = 1.5;
    
    // 3. Create overall gain node for the soundscape
    ambientGainNode = audioCtx.createGain();
    ambientGainNode.gain.value = 0.04; // Very subtle ambient background
    
    // 4. Create LFO for slow ocean waves rising & crashing (frequency of 0.08Hz = ~12.5 seconds per wave)
    ambientLfo = audioCtx.createOscillator();
    ambientLfo.type = 'sine';
    ambientLfo.frequency.value = 0.07; 
    
    // LFO gains parameters to modulate volume & lowpass cutoff frequency dynamically
    const volumeModulator = audioCtx.createGain();
    volumeModulator.gain.value = 0.02; // Modulates ambient volume by +/- 0.02
    
    const filterModulator = audioCtx.createGain();
    filterModulator.gain.value = 100; // Modulates cutoff frequency by +/- 100 Hz
    
    // Hook up LFO to modulate gain and filter
    ambientLfo.connect(volumeModulator);
    volumeModulator.connect(ambientGainNode.gain);
    
    ambientLfo.connect(filterModulator);
    filterModulator.connect(filter.frequency);
    
    // Connect chain: Source -> Filter -> Gain -> Destination
    ambientSource.connect(filter);
    filter.connect(ambientGainNode);
    ambientGainNode.connect(audioCtx.destination);
    
    // Start nodes
    ambientLfo.start();
    ambientSource.start();
    console.log("Ambient ocean soundscape started!");
  } catch (err) {
    console.error("Failed to start ambient soundscape:", err);
  }
};

const stopAmbientSound = () => {
  if (ambientCleanupTimeout) {
    clearTimeout(ambientCleanupTimeout);
    ambientCleanupTimeout = null;
  }
  
  const sourceToClose = ambientSource;
  const lfoToClose = ambientLfo;
  const gainToClose = ambientGainNode;
  
  ambientSource = null;
  ambientLfo = null;
  ambientGainNode = null;
  
  if (gainToClose && audioCtx) {
    try {
      const currentGain = gainToClose.gain.value;
      gainToClose.gain.cancelScheduledValues(audioCtx.currentTime);
      gainToClose.gain.setValueAtTime(currentGain, audioCtx.currentTime);
      // Gentle 1.5-second fadeout to silence
      gainToClose.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 1.5);
    } catch (e) {}
  }
  
  ambientCleanupTimeout = setTimeout(() => {
    try {
      if (sourceToClose) {
        sourceToClose.stop();
        sourceToClose.disconnect();
      }
    } catch (e) {}
    try {
      if (lfoToClose) {
        lfoToClose.stop();
        lfoToClose.disconnect();
      }
    } catch (e) {}
    try {
      if (gainToClose) {
        gainToClose.disconnect();
      }
    } catch (e) {}
    ambientCleanupTimeout = null;
    console.log("Ambient ocean soundscape stopped completely.");
  }, 1800);
};

let musicTimer: any = null;
let musicVolumeNode: GainNode | null = null;
let musicPlaying = false;
let beatCount = 0;
let chordIndex = 0;
const chords = [
  [155.56, 196.00, 233.08, 311.13], // Eb Major (Eb3, G3, Bb3, Eb4)
  [164.81, 220.00, 261.63, 329.63], // Ab Major (Ab3, C4, Eb4, Ab4)
  [233.08, 293.66, 349.23, 440.00], // Bb Major (Bb3, D4, F4, Bb4)
  [130.81, 196.00, 233.08, 311.13]  // C Minor 7 (C3, G3, Bb3, Eb4)
];

const playMusicBeat = () => {
  if (!audioCtx || audioCtx.state === 'suspended') return;
  
  if (!musicVolumeNode) {
    try {
      musicVolumeNode = audioCtx.createGain();
      musicVolumeNode.gain.setValueAtTime(0.045, audioCtx.currentTime); // Soft background level
      musicVolumeNode.connect(audioCtx.destination);
    } catch (err) {
      console.error(err);
    }
  }
  
  const now = audioCtx.currentTime;
  
  // 1. Play long organic warm pad chord every 6 seconds (4 beats)
  if (beatCount % 4 === 0) {
    const chord = chords[chordIndex];
    chordIndex = (chordIndex + 1) % chords.length;
    
    chord.forEach((freq, idx) => {
      try {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now);
        
        // Beautiful slow swell and slow fade out
        gain.gain.setValueAtTime(0, now);
        gain.gain.linearRampToValueAtTime(0.035, now + 1.5);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 5.8);
        
        osc.connect(gain);
        gain.connect(musicVolumeNode!);
        osc.start(now);
        osc.stop(now + 6.0);
      } catch (e) {}
    });
  }
  
  // 2. Play a random bubbly chime melody note every beat
  const scale = [311.13, 349.23, 392.00, 466.16, 523.25, 622.25, 698.46]; // Eb Pentatonic
  if (Math.random() < 0.75) {
    try {
      const noteFreq = scale[Math.floor(Math.random() * scale.length)];
      
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      
      osc.type = 'sine';
      osc.frequency.setValueAtTime(noteFreq, now);
      
      const pingFilter = audioCtx.createBiquadFilter();
      pingFilter.type = 'lowpass';
      pingFilter.frequency.setValueAtTime(1000, now);
      
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(0.05, now + 0.05);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 1.2);
      
      osc.connect(gain);
      gain.connect(pingFilter);
      pingFilter.connect(musicVolumeNode!);
      
      osc.start(now);
      osc.stop(now + 1.3);
    } catch (e) {}
  }
  
  beatCount++;
};

const startBackgroundMusic = () => {
  if (!audioCtx) return;
  if (musicTimer) clearInterval(musicTimer);
  
  beatCount = 0;
  playMusicBeat();
  musicTimer = setInterval(playMusicBeat, 1500);
  musicPlaying = true;
};

const stopBackgroundMusic = () => {
  if (musicTimer) {
    clearInterval(musicTimer);
    musicTimer = null;
  }
  musicPlaying = false;
};

const playEatSound = () => {
  if (!audioCtx) return;
  const osc = audioCtx.createOscillator();
  const gainNode = audioCtx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(800, audioCtx.currentTime);
  osc.frequency.exponentialRampToValueAtTime(1200, audioCtx.currentTime + 0.05);
  gainNode.gain.setValueAtTime(0.1, audioCtx.currentTime);
  gainNode.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.05);
  osc.connect(gainNode);
  gainNode.connect(audioCtx.destination);
  osc.start();
  osc.stop(audioCtx.currentTime + 0.05);
};

const playGrowSound = () => {
  if (!audioCtx) return;
  const osc = audioCtx.createOscillator();
  const gainNode = audioCtx.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(400, audioCtx.currentTime);
  osc.frequency.exponentialRampToValueAtTime(800, audioCtx.currentTime + 0.2);
  gainNode.gain.setValueAtTime(0.2, audioCtx.currentTime);
  gainNode.gain.linearRampToValueAtTime(0.01, audioCtx.currentTime + 0.2);
  osc.connect(gainNode);
  gainNode.connect(audioCtx.destination);
  osc.start();
  osc.stop(audioCtx.currentTime + 0.2);
};

const playGameOverSound = () => {
  stopAmbientSound();
  stopBackgroundMusic();
  if (!audioCtx) return;
  const osc = audioCtx.createOscillator();
  const gainNode = audioCtx.createGain();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(300, audioCtx.currentTime);
  osc.frequency.exponentialRampToValueAtTime(50, audioCtx.currentTime + 0.5);
  gainNode.gain.setValueAtTime(0.2, audioCtx.currentTime);
  gainNode.gain.linearRampToValueAtTime(0.01, audioCtx.currentTime + 0.5);
  osc.connect(gainNode);
  gainNode.connect(audioCtx.destination);
  osc.start();
  osc.stop(audioCtx.currentTime + 0.5);
};

const playPowerUpSound = () => {
  if (!audioCtx) return;
  const osc = audioCtx.createOscillator();
  const gainNode = audioCtx.createGain();
  osc.type = 'square';
  osc.frequency.setValueAtTime(400, audioCtx.currentTime);
  osc.frequency.setValueAtTime(600, audioCtx.currentTime + 0.1);
  osc.frequency.setValueAtTime(800, audioCtx.currentTime + 0.2);
  gainNode.gain.setValueAtTime(0.1, audioCtx.currentTime);
  gainNode.gain.linearRampToValueAtTime(0.01, audioCtx.currentTime + 0.3);
  osc.connect(gainNode);
  gainNode.connect(audioCtx.destination);
  osc.start();
  osc.stop(audioCtx.currentTime + 0.3);
};

const playPowerUpExpireSound = () => {
  if (!audioCtx) return;
  const osc = audioCtx.createOscillator();
  const gainNode = audioCtx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(600, audioCtx.currentTime);
  osc.frequency.exponentialRampToValueAtTime(200, audioCtx.currentTime + 0.3);
  gainNode.gain.setValueAtTime(0.1, audioCtx.currentTime);
  gainNode.gain.linearRampToValueAtTime(0.01, audioCtx.currentTime + 0.3);
  osc.connect(gainNode);
  gainNode.connect(audioCtx.destination);
  osc.start();
  osc.stop(audioCtx.currentTime + 0.3);
};

function drawPowerUp(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, type: PowerUpType) {
  ctx.save();
  ctx.translate(x, y);
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  
  if (type === 'speed') {
    ctx.fillStyle = '#00FFFF';
    ctx.fill();
    ctx.fillStyle = 'black';
    ctx.font = 'bold 16px Arial';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('⚡', 0, 1);
  } else if (type === 'shield') {
    ctx.fillStyle = '#4CAF50';
    ctx.fill();
    ctx.fillStyle = 'black';
    ctx.font = 'bold 16px Arial';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('🛡️', 0, 1);
  } else if (type === 'magnet') {
    ctx.fillStyle = '#9C27B0';
    ctx.fill();
    ctx.fillStyle = 'black';
    ctx.font = 'bold 16px Arial';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('🧲', 0, 1);
  } else if (type === 'follower') {
    ctx.fillStyle = '#FF5722';
    ctx.fill();
    ctx.fillStyle = 'white';
    ctx.font = 'bold 16px Arial';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('🐟', 0, 1);
  } else if (type === 'chest') {
    // 🎁 Rare Golden Treasure Chest from Boss defeat
    ctx.shadowBlur = 15;
    ctx.shadowColor = '#FFD700'; // Golden glow!
    ctx.fillStyle = '#F59E0B'; // Golden background
    ctx.fill();
    ctx.fillStyle = 'black';
    ctx.font = 'bold 18px Arial';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('🎁', 0, 1);
  }
  
  ctx.strokeStyle = 'white';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
}



let bakedAtlasCanvas: HTMLCanvasElement | null = null;
let bakedMaskCanvas: HTMLCanvasElement | null = null;

function drawIndividualFishToCell(
  ctx: CanvasRenderingContext2D,
  row: number,
  col: number,
  cx: number,
  cy: number,
  size: number,
  isMask: boolean
) {
  ctx.save();
  ctx.translate(cx, cy);
  
  let primaryColor = '#EF4444';
  let secondaryColor = '#FFFFFF';
  let detailsColor = '#000000';
  let accentColor = '#EF4444';
  
  // Specific color tuning exactly matching the 10 rows of the detailed color map images
  switch(row) {
    case 0: // Red Koi
      primaryColor = '#E11D48'; secondaryColor = '#FFFFFF'; detailsColor = '#FFF1F2'; accentColor = '#FB7185'; break;
    case 1: // Coffee Brown / Gold Koi
      primaryColor = '#7C2D12'; secondaryColor = '#FDBA74'; detailsColor = '#1F2937'; accentColor = '#EA580C'; break;
    case 2: // Amber Gold Stripe
      primaryColor = '#EAB308'; secondaryColor = '#FEF08A'; detailsColor = '#CA8A04'; accentColor = '#F59E0B'; break;
    case 3: // Lime Green
      primaryColor = '#65A30D'; secondaryColor = '#BEF264'; detailsColor = '#3F6212'; accentColor = '#84CC16'; break;
    case 4: // Cyan / Seafoam Teal
      primaryColor = '#0D9488'; secondaryColor = '#99F6E4'; detailsColor = '#115E59'; accentColor = '#14B8A6'; break;
    case 5: // Zebra Indigo Blue
      primaryColor = '#2563EB'; secondaryColor = '#93C5FD'; detailsColor = '#1E3A8A'; accentColor = '#3B82F6'; break;
    case 6: // Purple Polka dot
      primaryColor = '#7C3AED'; secondaryColor = '#FDF4FF'; detailsColor = '#4C1D95'; accentColor = '#A78BFA'; break;
    case 7: // Neon Pink / Magenta
      primaryColor = '#D946EF'; secondaryColor = '#FCE7F3'; detailsColor = '#701A75'; accentColor = '#E879F9'; break;
    case 8: // Coral Red-Pink
      primaryColor = '#F43F5E'; secondaryColor = '#FFE4E6'; detailsColor = '#9F1239'; accentColor = '#FB7185'; break;
    case 9: // Steel Gray-White
      primaryColor = '#4B5563'; secondaryColor = '#D1D5DB'; detailsColor = '#111827'; accentColor = '#9CA3AF'; break;
  }
  
  if (isMask) {
    primaryColor = '#FFFFFF';
    secondaryColor = '#FFFFFF';
    detailsColor = '#FFFFFF';
    accentColor = '#FFFFFF';
  }
  
  // Sway Animation Column Mapping
  let tailSway = 0;
  if (col === 0) tailSway = 0.3;
  else if (col === 2) tailSway = -0.3;
  else if (col === 4) tailSway = 0.15;
  else if (col === 8) tailSway = 0;
  
  let mouthOpenVal = 0;
  if (col === 3 || col === 4) mouthOpenVal = 0.55;
  
  let isSkeleton = (col >= 5 && col <= 7);
  let isPuffed = (col === 8);
  let isAccessorized = (col === 9 || col === 10);
  
  let currentSize = isPuffed ? size * 1.35 : size;
  
  ctx.fillStyle = primaryColor;
  
  // Step 1: Draw the Tail Fin with sway rotation
  ctx.save();
  let tailAngle = tailSway * Math.PI * 0.16;
  ctx.translate(-currentSize * 0.45, 0);
  ctx.rotate(tailAngle);
  
  ctx.beginPath();
  if (isSkeleton && !isMask) {
    // Beautiful transparent skeleton fish tail bones
    ctx.strokeStyle = primaryColor;
    ctx.lineWidth = 2;
    ctx.moveTo(0, 0);
    ctx.lineTo(-currentSize * 0.5, -currentSize * 0.3);
    ctx.moveTo(0, 0);
    ctx.lineTo(-currentSize * 0.5, 0);
    ctx.moveTo(0, 0);
    ctx.lineTo(-currentSize * 0.5, currentSize * 0.3);
    ctx.stroke();
  } else {
    // Fancy multi-lobe fish tail fin
    if (row === 0 || row === 7) { // Elegant koi double-tail
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(-currentSize * 0.7, -currentSize * 0.6, -currentSize * 0.8, -currentSize * 0.1, -currentSize * 1.1, -currentSize * 0.4);
      ctx.bezierCurveTo(-currentSize * 0.6, 0, -currentSize * 0.6, 0, -currentSize * 1.1, currentSize * 0.4);
      ctx.bezierCurveTo(-currentSize * 0.8, currentSize * 0.1, -currentSize * 0.7, currentSize * 0.6, 0, 0);
    } else { // Standard broad fin
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(-currentSize * 0.4, -currentSize * 0.4, -currentSize * 0.8, -currentSize * 0.45);
      ctx.quadraticCurveTo(-currentSize * 0.6, 0, -currentSize * 0.8, currentSize * 0.45);
      ctx.quadraticCurveTo(-currentSize * 0.4, currentSize * 0.4, 0, 0);
    }
    ctx.closePath();
    ctx.fill();
    
    // Fine-fin highlights for color richness
    if (!isMask) {
      ctx.strokeStyle = secondaryColor;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(-currentSize * 0.1, -currentSize * 0.1);
      ctx.lineTo(-currentSize * 0.75, -currentSize * 0.3);
      ctx.moveTo(-currentSize * 0.1, 0);
      ctx.lineTo(-currentSize * 0.75, 0);
      ctx.moveTo(-currentSize * 0.1, currentSize * 0.1);
      ctx.lineTo(-currentSize * 0.75, currentSize * 0.3);
      ctx.stroke();
    }
  }
  ctx.restore();
  
  // Step 2: Draw Dorsal (Top) & Ventral (Bottom) Fins
  if (isSkeleton && !isMask) {
    ctx.strokeStyle = primaryColor;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(-currentSize * 0.2, -currentSize * 0.3);
    ctx.lineTo(-currentSize * 0.4, -currentSize * 0.5);
    ctx.moveTo(-currentSize * 0.2, currentSize * 0.3);
    ctx.lineTo(-currentSize * 0.4, currentSize * 0.5);
    ctx.stroke();
  } else {
    // Top Dorsal Fin
    ctx.fillStyle = isMask ? '#FFFFFF' : accentColor;
    ctx.beginPath();
    if (row === 2) { // Long yellow tang dorsal ridge
      ctx.moveTo(-currentSize * 0.5, -currentSize * 0.25);
      ctx.quadraticCurveTo(-currentSize * 0.1, -currentSize * 1.1, currentSize * 0.15, -currentSize * 0.35);
    } else if (row === 7) { // Betta wavy fin
      ctx.moveTo(-currentSize * 0.5, -currentSize * 0.2);
      ctx.bezierCurveTo(-currentSize * 0.3, -currentSize * 1.2, -currentSize * 0.8, -currentSize * 1.0, -currentSize * 0.1, -currentSize * 0.3);
    } else { // Standard sharp dorsal fin
      ctx.moveTo(-currentSize * 0.3, -currentSize * 0.35);
      ctx.quadraticCurveTo(-currentSize * 0.05, -currentSize * 0.7, currentSize * 0.15, -currentSize * 0.32);
    }
    ctx.closePath();
    ctx.fill();
    
    // Bottom Fin
    ctx.beginPath();
    ctx.moveTo(-currentSize * 0.3, currentSize * 0.35);
    ctx.quadraticCurveTo(-currentSize * 0.1, currentSize * 0.65, currentSize * 0.1, currentSize * 0.32);
    ctx.closePath();
    ctx.fill();
  }
  
  // Step 3: Draw Main Body Shape
  if (isSkeleton && !isMask) {
    // Outer body contour for a glowing translucent ghost fish
    ctx.strokeStyle = primaryColor;
    ctx.lineWidth = 2.5;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
    ctx.beginPath();
    ctx.ellipse(0, 0, currentSize * 0.65, currentSize * 0.42, 0, 0, Math.PI * 2);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    
    // Draw fine skeleton bones inside
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 1.5;
    
    // Spine
    ctx.beginPath();
    ctx.moveTo(currentSize * 0.4, 0);
    ctx.lineTo(-currentSize * 0.45, 0);
    ctx.stroke();
    
    // Rib cage curves
    ctx.lineWidth = 1.2;
    for (let rx = -currentSize * 0.3; rx <= currentSize * 0.3; rx += currentSize * 0.14) {
      // Calculate body width at this coordinate to constrain rib length
      let norm = rx / (currentSize * 0.65);
      let boundaryY = Math.sqrt(Math.max(0, 1 - norm * norm)) * (currentSize * 0.38);
      ctx.beginPath();
      // Rib pairs
      ctx.moveTo(rx, 0);
      ctx.quadraticCurveTo(rx + 2, -boundaryY * 0.7, rx + 4, -boundaryY * 0.95);
      ctx.moveTo(rx, 0);
      ctx.quadraticCurveTo(rx + 2, boundaryY * 0.7, rx + 4, boundaryY * 0.95);
      ctx.stroke();
    }
    
    // Small crown skeleton bone or head bone
    ctx.beginPath();
    ctx.arc(currentSize * 0.3, -currentSize * 0.08, currentSize * 0.05, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    // Normal Fish Solid Body with custom roundness / shape per index
    ctx.fillStyle = primaryColor;
    ctx.beginPath();
    if (row === 4 || row === 8 || isPuffed) { // Circular puffer shape
      ctx.arc(0, 0, currentSize * 0.58, 0, Math.PI * 2);
    } else if (row === 2) { // Tall Yellow Tang
      ctx.moveTo(-currentSize * 0.62, 0);
      ctx.lineTo(0, -currentSize * 0.62);
      ctx.lineTo(currentSize * 0.62, 0);
      ctx.lineTo(0, currentSize * 0.62);
    } else { // Standard fish ellipse
      ctx.ellipse(0, 0, currentSize * 0.66, currentSize * 0.44, 0, 0, Math.PI * 2);
    }
    ctx.closePath();
    ctx.fill();
  }
  
  // Step 4: Spikes for Pufferfish (Column 8)
  if (isPuffed) {
    ctx.fillStyle = isMask ? '#FFFFFF' : detailsColor;
    ctx.strokeStyle = isMask ? '#FFFFFF' : primaryColor;
    ctx.lineWidth = 1.2;
    
    // Draw 16 dangerous puffer spines sticking outwards
    const spineCount = 16;
    for (let s = 0; s < spineCount; s++) {
      let angle = (s / spineCount) * Math.PI * 2;
      ctx.save();
      ctx.rotate(angle);
      ctx.beginPath();
      // Spike coordinates
      ctx.moveTo(currentSize * 0.54, -3);
      ctx.lineTo(currentSize * 0.72, 0);
      ctx.lineTo(currentSize * 0.54, 3);
      ctx.closePath();
      ctx.fill();
      if (!isMask) ctx.stroke();
      ctx.restore();
    }
  }
  
  // Step 5: Beautiful Skin Patterns (Gradients, Stripes, Polka Dots)
  if (!isMask && !isSkeleton && !isPuffed) {
    ctx.save();
    // Clip details to within the fish body boundary
    ctx.beginPath();
    if (row === 2) {
      ctx.moveTo(-currentSize * 0.62, 0);
      ctx.lineTo(0, -currentSize * 0.62);
      ctx.lineTo(currentSize * 0.62, 0);
      ctx.lineTo(0, currentSize * 0.62);
    } else {
      ctx.ellipse(0, 0, currentSize * 0.66, currentSize * 0.44, 0, 0, Math.PI * 2);
    }
    ctx.clip();
    
    if (row === 0) { // Red Koi patches
      ctx.fillStyle = secondaryColor;
      ctx.beginPath();
      ctx.arc(-currentSize * 0.2, -currentSize * 0.15, currentSize * 0.25, 0, Math.PI * 2);
      ctx.arc(currentSize * 0.15, currentSize * 0.18, currentSize * 0.22, 0, Math.PI * 2);
      ctx.fill();
    } else if (row === 1) { // Tiger Clownfish vertical white bars
      ctx.fillStyle = secondaryColor;
      ctx.strokeStyle = detailsColor;
      ctx.lineWidth = 1.5;
      
      // Left bar
      ctx.fillRect(-currentSize * 0.35, -currentSize, currentSize * 0.15, currentSize * 2);
      ctx.strokeRect(-currentSize * 0.35, -currentSize, currentSize * 0.15, currentSize * 2);
      
      // Middle bar
      ctx.fillRect(-currentSize * 0.05, -currentSize, currentSize * 0.15, currentSize * 2);
      ctx.strokeRect(-currentSize * 0.05, -currentSize, currentSize * 0.15, currentSize * 2);
      
      // Tail bar
      ctx.fillRect(currentSize * 0.25, -currentSize, currentSize * 0.1, currentSize * 2);
      ctx.strokeRect(currentSize * 0.25, -currentSize, currentSize * 0.1, currentSize * 2);
    } else if (row === 2) { // Yellow Tang gold-orange tiger vertical stripe shading
      ctx.strokeStyle = detailsColor;
      ctx.lineWidth = 2.5;
      for (let sx = -currentSize * 0.3; sx <= currentSize * 0.2; sx += currentSize * 0.18) {
        ctx.beginPath();
        ctx.moveTo(sx, -currentSize * 0.6);
        ctx.lineTo(sx + 3, currentSize * 0.6);
        ctx.stroke();
      }
    } else if (row === 3) { // Lime-green leaf stripes
      ctx.fillStyle = detailsColor;
      for (let sx = -currentSize * 0.4; sx < currentSize * 0.3; sx += currentSize * 0.22) {
        ctx.beginPath();
        ctx.moveTo(sx, -currentSize * 0.5);
        ctx.lineTo(sx + 10, 0);
        ctx.lineTo(sx, currentSize * 0.5);
        ctx.lineTo(sx - 5, 0);
        ctx.closePath();
        ctx.fill();
      }
    } else if (row === 5) { // Sky blue wave zebra patterns
      ctx.fillStyle = detailsColor;
      for (let sx = -currentSize * 0.4; sx < currentSize * 0.4; sx += currentSize * 0.2) {
        ctx.beginPath();
        ctx.moveTo(sx, -currentSize * 0.5);
        ctx.bezierCurveTo(sx + 10, -currentSize * 0.1, sx - 10, currentSize * 0.1, sx + 5, currentSize * 0.5);
        ctx.lineTo(sx + 12, currentSize * 0.5);
        ctx.bezierCurveTo(sx - 3, currentSize * 0.1, sx + 17, -currentSize * 0.1, sx + 7, -currentSize * 0.5);
        ctx.closePath();
        ctx.fill();
      }
    } else if (row === 6) { // Purple polka dots (gorgeous bubble dots)
      ctx.fillStyle = secondaryColor;
      for (let dx = -currentSize * 0.45; dx < currentSize * 0.4; dx += currentSize * 0.24) {
        ctx.beginPath();
        ctx.arc(dx, -currentSize * 0.14, 4.5, 0, Math.PI * 2);
        ctx.arc(dx + currentSize * 0.12, currentSize * 0.16, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (row === 9) { // Metallic scale horizontal lines
      ctx.strokeStyle = secondaryColor;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(-currentSize * 0.42, -5);
      ctx.quadraticCurveTo(0, -currentSize * 0.22, currentSize * 0.32, -4);
      ctx.moveTo(-currentSize * 0.42, 6);
      ctx.quadraticCurveTo(0, currentSize * 0.22, currentSize * 0.32, 5);
      ctx.stroke();
    }
    ctx.restore();
  }
  
  // Step 6: Draw Eyes (Transparent glowing socket for ghost fish, otherwise beautiful eyes)
  if (isSkeleton && !isMask) {
    // Ghostly glowing eyes
    let eyeX = currentSize * 0.36;
    let eyeY = -currentSize * 0.1;
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(eyeX, eyeY, currentSize * 0.08, 0, Math.PI * 2);
    ctx.fill();
    
    // Inner spectral cyan pupil
    ctx.fillStyle = primaryColor;
    ctx.beginPath();
    ctx.arc(eyeX + 1, eyeY, currentSize * 0.04, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // Normal solid eye
    ctx.fillStyle = isMask ? '#FFFFFF' : 'white';
    ctx.beginPath();
    let eyeX = currentSize * 0.35;
    let eyeY = -currentSize * 0.12;
    ctx.arc(eyeX, eyeY, currentSize * 0.12, 0, Math.PI * 2);
    ctx.fill();
    
    if (!isMask) {
      ctx.fillStyle = 'black';
      ctx.beginPath();
      ctx.arc(eyeX + currentSize * 0.03, eyeY, currentSize * 0.065, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'white';
      ctx.beginPath();
      // Eye highlight
      ctx.arc(eyeX + currentSize * 0.05, eyeY - currentSize * 0.02, currentSize * 0.025, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  
  // Step 7: Open Eating Mouth (Column 3 & 4)
  if (mouthOpenVal > 0) {
    ctx.fillStyle = isMask ? '#FFFFFF' : '#111827';
    ctx.beginPath();
    ctx.ellipse(currentSize * 0.63, currentSize * 0.1, currentSize * 0.06, currentSize * 0.14 * mouthOpenVal, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  
  // Step 8: Cute Accessories for col 9 & 10 (Gold Crowns, Sunglasses, Bows, Halos)
  const eyeX = currentSize * 0.35;
  const eyeY = -currentSize * 0.12;
  
  if (isAccessorized) {
    ctx.save();
    if (isMask) {
      // White mask matching accessories so lighting/specular shader processes them accurately
      ctx.fillStyle = '#FFFFFF';
      ctx.strokeStyle = '#FFFFFF';
      
      if (row === 0 || row === 5) { // Gold Crown
        ctx.translate(currentSize * 0.02, -currentSize * 0.42);
        ctx.beginPath();
        ctx.moveTo(-11, 0);
        ctx.lineTo(-11, -16);
        ctx.lineTo(-4, -6);
        ctx.lineTo(0, -22);
        ctx.lineTo(4, -6);
        ctx.lineTo(11, -16);
        ctx.lineTo(11, 0);
        ctx.closePath();
        ctx.fill();
      } else if (row === 1 || row === 6) { // Bow Tie on head
        ctx.translate(-currentSize * 0.25, -currentSize * 0.4);
        ctx.beginPath();
        ctx.moveTo(-10, -8);
        ctx.lineTo(10, 8);
        ctx.lineTo(10, -8);
        ctx.lineTo(-10, 8);
        ctx.closePath();
        ctx.fill();
      } else if (row === 2 || row === 7) { // Circle Glasses
        ctx.lineWidth = 4.5;
        ctx.beginPath();
        ctx.arc(eyeX, eyeY, currentSize * 0.15, 0, Math.PI * 2);
        ctx.stroke();
      }
    } else {
      // Colorful high-fidelity renders
      if (row === 0 || row === 5) { // Gold Crown
        ctx.translate(currentSize * 0.02, -currentSize * 0.42);
        ctx.fillStyle = '#EAB308';
        ctx.strokeStyle = '#D97706';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(-11, 0);
        ctx.lineTo(-11, -16);
        ctx.lineTo(-4, -6);
        ctx.lineTo(0, -22);
        ctx.lineTo(4, -6);
        ctx.lineTo(11, -16);
        ctx.lineTo(11, 0);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        
        // Shiny rubies on crown peaks
        ctx.fillStyle = '#EF4444';
        ctx.beginPath();
        ctx.arc(-11, -16, 1.8, 0, Math.PI * 2);
        ctx.arc(0, -22, 2.2, 0, Math.PI * 2);
        ctx.arc(11, -16, 1.8, 0, Math.PI * 2);
        ctx.fill();
      } else if (row === 1 || row === 6) { // Beautiful Pink Bow
        ctx.translate(-currentSize * 0.25, -currentSize * 0.4);
        ctx.fillStyle = '#EC4899';
        ctx.strokeStyle = '#BE185D';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        // Left lobe
        ctx.moveTo(0, 0);
        ctx.lineTo(-12, -8);
        ctx.lineTo(-12, 8);
        // Right lobe
        ctx.moveTo(0, 0);
        ctx.lineTo(12, -8);
        ctx.lineTo(12, 8);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        // Center knot
        ctx.fillStyle = '#FFF1F2';
        ctx.beginPath();
        ctx.arc(0, 0, 3.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else if (row === 2 || row === 7) { // Cute Nerdy Circle glasses
        ctx.strokeStyle = '#EF4444'; // Red frames
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(eyeX, eyeY, currentSize * 0.17, 0, Math.PI * 2);
        ctx.stroke();
        // Bridge
        ctx.beginPath();
        ctx.moveTo(eyeX - currentSize * 0.17, eyeY + 2);
        ctx.quadraticCurveTo(eyeX - currentSize * 0.3, eyeY - 2, eyeX - currentSize * 0.38, eyeY + 4);
        ctx.stroke();
      } else if (row === 3 || row === 8) { // Sweet Angel Halo star
        ctx.translate(0, -currentSize * 0.44);
        ctx.strokeStyle = '#FBBF24';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.ellipse(0, 0, 15, 4, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = 'rgba(251, 191, 36, 0.4)';
        ctx.fill();
      } else { // Classic hipster Top Hat
        ctx.translate(currentSize * 0.05, -currentSize * 0.38);
        ctx.fillStyle = '#111827';
        // Hat brim
        ctx.fillRect(-15, -2, 30, 4);
        // Hat crown
        ctx.fillRect(-9, -16, 18, 14);
        // Red ribon
        ctx.fillStyle = '#EF4444';
        ctx.fillRect(-9, -5, 18, 3);
      }
    }
    ctx.restore();
  }
  
  ctx.restore();
}

function lazyBakeSpritesheets() {
  if (bakedAtlasCanvas && bakedMaskCanvas) return;
  
  bakedAtlasCanvas = document.createElement('canvas');
  bakedAtlasCanvas.width = 1280;
  bakedAtlasCanvas.height = 1280;
  const atlasCtx = bakedAtlasCanvas.getContext('2d')!;
  
  bakedMaskCanvas = document.createElement('canvas');
  bakedMaskCanvas.width = 1280;
  bakedMaskCanvas.height = 1280;
  const maskCtx = bakedMaskCanvas.getContext('2d')!;
  
  atlasCtx.clearRect(0, 0, 1280, 1280);
  maskCtx.fillStyle = '#000000';
  maskCtx.fillRect(0, 0, 1280, 1280);
  
  const cellSize = 128;
  const count = 10;
  
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      const cx = c * cellSize + cellSize / 2;
      const cy = r * cellSize + cellSize / 2;
      drawIndividualFishToCell(atlasCtx, r, c, cx, cy, 44, false);
      drawIndividualFishToCell(maskCtx, r, c, cx, cy, 44, true);
    }
  }
  
  console.log("Spritesheet Atlas and Mask baked beautifully!");
}

function drawProceduralBoss(
  ctx: CanvasRenderingContext2D,
  radius: number,
  color: string,
  mouthOpen: number,
  frameCount: number,
  bossType: 'serpent' | 'shark'
) {
  ctx.save();
  
  if (bossType === 'serpent') {
    // 🐍 幽冥巨海蛇 (Abyss Sea Serpent Segmented Body)
    const segmentsCount = 12;
    ctx.shadowBlur = 15;
    ctx.shadowColor = '#06B6D4';
    
    for (let i = segmentsCount - 1; i >= 1; i--) {
      // undulating slithery tail segments
      const segX = -i * (radius * 0.35);
      const segY = Math.sin(frameCount * 0.12 - i * 0.6) * (radius * 0.25);
      const segRadius = radius * (1 - i / (segmentsCount + 2));
      
      ctx.fillStyle = i % 2 === 0 ? '#0F766E' : '#14B8A6';
      ctx.beginPath();
      ctx.arc(segX, segY, segRadius, 0, Math.PI * 2);
      ctx.fill();
      
      ctx.fillStyle = '#06B6D4';
      ctx.beginPath();
      ctx.arc(segX, segY, segRadius * 0.4, 0, Math.PI * 2);
      ctx.fill();
    }
    
    // Dragon-fish head shape
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, -radius * 0.5);
    ctx.quadraticCurveTo(radius * 0.8, -radius * 0.4, radius * 1.1, 0); // snout
    ctx.quadraticCurveTo(radius * 0.8, radius * 0.4, 0, radius * 0.5);
    ctx.lineTo(-radius * 0.4, radius * 0.3);
    ctx.lineTo(-radius * 0.4, -radius * 0.3);
    ctx.closePath();
    ctx.fill();
    
    // Horns and dragon whiskers
    ctx.strokeStyle = '#00FFFF';
    ctx.lineWidth = 4;
    ctx.beginPath();
    // Top Horn
    ctx.moveTo(0, -radius * 0.4);
    ctx.quadraticCurveTo(-radius * 0.4, -radius * 1.1, -radius * 0.8, -radius * 0.9);
    // Whiskers
    ctx.moveTo(radius * 0.6, 0);
    ctx.quadraticCurveTo(radius * 0.9, radius * 0.5, radius * 1.5, radius * 0.4);
    ctx.stroke();
    
    // Angry glowing eyes with red pupils
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(radius * 0.4, -radius * 0.18, radius * 0.14, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#E11D48';
    ctx.beginPath();
    ctx.arc(radius * 0.45, -radius * 0.18, radius * 0.07, 0, Math.PI * 2);
    ctx.fill();
    
  } else {
    // 🦈 猩红巨齿鲨 (Crimson Megalodon)
    ctx.shadowBlur = 18;
    ctx.shadowColor = '#BE123C';
    
    // Big slate body
    ctx.fillStyle = '#1E293B';
    ctx.beginPath();
    ctx.ellipse(0, 0, radius * 1.2, radius * 0.7, 0, 0, Math.PI * 2);
    ctx.fill();
    
    // Bloody Crimson underbelly
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(0, radius * 0.25, radius * 1.0, radius * 0.35, 0, 0, Math.PI * 2);
    ctx.fill();
    
    // Huge dorsal fin
    ctx.fillStyle = '#1E293B';
    ctx.beginPath();
    ctx.moveTo(-radius * 0.3, -radius * 0.65);
    ctx.quadraticCurveTo(-radius * 0.5, -radius * 1.35, -radius * 0.9, -radius * 1.25);
    ctx.quadraticCurveTo(-radius * 0.8, -radius * 0.65, -radius * 0.8, -radius * 0.5);
    ctx.closePath();
    ctx.fill();
    
    // Pectoral fin
    ctx.beginPath();
    ctx.moveTo(0, radius * 0.4);
    ctx.lineTo(-radius * 0.8, radius * 1.1);
    ctx.lineTo(-radius * 0.6, radius * 0.3);
    ctx.closePath();
    ctx.fill();
    
    // Giant tail fin with wave sway
    const tailY = Math.sin(frameCount * 0.14) * radius * 0.4;
    ctx.beginPath();
    ctx.moveTo(-radius * 1.0, 0);
    ctx.lineTo(-radius * 1.6, -radius * 0.9 + tailY);
    ctx.quadraticCurveTo(-radius * 1.4, tailY, -radius * 1.6, radius * 0.9 + tailY);
    ctx.closePath();
    ctx.fill();
    
    // Red gills
    ctx.strokeStyle = '#EF4444';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    for (let g = 0; g < 3; g++) {
      const gx = -radius * 0.2 - g * 12;
      ctx.moveTo(gx, -radius * 0.2);
      ctx.lineTo(gx - 5, radius * 0.2);
    }
    ctx.stroke();
    
    // Jagged white killer teeth
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    for (let t = 0; t < 4; t++) {
      const tx = radius * 0.5 + t * 10;
      ctx.moveTo(tx, radius * 0.05);
      ctx.lineTo(tx + 5, radius * 0.25);
      ctx.lineTo(tx + 10, radius * 0.05);
    }
    for (let t = 0; t < 3; t++) {
      const tx = radius * 0.55 + t * 10;
      ctx.moveTo(tx, radius * 0.15);
      ctx.lineTo(tx + 5, -radius * 0.05);
      ctx.lineTo(tx + 10, radius * 0.15);
    }
    ctx.fill();
    
    // Menacing evil white/red eye
    ctx.fillStyle = '#FF0000';
    ctx.beginPath();
    ctx.ellipse(radius * 0.4, -radius * 0.22, radius * 0.12, radius * 0.07, -Math.PI/10, 0, Math.PI * 2);
    ctx.fill();
    
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(radius * 0.44, -radius * 0.22, radius * 0.03, 0, Math.PI * 2);
    ctx.fill();
  }
  
  ctx.restore();
}

function drawFish(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  color: string,
  isFacingLeft: boolean,
  isPlayer: boolean = false,
  mouthOpen: number = 0,
  type: string = 'normal',
  frameCount: number = 0,
  playerSkin: HTMLImageElement | null = null,
  spritesheetRow?: number,
  spritesheetStyle?: 'normal' | 'emperor' | 'scholar' | 'puffer' | 'mystic',
  bossType?: 'serpent' | 'shark'
) {
  if (!isPlayer && type === 'boss') {
    ctx.save();
    ctx.translate(x, y);
    if (isFacingLeft) {
      ctx.scale(-1, 1);
    }
    drawProceduralBoss(ctx, radius, color, mouthOpen, frameCount, bossType || 'shark');
    ctx.restore();
    return;
  }

  ctx.save();
  ctx.translate(x, y);
  if (isFacingLeft) {
    ctx.scale(-1, 1);
  }

  if (type === 'ghost') {
    ctx.globalAlpha = 0.4;
  }

  // --- Dynamic Animation Parameter Calculation based on Fish Style ---
  const activeStyle = isPlayer ? type : (spritesheetStyle || type || 'normal');
  let swimSpeed = isPlayer ? 0.12 : 0.06;
  let swayAmp = radius * 0.2;
  let undulationAmp = radius * 0.05;

  if (activeStyle === 'fast') {
    swimSpeed = isPlayer ? 0.18 : 0.10;
    swayAmp = radius * 0.25;
    undulationAmp = radius * 0.04;
  } else if (activeStyle === 'wavy') {
    swimSpeed = isPlayer ? 0.08 : 0.04;
    swayAmp = radius * 0.35;
    undulationAmp = radius * 0.15;
  } else if (activeStyle === 'tank') {
    swimSpeed = isPlayer ? 0.06 : 0.03;
    swayAmp = radius * 0.14;
    undulationAmp = radius * 0.03;
  } else if (activeStyle === 'predator') {
    swimSpeed = isPlayer ? 0.14 : 0.08;
    swayAmp = radius * 0.22;
    undulationAmp = radius * 0.07;
  } else if (activeStyle === 'ghost') {
    swimSpeed = 0.03;
    swayAmp = radius * 0.10;
    undulationAmp = radius * 0.02;
  }

  // --- Beautiful Procedural Trails, Ripples and Bubbles ---
  // The trail runs behind the fish (negative X-axis). They scale automatically with the fish's size.
  const trailCount = 5;
  for (let i = 0; i < trailCount; i++) {
    const spacingFactor = radius * 0.75;
    const speedMultiplier = 1.0 + swimSpeed * 5;
    const progress = ((frameCount * speedMultiplier + i * (spacingFactor / 5)) % (spacingFactor * trailCount));
    const localX = -radius * 1.3 - progress;
    
    // Check life cycle ratio (fades as it retreats further)
    const lifeRatio = 1.0 - (progress / (spacingFactor * trailCount));
    if (lifeRatio <= 0) continue;
    
    const localY = Math.sin(frameCount * swimSpeed * 1.5 - localX * 0.04) * radius * 0.12;
    const scaleFactor = (0.4 + 0.6 * lifeRatio);
    const size = radius * 0.32 * scaleFactor;
    
    ctx.save();
    ctx.translate(localX, localY);
    
    switch (activeStyle) {
      case 'fast': // 疾速流线
        ctx.strokeStyle = `rgba(14, 165, 233, ${lifeRatio * 0.65})`;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(-size * 1.8, 0);
        ctx.lineTo(size * 1.8, 0);
        ctx.stroke();
        // Light energy particle center
        ctx.fillStyle = `rgba(255, 255, 255, ${lifeRatio * 0.8})`;
        ctx.beginPath();
        ctx.arc(0, 0, size * 0.35, 0, Math.PI * 2);
        ctx.fill();
        break;
        
      case 'predator': // 猩红震荡波
        ctx.strokeStyle = `rgba(244, 63, 94, ${lifeRatio * 0.5})`;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.ellipse(0, 0, size * 1.8, size * 1.1, Math.PI / 12, 0, Math.PI * 2);
        ctx.stroke();
        break;
        
      case 'wavy': // 极光彩虹飘带
        ctx.fillStyle = `rgba(20, 184, 166, ${lifeRatio * 0.35})`;
        ctx.beginPath();
        ctx.arc(0, 0, size * 1.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = `rgba(255, 255, 255, ${lifeRatio * 0.65})`;
        ctx.beginPath();
        ctx.arc(0, 0, size * 0.45, 0, Math.PI * 2);
        ctx.fill();
        break;
        
      case 'tank': // 重装黄金气泡
        ctx.strokeStyle = `rgba(245, 158, 11, ${lifeRatio * 0.45})`;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(0, -progress * 0.15, size * 1.3, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = `rgba(255, 255, 255, ${lifeRatio * 0.3})`;
        ctx.beginPath();
        ctx.arc(-size * 0.3, -progress * 0.15 - size * 0.3, size * 0.3, 0, Math.PI * 2);
        ctx.fill();
        break;
        
      case 'ghost': // 幽冥之环
        ctx.save();
        ctx.shadowBlur = 10;
        ctx.shadowColor = '#C084FC';
        ctx.strokeStyle = `rgba(168, 85, 247, ${lifeRatio * 0.4})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(0, 0, size * 1.4, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
        break;
        
      case 'japanese': // 和风武士鱼(经典海浪卷纹)
        ctx.strokeStyle = `rgba(59, 130, 246, ${lifeRatio * 0.55})`;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(0, 0, size * 1.25, 0, Math.PI * 1.4);
        ctx.stroke();
        ctx.fillStyle = `rgba(255, 255, 255, ${lifeRatio * 0.75})`;
        ctx.beginPath();
        ctx.arc(size * 1.25 * Math.cos(Math.PI * 1.4), size * 1.25 * Math.sin(Math.PI * 1.4), 2.5, 0, Math.PI * 2);
        ctx.fill();
        break;
        
      case 'chinese': // 金瑞祥云
        ctx.strokeStyle = `rgba(239, 68, 68, ${lifeRatio * 0.4})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(-size * 0.4, 0, size * 0.75, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = `rgba(251, 191, 36, ${lifeRatio * 0.65})`;
        ctx.beginPath();
        ctx.arc(size * 0.4, 0, size * 0.65, -Math.PI * 0.5, Math.PI * 0.85);
        ctx.stroke();
        break;
        
      case 'indian': // 曼陀罗圣华圈
        ctx.strokeStyle = `rgba(139, 92, 246, ${lifeRatio * 0.5})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(0, 0, size * 1.2, 0, Math.PI * 2);
        ctx.stroke();
        const petAngle = (frameCount * 0.04);
        ctx.strokeStyle = `rgba(236, 72, 153, ${lifeRatio * 0.4})`;
        ctx.beginPath();
        for (let theta = 0; theta < Math.PI * 2; theta += Math.PI / 4) {
          const px = Math.cos(theta + petAngle) * size * 1.4;
          const py = Math.sin(theta + petAngle) * size * 1.4;
          ctx.moveTo(0, 0);
          ctx.lineTo(px, py);
        }
        ctx.stroke();
        break;
        
      case 'african': // 蛮荒图腾菱形
        ctx.strokeStyle = `rgba(217, 119, 6, ${lifeRatio * 0.55})`;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(0, -size * 1.25);
        ctx.lineTo(size * 0.8, 0);
        ctx.lineTo(0, size * 1.25);
        ctx.lineTo(-size * 0.8, 0);
        ctx.closePath();
        ctx.stroke();
        ctx.strokeStyle = `rgba(220, 38, 38, ${lifeRatio * 0.45})`;
        ctx.beginPath();
        ctx.moveTo(-size * 0.4, 0);
        ctx.lineTo(size * 0.4, 0);
        ctx.moveTo(0, -size * 0.6);
        ctx.lineTo(0, size * 0.6);
        ctx.stroke();
        break;
        
      case 'victorian': // 朋克机械青铜齿轮
        ctx.strokeStyle = `rgba(120, 53, 15, ${lifeRatio * 0.65})`;
        ctx.fillStyle = `rgba(180, 83, 9, ${lifeRatio * 0.22})`;
        ctx.lineWidth = 1.5;
        ctx.save();
        ctx.rotate(frameCount * 0.05 + i);
        ctx.beginPath();
        ctx.arc(0, 0, size * 0.9, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        for (let teeth = 0; teeth < 6; teeth++) {
          ctx.rotate(Math.PI / 3);
          ctx.fillRect(-size * 0.22, -size * 1.15, size * 0.44, size * 0.35);
        }
        ctx.restore();
        break;
        
      case 'mexican': // 亡灵节万寿菊花瓣
        ctx.fillStyle = `rgba(249, 115, 22, ${lifeRatio * 0.75})`;
        ctx.save();
        ctx.rotate(frameCount * 0.03 + i);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.bezierCurveTo(-size * 0.6, -size * 0.9, -size * 0.6, -size * 1.4, 0, -size * 1.8);
        ctx.bezierCurveTo(size * 0.6, -size * 1.4, size * 0.6, -size * 0.9, 0, 0);
        ctx.fill();
        ctx.restore();
        break;
        
      case 'egyptian': // 神圣法老符号
        ctx.strokeStyle = `rgba(251, 191, 36, ${lifeRatio * 0.6})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(0, -size * 1.15);
        ctx.lineTo(size * 1.15, size * 0.8);
        ctx.lineTo(-size * 1.15, size * 0.8);
        ctx.closePath();
        ctx.stroke();
        ctx.fillStyle = `rgba(255, 255, 255, ${lifeRatio * 0.45})`;
        ctx.beginPath();
        ctx.arc(0, size * 0.15, size * 0.25, 0, Math.PI * 2);
        ctx.fill();
        break;
        
      case 'hawaiian': // 海洋漩涡涟漪
        ctx.strokeStyle = `rgba(6, 182, 212, ${lifeRatio * 0.6})`;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.arc(0, 0, size * 1.35, frameCount * 0.08, frameCount * 0.08 + Math.PI);
        ctx.stroke();
        break;
        
      case 'russian': // 冬雪浆果瑞枝
        ctx.fillStyle = `rgba(220, 38, 38, ${lifeRatio * 0.85})`;
        ctx.beginPath();
        ctx.arc(0, 0, size * 0.7, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = `rgba(245, 158, 11, ${lifeRatio * 0.6})`;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.quadraticCurveTo(size * 0.5, -size * 0.5, size * 0.25, -size * 1.0);
        ctx.stroke();
        break;
        
      case 'turkish': // 土耳其伊兹郁金香
        ctx.strokeStyle = `rgba(13, 148, 136, ${lifeRatio * 0.65})`;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(0, 0, size * 1.05, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = `rgba(239, 68, 68, ${lifeRatio * 0.55})`;
        ctx.beginPath();
        ctx.moveTo(0, -size * 0.75);
        ctx.lineTo(size * 0.5, 0);
        ctx.lineTo(0, size * 0.75);
        ctx.lineTo(-size * 0.5, 0);
        ctx.closePath();
        ctx.fill();
        break;
        
      case 'french': // 巴洛克粉结
        ctx.strokeStyle = `rgba(244, 114, 182, ${lifeRatio * 0.6})`;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.ellipse(-size * 0.45, 0, size * 0.45, size * 0.35, Math.PI / 4, 0, Math.PI * 2);
        ctx.ellipse(size * 0.45, 0, size * 0.45, size * 0.35, -Math.PI / 4, 0, Math.PI * 2);
        ctx.stroke();
        break;
        
      case 'scottish': // 苏格兰交叉格子
        ctx.strokeStyle = `rgba(16, 185, 129, ${lifeRatio * 0.45})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(-size, -size); ctx.lineTo(size, size);
        ctx.stroke();
        ctx.strokeStyle = `rgba(239, 68, 68, ${lifeRatio * 0.45})`;
        ctx.beginPath();
        ctx.moveTo(size, -size); ctx.lineTo(-size, size);
        ctx.stroke();
        break;
        
      case 'brazilian': // 里约桑巴狂欢霓虹火花
        const sa = frameCount * 0.08;
        ctx.strokeStyle = `rgba(236, 72, 153, ${lifeRatio * 0.65})`;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(sa) * size * 1.4, Math.sin(sa) * size * 1.4);
        ctx.stroke();
        ctx.strokeStyle = `rgba(132, 204, 22, ${lifeRatio * 0.65})`;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(sa + Math.PI) * size * 1.4, Math.sin(sa + Math.PI) * size * 1.4);
        ctx.stroke();
        break;
        
      case 'korean': // 韩服优美绸带
        ctx.strokeStyle = `rgba(244, 114, 182, ${lifeRatio * 0.55})`;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.moveTo(-size, -size * 0.5);
        ctx.bezierCurveTo(0, size * 0.8, size * 0.4, -size * 0.8, size * 1.1, size * 0.4);
        ctx.stroke();
        break;
        
      case 'native': // 白鹰羽翼
        ctx.strokeStyle = `rgba(180, 83, 9, ${lifeRatio * 0.6})`;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.ellipse(0, 0, size * 1.4, size * 0.45, Math.PI / 6, 0, Math.PI * 2);
        ctx.stroke();
        break;
        
      case 'italian': // 威尼斯假面蕾丝金饰
        ctx.strokeStyle = `rgba(167, 139, 250, ${lifeRatio * 0.64})`;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(0, 0, size * 1.15, 0, Math.PI);
        ctx.stroke();
        break;
        

        
      default: // 经典优雅海洋气泡涟漪
        ctx.strokeStyle = `rgba(255, 255, 255, ${lifeRatio * 0.4})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(0, 0, size * 0.85, 0, Math.PI * 2);
        ctx.stroke();
        break;
    }
    
    ctx.restore();
  }



  // Draw NPC fish from baked spritesheet to satisfy atlas sampling requirement
  if (!isPlayer) {
    lazyBakeSpritesheets();
    if (bakedAtlasCanvas) {
      let sRow = spritesheetRow !== undefined ? spritesheetRow : Math.floor((x + y) % 10);
      let sCol = 0;
      
      const combinedStyle = spritesheetStyle || 'normal';
      if (combinedStyle === 'puffer') {
        sCol = 8;
      } else if (combinedStyle === 'emperor') {
        sCol = 6;
      } else if (combinedStyle === 'scholar') {
        sCol = 7;
      } else if (combinedStyle === 'mystic') {
        sCol = 9;
      } else {
        const swimCycle = [0, 1, 2, 1];
        const cycleIndex = Math.floor((frameCount + (x + y) * 0.05) * 0.15) % 4;
        sCol = swimCycle[cycleIndex];
      }
      
      const cellSize = 128;
      const sx = sCol * cellSize;
      const sy = sRow * cellSize;
      const sw = cellSize;
      const sh = cellSize;
      
      const bodyUndulation = Math.sin(frameCount * swimSpeed) * undulationAmp;
      const drawRadius = radius * 2.3; // larger bound to accommodate full drawings
      
      ctx.drawImage(
        bakedAtlasCanvas,
        sx, sy, sw, sh,
        -drawRadius, -drawRadius + bodyUndulation,
        drawRadius * 2, drawRadius * 2
      );
      
      if (mouthOpen > 0) {
        ctx.fillStyle = 'rgba(0,0,0,0.6)';
        ctx.beginPath();
        ctx.ellipse(radius * 0.5, bodyUndulation, radius * 0.25, radius * 0.2 * mouthOpen, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      
      ctx.restore();
      return;
    }
  }

  const tailSway = Math.sin(frameCount * swimSpeed) * swayAmp;
  const bodyUndulation = Math.sin(frameCount * swimSpeed * 0.5) * undulationAmp;
  const isBlinking = frameCount % 200 < 5;

  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(-radius * 1.6, -radius * 0.8 + tailSway);
  ctx.quadraticCurveTo(-radius * 1.2, 0, -radius * 1.6, radius * 0.8 + tailSway);
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(-radius * 0.5, -radius * 0.5);
  ctx.quadraticCurveTo(-radius * 0.2, -radius * 1.2, radius * 0.2, -radius * 0.7);
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(-radius * 0.5, radius * 0.5);
  ctx.quadraticCurveTo(-radius * 0.2, radius * 1.2, radius * 0.2, radius * 0.7);
  ctx.fill();

  ctx.beginPath();
  ctx.ellipse(0, bodyUndulation, radius * 1.2, radius * 0.85, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = 'white';
  ctx.beginPath();
  if (isBlinking) {
    ctx.ellipse(radius * 0.6, -radius * 0.2 + bodyUndulation, radius * 0.25, radius * 0.05, 0, 0, Math.PI * 2);
  } else {
    ctx.arc(radius * 0.6, -radius * 0.2 + bodyUndulation, radius * 0.25, 0, Math.PI * 2);
  }
  ctx.fill();
  
  if (!isBlinking) {
    ctx.fillStyle = 'black';
    ctx.beginPath();
    ctx.arc(radius * 0.65, -radius * 0.2 + bodyUndulation, radius * 0.12, 0, Math.PI * 2);
    ctx.fill();
  }

  if (mouthOpen > 0) {
    ctx.fillStyle = 'rgba(0,0,0,0.8)';
    ctx.beginPath();
    ctx.moveTo(radius * 0.8, radius * 0.1 + bodyUndulation);
    ctx.lineTo(radius * 1.2, radius * 0.1 - radius * 0.4 * mouthOpen + bodyUndulation);
    ctx.lineTo(radius * 1.2, radius * 0.1 + radius * 0.4 * mouthOpen + bodyUndulation);
    ctx.fill();
  } else {
    ctx.strokeStyle = 'rgba(0,0,0,0.3)';
    ctx.lineWidth = Math.max(1, radius * 0.05);
    ctx.beginPath();
    ctx.arc(radius * 0.9, radius * 0.2 + bodyUndulation, radius * 0.2, 0, Math.PI * 0.6);
    ctx.stroke();
  }

  if (isPlayer) {
    ctx.strokeStyle = 'rgba(255,255,255,0.4)';
    ctx.lineWidth = Math.max(1, radius * 0.1);
    ctx.beginPath();
    ctx.arc(0, bodyUndulation, radius * 0.6, -Math.PI * 0.3, Math.PI * 0.3);
    ctx.stroke();
  }

  // --- Beautiful Cultural Decorations based on "THE GLOBAL DECORATED FISH PATTERN ATLAS" ---
  ctx.save();
  ctx.translate(0, bodyUndulation); // synchronize ornaments with body undulation/swim drift!
  
  if (type === 'japanese') {
    // 1. JAPANESE - Samurai & Kimono
    // Golden samurai crown/horn on the head
    ctx.fillStyle = '#EAB308'; // Gold
    ctx.beginPath();
    ctx.moveTo(radius * 0.4, -radius * 0.65);
    ctx.lineTo(radius * 0.7, -radius * 1.1);
    ctx.lineTo(radius * 0.5, -radius * 0.6);
    ctx.lineTo(radius * 0.3, -radius * 1.1);
    ctx.lineTo(radius * 0.4, -radius * 0.65);
    ctx.fill();
    // Helmet base plate
    ctx.fillStyle = '#1E293B'; // dark steel
    ctx.fillRect(radius * 0.3, -radius * 0.75, radius * 0.3, radius * 0.15);
    // Ocean Wave patterns on body
    ctx.strokeStyle = 'rgba(255,255,255,0.7)';
    ctx.lineWidth = radius * 0.05;
    ctx.beginPath();
    ctx.arc(-radius * 0.3, radius * 0.1, radius * 0.2, 0, Math.PI, true);
    ctx.arc(-radius * 0.6, radius * 0.2, radius * 0.15, 0, Math.PI, true);
    ctx.stroke();
  } else if (type === 'chinese') {
    // 2. CHINESE - Traditional Embroidery
    // Golden mustache/whiskers sweeping backwards
    ctx.strokeStyle = '#FBBF24'; // emperor gold
    ctx.lineWidth = Math.max(1.5, radius * 0.08);
    ctx.beginPath();
    ctx.moveTo(radius * 0.8, radius * 0.1);
    ctx.quadraticCurveTo(radius * 0.3, radius * 0.4, -radius * 0.2, radius * 0.3);
    ctx.stroke();
    // Red tassel near back
    ctx.fillStyle = '#EF4444';
    ctx.beginPath();
    ctx.moveTo(-radius * 0.8, radius * 0.4);
    ctx.lineTo(-radius * 1.0, radius * 0.7);
    ctx.lineTo(-radius * 0.7, radius * 0.7);
    ctx.closePath();
    ctx.fill();
    // Golden cloud scales
    ctx.strokeStyle = 'rgba(251,191,36,0.6)';
    ctx.lineWidth = radius * 0.04;
    ctx.beginPath();
    ctx.arc(-radius * 0.2, -radius * 0.1, radius * 0.15, Math.PI * 0.2, Math.PI * 1.2);
    ctx.stroke();
  } else if (type === 'indian') {
    // 3. INDIAN - Saree & Henna
    // Glitter gold bindi forehead jewel
    ctx.fillStyle = '#FBBF24';
    ctx.beginPath();
    ctx.arc(radius * 0.7, -radius * 0.5, radius * 0.12, 0, Math.PI*2);
    ctx.fill();
    ctx.fillStyle = '#EF4444'; // Red center
    ctx.beginPath();
    ctx.arc(radius * 0.7, -radius * 0.5, radius * 0.06, 0, Math.PI*2);
    ctx.fill();
    // Henna patterns
    ctx.strokeStyle = 'rgba(255,255,255,0.6)';
    ctx.lineWidth = radius * 0.04;
    ctx.beginPath();
    ctx.arc(-radius * 0.2, 0, radius * 0.25, 0, Math.PI*2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(-radius * 0.2, 0, radius * 0.1, 0, Math.PI*2);
    ctx.stroke();
  } else if (type === 'african') {
    // 4. AFRICAN - Tribal Masks & Textiles
    // Symmetrical geometric patterns (chevron/stripes)
    ctx.fillStyle = '#F97316'; // orange stripe
    ctx.beginPath();
    ctx.moveTo(-radius * 0.4, -radius * 0.7);
    ctx.lineTo(-radius * 0.2, 0);
    ctx.lineTo(-radius * 0.4, radius * 0.7);
    ctx.lineTo(-radius * 0.6, radius * 0.7);
    ctx.lineTo(-radius * 0.4, 0);
    ctx.lineTo(-radius * 0.6, -radius * 0.7);
    ctx.closePath();
    ctx.fill();
    // Black & Green secondary bands
    ctx.strokeStyle = '#10B981'; // emerald green
    ctx.lineWidth = radius * 0.08;
    ctx.beginPath();
    ctx.moveTo(-radius * 0.1, -radius * 0.7);
    ctx.lineTo(radius * 0.1, 0);
    ctx.lineTo(-radius * 0.1, radius * 0.7);
    ctx.stroke();
  } else if (type === 'victorian') {
    // 5. VICTORIAN - Steampunk Elegance
    // High top hat
    ctx.fillStyle = '#3F2212'; // Bronze dark
    ctx.beginPath();
    ctx.rect(radius * 0.2, -radius * 1.35, radius * 0.4, radius * 0.6);
    ctx.fill();
    // Hat brim
    ctx.fillRect(radius * 0.05, -radius * 0.8, radius * 0.7, radius * 0.1);
    // Gold band
    ctx.fillStyle = '#D97706';
    ctx.fillRect(radius * 0.2, -radius * 0.9, radius * 0.4, radius * 0.1);
    // Monocle with golden chain
    ctx.strokeStyle = '#FBBF24';
    ctx.lineWidth = radius * 0.04;
    ctx.beginPath();
    ctx.arc(radius * 0.65, -radius * 0.2, radius * 0.18, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(radius * 0.65, -radius * 0.02);
    ctx.quadraticCurveTo(radius * 0.3, radius * 0.3, -radius * 0.1, radius * 0.3);
    ctx.stroke();
  } else if (type === 'mexican') {
    // 6. MEXICAN - Dia de los Muertos
    // White skull face overlay
    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    ctx.beginPath();
    ctx.arc(radius * 0.5, 0, radius * 0.45, 0, Math.PI * 2);
    ctx.fill();
    // Dark hollow eye socket
    ctx.fillStyle = '#111827';
    ctx.beginPath();
    ctx.arc(radius * 0.6, -radius * 0.15, radius * 0.12, 0, Math.PI*2);
    ctx.fill();
    // Skull mouth stitch lines
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(radius * 0.35, radius * 0.12);
    ctx.lineTo(radius * 0.65, radius * 0.12);
    ctx.stroke();
    for (let offset = 0.4; offset <= 0.6; offset += 0.06) {
      ctx.beginPath();
      ctx.moveTo(radius * offset, radius * 0.07);
      ctx.lineTo(radius * offset, radius * 0.17);
      ctx.stroke();
    }
    // Bright pink flower patterns on the body
    ctx.fillStyle = '#EC4899';
    ctx.beginPath();
    ctx.arc(-radius * 0.3, -radius * 0.3, radius * 0.1, 0, Math.PI*2);
    ctx.arc(-radius * 0.1, radius * 0.3, radius * 0.1, 0, Math.PI*2);
    ctx.fill();
  } else if (type === 'egyptian') {
    // 7. EGYPTIAN - Pharaoh & Glyphs
    // Nemes Crown striping on top
    ctx.fillStyle = '#1E3A8A'; // Lapis Blue
    ctx.beginPath();
    ctx.moveTo(-radius * 0.4, -radius * 0.6);
    ctx.lineTo(radius * 0.3, -radius * 0.85);
    ctx.quadraticCurveTo(radius * 0.1, -radius * 1.3, -radius * 0.6, -radius * 0.6);
    ctx.fill();
    // Gold stripes
    ctx.strokeStyle = '#FBBF24';
    ctx.lineWidth = radius * 0.06;
    for (let sx = -0.3; sx <= 0.1; sx += 0.15) {
      ctx.beginPath();
      ctx.moveTo(radius * sx, -radius * 0.7);
      ctx.lineTo(radius * (sx - 0.15), -radius * 1.1);
      ctx.stroke();
    }
    // Golden chin beard
    ctx.fillStyle = '#FBBF24';
    ctx.beginPath();
    ctx.moveTo(radius * 0.7, radius * 0.4);
    ctx.lineTo(radius * 0.5, radius * 0.75);
    ctx.lineTo(radius * 0.4, radius * 0.7);
    ctx.closePath();
    ctx.fill();
  } else if (type === 'hawaiian') {
    // 8. HAWAIIAN - Polynesian Tattoo
    // White tribal sharp geometric spikes
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = radius * 0.06;
    ctx.beginPath();
    // Draw Chevron spikes
    ctx.moveTo(-radius * 0.7, -radius * 0.3);
    ctx.lineTo(-radius * 0.5, 0);
    ctx.lineTo(-radius * 0.7, radius * 0.3);
    ctx.moveTo(-radius * 0.4, -radius * 0.3);
    ctx.lineTo(-radius * 0.2, 0);
    ctx.lineTo(-radius * 0.4, radius * 0.3);
    ctx.moveTo(-radius * 0.1, -radius * 0.3);
    ctx.lineTo(radius * 0.1, 0);
    ctx.lineTo(-radius * 0.1, radius * 0.3);
    ctx.stroke();
  } else if (type === 'russian') {
    // 9. RUSSIAN - Traditional Embroidery
    // Red scarf hood wrapping the head (kerchief shape)
    ctx.fillStyle = '#EF4444';
    ctx.beginPath();
    ctx.moveTo(radius * 0.5, -radius * 0.8);
    ctx.quadraticCurveTo(radius * 1.1, 0, radius * 0.5, radius * 0.8);
    ctx.lineTo(radius * 0.1, radius * 0.8);
    ctx.quadraticCurveTo(radius * 0.5, 0, radius * 0.1, -radius * 0.8);
    ctx.closePath();
    ctx.fill();
    // Beautiful white spots/flowers
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(radius * 0.38, -radius * 0.5, radius * 0.05, 0, Math.PI*2);
    ctx.arc(radius * 0.38, radius * 0.5, radius * 0.05, 0, Math.PI*2);
    ctx.fill();
    // Golden floral trace on body
    ctx.strokeStyle = '#FBBF24';
    ctx.lineWidth = radius * 0.05;
    ctx.beginPath();
    ctx.arc(-radius * 0.3, 0, radius * 0.2, 0, Math.PI, false);
    ctx.stroke();
  } else if (type === 'turkish') {
    // 10. TURKISH - Iznik Tile & Fez
    // Fez hat
    ctx.fillStyle = '#DC2626'; // bright red
    ctx.beginPath();
    ctx.moveTo(radius * 0.1, -radius * 0.8);
    ctx.lineTo(radius * 0.5, -radius * 0.85);
    ctx.lineTo(radius * 0.4, -radius * 1.25);
    ctx.lineTo(radius * 0.15, -radius * 1.22);
    ctx.closePath();
    ctx.fill();
    // Tassel
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(radius * 0.28, -radius * 1.24);
    ctx.quadraticCurveTo(radius * 0.05, -radius * 1.15, -radius * 0.1, -radius * 0.9);
    ctx.stroke();
    // Iznik ceramic floral cobalt curves
    ctx.strokeStyle = '#1D4ED8'; // Cobalt blue
    ctx.lineWidth = radius * 0.05;
    ctx.beginPath();
    ctx.arc(-radius * 0.3, -radius * 0.15, radius * 0.15, 0, Math.PI, true);
    ctx.arc(-radius * 0.1, radius * 0.15, radius * 0.12, 0, Math.PI, false);
    ctx.stroke();
  } else if (type === 'french') {
    // 11. FRENCH - Rococo High Fashion
    // Huge white powdered wig mounds
    ctx.fillStyle = '#F3F4F6';
    ctx.strokeStyle = '#E5E7EB';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(radius * 0.3, -radius * 0.6, radius * 0.28, 0, Math.PI * 2);
    ctx.arc(radius * 0.1, -radius * 0.85, radius * 0.25, 0, Math.PI * 2);
    ctx.arc(radius * 0.4, -radius * 0.9, radius * 0.22, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    // Miniature rose blossom
    ctx.fillStyle = '#EC4899';
    ctx.beginPath();
    ctx.arc(radius * 0.22, -radius * 0.78, radius * 0.08, 0, Math.PI * 2);
    ctx.fill();
  } else if (type === 'scottish') {
    // 12. SCOTTISH - Tartan & Bagpipes
    // Plaid intersecting grid lines on the back
    ctx.strokeStyle = '#DC2626'; // Red stripes
    ctx.lineWidth = 2;
    ctx.beginPath();
    // Horizontal stripes
    ctx.moveTo(-radius * 0.9, -radius * 0.3);
    ctx.lineTo(radius * 0.2, -radius * 0.3);
    ctx.moveTo(-radius * 0.9, radius * 0.3);
    ctx.lineTo(radius * 0.2, radius * 0.3);
    // Vertical stripes
    ctx.moveTo(-radius * 0.5, -radius * 0.6);
    ctx.lineTo(-radius * 0.5, radius * 0.6);
    ctx.moveTo(-radius * 0.1, -radius * 0.6);
    ctx.lineTo(-radius * 0.1, radius * 0.6);
    ctx.stroke();
    // Black thin contrast lines
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-radius * 0.9, 0);
    ctx.lineTo(radius * 0.2, 0);
    ctx.moveTo(-radius * 0.3, -radius * 0.6);
    ctx.lineTo(-radius * 0.3, radius * 0.6);
    ctx.stroke();
  } else if (type === 'brazilian') {
    // 13. BRAZILIAN - Carnival Festival
    // Giant towering feathered crown/crest
    ctx.fillStyle = '#39FF14'; // Bright Lime Feathers
    ctx.beginPath();
    ctx.moveTo(-radius * 0.5, -radius * 0.6);
    ctx.quadraticCurveTo(-radius * 0.9, -radius * 1.5, -radius * 0.7, -radius * 1.6);
    ctx.quadraticCurveTo(-radius * 0.3, -radius * 1.3, -radius * 0.3, -radius * 0.6);
    ctx.fill();
    // Second magenta feather
    ctx.fillStyle = '#FF007F';
    ctx.beginPath();
    ctx.moveTo(-radius * 0.2, -radius * 0.6);
    ctx.quadraticCurveTo(radius * 0.1, -radius * 1.4, radius * 0.3, -radius * 1.4);
    ctx.quadraticCurveTo(radius * 0.1, -radius * 1.0, 0, -radius * 0.6);
    ctx.fill();
  } else if (type === 'korean') {
    // 14. KOREAN - Hanbok Style
    // Traditional Hanbok Ribbon (Otgoreum) tying at the bottom front
    ctx.fillStyle = '#3B82F6'; // Royal blue ribbon
    ctx.beginPath();
    ctx.moveTo(radius * 0.3, radius * 0.3);
    ctx.lineTo(radius * 0.1, radius * 0.95);
    ctx.lineTo(radius * 0.0, radius * 0.9);
    ctx.lineTo(radius * 0.25, radius * 0.3);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#EF4444'; // Red ribbon partner
    ctx.beginPath();
    ctx.moveTo(radius * 0.2, radius * 0.3);
    ctx.lineTo(0, radius * 0.85);
    ctx.lineTo(-radius * 0.08, radius * 0.8);
    ctx.lineTo(radius * 0.15, radius * 0.3);
    ctx.closePath();
    ctx.fill();
  } else if (type === 'native') {
    // 15. NATIVE AMERICAN - Beads & Feathers
    // Headband
    ctx.strokeStyle = '#D97706'; // Tan band
    ctx.lineWidth = radius * 0.08;
    ctx.beginPath();
    ctx.moveTo(radius * 0.2, -radius * 0.75);
    ctx.lineTo(radius * 0.5, -radius * 0.3);
    ctx.stroke();
    // Feathers pointing backward from headband
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.moveTo(radius * 0.25, -radius * 0.7);
    ctx.quadraticCurveTo(-radius * 0.2, -radius * 1.3, -radius * 0.3, -radius * 1.25);
    ctx.quadraticCurveTo(-radius * 0.1, -radius * 0.95, radius * 0.28, -radius * 0.65);
    ctx.fill();
    // Feather black tip
    ctx.fillStyle = '#111827';
    ctx.beginPath();
    ctx.moveTo(-radius * 0.15, -radius * 1.23);
    ctx.lineTo(-radius * 0.3, -radius * 1.25);
    ctx.lineTo(-radius * 0.22, -radius * 1.15);
    ctx.closePath();
    ctx.fill();
  } else if (type === 'italian') {
    // 16. ITALIAN - Venetian Mask & Renaissance
    // Ornate lace mask outline around the eyes
    ctx.fillStyle = '#F59E0B'; // Antique gold mask plate
    ctx.beginPath();
    ctx.arc(radius * 0.6, -radius * 0.18, radius * 0.24, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#111827'; // Dark centers
    ctx.beginPath();
    ctx.arc(radius * 0.65, -radius * 0.18, radius * 0.1, 0, Math.PI * 2);
    ctx.fill();
    // Elegant scrolls
    ctx.strokeStyle = '#F59E0B';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(radius * 0.4, -radius * 0.05);
    ctx.quadraticCurveTo(radius * 0.1, -radius * 0.2, radius * 0.2, -radius * 0.5);
    ctx.stroke();
  }

  ctx.restore();

  ctx.restore();
}

interface Achievement {
  id: string;
  title: string;
  description: string;
  icon: string;
  conditionDesc: string;
}

const ACHIEVEMENTS: Achievement[] = [
  { id: 'first_bite', title: '初尝美味', description: '吞食任意鱼类', icon: '🐟', conditionDesc: '成功吃掉你的第一条鱼' },
  { id: 'growing_strong', title: '渐入佳境', description: '获得 200 分', icon: '📈', conditionDesc: '在游戏中得分达到 200 分' },
  { id: 'ocean_overlord', title: '深海霸王', description: '获得 1000 分', icon: '🦈', conditionDesc: '在游戏中得分达到 1000 分' },
  { id: 'fellowship', title: '追随者俱乐部', description: '获得 3 条或更多跟随鱼', icon: '🐠', conditionDesc: '同时拥有至少 3 条小跟随鱼' },
  { id: 'abyss_finisher', title: '巨兽猎手', description: '吞食深海掠食者 Predator', icon: '🔥', conditionDesc: '击败并吞食一条带红色预警的掠食者鱼' },
  { id: 'rock_crusher', title: '坚甲克星', description: '吞食岩甲巨怪 Tank', icon: '🛡️', conditionDesc: '击败并吞食一条庞大迟缓的铁甲坦克鱼' },
  { id: 'lightning_hunter', title: '闪电猎手', description: '吞食极速猎手 Fast', icon: '⚡', conditionDesc: '击败并吞食一条敏捷迅捷的黄色疾速鱼' },
  { id: 'ghost_chaser', title: '猎逐幽灵', description: '成功吞咽幻影 Ghost 鱼', icon: '👻', conditionDesc: '击败并吞食一条虚无透明的幽灵鱼' },
  { id: 'deep_survivor', title: '深海大幸存', description: '单局游戏存活 60 秒（1 分钟）', icon: '⏳', conditionDesc: '在危机重重的大洋中单局存活满 1 分钟' },
  { id: 'boss_slayer', title: '深海巨兽屠夫', description: '击败任意深海巨大 BOSS（猩红巨齿鲨 / 幽冥巨海蛇）', icon: '🦖', conditionDesc: '成功击杀巨型Boss，展现无敌实力' },
  { id: 'boss_chest_unlocked', title: '海底遗物开辟者', description: '开启击败 Boss 掉落的稀有宝箱', icon: '🎁', conditionDesc: '捡起并开启终极赞助稀有宝箱，获得神级效果' }
];

const FISH_PRESETS = [
  {
    id: 'japanese',
    name: '和风武士鱼',
    subName: 'Samurai & Kimono',
    color: '#3B82F6',
    description: '身披海浪纹样与真红武士兜帽羽织。大洋深处那团燃烧不灭的武士之魂。',
    speed: 6,
    charm: 7,
    power: 5,
    baseRadMultiplier: 1.0,
    baseSpeedMultiplier: 0.08,
  },
  {
    id: 'chinese',
    name: '刺客绣龙鱼',
    subName: 'Chinese Traditional',
    color: '#EF4444',
    description: '身披华美金色祥云刺绣，两根鎏金细须。大洋中高贵且致命的捕食者。',
    speed: 8,
    charm: 5,
    power: 6,
    baseRadMultiplier: 0.95,
    baseSpeedMultiplier: 0.09,
  },
  {
    id: 'indian',
    name: '丝路金砂鱼',
    subName: 'Saree & Henna',
    color: '#8B5CF6',
    description: '额镶璀璨海中红宝石，身披如纱丽般华丽曼丽的的曼陀罗图纹。',
    speed: 5,
    charm: 9,
    power: 4,
    baseRadMultiplier: 1.0,
    baseSpeedMultiplier: 0.075,
  },
  {
    id: 'african',
    name: '部落图腾鱼',
    subName: 'African Textures',
    color: '#D97706',
    description: '身披斑斓的草木染地热纹章。携带着远古非洲大丛林的狂野且旺盛的生命力。',
    speed: 7,
    charm: 4,
    power: 8,
    baseRadMultiplier: 1.1,
    baseSpeedMultiplier: 0.08,
  },
  {
    id: 'victorian',
    name: '绅士齿轮鱼',
    subName: 'Steampunk Elegance',
    color: '#78350F',
    description: '头戴英伦绅士高顶礼帽，眼带单片金丝镜。搭载精密青铜齿轮的蒸汽力作。',
    speed: 5,
    charm: 8,
    power: 6,
    baseRadMultiplier: 1.05,
    baseSpeedMultiplier: 0.08,
  },
  {
    id: 'mexican',
    name: '亡灵花海鱼',
    subName: 'Dia de los Muertos',
    color: '#111827',
    description: '描摹着糖果颅骨的面部彩绘，被粉色万寿菊拥抱。来自亡灵节的斑斓使者。',
    speed: 6,
    charm: 8,
    power: 5,
    baseRadMultiplier: 0.95,
    baseSpeedMultiplier: 0.085,
  },
  {
    id: 'egyptian',
    name: '法老金印鱼',
    subName: 'Pharaoh & Glyphs',
    color: '#FBBF24',
    description: '佩戴蔚蓝与明金相间的神圣法老圣线帽，背负古老金字塔的神圣象形字章。',
    speed: 4,
    charm: 6,
    power: 9,
    baseRadMultiplier: 1.2,
    baseSpeedMultiplier: 0.07,
  },
  {
    id: 'hawaiian',
    name: '风暴图腾鱼',
    subName: 'Polynesian Tattoo',
    color: '#374151',
    description: '太平洋的风暴之子，体表镌刻着象征海洋图腾战神的波里尼西亚几何刺青。',
    speed: 7,
    charm: 5,
    power: 7,
    baseRadMultiplier: 1.0,
    baseSpeedMultiplier: 0.085,
  },
  {
    id: 'russian',
    name: '雪国印花鱼',
    subName: 'Russian Khokhloma',
    color: '#EF4444',
    description: '身裹传统俄罗斯红色头巾，绘有精美的金线红莓花样。带有浓郁的雪国风情。',
    speed: 5,
    charm: 7,
    power: 6,
    baseRadMultiplier: 1.0,
    baseSpeedMultiplier: 0.08,
  },
  {
    id: 'turkish',
    name: '伊兹彩瓷鱼',
    subName: 'Iznik Tile & Fez',
    color: '#0D9488',
    description: '头枕红穗小菲斯帽，满身缀有土耳其奥斯曼陶瓷最骄傲的钴蓝卷草和郁金香。',
    speed: 6,
    charm: 7,
    power: 5,
    baseRadMultiplier: 1.02,
    baseSpeedMultiplier: 0.08,
  },
  {
    id: 'french',
    name: '路易洛可可',
    subName: 'Rococo High-Fashion',
    color: '#FBCFE8',
    description: '优雅佩戴着十八世纪法国巴洛克高攒白发，散发淡淡香气的奢华公爵夫人。',
    speed: 4,
    charm: 10,
    power: 3,
    baseRadMultiplier: 1.15,
    baseSpeedMultiplier: 0.065,
  },
  {
    id: 'scottish',
    name: '苏格兰风笛',
    subName: 'Tartan Plaid',
    color: '#047857',
    description: '身披经典的皇家苏格兰红绿毛呢格子，大洋中回响着昂扬深远的风笛歌声。',
    speed: 6,
    charm: 6,
    power: 7,
    baseRadMultiplier: 1.05,
    baseSpeedMultiplier: 0.075,
  },
  {
    id: 'brazilian',
    name: '狂欢羽翼鱼',
    subName: 'Carnival Festival',
    color: '#EC4899',
    description: '宛如亲临桑巴海岸的里约狂欢节，尾部喷薄着绚烂的荧光绿和亮黄色的孔雀羽冠。',
    speed: 8,
    charm: 8,
    power: 4,
    baseRadMultiplier: 0.9,
    baseSpeedMultiplier: 0.095,
  },
  {
    id: 'korean',
    name: '裙绢彩绘鱼',
    subName: 'Hanbok Style',
    color: '#F472B6',
    description: '随波飘逸着华美仕女韩服的粉蓝绸缎结，优雅端庄，令人一见难忘。',
    speed: 5,
    charm: 8,
    power: 4,
    baseRadMultiplier: 1.0,
    baseSpeedMultiplier: 0.075,
  },
  {
    id: 'native',
    name: '猎风羽贝鱼',
    subName: 'Beads & Feathers',
    color: '#B45309',
    description: '头上缠绕图腾念珠带，一根印第安白飞鹰雕羽飘动在额梢。天空与深海的猎手。',
    speed: 7,
    charm: 6,
    power: 6,
    baseRadMultiplier: 1.0,
    baseSpeedMultiplier: 0.085,
  },
  {
    id: 'italian',
    name: '威尼斯面具',
    subName: 'Venetian Mask',
    color: '#6D28D9',
    description: '佩戴着威尼斯狂欢节极尽奢华的鎏金蕾丝半面假面，神秘莫测而戏剧感拉满。',
    speed: 6,
    charm: 9,
    power: 5,
    baseRadMultiplier: 1.03,
    baseSpeedMultiplier: 0.08,
  }
];

function FishPreview({ color, selectedFishId, isFacingLeft }: { color: string; selectedFishId: string; isFacingLeft: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frameRef = useRef(0);

  useEffect(() => {
    let animId: number;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const render = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      frameRef.current++;
      
      // Draw subtle circular background wave
      ctx.save();
      ctx.beginPath();
      ctx.arc(canvas.width / 2, canvas.height / 2, 45 + Math.sin(frameRef.current * 0.05) * 4, 0, Math.PI * 2);
      const gradient = ctx.createRadialGradient(canvas.width / 2, canvas.height / 2, 10, canvas.width / 2, canvas.height / 2, 60);
      gradient.addColorStop(0, 'rgba(255, 255, 255, 0.12)');
      gradient.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = gradient;
      ctx.fill();
      ctx.restore();

      // Swim preview
      drawFish(
        ctx,
        canvas.width / 2,
        canvas.height / 2 + Math.sin(frameRef.current * 0.04) * 3, // natural hover drift
        24, // radius
        color,
        isFacingLeft,
        true, // isPlayer
        0, // mouthOpen
        selectedFishId,
        frameRef.current,
        null
      );
      animId = requestAnimationFrame(render);
    };

    render();
    return () => cancelAnimationFrame(animId);
  }, [color, selectedFishId, isFacingLeft]);

  return (
    <canvas 
      ref={canvasRef} 
      width={185} 
      height={145} 
      className="w-[185px] h-[145px] drop-shadow-[0_8px_16px_rgba(0,0,0,0.4)]" 
    />
  );
}

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [uiState, setUiState] = useState<'start' | 'playing' | 'gameover'>('start');
  const [score, setScore] = useState(0);
  const [highScore, setHighScore] = useState(0);
  const [selectedFishId, setSelectedFishId] = useState<string>('japanese');
  const [useCameraControl, setUseCameraControl] = useState(false);
  const [isCameraLoading, setIsCameraLoading] = useState(false);
  const [isModelReady, setIsModelReady] = useState(false);
  const [isMusicEnabled, setIsMusicEnabled] = useState(true);

  const [unlockedAchievements, setUnlockedAchievements] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('fishGameAchievements');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const [showAchievementsModal, setShowAchievementsModal] = useState(false);
  const [showCharacterModal, setShowCharacterModal] = useState(false);
  const [activeToasts, setActiveToasts] = useState<Array<{ id: number; title: string; description: string; icon: string }>>([]);
  const [rebornMessage, setRebornMessage] = useState<string | null>(null);

  // Ad and revive system states
  const [adRevenue, setAdRevenue] = useState<number>(() => {
    try {
      const saved = localStorage.getItem('fishAdRevenue');
      return saved ? parseFloat(saved) : 0;
    } catch {
      return 0;
    }
  });
  const [showAdModal, setShowAdModal] = useState(false);
  const [adCountdown, setAdCountdown] = useState(5);
  const [revivesUsedThisGame, setRevivesUsedThisGame] = useState(0);
  const [playableClicks, setPlayableClicks] = useState(0);

  // Boss level states
  const [bossHp, setBossHp] = useState<number | null>(null);
  const [bossMaxHp, setBossMaxHp] = useState<number>(120);
  const [bossName, setBossName] = useState<string | null>(null);
  const [bossCountdown, setBossCountdown] = useState<number>(180);

  const [showLeaderboardModal, setShowLeaderboardModal] = useState(false);
  const [leaderboard, setLeaderboard] = useState<any[]>([]);
  const [isLoadingLeaderboard, setIsLoadingLeaderboard] = useState(false);
  const [isSubmittingScore, setIsSubmittingScore] = useState(false);
  const [scoreSubmitted, setScoreSubmitted] = useState(false);
  const [submitName, setSubmitName] = useState(() => {
    return localStorage.getItem('fishGameSubmitName') || '公海掠食者';
  });

  const toggleMusic = () => {
    const nextVal = !isMusicEnabled;
    setIsMusicEnabled(nextVal);
    if (nextVal) {
      initAudio();
      startBackgroundMusic();
    } else {
      stopBackgroundMusic();
    }
  };

  // Ad and Revive Handler methods
  const handleWatchAdToRevive = () => {
    setAdCountdown(5);
    setPlayableClicks(0);
    setShowAdModal(true);
  };

  useEffect(() => {
    let timer: any;
    if (showAdModal && adCountdown > 0) {
      timer = setTimeout(() => {
        setAdCountdown(prev => prev - 1);
      }, 1000);
    }
    return () => clearTimeout(timer);
  }, [showAdModal, adCountdown]);

  const completeAdAndRevive = () => {
    setShowAdModal(false);
    setRevivesUsedThisGame(prev => prev + 1);

    // Give a simulated sponsor reward between ¥0.50 and ¥1.25 per watch
    const reward = parseFloat((0.50 + Math.random() * 0.75).toFixed(2));
    const newRevenue = parseFloat((adRevenue + reward).toFixed(2));
    setAdRevenue(newRevenue);
    localStorage.setItem('fishAdRevenue', newRevenue.toString());

    // Revive the player with a safe temporary shield
    const canvas = canvasRef.current;
    const width = canvas ? canvas.width : window.innerWidth;
    const height = canvas ? canvas.height : window.innerHeight;

    let playerColor = '#FF9800';
    let baseRadius = INITIAL_PLAYER_RADIUS;
    let speedMult = 0.08;

    const preset = FISH_PRESETS.find(f => f.id === selectedFishId);
    if (preset) {
      playerColor = preset.color;
      baseRadius = Math.round(INITIAL_PLAYER_RADIUS * preset.baseRadMultiplier);
      speedMult = preset.baseSpeedMultiplier;
    }

    gameStateRef.current = {
      ...gameStateRef.current,
      player: { 
        x: width / 2, 
        y: height / 2, 
        radius: baseRadius, 
        color: playerColor, 
        isFacingLeft: false, 
        mouthOpen: 0, 
        speedMultiplier: speedMult 
      },
      activePowerUps: { 
        ...gameStateRef.current.activePowerUps,
        shield: 180 // 3 seconds shield!
      },
      status: 'playing',
    };

    setScoreSubmitted(false);
    setUiState('playing');

    // Trigger toast notification
    setRebornMessage(`📺 广告播放完毕！收益 +¥${reward}，重生保护罩已启动！`);
    setTimeout(() => {
      setRebornMessage(null);
    }, 3500);

    const toastId = Math.random();
    setActiveToasts(toasts => [...toasts, {
      id: toastId,
      title: '📺 广告赞助复活！',
      description: `恭喜获得无敌新生！今日广告累积收益 +¥${reward}。`,
      icon: '💰'
    }]);
    setTimeout(() => {
      setActiveToasts(toasts => toasts.filter(t => t.id !== toastId));
    }, 4000);
  };

  const spawnBoss = useCallback((type?: 'serpent' | 'shark') => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const state = gameStateRef.current;
    
    // Check if there's already a boss
    if (state.enemies.some(e => e.isBoss)) return;

    const bossType = type || (Math.random() < 0.5 ? 'serpent' : 'shark');
    const name = bossType === 'serpent' ? '🐍 幽冥巨海蛇' : '🦈 猩红巨齿鲨';
    const color = bossType === 'serpent' ? '#10B981' : '#E11D48';
    
    // Spawn at a screen border
    const isLeft = Math.random() > 0.5;
    const startX = isLeft ? -200 : canvas.width + 200;
    const startY = canvas.height * (0.3 + Math.random() * 0.4);
    
    const newBoss: Entity = {
      id: 9999 + Math.random(),
      x: startX,
      y: startY,
      radius: 130, // huge!
      vx: isLeft ? 1.5 : -1.5,
      vy: 0,
      baseVy: 0,
      color: color,
      isFacingLeft: !isLeft,
      type: 'boss',
      mouthOpen: 0,
      isBoss: true,
      bossType: bossType,
      bossName: name,
      hp: 120, // 120 HP (3 bites to defeat at 40 damage each)
      maxHp: 120,
    };
    
    state.enemies.push(newBoss);
    state.nextBossSpawnTime = Date.now() + 180 * 1000; // Reset countdown
    
    // Play alert sound & show dramatic reborn toast / screen-size warning!
    playGrowSound();
    setRebornMessage(`🚨 警报！巨型BOSS【${name}】已降临深海，快吃小鱼变大击败它！`);
    setTimeout(() => {
      setRebornMessage(null);
    }, 4500);

    const toastId = Math.random();
    setActiveToasts(toasts => [...toasts, {
      id: toastId,
      title: '🚨 深海巨兽降临！',
      description: `【${name}】在海域出没！玩家半径需要长到足够大才能咬伤并击败它！`,
      icon: '🚨'
    }]);
    setTimeout(() => {
      setActiveToasts(toasts => toasts.filter(t => t.id !== toastId));
    }, 5000);
  }, []);

  const fetchLeaderboard = useCallback(async () => {
    setIsLoadingLeaderboard(true);
    try {
      const records = await getLeaderboard(50);
      setLeaderboard(records);
    } catch (err) {
      console.error("加载排行榜失败:", err);
    } finally {
      setIsLoadingLeaderboard(false);
    }
  }, []);

  useEffect(() => {
    ensureSignedIn();
  }, []);

  useEffect(() => {
    if (showLeaderboardModal) {
      fetchLeaderboard();
    }
  }, [showLeaderboardModal, fetchLeaderboard]);

  const playAchievementSound = () => {
    if (!audioCtx) return;
    try {
      const now = audioCtx.currentTime;
      const osc1 = audioCtx.createOscillator();
      const gainNode1 = audioCtx.createGain();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(523.25, now);
      osc1.frequency.exponentialRampToValueAtTime(783.99, now + 0.15);
      gainNode1.gain.setValueAtTime(0.08, now);
      gainNode1.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
      osc1.connect(gainNode1);
      gainNode1.connect(audioCtx.destination);
      osc1.start();
      osc1.stop(now + 0.3);
      
      setTimeout(() => {
        try {
          if (!audioCtx) return;
          const now2 = audioCtx.currentTime;
          const osc2 = audioCtx.createOscillator();
          const gainNode2 = audioCtx.createGain();
          osc2.type = 'sine';
          osc2.frequency.setValueAtTime(659.25, now2);
          osc2.frequency.exponentialRampToValueAtTime(1046.50, now2 + 0.2);
          gainNode2.gain.setValueAtTime(0.06, now2);
          gainNode2.gain.exponentialRampToValueAtTime(0.001, now2 + 0.4);
          osc2.connect(gainNode2);
          gainNode2.connect(audioCtx.destination);
          osc2.start();
          osc2.stop(now2 + 0.4);
        } catch (e) {}
      }, 120);
    } catch (e) {}
  };

  const triggerAchievementUnlock = useCallback((id: string) => {
    setUnlockedAchievements(prev => {
      if (prev.includes(id)) return prev;
      const next = [...prev, id];
      localStorage.setItem('fishGameAchievements', JSON.stringify(next));
      
      playAchievementSound();
      
      const achiev = ACHIEVEMENTS.find(a => a.id === id);
      if (achiev) {
        const toastId = Date.now() + Math.random();
        setActiveToasts(toasts => [...toasts, { id: toastId, title: achiev.title, description: achiev.description, icon: achiev.icon }]);
        setTimeout(() => {
          setActiveToasts(toasts => toasts.filter(t => t.id !== toastId));
        }, 4000);
      }
      return next;
    });
  }, []);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const faceLandmarkerRef = useRef<FaceLandmarker | null>(null);

  const gameStateRef = useRef({
    player: { x: window.innerWidth / 2, y: window.innerHeight / 2, radius: INITIAL_PLAYER_RADIUS, color: '#FF9800', isFacingLeft: false, mouthOpen: 0, speedMultiplier: 0.08 },
    enemies: [] as Entity[],
    bubbles: [] as Bubble[],
    powerUps: [] as PowerUp[],
    powerUpEffects: [] as PowerUpEffect[],
    followers: [] as Follower[],
    activePowerUps: { speed: 0, shield: 0, magnet: 0, follower: 0 },
    score: 0,
    frameCount: 0,
    status: 'start' as 'start' | 'playing' | 'gameover',
    mouseX: window.innerWidth / 2,
    mouseY: window.innerHeight / 2,
    noseX: 0,
    noseY: 0,
    fishEatenCount: 0,
    startTime: 0,
    nextBossSpawnTime: 0,
  });

  const requestRef = useRef<number>();

  useEffect(() => {
    const initializeFaceLandmarker = async () => {
      try {
        const cdnWasmPath = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.34/wasm";
        const cdnModelPath = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
        const localWasmPath = `${window.location.origin}/wasm`;
        const localModelPath = `${window.location.origin}/face_landmarker.task`;

        let filesetResolver;
        let loaded = false;

        // Try load option 1: CDN WASM + CDN Model (Best & most reliable)
        try {
          console.log("Attempting to load face landmarker via Google CDN...");
          filesetResolver = await FilesetResolver.forVisionTasks(cdnWasmPath);
          faceLandmarkerRef.current = await FaceLandmarker.createFromOptions(filesetResolver, {
            baseOptions: {
              modelAssetPath: cdnModelPath,
              delegate: "GPU"
            },
            runningMode: "VIDEO",
            numFaces: 1
          });
          loaded = true;
          console.log("Loaded successfully via CDN!");
        } catch (cdnErr) {
          console.warn("CDN setup failed, trying fallback combination...", cdnErr);
        }

        // Try load option 2: Local WASM + CDN Model
        if (!loaded) {
          try {
            console.log("Attempting to load: Local WASM + CDN Model...");
            filesetResolver = await FilesetResolver.forVisionTasks(localWasmPath);
            faceLandmarkerRef.current = await FaceLandmarker.createFromOptions(filesetResolver, {
              baseOptions: {
                modelAssetPath: cdnModelPath,
                delegate: "GPU"
              },
              runningMode: "VIDEO",
              numFaces: 1
            });
            loaded = true;
            console.log("Loaded successfully via Local WASM + CDN Model!");
          } catch (localWasmErr) {
            console.warn("Local WASM + CDN Model failed...", localWasmErr);
          }
        }

        // Try load option 3: Local WASM + Local Model (Last resort)
        if (!loaded) {
          try {
            console.log("Attempting to load: Local WASM + Local Model...");
            filesetResolver = await FilesetResolver.forVisionTasks(localWasmPath);
            faceLandmarkerRef.current = await FaceLandmarker.createFromOptions(filesetResolver, {
              baseOptions: {
                modelAssetPath: localModelPath,
                delegate: "GPU"
              },
              runningMode: "VIDEO",
              numFaces: 1
            });
            loaded = true;
            console.log("Loaded successfully via full local fallback!");
          } catch (localErr) {
            console.error("All face landmarker fallback options failed!", localErr);
            throw new Error("Could not initialize face landmarker: " + localErr);
          }
        }

        setIsModelReady(true);
        console.log("FaceLandmarker initialized successfully!");
      } catch (e) {
        console.error("面部模型加载失败:", e);
      }
    };
    initializeFaceLandmarker();
  }, []);

  const toggleCamera = async () => {
    if (useCameraControl) {
      setUseCameraControl(false);
      if (videoRef.current && videoRef.current.srcObject) {
        const stream = videoRef.current.srcObject as MediaStream;
        stream.getTracks().forEach(track => track.stop());
        videoRef.current.srcObject = null;
      }
      return;
    }

    if (!isModelReady) {
      alert("面部追踪模型还在加载中，请稍后再试。");
      return;
    }

    setIsCameraLoading(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ 
        video: { width: 640, height: 480 } 
      });
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.onloadedmetadata = () => {
          videoRef.current?.play();
          setUseCameraControl(true);
          setIsCameraLoading(false);
        };
      }
    } catch (e) {
      console.error("Camera access denied:", e);
      alert("无法访问摄像头，请检查权限。");
      setIsCameraLoading(false);
    }
  };

  useEffect(() => {
    let lastVideoTime = -1;
    let animId: number;

    const predict = () => {
      if (useCameraControl && faceLandmarkerRef.current && videoRef.current && videoRef.current.readyState >= 2) {
        const startTimeMs = performance.now();
        if (videoRef.current.currentTime !== lastVideoTime) {
          lastVideoTime = videoRef.current.currentTime;
          const detections = faceLandmarkerRef.current.detectForVideo(videoRef.current, startTimeMs);
          
          if (detections.faceLandmarks && detections.faceLandmarks.length > 0) {
            const landmarks = detections.faceLandmarks[0];
            const eyeCenter = landmarks[168]; // 两眼中心（鼻梁上部）
            const upperLip = landmarks[13]; // 上唇内缘
            const lowerLip = landmarks[14]; // 下唇内缘
            const forehead = landmarks[10]; // 额头顶端
            const chin = landmarks[152]; // 下巴底端

            const canvas = canvasRef.current;
            if (canvas) {
              // 镜像处理 X 轴，使用两眼中心控制移动
              gameStateRef.current.noseX = (1 - eyeCenter.x) * canvas.width;
              gameStateRef.current.noseY = eyeCenter.y * canvas.height;
              gameStateRef.current.mouseX = gameStateRef.current.noseX;
              gameStateRef.current.mouseY = gameStateRef.current.noseY;

              // 依然保留张嘴控制小鱼张嘴的有趣功能
              const mouthDist = Math.hypot(upperLip.x - lowerLip.x, upperLip.y - lowerLip.y);
              const faceHeight = Math.hypot(forehead.x - chin.x, forehead.y - chin.y);
              const openRatio = (mouthDist / faceHeight) * 5; 
              
              gameStateRef.current.player.mouthOpen = Math.min(1, Math.max(0, openRatio - 0.05));
            }
          }
        }
      }
      if (useCameraControl) {
        animId = requestAnimationFrame(predict);
      }
    };
    
    if (useCameraControl) {
      predict();
    }
    return () => cancelAnimationFrame(animId);
  }, [useCameraControl, isModelReady]);

  useEffect(() => {
    const saved = localStorage.getItem('fishGameHighScore');
    if (saved) setHighScore(parseInt(saved, 10));

    const handleResize = () => {
      if (canvasRef.current) {
        canvasRef.current.width = window.innerWidth;
        canvasRef.current.height = window.innerHeight;
      }
    };
    window.addEventListener('resize', handleResize);
    handleResize();
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const startGame = () => {
    initAudio();
    startAmbientSound();
    if (isMusicEnabled) {
      startBackgroundMusic();
    }
    const canvas = canvasRef.current;
    const width = canvas ? canvas.width : window.innerWidth;
    const height = canvas ? canvas.height : window.innerHeight;

    let playerColor = '#FF9800';
    let baseRadius = INITIAL_PLAYER_RADIUS;
    let speedMult = 0.08;

    const preset = FISH_PRESETS.find(f => f.id === selectedFishId);
    if (preset) {
      playerColor = preset.color;
      baseRadius = Math.round(INITIAL_PLAYER_RADIUS * preset.baseRadMultiplier);
      speedMult = preset.baseSpeedMultiplier;
    }

    gameStateRef.current = {
      ...gameStateRef.current,
      player: { x: width / 2, y: height / 2, radius: baseRadius, color: playerColor, isFacingLeft: false, mouthOpen: 0, speedMultiplier: speedMult },
      enemies: [],
      powerUps: [],
      powerUpEffects: [],
      followers: [],
      activePowerUps: { speed: 0, shield: 0, magnet: 0, follower: 0 },
      score: 0,
      status: 'playing',
      mouseX: width / 2,
      mouseY: height / 2,
      fishEatenCount: 0,
      startTime: Date.now(),
      nextBossSpawnTime: Date.now() + 180 * 1000,
    };
    setBossHp(null);
    setBossName(null);
    setBossCountdown(180);
    setScore(0);
    setScoreSubmitted(false);
    setRevivesUsedThisGame(0);
    setUiState('playing');
  };

  const loop = useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    const state = gameStateRef.current;
    state.frameCount++;
    
    if (state.status === 'playing') {
      // Sync Boss React states
      if (state.frameCount % 10 === 0) {
        const activeBossObj = state.enemies.find(e => e.isBoss);
        if (activeBossObj) {
          setBossHp(activeBossObj.hp ?? null);
          setBossMaxHp(activeBossObj.maxHp ?? 120);
          setBossName(activeBossObj.bossName ?? null);
        } else {
          setBossHp(null);
          setBossName(null);
        }
        
        const nowMs = Date.now();
        const countdownSec = Math.max(0, Math.floor((state.nextBossSpawnTime - nowMs) / 1000));
        setBossCountdown(countdownSec);
      }

      // Periodic achievements checking
      if (state.frameCount % 20 === 0) {
        if (state.score >= 200) {
          triggerAchievementUnlock('growing_strong');
        }
        if (state.score >= 1000) {
          triggerAchievementUnlock('ocean_overlord');
        }
        if (state.followers && state.followers.length >= 3) {
          triggerAchievementUnlock('fellowship');
        }
        if (state.startTime > 0) {
          const elapsed = Math.floor((Date.now() - state.startTime) / 1000);
          if (elapsed >= 60) {
            triggerAchievementUnlock('deep_survivor');
          }
        }
      }

      // Update power-up durations
      ['speed', 'shield', 'magnet'].forEach((type) => {
        const t = type as PowerUpType;
        if (state.activePowerUps[t] > 0) {
          state.activePowerUps[t]--;
          if (state.activePowerUps[t] === 0) {
            playPowerUpExpireSound();
            state.powerUpEffects.push({
              id: Math.random(),
              x: state.player.x,
              y: state.player.y,
              radius: state.player.radius,
              type: t,
              life: 30,
              maxLife: 30
            });
          }
        }
      });

      // Player movement
      const dx = state.mouseX - state.player.x;
      const dy = state.mouseY - state.player.y;
      const baseSpeed = state.player.speedMultiplier || 0.08;
      const speedMultiplier = state.activePowerUps.speed > 0 ? baseSpeed * 2.0 : baseSpeed;
      state.player.x += dx * speedMultiplier;
      state.player.y += dy * speedMultiplier;

      if (dx > 0) state.player.isFacingLeft = false;
      else if (dx < 0) state.player.isFacingLeft = true;

      state.player.x = Math.max(state.player.radius, Math.min(canvas.width - state.player.radius, state.player.x));
      state.player.y = Math.max(state.player.radius, Math.min(canvas.height - state.player.radius, state.player.y));

      // Boss spawning control
      const currentTime = Date.now();
      if (!state.nextBossSpawnTime) {
        state.nextBossSpawnTime = currentTime + 180 * 1000;
      }
      if (currentTime >= state.nextBossSpawnTime) {
        spawnBoss();
      }

      // Spawn enemies
      const difficultyMultiplier = 1 + Math.log(1 + state.score / 450) * 0.4;
      const spawnRate = Math.max(20, Math.floor(65 / difficultyMultiplier));
      
      // Keep total active enemies in check to avoid excessive screen crowding
      const tooManyEnemies = state.enemies.length >= 28;

      if (!tooManyEnemies && state.frameCount % spawnRate === 0) {
        const isLeft = Math.random() > 0.5;
        const y = Math.random() * canvas.height;
        
        const randType = Math.random();
        let type: 'normal' | 'fast' | 'wavy' | 'tank' | 'ghost' | 'schooling' | 'predator' = 'normal';
        let sizeMultiplier = 1;
        let speedMultiplier = 1;
        let color = `hsl(${Math.random() * 360}, 80%, 60%)`;
        let count = 1;

        if (randType < 0.32) {
          type = 'normal';
          sizeMultiplier = Math.random() < 0.75 ? Math.random() * 0.5 + 0.25 : Math.random() * 0.8 + 1.1; // 75% small, 25% large
        } else if (randType < 0.47) {
          type = 'fast';
          sizeMultiplier = Math.random() * 0.3 + 0.25; // fast fish are always small
          speedMultiplier = 1.7;
          color = `hsl(${Math.random() * 60 + 180}, 90%, 70%)`;
        } else if (randType < 0.60) {
          type = 'wavy';
          sizeMultiplier = Math.random() * 0.5 + 0.35; // mostly small-medium wavy fish
          speedMultiplier = 1.0;
          color = `hsl(${Math.random() * 60 + 280}, 80%, 60%)`;
        } else if (randType < 0.70) {
          type = 'tank';
          sizeMultiplier = Math.random() * 1.4 + 1.1; // manageable giant fish (1.1x to 2.5x player radius)
          speedMultiplier = 0.45;
          color = `hsl(${Math.random() * 40}, 70%, 40%)`;
        } else if (randType < 0.80) {
          type = 'ghost';
          sizeMultiplier = Math.random() * 0.6 + 0.35; // manageable translucent phantom fish
          speedMultiplier = 0.8;
          color = `hsl(${Math.random() * 360}, 0%, 80%)`;
        } else if (randType < 0.90) {
          type = 'schooling';
          sizeMultiplier = Math.random() * 0.22 + 0.12; // super tiny schooling target fish
          speedMultiplier = 1.15;
          color = `hsl(${Math.random() * 60 + 200}, 80%, 60%)`;
          count = Math.floor(Math.random() * 3) + 3;
        } else {
          type = 'predator';
          sizeMultiplier = Math.random() * 1.0 + 0.75; // aggressive hunter size (0.75x to 1.75x)
          speedMultiplier = 1.1;
          color = `hsl(0, 90%, 40%)`;
        }
          
        // Apply difficulty scaling targets defensively
        if (type === 'tank' || type === 'predator') {
          // Bosses can become slightly larger up to a maximum clamp to prevent full screen blocking
          sizeMultiplier *= (1 + (difficultyMultiplier - 1) * 0.08);
          sizeMultiplier = Math.min(2.5, sizeMultiplier);
        } else {
          // Edible species do NOT expand relatively with difficulty, ensuring solid food supply
          sizeMultiplier *= (1 + (difficultyMultiplier - 1) * 0.015);
        }
        
        speedMultiplier *= (1 + (difficultyMultiplier - 1) * 0.05);
          
        const radius = Math.max(8, state.player.radius * sizeMultiplier);
        const speed = (Math.random() * 0.8 + 0.6) * (20 / Math.max(10, radius)) * speedMultiplier; 
        
        const parentRow = Math.floor(Math.random() * 8); // 0-7 for standard species
        const styleRoll = Math.random();
        let spritesheetRow = parentRow;
        let spritesheetStyle: 'normal' | 'emperor' | 'scholar' | 'puffer' | 'mystic' = 'normal';

        if (type === 'tank') {
          spritesheetRow = 8;
          spritesheetStyle = 'puffer';
        } else if (type === 'predator') {
          spritesheetRow = 9;
          spritesheetStyle = 'mystic';
        } else {
          if (styleRoll < 0.12) {
            spritesheetStyle = 'emperor';
          } else if (styleRoll < 0.24) {
            spritesheetStyle = 'scholar';
          } else if (styleRoll < 0.34) {
            spritesheetStyle = 'puffer';
            spritesheetRow = 8;
          }
        }

        for (let c = 0; c < count; c++) {
          const offsetX = count > 1 ? (Math.random() - 0.5) * radius * 4 : 0;
          const offsetY = count > 1 ? (Math.random() - 0.5) * radius * 4 : 0;
          state.enemies.push({
            id: Math.random(),
            x: (isLeft ? -radius * 2 : canvas.width + radius * 2) + offsetX,
            y: y + offsetY,
            radius,
            vx: isLeft ? speed : -speed,
            vy: (Math.random() - 0.5) * 0.5,
            baseVy: 0,
            color,
            isFacingLeft: !isLeft,
            type,
            mouthOpen: 0,
            spritesheetRow,
            spritesheetStyle
          });
        }
      }

      // Spawn power-ups
      if (state.frameCount % 400 === 0) {
        const types: PowerUpType[] = ['speed', 'shield', 'magnet', 'follower'];
        const type = types[Math.floor(Math.random() * types.length)];
        state.powerUps.push({
          id: Math.random(),
          x: Math.random() * canvas.width,
          y: -20,
          radius: 15,
          type,
          vy: Math.random() * 1 + 1
        });
      }

      // Update power-ups
      for (let i = state.powerUps.length - 1; i >= 0; i--) {
        const pu = state.powerUps[i];
        pu.y += pu.vy;
        
        const dist = Math.hypot(state.player.x - pu.x, state.player.y - pu.y);
        if (dist < state.player.radius + pu.radius) {
          if (pu.type === 'follower') {
            state.followers.push({
              id: Math.random(),
              x: state.player.x - 30 * (state.player.isFacingLeft ? -1 : 1),
              y: state.player.y + (Math.random() - 0.5) * 40,
              radius: 12,
              color: `hsl(${Math.random() * 320 + 20}, 95%, 65%)`,
              isFacingLeft: state.player.isFacingLeft,
              mouthOpen: 0,
              speed: 4.8
            });
            playGrowSound();
          } else if (pu.type === 'chest') {
            // Collected a rare treasure chest!
            state.score += 500;
            setScore(state.score);
            
            // Activate all standard powerups for 10 seconds!
            state.activePowerUps.speed = 600;
            state.activePowerUps.shield = 600;
            state.activePowerUps.magnet = 600;

            // Spawn 3 followers as extra lives!
            for (let f = 0; f < 3; f++) {
              state.followers.push({
                id: Math.random(),
                x: state.player.x - (30 + f * 15) * (state.player.isFacingLeft ? -1 : 1),
                y: state.player.y + (Math.random() - 0.5) * 40,
                radius: 12,
                color: f === 0 ? '#10B981' : f === 1 ? '#06B6D4' : '#F59E0B',
                isFacingLeft: state.player.isFacingLeft,
                mouthOpen: 0,
                speed: 4.8
              });
            }

            playGrowSound();
            triggerAchievementUnlock('boss_chest_unlocked');

            setRebornMessage("🎁 开启稀有宝箱！分数 +500！荣获终极全满Buff与 3 条小鱼副命！");
            setTimeout(() => {
              setRebornMessage(null);
            }, 4500);

            // Add toast
            const toastId = Math.random();
            setActiveToasts(toasts => [...toasts, {
              id: toastId,
              title: '🎁 稀有神级宝箱开启！',
              description: '开启黄金宝箱！积分+500，全属性能量爆发，召唤3条小鱼替身！',
              icon: '👑'
            }]);
            setTimeout(() => {
              setActiveToasts(toasts => toasts.filter(t => t.id !== toastId));
            }, 5000);
          } else {
            state.activePowerUps[pu.type] = 600; // 10 seconds duration
          }
          playPowerUpSound();
          state.powerUpEffects.push({
            id: Math.random(),
            x: state.player.x,
            y: state.player.y,
            radius: state.player.radius,
            type: pu.type,
            life: 30,
            maxLife: 30
          });
          state.powerUps.splice(i, 1);
        } else if (pu.y > canvas.height + pu.radius) {
          state.powerUps.splice(i, 1);
        }
      }

      // Update power-up effects
      for (let i = state.powerUpEffects.length - 1; i >= 0; i--) {
        const effect = state.powerUpEffects[i];
        effect.life--;
        effect.radius += 2;
        if (effect.life <= 0) {
          state.powerUpEffects.splice(i, 1);
        }
      }

      // Update followers (AI positioning, ONLY follows player, eats small fish on contact, and can be eaten by larger fish)
      if (state.followers) {
        for (let fIdx = state.followers.length - 1; fIdx >= 0; fIdx--) {
          const follower = state.followers[fIdx];
          
          // 1. Select movement target (always the player or preceding follower in the chain)
          const leader = fIdx === 0 ? state.player : state.followers[fIdx - 1];
          const offset = leader.isFacingLeft ? 45 : -45;
          const targetX = leader.x + offset;
          const targetY = leader.y + Math.sin(state.frameCount * 0.05 + fIdx) * 15;
          
          // 2. Move follower strictly towards target
          const dx = targetX - follower.x;
          const dy = targetY - follower.y;
          const distToTarget = Math.hypot(dx, dy);
          
          if (distToTarget > 6) {
            follower.x += (dx / distToTarget) * follower.speed;
            follower.y += (dy / distToTarget) * follower.speed;
            follower.isFacingLeft = dx < 0;
          }
          
          follower.x = Math.max(follower.radius, Math.min(canvas.width - follower.radius, follower.x));
          follower.y = Math.max(follower.radius, Math.min(canvas.height - follower.radius, follower.y));
          
          // Mouth animation (open when near a small fish)
          let nearSmallFish = false;
          
          // 3. Collision with smaller enemy fish (Eating on direct contact)
          for (let eIdx = state.enemies.length - 1; eIdx >= 0; eIdx--) {
            const enemy = state.enemies[eIdx];
            if (enemy.radius < follower.radius && enemy.type !== 'ghost') {
              const d = Math.hypot(enemy.x - follower.x, enemy.y - follower.y);
              if (d < 80) {
                nearSmallFish = true;
              }
              if (d < (follower.radius + enemy.radius) * 0.9) {
                state.enemies.splice(eIdx, 1);
                state.score += Math.floor(enemy.radius);
                setScore(state.score);
                
                // Grow slightly up to max of 45 radius
                const growth = enemy.radius * 0.08;
                follower.radius = Math.min(45, follower.radius + growth);
                
                playEatSound();
                
                state.powerUpEffects.push({
                  id: Math.random(),
                  x: follower.x,
                  y: follower.y,
                  radius: follower.radius,
                  type: 'magnet',
                  life: 15,
                  maxLife: 15
                });
              }
            }
          }
          
          if (nearSmallFish) {
            follower.mouthOpen = Math.min(1, follower.mouthOpen + 0.15);
          } else {
            follower.mouthOpen = Math.max(0, follower.mouthOpen - 0.1);
          }
          
          // 4. Collision with larger enemy fish (Being Eaten!)
          let isEaten = false;
          for (let eIdx = state.enemies.length - 1; eIdx >= 0; eIdx--) {
            const enemy = state.enemies[eIdx];
            if (enemy.radius > follower.radius) {
              const distWithEnemy = Math.hypot(follower.x - enemy.x, follower.y - enemy.y);
              if (distWithEnemy < (follower.radius + enemy.radius) * 0.8) {
                playPowerUpExpireSound();
                
                for (let k = 0; k < 15; k++) {
                  state.bubbles.push({
                    x: follower.x + (Math.random() - 0.5) * follower.radius * 2,
                    y: follower.y + (Math.random() - 0.5) * follower.radius * 2,
                    radius: Math.random() * 5 + 3,
                    speed: Math.random() * 3 + 2
                  });
                }
                
                enemy.radius = Math.min(200, enemy.radius + follower.radius * 0.1);
                enemy.mouthOpen = 1;
                state.followers.splice(fIdx, 1);
                isEaten = true;
                break;
              }
            }
          }
          
          if (isEaten) continue;
        }
      }

      // Update enemies
      if (!useCameraControl) {
        state.player.mouthOpen = Math.max(0, state.player.mouthOpen - 0.1);
      }

      state.enemies.forEach(enemy => {
        const initialX = enemy.x;
        if (enemy.isBoss) {
          // Boss-specific movement AI
          const angleToPlayer = Math.atan2(state.player.y - enemy.y, state.player.x - enemy.x);
          
          if (enemy.bossType === 'shark') {
            const isDashing = (state.frameCount % 200) > 140; // dash towards player periodically
            const speed = isDashing ? 4.5 : 1.3;
            enemy.vx += (Math.cos(angleToPlayer) * speed - enemy.vx) * 0.04;
            enemy.vy += (Math.sin(angleToPlayer) * speed - enemy.vy) * 0.04;
          } else {
            // Serpent slither movement
            const targetVx = Math.cos(angleToPlayer) * 1.5;
            const slitherY = Math.sin(state.frameCount * 0.08) * 3.5;
            enemy.vx += (targetVx - enemy.vx) * 0.03;
            enemy.vy += (Math.sin(angleToPlayer) * 1.5 + slitherY - enemy.vy) * 0.03;
          }
          
          enemy.x += enemy.vx;
          enemy.y += enemy.vy;
          
          // Clamp inside borders smoothly
          const margin = enemy.radius;
          if (enemy.x > -margin && enemy.x < canvas.width + margin) {
            enemy.x = Math.max(margin * 0.2, Math.min(canvas.width - margin * 0.2, enemy.x));
          }
          enemy.y = Math.max(margin * 0.2, Math.min(canvas.height - margin * 0.2, enemy.y));
        } else {
          // Standard enemy AI
          if (state.activePowerUps.magnet > 0 && enemy.radius < state.player.radius && enemy.type !== 'ghost') {
            const dist = Math.hypot(state.player.x - enemy.x, state.player.y - enemy.y);
            if (dist < 300) {
              const angle = Math.atan2(state.player.y - enemy.y, state.player.x - enemy.x);
              enemy.x += Math.cos(angle) * 3;
              enemy.y += Math.sin(angle) * 3;
            }
          }

          if (enemy.type === 'predator') {
            const dist = Math.hypot(state.player.x - enemy.x, state.player.y - enemy.y);
            if (dist < 400) {
              const angle = Math.atan2(state.player.y - enemy.y, state.player.x - enemy.x);
              const speed = Math.abs(enemy.vx);
              if (state.player.radius < enemy.radius) {
                enemy.x += Math.cos(angle) * speed * 0.5;
                enemy.y += Math.sin(angle) * speed * 0.5;
                enemy.isFacingLeft = Math.cos(angle) < 0;
              } else {
                enemy.x -= Math.cos(angle) * speed * 0.5;
                enemy.y -= Math.sin(angle) * speed * 0.5;
                enemy.isFacingLeft = -Math.cos(angle) < 0;
              }
            }
          } else if (enemy.type === 'schooling') {
            let sepX = 0, sepY = 0;
            let alignX = 0, alignY = 0;
            let cohX = 0, cohY = 0;
            let count = 0;

            state.enemies.forEach(other => {
              if (other !== enemy && other.type === 'schooling') {
                const d = Math.hypot(enemy.x - other.x, enemy.y - other.y);
                if (d < 150) {
                  if (d < enemy.radius * 3 && d > 0) {
                    sepX += (enemy.x - other.x) / d;
                    sepY += (enemy.y - other.y) / d;
                  }
                  alignX += other.vx;
                  alignY += other.vy;
                  cohX += other.x;
                  cohY += other.y;
                  count++;
                }
              }
            });

            if (count > 0) {
              alignX /= count;
              alignY /= count;
              cohX /= count;
              cohY /= count;
              
              enemy.vx += (alignX - enemy.vx) * 0.05 + (cohX - enemy.x) * 0.01 + sepX * 0.8;
              enemy.vy += (alignY - enemy.vy) * 0.05 + (cohY - enemy.y) * 0.01 + sepY * 0.8;
            }

            const distToPlayer = Math.hypot(state.player.x - enemy.x, state.player.y - enemy.y);
            if (distToPlayer < 250) {
              const angle = Math.atan2(enemy.y - state.player.y, enemy.x - state.player.x);
              const scatterForce = (250 - distToPlayer) / 250;
              enemy.vx += Math.cos(angle) * 3 * scatterForce;
              enemy.vy += Math.sin(angle) * 3 * scatterForce;
            }

            const speed = Math.hypot(enemy.vx, enemy.vy);
            const maxSpeed = distToPlayer < 250 ? 8 : 4;
            if (speed > maxSpeed) {
              enemy.vx = (enemy.vx / speed) * maxSpeed;
              enemy.vy = (enemy.vy / speed) * maxSpeed;
            }
            
            enemy.isFacingLeft = enemy.vx < 0;
          }

          enemy.x += enemy.vx;
          if (enemy.type === 'wavy') {
            enemy.vy = Math.sin(state.frameCount * 0.05 + enemy.id) * 3;
          }
          enemy.y += enemy.vy;
          
          if (enemy.type === 'ghost') {
            if (enemy.y < -enemy.radius) enemy.y = canvas.height + enemy.radius;
            if (enemy.y > canvas.height + enemy.radius) enemy.y = -enemy.radius;
          } else {
            if (enemy.y < enemy.radius || enemy.y > canvas.height - enemy.radius) {
              enemy.vy *= -1;
            }
          }
        }
        
        enemy.mouthOpen = Math.max(0, enemy.mouthOpen - 0.1);
        
        const displacementX = enemy.x - initialX;
        if (Math.abs(displacementX) > 0.05) {
          enemy.isFacingLeft = displacementX < 0;
        }
        
        const dist = Math.hypot(state.player.x - enemy.x, state.player.y - enemy.y);
        const approachDist = state.player.radius + enemy.radius + 60;
        
        if (dist < approachDist) {
          if (state.player.radius > enemy.radius * 0.9) {
            const dx = enemy.x - state.player.x;
            if ((!state.player.isFacingLeft && dx > 0) || (state.player.isFacingLeft && dx < 0)) {
              state.player.mouthOpen = 1;
            }
          } else {
            const dx = state.player.x - enemy.x;
            if ((!enemy.isFacingLeft && dx > 0) || (enemy.isFacingLeft && dx < 0)) {
              enemy.mouthOpen = 1;
            }
          }
        }
      });

      state.enemies = state.enemies.filter(e => e.x > -e.radius * 3 && e.x < canvas.width + e.radius * 3);

      // Collisions
      for (let i = state.enemies.length - 1; i >= 0; i--) {
        const enemy = state.enemies[i];
        const hitboxRadiusPlayer = state.player.radius * 0.8;
        const hitboxRadiusEnemy = enemy.radius * 0.8;
        const dist = Math.hypot(state.player.x - enemy.x, state.player.y - enemy.y);
        
        if (dist < hitboxRadiusPlayer + hitboxRadiusEnemy) {
          if (enemy.isBoss) {
            // Boss collision logic!
            if (state.player.radius >= enemy.radius) {
              // Player bites and damages the Boss!
              playEatSound();
              
              const damage = 40;
              enemy.hp = (enemy.hp ?? 120) - damage;
              
              // Push boss back slightly to avoid instant repeat collision
              const repellAngle = Math.atan2(enemy.y - state.player.y, enemy.x - state.player.x);
              enemy.x += Math.cos(repellAngle) * 80;
              enemy.y += Math.sin(repellAngle) * 80;
              
              // Emit hit effects
              for (let k = 0; k < 6; k++) {
                state.powerUpEffects.push({
                  id: Math.random(),
                  x: enemy.x + (Math.random() - 0.5) * enemy.radius * 0.6,
                  y: enemy.y + (Math.random() - 0.5) * enemy.radius * 0.6,
                  radius: 12 + Math.random() * 15,
                  type: 'speed',
                  life: 20,
                  maxLife: 20
                });
              }
              
              setRebornMessage(`💥 击中巨兽！-40 HP！BOSS 剩余 HP: ${enemy.hp}/120`);
              setTimeout(() => {
                setRebornMessage(null);
              }, 1500);
              
              if (enemy.hp <= 0) {
                // Boss is slain!
                state.enemies.splice(i, 1);
                state.score += 300;
                setScore(state.score);
                
                triggerAchievementUnlock('boss_slayer');
                
                // Spawn a Rare Treasure Chest!
                state.powerUps.push({
                  id: Math.random(),
                  x: enemy.x,
                  y: enemy.y,
                  radius: 22,
                  type: 'chest' as PowerUpType,
                  vy: 0.6 // floats down slowly
                });
                
                // Show dramatic toast
                const toastId = Math.random();
                setActiveToasts(toasts => [...toasts, {
                  id: toastId,
                  title: `🏆 成功击败 【${enemy.bossName}】！`,
                  description: '危机解除！深海巨兽化为金色稀有宝箱 🎁，快去开启它吧！',
                  icon: '👑'
                }]);
                setTimeout(() => {
                  setActiveToasts(toasts => toasts.filter(t => t.id !== toastId));
                }, 5000);
              }
            } else {
              // Player is too small to bite! Boss bites back!
              if (state.activePowerUps.shield > 0) {
                state.activePowerUps.shield = 0;
                playPowerUpSound();
                
                const repellAngle = Math.atan2(state.player.y - enemy.y, state.player.x - enemy.x);
                state.player.x += Math.cos(repellAngle) * 110;
                state.player.y += Math.sin(repellAngle) * 110;
                
                state.powerUpEffects.push({
                  id: Math.random(),
                  x: state.player.x,
                  y: state.player.y,
                  radius: state.player.radius,
                  type: 'shield',
                  life: 30,
                  maxLife: 30
                });
              } else if (state.followers && state.followers.length > 0) {
                // Follower sacrifice save!
                const savedFollower = state.followers[0];
                state.followers.shift();
                
                state.activePowerUps.shield = 180; // 3 sec invulnerability
                
                const repellAngle = Math.atan2(state.player.y - enemy.y, state.player.x - enemy.x);
                state.player.x += Math.cos(repellAngle) * 150;
                state.player.y += Math.sin(repellAngle) * 150;
                
                const basePreset = FISH_PRESETS.find(f => f.id === selectedFishId);
                const baseRad = basePreset ? Math.round(INITIAL_PLAYER_RADIUS * basePreset.baseRadMultiplier) : INITIAL_PLAYER_RADIUS;
                state.player.radius = Math.max(baseRad, savedFollower.radius || 12);
                state.player.color = savedFollower.color;
                
                for (let k = 0; k < 3; k++) {
                  state.powerUpEffects.push({
                    id: Math.random(),
                    x: state.player.x,
                    y: state.player.y,
                    radius: state.player.radius,
                    type: 'shield',
                    life: 30 + k * 10,
                    maxLife: 30 + k * 10
                  });
                }
                
                playGrowSound();
                setRebornMessage("🐠 替身之术！小鱼替你承受了巨兽致命撕咬，你继承了它的生命（获得3秒无敌）！");
                setTimeout(() => {
                  setRebornMessage(null);
                }, 3500);
              } else {
                // Game over
                state.status = 'gameover';
                setUiState('gameover');
                stopBackgroundMusic();
              }
            }
          } else {
            // Standard enemy collision logic
            if (state.player.radius >= enemy.radius) {
              state.enemies.splice(i, 1);
              state.score += Math.floor(enemy.radius);
              setScore(state.score);
              
              state.fishEatenCount++;
              triggerAchievementUnlock('first_bite');
              
              if (enemy.type === 'predator') {
                triggerAchievementUnlock('abyss_finisher');
              } else if (enemy.type === 'tank') {
                triggerAchievementUnlock('rock_crusher');
              } else if (enemy.type === 'fast') {
                triggerAchievementUnlock('lightning_hunter');
              } else if (enemy.type === 'ghost') {
                triggerAchievementUnlock('ghost_chaser');
              }
              
              const oldRadius = state.player.radius;
              const growth = enemy.radius * 0.05 * (INITIAL_PLAYER_RADIUS / state.player.radius);
              state.player.radius = Math.min(MAX_PLAYER_RADIUS, state.player.radius + growth);
              
              if (Math.floor(state.player.radius / 10) > Math.floor(oldRadius / 10)) {
                playGrowSound();
              } else {
                playEatSound();
              }
            } else {
            if (state.activePowerUps.shield > 0) {
              state.activePowerUps.shield = 0;
              state.enemies.splice(i, 1);
              playPowerUpSound();
              state.powerUpEffects.push({
                id: Math.random(),
                x: state.player.x,
                y: state.player.y,
                radius: state.player.radius,
                type: 'shield',
                life: 30,
                maxLife: 30
              });
            } else if (state.followers && state.followers.length > 0) {
              // Rebirth mechanic! Convert first follower into new player
              const savedFollower = state.followers[0];
              state.followers.shift(); // Remove the follower from the list

              // Grant 180 frames (3 seconds) of shield/invincibility
              state.activePowerUps.shield = 180;

              // Destroy the enemy that bit us to clear immediate danger
              state.enemies.splice(i, 1);

              // Set player size to the larger of follower's size or standard starting size (so they don't immediately die)
              const basePreset = FISH_PRESETS.find(f => f.id === selectedFishId);
              const baseRad = basePreset ? Math.round(INITIAL_PLAYER_RADIUS * basePreset.baseRadMultiplier) : INITIAL_PLAYER_RADIUS;
              state.player.radius = Math.max(baseRad, savedFollower.radius || 12);

              // Change player color to match the saved follower's color to beautifully signify the rebirth
              state.player.color = savedFollower.color;

              // Create multiple protective rebirth wave effects
              for (let k = 0; k < 3; k++) {
                state.powerUpEffects.push({
                  id: Math.random(),
                  x: state.player.x,
                  y: state.player.y,
                  radius: state.player.radius,
                  type: 'shield',
                  life: 30 + k * 10,
                  maxLife: 30 + k * 10
                });
              }

              // Play rebirth sound
              playGrowSound();

              // Trigger reborn/rebirth notification banner
              setRebornMessage("🐠 替身之术！小鱼替代你牺牲，你继承它的生命重新出发（3秒无敌）！");
              setTimeout(() => {
                setRebornMessage(null);
              }, 3000);

              // Push notification toast
              const toastId = Math.random();
              setActiveToasts(toasts => [...toasts, {
                id: toastId,
                title: '💖 替身之术！',
                description: '一条温顺的小鱼代替你牺牲，换来一次新生！',
                icon: '🐠'
              }]);
              setTimeout(() => {
                setActiveToasts(toasts => toasts.filter(t => t.id !== toastId));
              }, 4000);

            } else {
              state.status = 'gameover';
              setUiState('gameover');
              playGameOverSound();
              setHighScore(prev => {
                const newHigh = Math.max(prev, state.score);
                localStorage.setItem('fishGameHighScore', newHigh.toString());
                return newHigh;
              });
            }
          }
        }
      }
    }

    if (state.frameCount % 15 === 0) {
      state.bubbles.push({
        x: Math.random() * canvas.width,
        y: canvas.height + 10,
        radius: Math.random() * 6 + 2,
        speed: Math.random() * 2 + 1
      });
    }
    state.bubbles.forEach(b => b.y -= b.speed);
    state.bubbles = state.bubbles.filter(b => b.y > -10);

    // Draw
    const gradient = ctx.createLinearGradient(0, 0, 0, canvas.height);
    gradient.addColorStop(0, '#0a4b78');
    gradient.addColorStop(1, '#021b33');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.fillStyle = 'rgba(255, 255, 255, 0.2)';
    state.bubbles.forEach(b => {
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.radius, 0, Math.PI * 2);
      ctx.fill();
    });

    state.powerUps.forEach(pu => {
      drawPowerUp(ctx, pu.x, pu.y, pu.radius, pu.type);
    });

    state.powerUpEffects.forEach(effect => {
      ctx.save();
      ctx.beginPath();
      ctx.arc(effect.x, effect.y, effect.radius, 0, Math.PI * 2);
      const alpha = effect.life / effect.maxLife;
      if (effect.type === 'speed') {
        ctx.strokeStyle = `rgba(0, 255, 255, ${alpha})`;
      } else if (effect.type === 'shield') {
        ctx.strokeStyle = `rgba(76, 175, 80, ${alpha})`;
      } else if (effect.type === 'magnet') {
        ctx.strokeStyle = `rgba(156, 39, 176, ${alpha})`;
      } else if (effect.type === 'follower') {
        ctx.strokeStyle = `rgba(255, 87, 34, ${alpha})`;
      }
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.restore();
    });

    // Draw followers
    if (state.status !== 'gameover' && state.followers) {
      state.followers.forEach(follower => {
        drawFish(
          ctx, 
          follower.x, 
          follower.y, 
          follower.radius, 
          follower.color, 
          follower.isFacingLeft, 
          false, 
          follower.mouthOpen, 
          'normal', 
          state.frameCount + follower.id * 100,
          null,
          2, // Goldfish Row
          'emperor' // Crown!
        );
        
        // Friendly aura
        ctx.save();
        ctx.beginPath();
        ctx.arc(follower.x, follower.y, follower.radius + 5, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255, 171, 0, 0.5)';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([3, 3]);
        ctx.stroke();
        ctx.restore();
      });
    }

    state.enemies.forEach(enemy => {
      drawFish(
        ctx,
        enemy.x,
        enemy.y,
        enemy.radius,
        enemy.color,
        enemy.isFacingLeft,
        false,
        enemy.mouthOpen,
        enemy.type,
        state.frameCount + enemy.id * 100,
        null,
        enemy.spritesheetRow,
        enemy.spritesheetStyle,
        enemy.bossType
      );
    });

    if (state.status !== 'gameover') {
      drawFish(ctx, state.player.x, state.player.y, state.player.radius, state.player.color, state.player.isFacingLeft, true, state.player.mouthOpen, selectedFishId, state.frameCount, null);
      
      if (state.activePowerUps.shield > 0) {
        ctx.beginPath();
        ctx.arc(state.player.x, state.player.y, state.player.radius + 10, 0, Math.PI * 2);
        const alpha = state.activePowerUps.shield < 60 ? (state.frameCount % 10 < 5 ? 0.5 : 0.1) : (0.5 + Math.sin(state.frameCount * 0.1) * 0.3);
        ctx.strokeStyle = `rgba(76, 175, 80, ${alpha})`;
        ctx.lineWidth = 4;
        ctx.stroke();
      }
      if (state.activePowerUps.magnet > 0) {
        ctx.beginPath();
        ctx.arc(state.player.x, state.player.y, state.player.radius + 20, 0, Math.PI * 2);
        const alpha = state.activePowerUps.magnet < 60 ? (state.frameCount % 10 < 5 ? 0.3 : 0.1) : (0.3 + Math.sin(state.frameCount * 0.2) * 0.2);
        ctx.strokeStyle = `rgba(156, 39, 176, ${alpha})`;
        ctx.lineWidth = 2;
        ctx.setLineDash([5, 5]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (state.activePowerUps.speed > 0) {
        ctx.beginPath();
        ctx.arc(state.player.x, state.player.y, state.player.radius + 5, 0, Math.PI * 2);
        const alpha = state.activePowerUps.speed < 60 ? (state.frameCount % 10 < 5 ? 0.5 : 0.1) : (0.5 + Math.sin(state.frameCount * 0.3) * 0.5);
        ctx.strokeStyle = `rgba(0, 255, 255, ${alpha})`;
        ctx.lineWidth = 3;
        ctx.stroke();
      }

      // 追踪点即时反馈
      if (useCameraControl && state.status === 'playing') {
        ctx.beginPath();
        ctx.arc(state.noseX, state.noseY, 4, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 0, 0, 0.5)';
        ctx.fill();
        ctx.strokeStyle = 'white';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
  }

    requestRef.current = requestAnimationFrame(loop);
  }, []);

  useEffect(() => {
    requestRef.current = requestAnimationFrame(loop);
    return () => {
      if (requestRef.current) cancelAnimationFrame(requestRef.current);
      stopAmbientSound();
    };
  }, [loop]);

  const handleMouseMove = (e: React.MouseEvent | React.TouchEvent) => {
    if (uiState !== 'playing') return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    let clientX, clientY;
    if ('touches' in e) {
      clientX = e.touches[0].clientX;
      clientY = e.touches[0].clientY;
    } else {
      clientX = (e as React.MouseEvent).clientX;
      clientY = (e as React.MouseEvent).clientY;
    }
    
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    
    gameStateRef.current.mouseX = (clientX - rect.left) * scaleX;
    gameStateRef.current.mouseY = (clientY - rect.top) * scaleY;
  };

  return (
    <div className="relative w-full h-screen overflow-hidden bg-blue-900 select-none">
      <canvas
        ref={canvasRef}
        className={`absolute inset-0 block w-full h-full ${uiState === 'playing' ? 'cursor-none' : 'cursor-default'}`}
        onMouseMove={handleMouseMove}
        onTouchMove={handleMouseMove}
        onTouchStart={handleMouseMove}
      />
      
      <video
        ref={videoRef}
        className="hidden"
        playsInline
        muted
      />

      <div className="absolute top-6 right-6 flex gap-4 z-40">
        <button 
          onClick={toggleMusic}
          className={`p-3 rounded-full border transition-all ${isMusicEnabled ? 'bg-indigo-600 border-indigo-400 text-white shadow-[0_0_15px_rgba(99,102,241,0.4)]' : 'bg-black/20 border-white/20 text-white/40 hover:bg-black/40'}`}
          title={isMusicEnabled ? "关闭背景音乐" : "开启背景音乐"}
        >
          <div className="relative flex items-center justify-center">
            <Music size={24} />
            {!isMusicEnabled && (
              <div className="absolute w-[28px] h-[2px] bg-white/60 -rotate-44 rounded-full" />
            )}
          </div>
        </button>
        {uiState === 'playing' && (
          <button 
            onClick={toggleCamera}
            disabled={isCameraLoading}
            className={`p-3 rounded-full border transition-all ${useCameraControl ? 'bg-orange-500 border-orange-400 text-white shadow-[0_0_20px_rgba(255,152,0,0.4)]' : 'bg-black/20 border-white/20 text-white/70 hover:bg-black/40'}`}
          >
            {isCameraLoading ? <Loader2 className="animate-spin" size={24} /> : (useCameraControl ? <Camera size={24} /> : <CameraOff size={24} />)}
          </button>
        )}
      </div>

      {uiState === 'start' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/50 text-white backdrop-blur-md p-4 overflow-y-auto w-full">
          {/* Main Container */}
          <div className="w-full max-w-4xl flex flex-col items-center gap-6 my-auto">
            
            {/* Header Section */}
            <div className="text-center flex flex-col items-center">
              <h1 className="text-5xl md:text-7xl font-black text-transparent bg-clip-text bg-gradient-to-b from-blue-200 via-blue-400 to-blue-600 drop-shadow-[0_4px_12px_rgba(0,0,0,0.5)] tracking-tight">
                海洋大作战
              </h1>
              <p className="text-sm md:text-base mt-2 font-medium text-blue-200/90 tracking-wide">
                🌊 避开大鱼，吞食小鱼以不断进化吧！
              </p>
              
              <div className="flex flex-wrap gap-3 justify-center items-center mt-4">
                <button
                  onClick={() => setShowAchievementsModal(true)}
                  className="px-5 py-2 rounded-full bg-slate-900/60 border border-white/10 hover:bg-slate-800/80 text-white hover:text-yellow-400 transition-all text-xs font-extrabold tracking-wide flex items-center gap-2 backdrop-blur-md active:scale-95 shadow-md shadow-black/30"
                >
                  <Trophy size={14} className="text-yellow-400 fill-yellow-400/10" />
                  游戏成就 ({unlockedAchievements.length} / {ACHIEVEMENTS.length})
                </button>
                
                <button
                  onClick={() => setShowLeaderboardModal(true)}
                  className="px-5 py-2 rounded-full bg-sky-950/60 border border-sky-500/35 hover:bg-sky-900/80 text-white hover:text-sky-300 transition-all text-xs font-extrabold tracking-wide flex items-center gap-2 backdrop-blur-md active:scale-95 shadow-md shadow-black/30"
                >
                  <Trophy size={14} className="text-sky-400 fill-sky-400/10 animate-bounce" />
                  世界分数排行榜
                </button>

                <div className="px-5 py-2 rounded-full bg-emerald-950/60 border border-emerald-500/35 text-emerald-200 text-xs font-extrabold tracking-wide flex items-center gap-2 backdrop-blur-md shadow-md shadow-black/30">
                  <span className="text-emerald-400 font-bold">💰</span>
                  今日累积广告收益: <span className="text-emerald-300 font-black">¥{adRevenue.toFixed(2)}</span>
                </div>
              </div>
            </div>

            {/* Current Active Character Display Panel (Clean, Elegant, Immersive) */}
            <div className="w-full max-w-xl bg-slate-900/90 border border-white/10 rounded-3xl p-6 shadow-[0_20px_50px_rgba(0,0,0,0.6)] backdrop-blur-xl flex flex-col sm:flex-row items-center gap-6 relative overflow-hidden group">
              <div className="absolute inset-0 bg-radial-at-t from-blue-500/10 via-transparent to-transparent pointer-events-none" />
              
              <div className="bg-slate-950/55 border border-white/10 rounded-2xl p-4 shrink-0 flex items-center justify-center relative w-40 h-40 group-hover:scale-105 transition-transform duration-500 mx-auto">
                <FishPreview 
                  color={FISH_PRESETS.find(f => f.id === selectedFishId)?.color || '#FFA500'}
                  selectedFishId={selectedFishId}
                  isFacingLeft={false}
                />
                <div className="absolute bottom-2 px-3 py-0.5 bg-black/60 rounded-full text-[10px] font-bold tracking-wider text-blue-200 border border-white/5">
                  LIVE 姿态
                </div>
              </div>

              <div className="flex-grow text-center sm:text-left self-center z-10">
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 justify-center sm:justify-start">
                  <div className="inline-block bg-blue-500/20 text-blue-300 text-[10px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider self-center sm:self-start">
                    {FISH_PRESETS.find(f => f.id === selectedFishId)?.subName || ''}
                  </div>
                </div>
                <h4 className="text-2xl font-black text-white mt-1 leading-tight">
                  {FISH_PRESETS.find(f => f.id === selectedFishId)?.name || ''}
                </h4>
                <p className="text-xs text-blue-100/70 mt-2 leading-relaxed bg-white/5 border border-white/5 p-3 rounded-xl line-clamp-3">
                  {FISH_PRESETS.find(f => f.id === selectedFishId)?.description || ''}
                </p>

                {/* Sparkling button to change character */}
                <button
                  type="button"
                  onClick={() => setShowCharacterModal(true)}
                  className="mt-3.5 px-4 py-2 w-full sm:w-auto rounded-full bg-blue-600 hover:bg-blue-500 text-white font-extrabold text-xs tracking-wider transition-all hover:shadow-[0_0_15px_rgba(37,99,235,0.4)] active:scale-95 flex items-center justify-center gap-1.5"
                >
                  <span>🐟</span> 切换/选择海中角色
                </button>
              </div>
            </div>

            {/* Action Panel Buttons */}
            <div className="w-full grid grid-cols-1 md:grid-cols-2 gap-3 max-w-xl">
              
              <button 
                onClick={startGame}
                className="py-4 bg-gradient-to-r from-orange-400 to-orange-500 hover:from-orange-500 hover:to-orange-600 rounded-2xl text-lg font-black flex items-center justify-center gap-2 transition-all hover:scale-[1.02] shadow-[0_0_25px_rgba(251,146,60,0.3)] active:scale-[0.98]"
              >
                <Play fill="currentColor" size={20} /> 立即开始游戏
              </button>
              
              <button 
                onClick={toggleCamera}
                disabled={isCameraLoading}
                className={`py-4 rounded-2xl text-sm font-bold flex items-center justify-center gap-2 transition-all hover:scale-[1.02] border active:scale-[0.98] ${
                  useCameraControl 
                    ? 'bg-orange-600/85 border-orange-500 shadow-[0_0_20px_rgba(249,115,22,0.3)] text-white' 
                    : 'bg-white/5 border-white/10 text-white/80 hover:bg-white/10'
                }`}
              >
                {isCameraLoading ? <Loader2 className="animate-spin" size={18} /> : (useCameraControl ? <Camera size={18} /> : <CameraOff size={18} />)}
                {useCameraControl ? '面部控制: 开启' : '面部控制: 关闭'}
              </button>
              
            </div>

          </div>
        </div>
      )}

      {uiState === 'playing' && (
        <>
          <div className="absolute top-6 left-6 text-white text-3xl font-black drop-shadow-[0_2px_4px_rgba(0,0,0,0.5)] pointer-events-none tracking-tight">
            得分: {score}
          </div>

          {/* Boss Stage HUD */}
          {bossHp !== null && bossName !== null ? (
            <div className="absolute top-6 left-1/2 -translate-x-1/2 w-full max-w-md bg-black/40 backdrop-blur-md border border-red-500/30 rounded-xl px-4 py-2 text-center pointer-events-none shadow-[0_0_20px_rgba(239,68,68,0.15)] z-40">
              <div className="text-red-400 font-extrabold text-base md:text-lg mb-1 tracking-wider drop-shadow-md flex items-center justify-center gap-1.5 min-w-max animate-pulse">
                {bossName} (深海主宰)
              </div>
              <div className="relative w-full h-4 bg-slate-950 rounded-full overflow-hidden border border-white/10">
                <motion.div 
                  className={`h-full ${bossName.includes('海蛇') ? 'bg-gradient-to-r from-emerald-500 to-teal-400' : 'bg-gradient-to-r from-rose-600 to-red-500'}`}
                  initial={{ width: '100%' }}
                  animate={{ width: `${(bossHp / bossMaxHp) * 100}%` }}
                  transition={{ duration: 0.15 }}
                />
                <div className="absolute inset-0 flex items-center justify-center text-[10px] font-black text-white mix-blend-difference">
                  HP: {bossHp} / {bossMaxHp}
                </div>
              </div>
            </div>
          ) : (
            <div className="absolute top-6 right-6 flex items-center gap-2 bg-black/40 backdrop-blur-md border border-sky-500/20 rounded-full px-4 py-1.5 z-40 text-sm font-semibold text-sky-400">
              <span>⏱️ 巨兽暴乱倒计时: {Math.floor(bossCountdown / 60)}:{(bossCountdown % 60).toString().padStart(2, '0')}</span>
              <button
                onClick={() => spawnBoss()}
                className="pointer-events-auto ml-2 bg-gradient-to-r from-red-500 to-orange-500 text-white font-bold text-xs px-2.5 py-1 rounded-full border border-red-400/20 active:scale-95 transition-all hover:brightness-110"
              >
                召唤 Boss
              </button>
            </div>
          )}

          {/* Rebirth HUD Notification */}
          <AnimatePresence>
            {rebornMessage && (
              <motion.div
                initial={{ opacity: 0, scale: 0.9, y: 50 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.9, y: -20 }}
                className="absolute left-1/2 bottom-24 -translate-x-1/2 bg-gradient-to-r from-teal-500/90 to-blue-600/90 text-white font-bold px-6 py-3.5 rounded-full shadow-[0_4px_25px_rgba(20,184,166,0.4)] border border-teal-300/30 text-center text-sm md:text-base tracking-wide z-50 flex items-center gap-2"
              >
                <span className="animate-pulse text-lg">💖</span>
                {rebornMessage}
              </motion.div>
            )}
          </AnimatePresence>
        </>
      )}

      {uiState === 'gameover' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/60 text-white backdrop-blur-md overflow-y-auto p-4">
          <h2 className="text-6xl md:text-7xl font-black mb-3 text-red-500 drop-shadow-[0_0_20px_rgba(239,68,68,0.5)] tracking-tight">
            游戏结束
          </h2>
          <div className="text-3xl mb-3 flex items-center gap-3 font-medium">
            得分: <span className="font-black text-white">{score}</span>
          </div>
          
          <div className="flex flex-wrap gap-2.5 justify-center mb-6">
            <div className="text-base flex items-center gap-2 text-yellow-400 font-bold bg-yellow-400/10 px-5 py-2 rounded-full border border-yellow-400/20">
              <Trophy size={18} /> 最高得分: {highScore}
            </div>
            <div className="text-base flex items-center gap-2 text-emerald-400 font-bold bg-emerald-500/10 px-5 py-2 rounded-full border border-emerald-500/20">
              <span>💰</span> 今日广告收益: ¥{adRevenue.toFixed(2)}
            </div>
          </div>

          {/* Ad Sponsor Revive Option */}
          <div className="w-full max-w-sm mb-6 flex flex-col items-center">
            {revivesUsedThisGame < 3 ? (
              <button 
                onClick={handleWatchAdToRevive}
                className="w-full py-4 bg-gradient-to-r from-emerald-500 via-teal-500 to-emerald-600 hover:from-emerald-600 hover:to-teal-700 text-white font-black text-lg rounded-full transition-all hover:scale-[1.03] active:scale-[0.97] flex items-center justify-center gap-2.5 shadow-[0_0_30px_rgba(16,185,129,0.35)] animate-pulse"
              >
                <span>🎬</span> 观看广告复活本局（今日剩余 {3 - revivesUsedThisGame}/3 次）
              </button>
            ) : (
              <div className="w-full py-4 bg-slate-900/60 border border-white/5 text-slate-400 text-xs font-semibold rounded-full flex items-center justify-center gap-2">
                <span>🚫</span> 满血复活次数已达到本局上限(3次)
              </div>
            )}
          </div>

          {/* Submission and Leaderboard Upload Panel */}
          <div className="w-full max-w-md mx-4 mb-8 bg-slate-950/70 border border-sky-500/20 rounded-2xl p-5 backdrop-blur-lg flex flex-col gap-3">
            <h4 className="text-sm font-bold text-sky-400 flex items-center gap-2">
              <Trophy size={16} /> 登榜世界分数排行榜
            </h4>
            
            {!scoreSubmitted ? (
              <div className="flex gap-2">
                <input
                  type="text"
                  maxLength={18}
                  placeholder="想个霸气的深海名字嘛..."
                  value={submitName}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSubmitName(val);
                    localStorage.setItem('fishGameSubmitName', val);
                  }}
                  className="flex-1 px-4 py-2 bg-slate-900 border border-white/10 rounded-full text-white placeholder-white/30 text-sm focus:outline-none focus:border-sky-500 transition-colors"
                />
                <button
                  disabled={isSubmittingScore || !submitName.trim()}
                  onClick={async () => {
                    if (!submitName.trim()) return;
                    setIsSubmittingScore(true);
                    
                    const fishChoice = FISH_PRESETS.find(f => f.id === selectedFishId)?.name || '小鱼仔';

                    try {
                      await submitScore({
                        username: submitName,
                        score: score,
                        achievementsCount: unlockedAchievements.length,
                        maxFishType: fishChoice
                      });
                      setScoreSubmitted(true);
                      setShowLeaderboardModal(true); // Bring up the world rankings automatically
                    } catch (error) {
                      console.error("提交分数失败:", error);
                    } finally {
                      setIsSubmittingScore(false);
                    }
                  }}
                  className="px-5 py-2 rounded-full bg-gradient-to-r from-sky-500 to-blue-500 hover:from-sky-600 hover:to-blue-600 font-bold text-sm tracking-wide transition-all active:scale-95 disabled:opacity-50 disabled:pointer-events-none flex items-center gap-1.5 shadow-[0_0_15px_rgba(14,165,233,0.3)] shrink-0"
                >
                  {isSubmittingScore ? (
                    <Loader2 className="animate-spin text-white" size={16} />
                  ) : (
                    <Send size={14} />
                  )}
                  {isSubmittingScore ? '正在上传...' : '提交'}
                </button>
              </div>
            ) : (
              <div className="text-emerald-400 font-bold text-sm flex items-center gap-2 bg-emerald-500/10 px-4 py-2.5 rounded-full border border-emerald-500/20">
                <CheckCircle2 size={16} /> 登榜成功！已成功收录入远洋英雄榜。
              </div>
            )}
          </div>

          <div className="flex flex-col sm:flex-row gap-4 items-center justify-center">
            <button 
              onClick={startGame}
              className="px-10 py-5 bg-gradient-to-r from-blue-500 to-blue-600 hover:from-blue-600 hover:to-blue-700 rounded-full text-2xl font-bold flex items-center gap-3 transition-all hover:scale-105 shadow-[0_0_40px_rgba(59,130,246,0.4)] pointer-events-auto"
            >
              <RotateCcw size={28} /> 再玩一次
            </button>
            
            <button
              onClick={() => setShowLeaderboardModal(true)}
              className="px-8 py-5 bg-sky-950/85 border border-sky-500/30 hover:bg-sky-900 text-sky-200 hover:text-sky-100 transition-all rounded-full flex items-center gap-2.5 backdrop-blur-md font-bold text-lg hover:scale-105 hover:shadow-[0_0_25px_rgba(14,165,233,0.2)] active:scale-95 pointer-events-auto"
            >
              <Trophy size={22} className="text-sky-400 fill-sky-400/20" />
              世界排行榜
            </button>

            <button
              onClick={() => setShowAchievementsModal(true)}
              className="px-8 py-5 bg-slate-900/85 border border-white/10 hover:bg-slate-800 text-white hover:text-yellow-400 transition-all rounded-full flex items-center gap-2.5 backdrop-blur-md font-bold text-lg hover:scale-105 hover:shadow-[0_0_25px_rgba(255,255,255,0.1)] active:scale-95 pointer-events-auto"
            >
              <Trophy size={22} className="text-yellow-400 fill-yellow-400/20" />
              我的成就 ({unlockedAchievements.length})
            </button>
          </div>
        </div>
      )}

      {/* Floating alert toasts list */}
      <div className="absolute top-6 left-1/2 -translate-x-1/2 flex flex-col gap-3 z-[999] pointer-events-none w-full max-w-sm px-4">
        <AnimatePresence>
          {activeToasts.map((toast) => (
            <motion.div
              key={toast.id}
              initial={{ opacity: 0, y: -50, scale: 0.9 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -20, scale: 0.95 }}
              transition={{ type: "spring", stiffness: 300, damping: 25 }}
              className="w-full bg-slate-900/95 border border-yellow-500/30 text-white rounded-2xl p-4 shadow-[0_10px_35px_rgba(0,0,0,0.6)] backdrop-blur-md flex items-center gap-4 border-l-4 border-l-yellow-400 select-none pointer-events-auto"
            >
              <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-yellow-400/20 to-amber-500/10 border border-yellow-400/30 flex items-center justify-center text-2xl shadow-[inset_0_1px_2px_rgba(255,255,255,0.15)] shrink-0 select-none">
                {toast.icon}
              </div>
              <div className="flex-grow min-w-0">
                <div className="text-[10px] text-yellow-400 font-extrabold uppercase tracking-widest leading-none mb-1 flex items-center gap-1">
                  <Award size={10} className="fill-yellow-400" /> 达成新成就！
                </div>
                <h4 className="font-extrabold text-white text-sm tracking-tight leading-none">{toast.title}</h4>
                <p className="text-[11px] text-white/60 font-medium leading-relaxed mt-1">{toast.description}</p>
              </div>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>

      {/* Achievements Gallery Modal */}
      <AnimatePresence>
        {showAchievementsModal && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/85 z-[999] p-4 font-sans select-text">
            {/* Backdrop Click Dismiss */}
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowAchievementsModal(false)}
              className="absolute inset-0 cursor-default"
            />
            
            {/* Modal Container */}
            <motion.div
              initial={{ opacity: 0, scale: 0.9, y: 15 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 15 }}
              transition={{ type: "spring", duration: 0.5, bounce: 0.2 }}
              className="relative bg-slate-900/95 border border-white/10 rounded-3xl p-6 md:p-8 w-full max-w-4xl max-h-[85vh] overflow-y-auto flex flex-col shadow-[0_25px_70px_rgba(0,0,0,0.8)] backdrop-blur-xl z-20"
            >
              {/* Close Button */}
              <button
                onClick={() => setShowAchievementsModal(false)}
                className="absolute top-5 right-5 p-2 rounded-full bg-white/5 hover:bg-white/10 hover:text-red-400 text-white/50 transition-all active:scale-95 border border-white/5 cursor-pointer animate-none"
              >
                <X size={20} />
              </button>

              {/* Modal Header */}
              <div className="flex items-center gap-3.5 mb-6 shrink-0 border-b border-white/5 pb-4">
                <div className="w-12 h-12 rounded-2xl bg-yellow-500/10 border border-yellow-500/20 flex items-center justify-center">
                  <Trophy size={28} className="text-yellow-400 fill-yellow-400/20" />
                </div>
                <div>
                  <h2 className="text-2xl font-extrabold text-white tracking-tight">我的海洋成就</h2>
                  <p className="text-xs text-white/45 font-medium mt-0.5">努力在弱肉强食的世界生存，开启并解锁全部荣誉徽章！</p>
                </div>
                
                <div className="ml-auto bg-yellow-500/10 border border-yellow-500/20 rounded-full px-4 py-1.5 text-xs font-extrabold text-yellow-300 flex items-center gap-1.5 self-center">
                  <Award size={14} />
                  {unlockedAchievements.length} / {ACHIEVEMENTS.length}
                </div>
              </div>

              {/* Achievements Grid */}
              <div 
                className="flex-grow overflow-y-auto pr-1"
                style={{
                  scrollbarWidth: 'thin',
                  scrollbarColor: 'rgba(59, 130, 246, 0.3) rgba(255, 255, 255, 0.02)'
                }}
              >
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5 py-1">
                  {ACHIEVEMENTS.map((achiev) => {
                    const isUnlocked = unlockedAchievements.includes(achiev.id);
                    return (
                      <div
                        key={achiev.id}
                        className={`relative p-4 rounded-xl border transition-all flex flex-col justify-between h-40 ${
                          isUnlocked
                            ? 'bg-gradient-to-b from-slate-900 to-slate-950 border-yellow-500/20 text-white shadow-[0_4px_12px_rgba(0,0,0,0.2)]'
                            : 'bg-black/40 border-white/5 text-white/40'
                        }`}
                      >
                        <div>
                          {/* Card Icon Header */}
                          <div className="flex items-start justify-between">
                            <div className={`w-11 h-11 rounded-lg flex items-center justify-center text-xl border select-none ${
                              isUnlocked 
                                ? 'bg-yellow-400/10 border-yellow-400/25 text-white' 
                                : 'bg-white/5 border-white/5 filter grayscale opacity-45'
                            }`}>
                              {achiev.icon}
                            </div>
                            {isUnlocked ? (
                              <span className="flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/20 text-[10px] text-emerald-400 font-extrabold tracking-wide uppercase select-none">
                                <CheckCircle2 size={10} /> 已解锁
                              </span>
                            ) : (
                              <span className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/5 border border-white/5 text-[10px] text-white/30 font-medium select-none">
                                <Lock size={10} /> 未达成
                              </span>
                            )}
                          </div>

                          {/* Card Details */}
                          <div className="mt-2.5">
                            <h3 className={`font-black text-sm tracking-tight ${isUnlocked ? 'text-white' : 'text-white/40'}`}>
                              {achiev.title}
                            </h3>
                            <p className={`text-[11px] mt-0.5 font-medium leading-relaxed truncate ${isUnlocked ? 'text-white/60' : 'text-white/20'}`}>
                              {achiev.description}
                            </p>
                          </div>
                        </div>

                        {/* Card Condition */}
                        <div className="mt-3 pt-2.5 border-t border-white/5 flex items-center justify-between text-[10px]">
                          <span className="text-white/30 truncate font-semibold uppercase tracking-wider">条件</span>
                          <span className={`text-right truncate font-semibold ${isUnlocked ? 'text-yellow-400/80 font-bold' : 'text-white/20'}`}>
                            {achiev.conditionDesc}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* World Leaderboard Modal */}
      <AnimatePresence>
        {showLeaderboardModal && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/85 z-[999] p-4 font-sans select-text">
            {/* Backdrop Click Dismiss */}
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowLeaderboardModal(false)}
              className="absolute inset-0 cursor-default"
            />
            
            {/* Modal Container */}
            <motion.div
              initial={{ opacity: 0, scale: 0.9, y: 15 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 15 }}
              transition={{ type: "spring", duration: 0.5, bounce: 0.2 }}
              className="relative bg-slate-900/95 border border-sky-500/15 rounded-3xl p-6 md:p-8 w-full max-w-2xl max-h-[85vh] overflow-hidden flex flex-col shadow-[0_25px_70px_rgba(14,165,233,0.3)] backdrop-blur-xl z-20 animate-none"
            >
              {/* Close Button */}
              <button
                onClick={() => setShowLeaderboardModal(false)}
                className="absolute top-5 right-5 p-2 rounded-full bg-white/5 hover:bg-white/10 hover:text-red-400 text-white/50 transition-all active:scale-95 border border-white/5 cursor-pointer z-30"
              >
                <X size={20} />
              </button>

              {/* Modal Header */}
              <div className="flex items-center gap-3.5 mb-6 shrink-0 border-b border-white/5 pb-4">
                <div className="w-12 h-12 rounded-2xl bg-sky-500/10 border border-sky-500/20 flex items-center justify-center animate-none">
                  <Trophy size={28} className="text-sky-400 fill-sky-400/20" />
                </div>
                <div>
                  <h2 className="text-2xl font-extrabold text-white tracking-tight">世界分数天梯榜</h2>
                  <p className="text-xs text-sky-300/60 font-medium mt-0.5">与全网玩家逐鹿深海！看看谁才是真正的深海掠食霸主物种。</p>
                </div>
                
                <button
                  disabled={isLoadingLeaderboard}
                  onClick={fetchLeaderboard}
                  className="ml-auto p-2 rounded-xl bg-sky-500/10 border border-sky-500/20 text-sky-400 hover:bg-sky-500/20 hover:text-sky-300 transition-all cursor-pointer flex items-center justify-center"
                  title="刷新排行榜"
                >
                  <RefreshCw size={18} className={isLoadingLeaderboard ? "animate-spin" : ""} />
                </button>
              </div>

              {/* Leaderboard content */}
              <div className="flex-grow overflow-y-auto pr-1 flex flex-col min-h-0">
                {isLoadingLeaderboard && leaderboard.length === 0 ? (
                  <div className="flex-grow flex flex-col items-center justify-center gap-3 py-16">
                    <Loader2 className="animate-spin text-sky-400" size={40} />
                    <p className="text-sky-300/60 text-sm font-semibold">正在连线深海服务器...</p>
                  </div>
                ) : leaderboard.length === 0 ? (
                  <div className="flex-grow flex flex-col items-center justify-center gap-3 py-16 text-center">
                    <Trophy size={48} className="text-white/20" />
                    <p className="text-white/40 text-sm font-bold">暂无海洋英豪登榜</p>
                    <p className="text-white/20 text-xs">快去玩一局游戏并提交你的第一个高分吧！</p>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2 max-h-full">
                    {leaderboard.map((record, index) => {
                      const isTop3 = index < 3;
                      const badgeColors = [
                        'bg-gradient-to-r from-yellow-400 to-amber-500 text-slate-950 border-yellow-300',
                        'bg-gradient-to-r from-slate-200 to-slate-400 text-slate-950 border-slate-100',
                        'bg-gradient-to-r from-amber-600 to-amber-800 text-white border-amber-500'
                      ];

                      return (
                        <div
                          key={record.id || index}
                          className={`flex items-center gap-4 p-3.5 rounded-xl border transition-all ${
                            isTop3
                              ? 'bg-gradient-to-r from-sky-950/40 to-slate-900 border-sky-500/20 shadow-[0_4px_12px_rgba(14,165,233,0.1)]'
                              : 'bg-black/20 border-white/5 hover:bg-black/30'
                          }`}
                        >
                          {/* Rank badge */}
                          <div className={`w-9 h-9 shrink-0 rounded-xl font-black text-sm flex items-center justify-center border select-none ${
                            isTop3 
                              ? badgeColors[index]
                              : 'bg-slate-800/50 text-slate-400 border-slate-700/50'
                          }`}>
                            {index + 1}
                          </div>

                          {/* Username & fish type */}
                          <div className="flex-grow min-w-0 text-left">
                            <div className="flex items-center gap-2">
                              <span className="font-extrabold text-white text-base truncate tracking-tight">
                                {record.username}
                              </span>
                              {isTop3 && (
                                <Sparkles size={12} className="text-yellow-400 shrink-0 fill-yellow-400 animate-pulse" />
                              )}
                            </div>
                            <div className="flex flex-wrap gap-x-3 gap-y-1 mt-1 text-[11px] font-medium text-white/50 tracking-wide">
                              <span className="flex items-center gap-1">🐟 {record.maxFishType}</span>
                              <span className="hidden sm:inline text-white/20">|</span>
                              <span className="flex items-center gap-1">🏆 达成 {record.achievementsCount} 种成就</span>
                            </div>
                          </div>

                          {/* Score metrics */}
                          <div className="text-right shrink-0">
                            <div className="text-2xl font-black text-sky-400 tracking-tight leading-none">
                              {record.score.toLocaleString()}
                            </div>
                            <div className="text-[10px] text-white/30 font-bold tracking-widest mt-1">
                              {new Date(record.createdAt).toLocaleDateString('zh-CN', {
                                month: '2-digit',
                                day: '2-digit',
                                hour: '2-digit',
                                minute: '2-digit'
                              })}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Standalone Character Selection Modal */}
      <AnimatePresence>
        {showCharacterModal && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/85 z-[999] p-4 font-sans select-text overflow-y-auto">
            {/* Backdrop Click Dismiss */}
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 0.7 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowCharacterModal(false)}
              className="absolute inset-0 bg-slate-950/80 backdrop-blur-md"
            />
            
            {/* Modal Container */}
            <motion.div 
              initial={{ scale: 0.95, opacity: 0, y: 20 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.95, opacity: 0, y: 20 }}
              transition={{ type: "spring", duration: 0.4 }}
              className="relative w-full max-w-5xl bg-slate-900 border border-white/10 rounded-3xl overflow-hidden shadow-2xl flex flex-col max-h-[90vh]"
            >
              {/* Close Button */}
              <button 
                onClick={() => setShowCharacterModal(false)}
                className="absolute top-5 right-5 p-2 rounded-full bg-white/5 hover:bg-white/10 text-white/70 hover:text-white transition-all active:scale-95 z-20"
                title="关闭"
              >
                <X size={18} />
              </button>

              {/* Modal Core Contents */}
              <div className="p-6 md:p-8 flex flex-col h-full overflow-y-auto">
                <div className="mb-6 text-left">
                  <h2 className="text-2xl md:text-3xl font-black text-transparent bg-clip-text bg-gradient-to-r from-blue-200 to-blue-500 flex items-center gap-2">
                    <span>🐟</span> 选择你的深海角色
                  </h2>
                  <p className="text-xs md:text-sm text-blue-200/60 mt-1">
                    每只鱼都有独特的外观风格、尾部特技与优美轨迹，同时具有不同的成长属性。
                  </p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-stretch flex-grow min-h-0">
                  {/* Left list - grid layout of characters */}
                  <div className="md:col-span-6 flex flex-col h-full min-h-0 text-left">
                    <h3 className="text-xs font-black tracking-wider uppercase text-blue-400 mb-3 px-1">角色库</h3>
                    <div 
                      className="grid grid-cols-2 gap-2 overflow-y-auto pr-2 max-h-[360px] md:max-h-[440px]"
                      style={{
                        scrollbarWidth: 'thin',
                        scrollbarColor: 'rgba(59, 130, 246, 0.3) rgba(255, 255, 255, 0.02)'
                      }}
                    >
                      {FISH_PRESETS.map((preset) => {
                        const isSelected = selectedFishId === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => setSelectedFishId(preset.id)}
                            className={`flex items-center gap-2.5 px-3 py-3 rounded-xl border transition-all text-left group shrink-0 ${
                              isSelected
                                ? 'bg-blue-600/30 border-blue-500 shadow-[0_0_15px_rgba(37,99,235,0.25)] text-white'
                                : 'bg-white/5 border-white/5 hover:bg-white/10 hover:border-white/10 text-white/70'
                            }`}
                          >
                            <div 
                              className="w-9 h-9 rounded-lg flex items-center justify-center font-bold text-lg relative shrink-0"
                              style={{ backgroundColor: `${preset.color}20`, border: `1px solid ${preset.color}` }}
                            >
                              <span style={{ color: preset.color }}>🐟</span>
                            </div>
                            <div className="flex-grow overflow-hidden">
                              <div className="font-bold text-xs truncate flex items-center gap-1">
                                {preset.name}
                                {isSelected && <span className="w-1.5 h-1.5 rounded-full bg-blue-400 animate-pulse" />}
                              </div>
                              <div className="text-[10px] text-white/40 font-medium truncate group-hover:text-white/60">
                                {preset.subName}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Right Column: Character presentation pedestal & confirm button */}
                  <div className="md:col-span-6 flex flex-col bg-slate-950/40 rounded-2xl p-5 border border-white/5 relative overflow-hidden justify-between text-left">
                    <div className="absolute inset-0 bg-radial-at-t from-blue-500/10 via-transparent to-transparent pointer-events-none" />
                    
                    <div className="flex flex-col items-center text-center relative z-10 w-full">
                      <h4 className="text-xs font-black tracking-wider uppercase text-blue-400 mb-4 self-start">当前选择预览</h4>
                      
                      <div className="bg-slate-950/60 border border-white/10 rounded-2xl p-4 shrink-0 flex items-center justify-center relative w-44 h-44 mb-4 max-w-full">
                        <FishPreview 
                          color={FISH_PRESETS.find(f => f.id === selectedFishId)?.color || '#FFA500'}
                          selectedFishId={selectedFishId}
                          isFacingLeft={false}
                        />
                        <div className="absolute bottom-2 px-3 py-1 bg-black/60 rounded-full text-[11px] font-bold tracking-wider text-blue-200 border border-white/5">
                          LIVE 预览
                        </div>
                      </div>

                      <div className="text-center w-full">
                        <div className="inline-block bg-blue-500/20 text-blue-300 text-xs font-bold px-2.5 py-1 rounded-full mb-2">
                          {FISH_PRESETS.find(f => f.id === selectedFishId)?.subName || ''}
                        </div>
                        <h4 className="text-2xl font-black text-white leading-none">
                          {FISH_PRESETS.find(f => f.id === selectedFishId)?.name || ''}
                        </h4>
                        <p className="text-xs text-blue-100/70 mt-3 leading-relaxed bg-white/5 border border-white/5 p-3 rounded-xl max-w-sm mx-auto line-clamp-3">
                          {FISH_PRESETS.find(f => f.id === selectedFishId)?.description || ''}
                        </p>
                      </div>
                    </div>

                    <div className="mt-4 border-t border-white/5 pt-4">
                      {/* Attributes list */}
                      <div className="grid grid-cols-3 gap-3 mb-4">
                        {/* Speed */}
                        <div className="text-center bg-white/5 p-2 rounded-xl">
                          <div className="text-[10px] text-white/50 mb-0.5">⚡ 鱼速</div>
                          <div className="text-xs font-extrabold text-blue-400">
                            {FISH_PRESETS.find(f => f.id === selectedFishId)?.speed || 5}/10
                          </div>
                        </div>
                        {/* Power */}
                        <div className="text-center bg-white/5 p-2 rounded-xl">
                          <div className="text-[10px] text-white/50 mb-0.5">🦈 咬合</div>
                          <div className="text-xs font-extrabold text-purple-400">
                            {FISH_PRESETS.find(f => f.id === selectedFishId)?.power || 5}/10
                          </div>
                        </div>
                        {/* Magnet */}
                        <div className="text-center bg-white/5 p-2 rounded-xl">
                          <div className="text-[10px] text-white/50 mb-0.5">✨ 磁力</div>
                          <div className="text-xs font-extrabold text-emerald-400">
                            {FISH_PRESETS.find(f => f.id === selectedFishId)?.charm || 5}/10
                          </div>
                        </div>
                      </div>

                      {/* Confirm/Confirm Select button */}
                      <button
                        onClick={() => setShowCharacterModal(false)}
                        className="w-full py-2.5 rounded-xl bg-gradient-to-r from-blue-500 to-indigo-600 hover:from-blue-600 hover:to-indigo-700 font-extrabold text-xs tracking-wider text-white transition-all active:scale-[0.98] shadow-lg shadow-indigo-950/40"
                      >
                        确认出战角色
                      </button>
                    </div>

                  </div>
                </div>

              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* 🎬 广告播放与交互小游戏弹窗 (Simulated Interactive Ad Modal) */}
      <AnimatePresence>
        {showAdModal && (
          <div className="absolute inset-0 flex items-center justify-center bg-slate-950/95 z-[1000] p-4 overflow-y-auto">
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="relative w-full max-w-md bg-gradient-to-b from-slate-900 to-slate-950 border border-emerald-500/30 rounded-3xl overflow-hidden shadow-[0_0_50px_rgba(16,185,129,0.25)] flex flex-col p-6 text-center font-sans select-none"
            >
              <div className="absolute top-4 left-4 bg-black/60 px-2 py-0.5 rounded text-[9px] font-black tracking-widest text-emerald-400 border border-emerald-500/20 uppercase">
                广告 | Sponsor Ad
              </div>

              <div className="absolute top-4 right-4 text-xs font-bold text-slate-400 bg-white/5 px-2.5 py-0.5 rounded-full flex items-center gap-1">
                ⏱️ {adCountdown > 0 ? `${adCountdown} 秒` : '播放已完成'}
              </div>

              {/* Ad Header/Brand */}
              <div className="mt-6 mb-4">
                <h3 className="text-xl font-black text-transparent bg-clip-text bg-gradient-to-r from-emerald-400 to-teal-300 tracking-tight flex justify-center items-center gap-1.5 leading-none">
                  🦈 狂暴大鲨鱼：吞噬进化
                </h3>
                <p className="text-[10px] text-emerald-300/60 font-bold uppercase tracking-wider mt-1.5">
                  全网最爽休闲吞噬手游 随时随地爆金币
                </p>
              </div>

              {/* Playable Clicker Area */}
              <div className="bg-slate-950 rounded-2xl border border-white/5 p-4 my-2 relative overflow-hidden flex flex-col items-center justify-center h-48 group">
                <div className="absolute inset-0 bg-[radial-gradient(circle_at_center,rgba(16,185,129,0.06)_0%,transparent_70%)] pointer-events-none" />
                
                {/* Simulated game objects */}
                <div className="relative w-full flex justify-around items-center h-28">
                  {/* Left Side: Shark */}
                  <motion.div 
                    animate={{ 
                      scale: [1, 1.1 - 0.05 * Math.min(10, playableClicks / 5), 1],
                      x: [0, Math.sin(playableClicks) * 10, 0]
                    }}
                    transition={{ duration: 0.2 }}
                    className="text-5xl select-none"
                  >
                    🦈
                  </motion.div>

                  {/* Feeding arrow/heart */}
                  <div className="flex flex-col items-center justify-center">
                    <motion.span 
                      key={playableClicks}
                      initial={{ scale: 0.4, opacity: 0, y: 10 }}
                      animate={{ scale: 1, opacity: [0, 1, 1, 0], y: -20 }}
                      className="text-lg font-black text-emerald-400 select-none absolute"
                    >
                      +{1 + playableClicks * 50} 金币
                    </motion.span>
                    <span className="text-xs text-slate-500 tracking-wider">👉 连击喂食 👈</span>
                  </div>

                  {/* Right Side: Small Fish Trigger */}
                  <motion.button
                    whileTap={{ scale: 0.8 }}
                    onClick={() => {
                      setPlayableClicks(prev => prev + 1);
                    }}
                    className="w-16 h-16 rounded-full bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-3xl hover:bg-emerald-500/20 transition-colors cursor-pointer shadow-[0_0_15px_rgba(16,185,129,0.2)] active:scale-90 select-none"
                  >
                    🐟
                  </motion.button>
                </div>

                <div className="text-xs text-slate-400 font-bold z-10">
                  吞噬成效: 已成功喂食 <span className="text-emerald-400 font-extrabold">{playableClicks}</span> 次
                </div>
                <div className="text-[10px] text-slate-500 mt-1">
                  （提示：点击右侧 🐟 狂喂小鱼，可消磨等待时间！）
                </div>
              </div>

              {/* Simulated Benefits */}
              <div className="bg-slate-900/50 border border-white/5 rounded-xl p-3 flex items-center justify-between my-2 text-left">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center text-lg">💰</div>
                  <div>
                    <h5 className="text-xs font-extrabold text-white">本条广告预估分红</h5>
                    <p className="text-[10px] text-slate-400 mt-0.5">将直接入账至累计赞助池</p>
                  </div>
                </div>
                <div className="text-lg font-black text-emerald-400">
                  +¥{(0.5 + (playableClicks * 0.01)).toFixed(2)}
                </div>
              </div>

              {/* Action button */}
              <div className="mt-4">
                {adCountdown > 0 ? (
                  <button
                    disabled
                    className="w-full py-4 bg-slate-800 border border-slate-700 text-slate-400 rounded-full text-sm font-bold tracking-widest cursor-not-allowed flex items-center justify-center gap-2"
                  >
                    <Loader2 className="animate-spin text-slate-400 animate-infinite" size={16} />
                    正在连接安全通道...还剩 {adCountdown} 秒
                  </button>
                ) : (
                  <motion.button
                    initial={{ scale: 0.95 }}
                    animate={{ scale: [1, 1.02, 1] }}
                    transition={{ repeat: Infinity, duration: 1.5 }}
                    onClick={completeAdAndRevive}
                    className="w-full py-4 bg-gradient-to-r from-yellow-400 via-amber-400 to-orange-500 hover:from-yellow-500 hover:to-orange-600 text-slate-950 font-black text-lg rounded-full transition-all tracking-wider shadow-[0_0_25px_rgba(251,191,36,0.5)] cursor-pointer"
                  >
                    🎁 完成观看，立即满血复活续命！
                  </motion.button>
                )}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
