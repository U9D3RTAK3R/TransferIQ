# TransferIQ Mobile — Setup, Dependencies & Run Guide

## 1. Prerequisites
- **Node.js:** `v22.13+`, `v24.3+` (tested on `v24.21.0`), or `v26+`
- **npm** (comes with Node)
- **Android testing:** Expo Go app on Android (or Android Studio Emulator), plus `eas-cli` if building a standalone `.apk`

---

## 2. Install Dependencies

### A. Root Backend (`~/Desktop/TransferIQ`)
```bash
cd ~/Desktop/TransferIQ
npm install
```

### B. Mobile App (`~/Desktop/TransferIQ/mobile`)
```bash
cd ~/Desktop/TransferIQ/mobile
npm ci
```

Key mobile dependencies (pre-configured in `mobile/package.json`):
- **Core / Navigation:** `expo` (~58.1.4), `expo-router` (~58.1.1), `react` (19.3.0), `react-native` (0.88.2), `react-native-safe-area-context`, `react-native-screens`
- **UI / Motion / Icons:** `react-native-reanimated`, `react-native-gesture-handler`, `react-native-svg`, `expo-haptics`, `expo-font`, `@expo-google-fonts/archivo`, `@expo-google-fonts/space-grotesk`, `@expo-google-fonts/fira-code`
- **Storage / Network / Location:** `@react-native-async-storage/async-storage`, `@react-native-community/netinfo`, `expo-location`
- **Native Cell-Tower Module:** Local Expo module in `mobile/modules/cell-locator/`

---

## 3. Environment Setup

### A. Root `.env` (`~/Desktop/TransferIQ/.env`)
Keeps your `irctc.dev` API key safely on the backend:
```dotenv
TRAIN_FEED_PROVIDER=live
LIVE_TRAIN_API_URL=https://api.irctc.dev/api/v1/live/{trainNumber}?date={travelDate}
LIVE_TRAIN_API_KEY=<your_irctc_dev_api_key>
LIVE_TRAIN_AUTH_MODE=x-api-key
LIVE_TRAIN_PROVIDER_NAME=irctc_dev
LIVE_TRAIN_DATE_PARAM=date
```

### B. Mobile `.env` (`~/Desktop/TransferIQ/mobile/.env`)
Copy from `.env.template`:
```bash
cd ~/Desktop/TransferIQ/mobile
cp .env.template .env
```
Set `EXPO_PUBLIC_API_URL` and `EXPO_PUBLIC_API_BASE_URL` based on your target:
- **Expo Web / `adb reverse`:** `http://localhost:8787`
- **Android Emulator:** `http://10.0.2.2:8787`
- **Physical Phone (same Wi-Fi):** `http://<YOUR-LAPTOP-LAN-IP>:8787`
- **Shareable APK (constant tunnel):** `https://<your-static-ngrok-or-cloudflare-domain>`

---

## 4. What to Run in Which Terminal

### Terminal 1 — Backend API (`~/Desktop/TransferIQ`)
```bash
cd ~/Desktop/TransferIQ
npm run dev:api
```
Wait for: `[transferiq-api] listening on http://localhost:8787`.

### Terminal 2 — Mobile App (`~/Desktop/TransferIQ/mobile`)
```bash
cd ~/Desktop/TransferIQ/mobile
npx expo start -c
```
- Press `w` for **Web preview** (`http://localhost:8081`)
- Press `a` for **Android Emulator**
- Scan the QR code with **Expo Go** on Android

### Terminal 3 *(Optional — Constant Public URL for External Devices / APK)*
- **ngrok static domain (free):**
  ```bash
  ngrok http --url=<your-static-domain>.ngrok-free.app 8787
  ```
- **Cloudflare Named Tunnel:**
  ```bash
  cloudflared tunnel run --url http://localhost:8787 transferiq
  ```

---

## 5. Typecheck & Build Shareable APK

Run inside `~/Desktop/TransferIQ/mobile`:
```bash
# TypeScript check
npx tsc --noEmit

# Build internal/shareable Android APK via EAS
npx eas build -p android --profile preview
```
