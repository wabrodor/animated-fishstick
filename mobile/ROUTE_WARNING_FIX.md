# Expo Router auth route warning fix

## Symptom

`[Layout children]: No route named "(auth)" exists in nested children: ["index", "(auth)/login", "(tabs)"]`

## Cause

The root layout registers `(auth)` as a nested Stack screen, but the `(auth)` directory did not contain its own `_layout.tsx`. Expo Router therefore discovered the leaf route `(auth)/login` rather than a nested `(auth)` layout route.

## Fix

Added `app/(auth)/_layout.tsx` with a headerless Stack. The existing root registration (`<Stack.Screen name="(auth)" />`) is now backed by an actual nested layout. The login route remains at `app/(auth)/login.tsx` and no paths or auth logic need to change.

## Apply

Copy the new `app/(auth)/_layout.tsx` into the same location in the project, then restart Metro with:

```powershell
npx expo start -c
```

The warning should disappear. If it remains, confirm the file is exactly named `_layout.tsx` (not `_layout.tsx.txt`) and is inside `app/(auth)/`.
