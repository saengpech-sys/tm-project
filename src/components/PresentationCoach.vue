<script setup>
import { ref, onMounted, onUnmounted, computed, watch } from 'vue';
import * as tmImage from '@teachablemachine/image';
import { db } from '../firebase';
import { collection, addDoc, serverTimestamp, query, orderBy, limit, onSnapshot } from 'firebase/firestore';

// --- Configuration ---
const MODEL_PATH = '/model/';

// --- Scoring Rules ---
const SCORING_RULES = {
  'แมว': { threshold: 0.80, points: 10, type: 'positive' },
  'กระต่าย': { threshold: 0.80, points: 10, type: 'positive' },
  'หมา': { threshold: 0.80, points: -5, type: 'negative' }
};

// --- State ---
const videoRef = ref(null);
const isReady = ref(false);
const isRecording = ref(false);
const currentPrediction = ref([]);
const sessionResult = ref(null);
const recordingTime = ref(0);
const studentName = ref('');
const isFrontCamera = ref(true);
const isMobile = ref(false);
const isLoading = ref(false);
const currentScore = ref(0);
const scoreHistory = ref([]);
const showHistoryPage = ref(false);
const historyRecords = ref([]);
const lastScoreChange = ref(null);

// --- AI Variables ---
let model, webcam, requestID, timerInterval;
let scoreDebounce = {};
let totalFrames = 0;
let classFrames = {};

// Get best prediction
const bestPrediction = computed(() => {
  if (currentPrediction.value.length === 0) return null;
  return currentPrediction.value.reduce((prev, current) => 
    (prev.probability > current.probability) ? prev : current
  );
});

// Format time
const formatTime = (seconds) => {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
};

// Calculate score based on prediction
const calculateScore = (className, probability) => {
  const rule = SCORING_RULES[className];
  if (!rule) return 0;
  if (probability >= rule.threshold) {
    return rule.points;
  }
  return 0;
};

// Add score with debounce (prevent rapid scoring)
const addScore = (className, points, probability) => {
  const now = Date.now();
  if (!scoreDebounce[className] || (now - scoreDebounce[className]) > 1000) {
    scoreDebounce[className] = now;
    currentScore.value += points;
    
    const historyEntry = {
      className,
      points,
      probability: Math.round(probability * 100),
      time: new Date().toLocaleTimeString('th-TH'),
      type: points > 0 ? 'positive' : 'negative'
    };
    scoreHistory.value.unshift(historyEntry);
    lastScoreChange.value = historyEntry;
    
    // Clear animation after 1.5s
    setTimeout(() => {
      if (lastScoreChange.value === historyEntry) {
        lastScoreChange.value = null;
      }
    }, 1500);
  }
};

// Fetch history from Firebase
const fetchHistory = () => {
  const q = query(
    collection(db, 'score_sessions'),
    orderBy('timestamp', 'desc'),
    limit(50)
  );
  
  onSnapshot(q, (snapshot) => {
    historyRecords.value = snapshot.docs.map(doc => ({
      id: doc.id,
      ...doc.data(),
      date: doc.data().timestamp?.toDate().toLocaleString('th-TH') || 'N/A'
    }));
  });
};

// Check if device is mobile/tablet
const checkMobile = () => {
  isMobile.value = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) || 
                   (window.innerWidth <= 1024);
};

// 1. Init System
const initAI = async (flip = true) => {
  try {
    isLoading.value = true;
    checkMobile();
    
    const modelURL = MODEL_PATH + 'model.json';
    const metadataURL = MODEL_PATH + 'metadata.json';
    
    if (!model) {
      model = await tmImage.load(modelURL, metadataURL);
    }
    
    // Stop existing webcam if any
    if (webcam) {
      webcam.stop();
      if (videoRef.value && webcam.canvas) {
        videoRef.value.removeChild(webcam.canvas);
      }
    }
    
    // Get responsive size based on screen
    const size = Math.min(400, window.innerWidth - 48);
    
    webcam = new tmImage.Webcam(size, size, flip);
    
    // Set facing mode for mobile devices
    const facingMode = isFrontCamera.value ? 'user' : 'environment';
    await webcam.setup({ facingMode: facingMode });
    await webcam.play();
    
    videoRef.value.appendChild(webcam.canvas);
    webcam.canvas.style.borderRadius = '20px';
    webcam.canvas.style.maxWidth = '100%';
    webcam.canvas.style.height = 'auto';
    isReady.value = true;
    isLoading.value = false;
    loop();
  } catch (error) {
    console.error('Error loading model:', error);
    isLoading.value = false;
  }
};

// Switch Camera (front/back)
const switchCamera = async () => {
  if (!isReady.value || isLoading.value) return;
  
  isFrontCamera.value = !isFrontCamera.value;
  
  // Stop current loop
  if (requestID) {
    cancelAnimationFrame(requestID);
  }
  
  // Reinitialize with new camera
  await initAI(isFrontCamera.value);
};

const loop = async () => {
  webcam.update();
  await predict();
  requestID = window.requestAnimationFrame(loop);
};

// 2. Prediction Logic
const predict = async () => {
  const prediction = await model.predict(webcam.canvas);
  currentPrediction.value = prediction;

  if (isRecording.value) {
    totalFrames++;
    
    const bestClass = prediction.reduce((prev, current) => 
      (prev.probability > current.probability) ? prev : current
    );

    if (!classFrames[bestClass.className]) {
      classFrames[bestClass.className] = 0;
    }
    classFrames[bestClass.className]++;
    
    // Real-time scoring
    const scorePoints = calculateScore(bestClass.className, bestClass.probability);
    if (scorePoints !== 0) {
      addScore(bestClass.className, scorePoints, bestClass.probability);
    }
  }
};

// 3. Control Functions
const startSession = () => {
  totalFrames = 0;
  classFrames = {};
  recordingTime.value = 0;
  sessionResult.value = null;
  currentScore.value = 0;
  scoreHistory.value = [];
  scoreDebounce = {};
  isRecording.value = true;
  
  timerInterval = setInterval(() => {
    recordingTime.value++;
  }, 1000);
};

const stopSession = async () => {
  isRecording.value = false;
  clearInterval(timerInterval);
  
  // Calculate results for each class
  const results = Object.entries(classFrames).map(([className, frames]) => ({
    className,
    percentage: totalFrames > 0 ? Math.round((frames / totalFrames) * 100) : 0,
    frames
  })).sort((a, b) => b.percentage - a.percentage);

  const topResult = results[0] || { className: 'N/A', percentage: 0 };
  
  sessionResult.value = {
    topClass: topResult.className,
    score: topResult.percentage,
    allResults: results,
    duration: recordingTime.value,
    date: new Date().toLocaleString('th-TH'),
    finalScore: currentScore.value,
    scoreHistory: [...scoreHistory.value]
  };

  // Save to Firebase (both logs and score session)
  try {
    await addDoc(collection(db, "presentation_logs"), {
      studentName: studentName.value || "ไม่ระบุชื่อ",
      topClass: topResult.className,
      score: topResult.percentage,
      allResults: results,
      durationSeconds: recordingTime.value,
      timestamp: serverTimestamp()
    });
    
    // Save score session
    await addDoc(collection(db, "score_sessions"), {
      studentName: studentName.value || "ไม่ระบุชื่อ",
      finalScore: currentScore.value,
      scoreHistory: scoreHistory.value.slice(0, 100), // Limit to 100 entries
      durationSeconds: recordingTime.value,
      topClass: topResult.className,
      allResults: results,
      timestamp: serverTimestamp()
    });
  } catch (e) {
    console.error("Error saving:", e);
  }
};

const resetSession = () => {
  sessionResult.value = null;
  totalFrames = 0;
  classFrames = {};
  recordingTime.value = 0;
  currentScore.value = 0;
  scoreHistory.value = [];
  scoreDebounce = {};
};

// Toggle history page
const toggleHistoryPage = () => {
  showHistoryPage.value = !showHistoryPage.value;
};

onMounted(() => {
  initAI();
  fetchHistory();
  window.addEventListener('resize', checkMobile);
});

onUnmounted(() => {
  if (webcam) webcam.stop();
  if (requestID) cancelAnimationFrame(requestID);
  if (timerInterval) clearInterval(timerInterval);
  window.removeEventListener('resize', checkMobile);
});
</script>

<template>
  <div class="min-h-screen py-4 sm:py-8 px-3 sm:px-4">
    <!-- Header -->
    <header class="text-center mb-4 sm:mb-8 fade-in relative">
      <!-- History Button -->
      <button @click="toggleHistoryPage" 
              class="absolute right-0 top-0 glass px-3 py-2 sm:px-4 sm:py-2 rounded-xl text-white flex items-center gap-2 hover:bg-white/10 transition-all">
        <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-3 7h3m-3 4h3m-6-4h.01M9 16h.01"/>
        </svg>
        <span class="hidden sm:inline text-sm">ประวัติ</span>
      </button>
      
      <div class="inline-flex items-center gap-2 sm:gap-3 mb-2 sm:mb-4">
        <div class="w-10 h-10 sm:w-12 sm:h-12 rounded-xl bg-gradient-to-br from-indigo-500 to-purple-600 flex items-center justify-center">
          <svg class="w-6 h-6 sm:w-7 sm:h-7 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M5 18h8a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v8a2 2 0 002 2z"/>
          </svg>
        </div>
        <h1 class="text-2xl sm:text-4xl font-black bg-gradient-to-r from-indigo-400 via-purple-400 to-pink-400 bg-clip-text text-transparent">
          AI Vision Coach
        </h1>
      </div>
      <p class="text-gray-400 text-sm sm:text-lg">ระบบวิเคราะห์ภาพด้วย AI อัจฉริยะ</p>
    </header>
    
    <!-- History Page Modal -->
    <div v-if="showHistoryPage" class="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div class="glass rounded-2xl sm:rounded-3xl p-4 sm:p-6 w-full max-w-2xl max-h-[90vh] overflow-hidden flex flex-col">
        <div class="flex items-center justify-between mb-4">
          <h2 class="text-xl sm:text-2xl font-bold text-white flex items-center gap-2">
            <svg class="w-6 h-6 text-purple-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/>
            </svg>
            ประวัติคะแนน
          </h2>
          <button @click="toggleHistoryPage" class="w-10 h-10 rounded-full bg-white/10 flex items-center justify-center text-white hover:bg-white/20 transition-all">
            <svg class="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/>
            </svg>
          </button>
        </div>
        
        <!-- Scoring Rules Info -->
        <div class="bg-white/5 rounded-xl p-3 mb-4">
          <h3 class="text-sm font-bold text-white mb-2">กฎการให้คะแนน:</h3>
          <div class="flex flex-wrap gap-2 text-xs sm:text-sm">
            <span class="bg-green-500/20 text-green-400 px-2 py-1 rounded-lg">🐱 แมว >80% = +10</span>
            <span class="bg-blue-500/20 text-blue-400 px-2 py-1 rounded-lg">🐰 กระต่าย >80% = +10</span>
            <span class="bg-red-500/20 text-red-400 px-2 py-1 rounded-lg">🐕 หมา >80% = -5</span>
          </div>
        </div>
        
        <!-- History List -->
        <div class="flex-1 overflow-y-auto space-y-2 sm:space-y-3">
          <div v-if="historyRecords.length === 0" class="text-center text-gray-400 py-8">
            <svg class="w-16 h-16 mx-auto mb-4 opacity-50" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2"/>
            </svg>
            <p>ยังไม่มีประวัติการเล่น</p>
          </div>
          
          <div v-for="record in historyRecords" :key="record.id" 
               class="bg-white/5 rounded-xl p-3 sm:p-4 hover:bg-white/10 transition-all">
            <div class="flex items-center justify-between mb-2">
              <div class="flex items-center gap-2">
                <div class="w-10 h-10 rounded-lg bg-gradient-to-br from-indigo-500 to-purple-600 flex items-center justify-center text-white font-bold">
                  {{ record.finalScore >= 0 ? '+' : '' }}{{ record.finalScore }}
                </div>
                <div>
                  <p class="text-white font-medium text-sm sm:text-base">{{ record.studentName }}</p>
                  <p class="text-gray-400 text-xs">{{ record.date }}</p>
                </div>
              </div>
              <div class="text-right">
                <p class="text-purple-400 font-bold text-sm">{{ formatTime(record.durationSeconds || 0) }}</p>
                <p class="text-gray-400 text-xs">{{ record.topClass }}</p>
              </div>
            </div>
            
            <!-- Score breakdown -->
            <div v-if="record.scoreHistory && record.scoreHistory.length > 0" class="mt-2 pt-2 border-t border-white/10">
              <div class="flex flex-wrap gap-1">
                <span v-for="(entry, idx) in record.scoreHistory.slice(0, 5)" :key="idx"
                      class="text-xs px-2 py-0.5 rounded-full"
                      :class="entry.type === 'positive' ? 'bg-green-500/20 text-green-400' : 'bg-red-500/20 text-red-400'">
                  {{ entry.className }} {{ entry.points > 0 ? '+' : '' }}{{ entry.points }}
                </span>
                <span v-if="record.scoreHistory.length > 5" class="text-xs text-gray-400 px-2 py-0.5">
                  +{{ record.scoreHistory.length - 5 }} more
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Main Content -->
    <div class="max-w-5xl mx-auto">
      <div class="grid lg:grid-cols-2 gap-8 items-start">
        
        <!-- Left: Webcam -->
        <div class="fade-in" style="animation-delay: 0.1s">
          <div class="glass rounded-2xl sm:rounded-3xl p-4 sm:p-6">
            <!-- Webcam Container -->
            <div class="webcam-frame relative bg-black/50 rounded-xl sm:rounded-2xl overflow-hidden">
              <div ref="videoRef" class="flex items-center justify-center min-h-[280px] sm:min-h-[400px]">
                <div v-if="!isReady || isLoading" class="text-center p-6 sm:p-8">
                  <div class="w-12 h-12 sm:w-16 sm:h-16 border-4 border-purple-500 border-t-transparent rounded-full animate-spin mx-auto mb-3 sm:mb-4"></div>
                  <p class="text-gray-400 text-sm sm:text-base">{{ isLoading ? 'กำลังสลับกล้อง...' : 'กำลังโหลดกล้อง...' }}</p>
                </div>
              </div>
              
              <!-- Recording Indicator -->
              <div v-if="isRecording" class="absolute top-3 left-3 sm:top-4 sm:left-4 flex items-center gap-1.5 sm:gap-2 bg-red-500/90 backdrop-blur-sm px-3 py-1.5 sm:px-4 sm:py-2 rounded-full">
                <span class="w-2.5 h-2.5 sm:w-3 sm:h-3 bg-white rounded-full rec-pulse"></span>
                <span class="text-white font-bold text-xs sm:text-sm">REC</span>
                <span class="text-white/80 text-xs sm:text-sm">{{ formatTime(recordingTime) }}</span>
              </div>
              
              <!-- Realtime Score Display -->
              <div v-if="isRecording" class="absolute top-3 right-3 sm:top-4 sm:right-4 flex flex-col items-end gap-1 z-20">
                <div class="bg-black/70 backdrop-blur-sm px-3 py-2 sm:px-4 sm:py-2 rounded-xl border border-white/20">
                  <div class="text-xs text-gray-400">คะแนน</div>
                  <div class="text-xl sm:text-2xl font-black" :class="currentScore >= 0 ? 'text-green-400' : 'text-red-400'">
                    {{ currentScore >= 0 ? '+' : '' }}{{ currentScore }}
                  </div>
                </div>
                <!-- Score Change Animation -->
                <transition name="score-pop">
                  <div v-if="lastScoreChange" 
                       class="px-3 py-1 rounded-full text-sm font-bold animate-bounce"
                       :class="lastScoreChange.type === 'positive' ? 'bg-green-500 text-white' : 'bg-red-500 text-white'">
                    {{ lastScoreChange.className }} {{ lastScoreChange.points > 0 ? '+' : '' }}{{ lastScoreChange.points }}
                  </div>
                </transition>
              </div>
              
              <!-- Camera Switch Button (Mobile/Tablet) - moves when recording -->
              <button v-if="isMobile && isReady && !isLoading && !isRecording"
                      @click="switchCamera"
                      class="absolute top-3 right-3 sm:top-4 sm:right-4 w-10 h-10 sm:w-12 sm:h-12 bg-black/60 backdrop-blur-sm rounded-full flex items-center justify-center text-white hover:bg-black/80 active:scale-95 transition-all z-20 border border-white/20">
                <svg class="w-5 h-5 sm:w-6 sm:h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/>
                </svg>
              </button>
              
              <!-- Camera Mode Indicator -->
              <div v-if="isMobile && isReady && !isRecording" class="absolute bottom-16 sm:bottom-20 left-3 sm:left-4 bg-black/60 backdrop-blur-sm px-2 py-1 sm:px-3 sm:py-1.5 rounded-full text-white text-xs sm:text-sm z-20">
                📷 {{ isFrontCamera ? 'กล้องหน้า' : 'กล้องหลัง' }}
              </div>

              <!-- Best Prediction Badge -->
              <div v-if="isReady && bestPrediction && !sessionResult && !isLoading" 
                   class="absolute bottom-3 left-3 right-3 sm:bottom-4 sm:left-4 sm:right-4 glass-dark rounded-lg sm:rounded-xl p-2 sm:p-3">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-white font-medium text-sm sm:text-base truncate">{{ bestPrediction.className }}</span>
                  <div class="flex items-center gap-1.5 sm:gap-2 flex-shrink-0">
                    <div class="w-16 sm:w-24 h-1.5 sm:h-2 bg-gray-700 rounded-full overflow-hidden">
                      <div class="h-full bg-gradient-to-r from-indigo-500 to-purple-500 progress-shine transition-all duration-300"
                           :style="{ width: `${bestPrediction.probability * 100}%` }"></div>
                    </div>
                    <span class="text-purple-400 font-bold text-xs sm:text-sm w-10 sm:w-12 text-right">
                      {{ (bestPrediction.probability * 100).toFixed(0) }}%
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <!-- Name Input -->
            <div class="mt-3 sm:mt-4">
              <input v-model="studentName" 
                     type="text" 
                     placeholder="ใส่ชื่อของคุณ (ไม่บังคับ)"
                     class="w-full bg-white/5 border border-white/10 rounded-lg sm:rounded-xl px-3 py-2.5 sm:px-4 sm:py-3 text-sm sm:text-base text-white placeholder-gray-500 focus:outline-none focus:border-purple-500 focus:ring-2 focus:ring-purple-500/20 transition-all">
            </div>

            <!-- Control Buttons -->
            <div class="mt-3 sm:mt-4 flex flex-col sm:flex-row gap-2 sm:gap-3">
              <button v-if="!isRecording && !sessionResult"
                      @click="startSession" 
                      :disabled="!isReady || isLoading"
                      class="flex-1 btn-glow bg-gradient-to-r from-green-500 to-emerald-600 hover:from-green-400 hover:to-emerald-500 text-white px-4 py-3 sm:px-6 sm:py-4 rounded-lg sm:rounded-xl font-bold text-base sm:text-lg disabled:opacity-50 disabled:cursor-not-allowed transition-all transform hover:scale-[1.02] active:scale-[0.98]">
                <span class="flex items-center justify-center gap-2">
                  <svg class="w-5 h-5 sm:w-6 sm:h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z"/>
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/>
                  </svg>
                  {{ isReady ? 'เริ่มวิเคราะห์' : 'กำลังโหลด...' }}
                </span>
              </button>

              <button v-if="isRecording"
                      @click="stopSession" 
                      class="flex-1 btn-glow bg-gradient-to-r from-red-500 to-rose-600 hover:from-red-400 hover:to-rose-500 text-white px-4 py-3 sm:px-6 sm:py-4 rounded-lg sm:rounded-xl font-bold text-base sm:text-lg transition-all transform hover:scale-[1.02] active:scale-[0.98]">
                <span class="flex items-center justify-center gap-2">
                  <svg class="w-5 h-5 sm:w-6 sm:h-6" fill="currentColor" viewBox="0 0 24 24">
                    <rect x="6" y="6" width="12" height="12" rx="2"/>
                  </svg>
                  หยุดวิเคราะห์
                </span>
              </button>

              <button v-if="sessionResult"
                      @click="resetSession" 
                      class="flex-1 btn-glow bg-gradient-to-r from-indigo-500 to-purple-600 hover:from-indigo-400 hover:to-purple-500 text-white px-4 py-3 sm:px-6 sm:py-4 rounded-lg sm:rounded-xl font-bold text-base sm:text-lg transition-all transform hover:scale-[1.02] active:scale-[0.98]">
                <span class="flex items-center justify-center gap-2">
                  <svg class="w-5 h-5 sm:w-6 sm:h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/>
                  </svg>
                  เริ่มใหม่
                </span>
              </button>
            </div>
          </div>
        </div>

        <!-- Right: Results Panel -->
        <div class="fade-in" style="animation-delay: 0.2s">
          <!-- Real-time Predictions -->
          <div v-if="isReady && !sessionResult" class="glass rounded-2xl sm:rounded-3xl p-4 sm:p-6 mb-4 sm:mb-6">
            <h2 class="text-lg sm:text-xl font-bold text-white mb-3 sm:mb-4 flex items-center gap-2">
              <svg class="w-4 h-4 sm:w-5 sm:h-5 text-purple-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"/>
              </svg>
              การวิเคราะห์แบบเรียลไทม์
            </h2>
            <div class="space-y-2 sm:space-y-3">
              <div v-for="p in currentPrediction" :key="p.className" 
                   class="bg-white/5 rounded-lg sm:rounded-xl p-2.5 sm:p-3 transition-all"
                   :class="{ 'ring-2 ring-purple-500 bg-purple-500/10': bestPrediction?.className === p.className }">
                <div class="flex items-center justify-between mb-1.5 sm:mb-2">
                  <span class="text-white font-medium text-sm sm:text-base">{{ p.className }}</span>
                  <span class="text-purple-400 font-bold text-sm sm:text-base">{{ (p.probability * 100).toFixed(1) }}%</span>
                </div>
                <div class="w-full h-1.5 sm:h-2 bg-gray-700 rounded-full overflow-hidden">
                  <div class="h-full rounded-full transition-all duration-300"
                       :class="bestPrediction?.className === p.className ? 'bg-gradient-to-r from-indigo-500 to-purple-500' : 'bg-gray-500'"
                       :style="{ width: `${p.probability * 100}%` }"></div>
                </div>
              </div>
            </div>
          </div>

          <!-- Session Results -->
          <div v-if="sessionResult" class="glass rounded-2xl sm:rounded-3xl p-4 sm:p-6 neon-border">
            <h2 class="text-xl sm:text-2xl font-bold text-white mb-4 sm:mb-6 text-center">ผลการวิเคราะห์</h2>
            
            <!-- Final Score Display -->
            <div class="flex justify-center mb-4 sm:mb-6">
              <div class="relative w-36 h-36 sm:w-48 sm:h-48">
                <div class="absolute inset-0 flex flex-col items-center justify-center rounded-full"
                     :class="sessionResult.finalScore >= 0 ? 'bg-gradient-to-br from-green-500/20 to-emerald-500/20 border-2 border-green-500/50' : 'bg-gradient-to-br from-red-500/20 to-rose-500/20 border-2 border-red-500/50'">
                  <span class="text-4xl sm:text-6xl font-black"
                        :class="sessionResult.finalScore >= 0 ? 'text-green-400' : 'text-red-400'">
                    {{ sessionResult.finalScore >= 0 ? '+' : '' }}{{ sessionResult.finalScore }}
                  </span>
                  <span class="text-gray-400 text-xs sm:text-sm font-medium">คะแนนรวม</span>
                </div>
              </div>
            </div>
            
            <!-- Score History (Recent) -->
            <div v-if="sessionResult.scoreHistory && sessionResult.scoreHistory.length > 0" class="mb-4 sm:mb-6">
              <h3 class="text-sm font-bold text-white mb-2 flex items-center gap-2">
                <svg class="w-4 h-4 text-purple-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/>
                </svg>
                ประวัติการให้คะแนน
              </h3>
              <div class="flex flex-wrap gap-1.5">
                <span v-for="(entry, idx) in sessionResult.scoreHistory.slice(0, 10)" :key="idx"
                      class="text-xs px-2 py-1 rounded-lg"
                      :class="entry.type === 'positive' ? 'bg-green-500/20 text-green-400' : 'bg-red-500/20 text-red-400'">
                  {{ entry.className }} {{ entry.points > 0 ? '+' : '' }}{{ entry.points }} ({{ entry.probability }}%)
                </span>
                <span v-if="sessionResult.scoreHistory.length > 10" class="text-xs text-gray-400 px-2 py-1">
                  +{{ sessionResult.scoreHistory.length - 10 }} รายการ
                </span>
              </div>
            </div>

            <!-- All Results -->
            <div class="space-y-2 sm:space-y-3 mb-4 sm:mb-6">
              <h3 class="text-sm font-bold text-white flex items-center gap-2">
                <svg class="w-4 h-4 text-indigo-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"/>
                </svg>
                สรุปการตรวจจับ
              </h3>
              <div v-for="(result, index) in sessionResult.allResults" :key="result.className"
                   class="flex items-center gap-2 sm:gap-3 bg-white/5 rounded-lg sm:rounded-xl p-2.5 sm:p-3">
                <div class="w-7 h-7 sm:w-8 sm:h-8 rounded-lg flex items-center justify-center font-bold text-xs sm:text-sm flex-shrink-0"
                     :class="index === 0 ? 'bg-gradient-to-br from-yellow-400 to-orange-500 text-white' : 'bg-gray-700 text-gray-400'">
                  {{ index + 1 }}
                </div>
                <div class="flex-1 min-w-0">
                  <div class="flex justify-between items-center mb-1 gap-2">
                    <span class="text-white font-medium text-sm sm:text-base truncate">{{ result.className }}</span>
                    <span class="text-purple-400 font-bold text-sm sm:text-base flex-shrink-0">{{ result.percentage }}%</span>
                  </div>
                  <div class="w-full h-1 sm:h-1.5 bg-gray-700 rounded-full overflow-hidden">
                    <div class="h-full bg-gradient-to-r from-indigo-500 to-purple-500 rounded-full"
                         :style="{ width: `${result.percentage}%` }"></div>
                  </div>
                </div>
              </div>
            </div>

            <!-- Stats -->
            <div class="grid grid-cols-2 gap-2 sm:gap-4">
              <div class="bg-white/5 rounded-lg sm:rounded-xl p-3 sm:p-4 text-center">
                <div class="text-lg sm:text-2xl font-bold text-white">{{ formatTime(sessionResult.duration) }}</div>
                <div class="text-gray-400 text-xs sm:text-sm">ระยะเวลา</div>
              </div>
              <div class="bg-white/5 rounded-lg sm:rounded-xl p-3 sm:p-4 text-center">
                <div class="text-xs sm:text-lg font-bold text-white">{{ sessionResult.date }}</div>
                <div class="text-gray-400 text-xs sm:text-sm">วันที่</div>
              </div>
            </div>

            <!-- Success Message -->
            <div class="mt-4 sm:mt-6 bg-green-500/20 border border-green-500/30 rounded-lg sm:rounded-xl p-3 sm:p-4 text-center">
              <div class="flex items-center justify-center gap-2 text-green-400">
                <svg class="w-4 h-4 sm:w-5 sm:h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7"/>
                </svg>
                <span class="font-medium text-sm sm:text-base">บันทึกข้อมูลเรียบร้อยแล้ว</span>
              </div>
            </div>
          </div>

          <!-- Info Card (when no results) -->
          <div v-if="!sessionResult" class="glass rounded-2xl sm:rounded-3xl p-4 sm:p-6">
            <h3 class="text-base sm:text-lg font-bold text-white mb-2 sm:mb-3 flex items-center gap-2">
              <svg class="w-4 h-4 sm:w-5 sm:h-5 text-indigo-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/>
              </svg>
              วิธีใช้งาน
            </h3>
            <ul class="space-y-1.5 sm:space-y-2 text-gray-400 text-sm sm:text-base">
              <li class="flex items-start gap-2">
                <span class="text-purple-400 mt-0.5 sm:mt-1">•</span>
                <span>กดปุ่ม "เริ่มวิเคราะห์" เพื่อเริ่มบันทึก</span>
              </li>
              <li class="flex items-start gap-2">
                <span class="text-purple-400 mt-0.5 sm:mt-1">•</span>
                <span>ระบบจะวิเคราะห์ภาพแบบเรียลไทม์</span>
              </li>
              <li class="flex items-start gap-2">
                <span class="text-purple-400 mt-0.5 sm:mt-1">•</span>
                <span>กดปุ่ม "หยุดวิเคราะห์" เพื่อดูผลสรุป</span>
              </li>
              <li v-if="isMobile" class="flex items-start gap-2">
                <span class="text-purple-400 mt-0.5 sm:mt-1">•</span>
                <span>กดไอคอน 🔄 เพื่อสลับกล้องหน้า-หลัง</span>
              </li>
              <li class="flex items-start gap-2">
                <span class="text-purple-400 mt-0.5 sm:mt-1">•</span>
                <span>ผลจะถูกบันทึกลงฐานข้อมูลอัตโนมัติ</span>
              </li>
            </ul>
            
            <!-- Scoring Rules -->
            <div class="mt-4 pt-4 border-t border-white/10">
              <h4 class="text-sm font-bold text-white mb-2">🎯 กฎการให้คะแนน:</h4>
              <div class="space-y-1.5 text-sm">
                <div class="flex items-center gap-2">
                  <span class="bg-green-500/20 text-green-400 px-2 py-0.5 rounded">🐱 แมว</span>
                  <span class="text-gray-400">มั่นใจ >80% = <span class="text-green-400 font-bold">+10</span></span>
                </div>
                <div class="flex items-center gap-2">
                  <span class="bg-blue-500/20 text-blue-400 px-2 py-0.5 rounded">🐰 กระต่าย</span>
                  <span class="text-gray-400">มั่นใจ >80% = <span class="text-green-400 font-bold">+10</span></span>
                </div>
                <div class="flex items-center gap-2">
                  <span class="bg-red-500/20 text-red-400 px-2 py-0.5 rounded">🐕 หมา</span>
                  <span class="text-gray-400">มั่นใจ >80% = <span class="text-red-400 font-bold">-5</span></span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Footer -->
    <footer class="text-center mt-8 sm:mt-12 text-gray-500 text-xs sm:text-sm px-4">
      <p>Powered by Teachable Machine & TensorFlow.js</p>
    </footer>
  </div>
</template>