// src/firebase.js
import { initializeApp } from "firebase/app";
import { getFirestore } from "firebase/firestore";

const firebaseConfig = {
  apiKey: "AIzaSyBvx6hZjaHArry88_iVtjRaEhX8hAixQHg",
  authDomain: "tm-project-6159.firebaseapp.com",
  projectId: "tm-project-6159",
  storageBucket: "tm-project-6159.firebasestorage.app",
  messagingSenderId: "1022898051486",
  appId: "1:1022898051486:web:b56ed76d3a758b0e749e8f",
  measurementId: "G-6F7F31RQ8K"
};

// Initialize Firebase
const app = initializeApp(firebaseConfig);
const db = getFirestore(app);

export { db };