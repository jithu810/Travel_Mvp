const uuid = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const original = new RegExp(`^(journey-media/${uuid}/${uuid}/(?:cover|stops/${uuid})/${uuid})\\.full-v1\\.(?:jpg|png|webp)$`);

/** The stored 512 px copy of an uploaded photo. Older photos may not have one. */
export function thumbnailPath(path: string | null): string | null {
  const match = path && original.exec(path);
  return match ? `${match[1]}.thumb-512-v1.jpg` : null;
}

type CardRow = { cover_image_path: string | null; creator_avatar: string | null };
/** Photo paths a journey card needs: the small cover, the original in case there is no small one, and the avatar. */
export const cardMediaPaths = (rows: CardRow[]) => rows.flatMap(row => [row.cover_image_path,thumbnailPath(row.cover_image_path),row.creator_avatar]);
export function withCardMedia<T extends CardRow>(row: T,media: Map<string,string>): T {
  const cover = row.cover_image_path || '';
  return { ...row,cover_image_path: media.get(thumbnailPath(cover) || '') || media.get(cover) || row.cover_image_path,creator_avatar: media.get(row.creator_avatar || '') || row.creator_avatar };
}
