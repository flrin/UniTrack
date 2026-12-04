import type { CapacitorConfig } from '@capacitor/cli'

// The web build comes from the student frontend. `npm run sync` in this folder builds it with
// VITE_API_BASE_URL set to UNITRACK_API_URL, then copies it into android/ and ios/.
const config: CapacitorConfig = {
  appId: 'com.unitrack.student',
  appName: 'UniTrack',
  webDir: '../frontend/dist',
  server: {
    // The Android WebView origin becomes https://localhost (see the backend CORS list).
    androidScheme: 'https',
  },
}

export default config
