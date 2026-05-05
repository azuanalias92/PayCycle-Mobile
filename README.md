# PayCycle Mobile

React Native mobile app for managing recurring monthly commitments.

## Features

- Google sign-in using the PayCycle API browser-based OAuth flow
- Monthly recurring commitments that renew on the 1st day of each month
- Mark commitments as paid with sound feedback
- Swipe left on a commitment to reveal `Edit`
- Swipe farther left to trigger delete confirmation
- Demo mode for local app testing without live API access

## Project Structure

- `App.tsx` contains the main application flow and UI
- `ios/` contains the iOS native project
- `android/` contains the Android native project
- `assets/` contains icons and audio assets
- `__tests__/` contains Jest tests

## Requirements

- Node.js `>= 22.11.0`
- Xcode and CocoaPods for iOS
- Android Studio / Android SDK for Android

## Install

```bash
npm install
```

For iOS, also install pods:

```bash
cd ios
bundle install
bundle exec pod install
cd ..
```

## Run

Start Metro:

```bash
npm start
```

Run Android:

```bash
npm run android
```

Run iOS:

```bash
npm run ios
```

Release-mode iOS run:

```bash
npm run ios-deploy
```

## Scripts

- `npm start` starts Metro
- `npm run android` builds and runs the Android app
- `npm run ios` builds and runs the iOS app
- `npm run ios-deploy` runs the iOS app in Release mode
- `npm run lint` runs ESLint
- `npm test` runs Jest

## API Integration

The app expects the backend API to be available at:

```text
https://paycycle-api.traone.workers.dev
```

The current sign-in flow:

1. Open Google login in the system browser
2. Complete OAuth on the API
3. Return to the app with the `paycycle://auth/callback` deep link
4. Store the access and refresh tokens locally

## Commitment Behavior

- New commitments are recurring monthly items
- Users do not set a manual due date
- Each commitment is treated as due on the 1st of the current month
- Payment progress resets each month

## Testing

Lint:

```bash
npm run lint
```

Tests:

```bash
npm test -- --runInBand
```

## Notes

- Demo mode stores commitments locally with `AsyncStorage`
- iOS deep-link handling is configured for the `paycycle://` scheme
- Android deep-link handling is configured in the app manifest
