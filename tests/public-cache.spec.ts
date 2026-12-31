import { expect, test } from '@playwright/test';
import { timeSlot } from '../src/lib/fresh';
import { cardMediaPaths, thumbnailPath, withCardMedia } from '../src/lib/journey/thumbnail';

test('an entry is only found in the time slot that stored it', () => {
  const start = 60_000 * 1000;
  expect(timeSlot(60, start + 59_999)).toBe(timeSlot(60, start));
  expect(timeSlot(60, start + 60_000)).toBe(timeSlot(60, start) + 1);
  // Never found again once it is older than the limit, wherever in the slot it was stored.
  for (const stored of [0, 1, 30_000, 59_999]) expect(timeSlot(60, start + stored + 60_001)).not.toBe(timeSlot(60, start + stored));
});

test('only full-size journey photos have a small copy', () => {
  const id = '0dbc3c3a-78de-400b-a802-cecffc0ab31e', folder = `journey-media/${id}/${id}`;
  expect(thumbnailPath(`${folder}/cover/${id}.full-v1.webp`)).toBe(`${folder}/cover/${id}.thumb-512-v1.jpg`);
  expect(thumbnailPath(`${folder}/stops/${id}/${id}.full-v1.jpg`)).toBe(`${folder}/stops/${id}/${id}.thumb-512-v1.jpg`);
  for (const path of [null, '', '/images/goa.jpg', `${folder}/cover/${id}.jpg`, `profile-avatars/${id}/${id}.full-v1.jpg`, `${folder}/cover/${id}.thumb-512-v1.jpg`]) expect(thumbnailPath(path)).toBeNull();
});

test('a card uses the small cover, then the original, then the stored value', () => {
  const id = '0dbc3c3a-78de-400b-a802-cecffc0ab31e', cover = `journey-media/${id}/${id}/cover/${id}.full-v1.jpg`, avatar = `profile-avatars/${id}/a.jpg`;
  const row = { title: 'Goa', cover_image_path: cover, creator_avatar: avatar }, small = thumbnailPath(cover)!;
  expect(cardMediaPaths([row])).toEqual([cover, small, avatar]);
  expect(withCardMedia(row, new Map([[cover, 'full'], [small, 'small'], [avatar, 'face']]))).toEqual({ title: 'Goa', cover_image_path: 'small', creator_avatar: 'face' });
  expect(withCardMedia(row, new Map([[cover, 'full']]))).toEqual({ title: 'Goa', cover_image_path: 'full', creator_avatar: avatar });
  expect(withCardMedia(row, new Map())).toEqual(row);
  const empty = { cover_image_path: null, creator_avatar: null };
  expect(withCardMedia(empty, new Map([[cover, 'full']]))).toEqual(empty);
});
