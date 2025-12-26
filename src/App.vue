<script setup>
import PresentationCoach from './components/PresentationCoach.vue'
</script>

<template>
  <div class="min-h-screen relative overflow-hidden">
    <!-- Animated Background Particles -->
    <div class="fixed inset-0 pointer-events-none">
      <div v-for="i in 20" :key="i" 
           class="particle"
           :style="{
             left: `${Math.random() * 100}%`,
             animationDelay: `${Math.random() * 15}s`,
             animationDuration: `${15 + Math.random() * 10}s`
           }">
      </div>
    </div>

    <!-- Main Content -->
    <PresentationCoach />
  </div>
</template>
