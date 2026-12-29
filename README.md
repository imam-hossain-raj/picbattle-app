# PicBattle

PicBattle is a responsive photo and short-reel challenge app based on the supplied HTML prototype. Community content is hidden until a user has signed in with a verified Firebase account.

## What works on Firebase Spark

- Email/password sign-up and sign-in with Firebase email-verification links (Firebase sends a link, not a numeric email code).
- Required phone contact field saved only in the signed-in user's private Firestore record; the number is not SMS-verified or shown publicly.
- A searchable country-code and flag picker covering 249 calling-code entries, defaulting to Bangladesh (+880).
- Challenge, entry, vote, like, comment, follow, profile, and admin data stored in Firestore.
- JPEG photos are re-encoded in the browser and stored in Firestore as base64 data, capped at 650,000 characters per media field.
- MP4/WebM reels are uploaded manually and capped at 320 KB so the base64 data stays under the Firestore document limit. Video metadata is not stripped.
- Admin moderation, user blocking, and role changes are guarded by Firestore Security Rules, not by client-only role checks.
- No Google sign-in, SMS, Firebase Storage, Cloud Functions, IP tracking, or external tracking services are used.

## Local setup

1. Enable **Email/Password** in Firebase Authentication and create or select a Cloud Firestore database.
2. Register a Firebase Web app in the project. Copy `.env.example` to `.env.local` and fill in the Web app's public configuration values.
3. Install Node.js 24.12 or newer, then run:

   ```sh
   npm install
   npm run dev
   ```

4. Configure Firestore Security Rules before using live data. `firestore.picbattle.rules` contains PicBattle's isolated rules for review and merging. The Firebase project is shared with CreatGeo, so do **not** deploy that file as the complete project ruleset. Preserve the existing CreatGeo rules and add the PicBattle helper functions and collection match blocks to the live rules source. This repository's `firebase.json` deliberately does not configure Firestore Rules deployment.

Firebase Web app values are public client identifiers. Never add a password, Admin SDK key, or service-account file to `.env.local` or the repository. No project configuration is fabricated here.

## First administrator

Sign up or sign in with the verified `mral3x000@gmail.com` account. Once PicBattle's rules are merged into the project's live rules and the account's profile exists, the app offers **Set up first administrator**. The first-admin transaction can only be claimed by that verified email and creates an immutable bootstrap lock together with its admin record. Later promotions and blocks require an existing administrator; clients cannot grant themselves roles or remove their own admin record.

## Android APK

The country calling-code metadata is bundled from [staticdata.dev's countries dataset](https://staticdata.dev/datasets/countries/) (MIT license); only ISO code, country name, calling code, and flag are included.

The Android app is a Capacitor wrapper around the same responsive interface, with a branded launcher icon and animated opening screen. Firebase Web Authentication and Firestore run in the WebView; Android Firebase configuration and signing SHA-1 are not needed for this email-only flow.

For a local debug build, install JDK 21 and Android SDK Platform 37 / Build Tools 37.0.0, then run:

```sh
npm install
npm run build
npx cap sync android
android\gradlew.bat assembleDebug
```

The APK is written to `android\app\build\outputs\apk\debug\app-debug.apk`. The **Build Android APK** GitHub Actions workflow also builds a debug APK; configure the five `VITE_FIREBASE_*` repository variables to bake in Firebase Web app configuration. Without them, sign-in and community features remain unavailable and no sample gallery is shown.

## Build and tests

```sh
npm test
npm run build
```

Until the project's existing live Firestore Rules are merged with the PicBattle rules, configured clients cannot read or write PicBattle collections. Do not deploy Hosting or Rules to the shared Firebase project without reviewing its current configuration and getting the project owner's approval.
