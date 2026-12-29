# Unused photo cleanup: runbook

Deleting a journey or an account removes its database rows, but not its files in Supabase Storage.
`scripts/cleanup-unused-photos.mjs` finds files in `journey-media` and `profile-avatars` that no stop,
cover or avatar uses and that are more than 7 days old. The Privacy Policy promises removal within 30 days.

Files are matched by path, not by owner, because a copied journey can keep using the original photo.

## Weekly
Run it yourself in a terminal. It asks for the project's secret key without showing it. Never put the key
in the command, a file or a chat.

1. List only (READ ONLY): `node scripts/cleanup-unused-photos.mjs --project <project-ref>`
2. Read the list. Stop if the number looks too high.
3. Delete (CHANGES LIVE DATA, cannot be undone): the same command with `--delete`, then type the phrase it shows.

It stops without deleting if a read fails, if a saved path looks wrong, or if no file or no used photo is found.

## After deleting an account
The 30 days start on the day of the request, not the day of deletion.

1. Delete the account within 14 days of the request.
2. Run the cleanup once its newest photo is more than 7 days old, and before day 30.
3. List again and check that no file path starts with the deleted account's id. Files still used by another
   person's copy are not listed and stay in place.

## When code changes
If a new feature saves an uploaded photo's path in another table or column, add it to `REFERENCES` in
`scripts/lib/media-cleanup.mjs` before that feature is released. Otherwise the cleanup deletes those photos.

Tests are offline and use synthetic data: `node --test scripts/test-media-cleanup.mjs`.
