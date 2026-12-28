# PicBattle

PicBattle is a responsive photography challenge and voting app based on the supplied HTML prototype. The original sample photography and layouts remain available as a read-only preview. Real sign-in, uploads, votes, profiles, and moderation require Firebase configuration.

## Local setup

1. Install Node.js 24.12 or newer for the frontend dependency tree. Cloud Functions are configured to run on Node.js 20.
2. Create a Firebase project and register a Web app. Enable Email/Password authentication; enable Google authentication only if you want that sign-in option.
3. Copy `.env.example` to `.env.local` and replace the `YOUR_...` values with the Firebase Web app configuration from that project. These are public client identifiers, not Admin SDK credentials.
4. Install and start the frontend:

   ```sh
   npm install
   npm run dev
   ```

5. Install the Firebase CLI, sign in, and select the project (`firebase use --add` creates an ignored local `.firebaserc`). Enable Firestore and Storage in that project. To run the trusted backend locally, install the Functions dependencies separately and start the emulators:

   ```sh
   npm install --global firebase-tools
   firebase login
   firebase use --add
   cd functions
   npm install
   npm test
   cd ..
   firebase emulators:start --only auth,functions,firestore,storage
   ```

   Set `VITE_USE_FIREBASE_EMULATORS=true` in `.env.local` when the Auth and Functions emulators are running.

6. To deploy to a real project, build first and explicitly review the selected project before running `firebase deploy --only functions,firestore:rules,storage,hosting`.

The app does not connect to a real Firebase project until valid web-app configuration is supplied. No project ID, service-account file, password, or Admin SDK secret is included in this repository.

## Firebase security model

- The browser uses Firebase Authentication for email/password and optional Google sign-in. Email/password accounts must verify their email before using app data.
- Every app data or image request goes through the `picbattleApi` Cloud Function. The function checks the trusted request IP and account suspension before reading or changing application data.
- Cloud Functions record only the latest observed IP in the server-only `privateUsers` collection. Admin responses expose it only to an authenticated administrator. IP block keys are SHA-256 hashes; block records are not client-readable.
- Firestore and Storage client rules deny all direct access. This is intentional: Firebase Rules do not provide a trustworthy client IP predicate, so routing the app through Functions is required for IP-block enforcement.
- Admin actions require both the current Firebase Authentication custom claim and a server-only admin-roster record. Role changes are server-side, and a transaction prevents removing the final rostered administrator. The client cannot write roles or private IP records. Suspending a user disables the Auth account, records a server-side block, and revokes refresh tokens.
- Functions use the Firebase-managed runtime identity and Admin SDK; do not generate or commit a service-account key.
- Every new photo is stored privately and remains out of public feeds until an administrator manually approves it. Browser canvas re-encoding strips embedded image metadata; PicBattle does not claim to run an automated image-safety scanner.

## First administrator setup

After configuring a project and deploying the Functions and security rules, create or sign in to the verified Firebase account `mral3x000@gmail.com`. The app shows an explicit **Set up first administrator** action for that account. The callable verifies the exact email and verified status, claims the one-time `system/firstAdmin` lock transactionally, and assigns the `admin` custom claim with the Admin SDK. It requires no password in source, environment files, or deployment scripts. Only an administrator can later promote or demote other users.

## Android APK

The Android app is a Capacitor wrapper around the same responsive PicBattle interface. The standard Android login form supports email/password sign-in; after Firebase verifies the account's server-side admin role, administrators are sent directly to the control panel. Google sign-in uses a browser popup and may not work inside Android WebView.

For a local build, install Node.js 24.12+, JDK 21, and Android Studio with Android SDK Platform 36 and Build Tools 36.0.0. Then run:

```sh
npm install
npm run build
npx cap add android
npm run android:sync
```

Open the generated `android` project in Android Studio and build its debug APK, or run `android\gradlew.bat assembleDebug` on Windows (`./android/gradlew assembleDebug` on macOS/Linux) from the repository root. The APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`.

The **Build Android APK** GitHub Actions workflow also builds a debug APK on pushes to the default branch and can be started manually. Download `picbattle-debug-apk` from the completed workflow run's artifacts. It includes Firebase web configuration only when the repository's Actions variables `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, and `VITE_FIREBASE_APP_ID` are set. These are public client identifiers, not Admin SDK credentials. Without them the APK opens in read-only preview mode. Real sign-in and admin actions also require the selected Firebase project's Authentication setup and deployed Functions/security rules described above; no Firebase project or credentials are bundled here.

## Build and tests

```sh
npm test
npm run build
```

The Functions test command covers the IP normalization and hashing helpers used by IP blocking. Review the selected Firebase project and current billing requirements before deploying Functions, Storage rules, Firestore rules, or Hosting.
