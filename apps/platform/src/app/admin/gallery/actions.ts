'use server';

import { prisma } from '@/server/db';
import { revalidatePath } from 'next/cache';
import { PUBLIC_DATA, expirePublicData } from '@/server/cache/public-data';
import { requireOfficer } from '@/server/auth/guards';
import { createAuditLog } from '@/server/audit/log';
import { destroyImage } from '@/server/cloudinary';
import type { ActionResult } from '@/lib/action-result';
import { JACK_GALLERY_PREFIX } from '@/lib/cloudinary';
import { nextGalleryOrder as nextOrder, uniqueAlbumSlug as uniqueSlug } from '@/server/services/gallery.service';

function revalidateGallery() {
  revalidatePath('/admin/gallery');
  revalidatePath('/gallery');
  revalidatePath('/');
  // The home page photos and the schedule's album links are cached
  expirePublicData(PUBLIC_DATA.gallery);
}

export async function createImage(
  publicId: string,
  { albumId = null, width = null, height = null }: { albumId?: string | null; width?: number | null; height?: number | null } = {},
) {
  const user = await requireOfficer();

  const newImage = await prisma.galleryImage.create({
    data: { publicId, albumId, width, height, order: await nextOrder(albumId) },
  });

  await createAuditLog({
    actorUserId: user.id,
    actionType: "CREATE",
    entityType: "GALLERY_IMAGE",
    entityId: newImage.id,
    summary: `Uploaded gallery image ${publicId}`,
    metadata: { albumId },
  });

  revalidateGallery();
  return newImage;
}

export async function updateImageOrder(images: { id: string; order: number }[]) {
  const user = await requireOfficer();

  const transactions = images.map((image) =>
    prisma.galleryImage.update({
      where: { id: image.id },
      data: { order: image.order },
    }),
  );
  await prisma.$transaction(transactions);

  await createAuditLog({
    actorUserId: user.id,
    actionType: "UPDATE",
    entityType: "GALLERY_IMAGE",
    entityId: "BATCH",
    summary: `Reordered ${images.length} gallery images`,
    metadata: { count: images.length },
  });

  revalidateGallery();
}

/**
 * Takes a photo off the gallery. One Jack added (a slide or a room photo, officer-only until then) comes
 * off Cloudinary first, so the link that was in /gallery stops working; when that copy won't delete, the
 * photo stays (on the gallery too) and the officer tries again. Officers' own uploads keep their
 * Cloudinary copy, as before.
 */
export async function deleteImage(id: string): Promise<ActionResult> {
  const user = await requireOfficer();

  const image = await prisma.galleryImage.findUnique({ where: { id }, select: { publicId: true } });
  if (!image) return { ok: true }; // already taken off

  // Cloudinary counts a copy that's gone as deleted, so trying again after a failed row delete is safe
  const jackCopy = image.publicId.startsWith(JACK_GALLERY_PREFIX);
  if (jackCopy && !(await destroyImage(image.publicId))) {
    console.error(`[gallery] Couldn't delete the Cloudinary copy of gallery image ${id}; the image stays`);
    return { ok: false, error: "Couldn't delete its copy on Cloudinary, so it's still on the gallery. Try again." };
  }
  const { count } = await prisma.galleryImage.deleteMany({ where: { id } });
  if (!count) return { ok: true }; // another officer took it off meanwhile

  await createAuditLog({
    actorUserId: user.id,
    actionType: "DELETE",
    entityType: "GALLERY_IMAGE",
    entityId: id,
    summary: `Deleted gallery image ${id}`,
    metadata: { publicId: image.publicId, ...(jackCopy ? { cloudinaryRemoved: true } : {}) },
  });

  revalidateGallery();
  return { ok: true };
}

export async function updateImageCredit(id: string, creditName: string | null, creditUrl: string | null) {
  const user = await requireOfficer();

  await prisma.galleryImage.update({
    where: { id },
    data: { creditName, creditUrl },
  });

  await createAuditLog({
    actorUserId: user.id,
    actionType: "UPDATE",
    entityType: "GALLERY_IMAGE",
    entityId: id,
    summary: `Updated credit for gallery image ${id}`,
    after: { creditName, creditUrl },
  });

  revalidateGallery();
}

/** Moves a photo into an album (or back to unsorted with null), at the end of it. */
export async function moveImageToAlbum(id: string, albumId: string | null) {
  const user = await requireOfficer();

  const image = await prisma.galleryImage.update({
    where: { id },
    data: { albumId, order: await nextOrder(albumId) },
  });

  await createAuditLog({
    actorUserId: user.id,
    actionType: "UPDATE",
    entityType: "GALLERY_IMAGE",
    entityId: id,
    summary: albumId ? `Moved gallery image to album ${albumId}` : `Moved gallery image out of its album`,
    after: { albumId },
  });

  revalidateGallery();
  return image;
}

// --- Albums ---

export type AlbumInput = {
  title: string;
  date: string | null; // yyyy-mm-dd
  description: string | null;
  eventId: string | null;
};

function parseAlbumInput(input: AlbumInput) {
  const title = input.title.trim();
  if (!title) throw new Error("Album title is required");
  // Noon UTC so the month shown in Austin matches the date picked
  const date = input.date ? new Date(`${input.date}T12:00:00Z`) : null;
  if (date && Number.isNaN(date.getTime())) throw new Error("Invalid album date");
  return {
    title,
    date,
    description: input.description?.trim() || null,
    eventId: input.eventId || null,
  };
}

export async function createAlbum(input: AlbumInput) {
  const user = await requireOfficer();
  const data = parseAlbumInput(input);

  const album = await prisma.galleryAlbum.create({
    data: { ...data, slug: await uniqueSlug(data.title) },
  });

  await createAuditLog({
    actorUserId: user.id,
    actionType: "CREATE",
    entityType: "GALLERY_ALBUM",
    entityId: album.id,
    summary: `Created gallery album "${album.title}"`,
    after: album,
  });

  revalidateGallery();
  return album;
}

export async function updateAlbum(id: string, input: AlbumInput) {
  const user = await requireOfficer();
  const data = parseAlbumInput(input);

  const before = await prisma.galleryAlbum.findUniqueOrThrow({ where: { id } });
  const album = await prisma.galleryAlbum.update({
    where: { id },
    // Keep the slug (and shared links) unless the title changed
    data: { ...data, slug: data.title === before.title ? before.slug : await uniqueSlug(data.title, id) },
  });

  await createAuditLog({
    actorUserId: user.id,
    actionType: "UPDATE",
    entityType: "GALLERY_ALBUM",
    entityId: id,
    summary: `Updated gallery album "${album.title}"`,
    before,
    after: album,
  });

  revalidateGallery();
  return album;
}

/** Deletes the album; its photos stay and become unsorted. */
export async function deleteAlbum(id: string) {
  const user = await requireOfficer();

  // Its photos become unsorted; move them after the ones already there, keeping their order.
  const offset = (await nextOrder(null)) - 1;
  await prisma.$executeRaw`UPDATE "GalleryImage" SET "order" = "order" + ${offset} WHERE "albumId" = ${id}`;
  const album = await prisma.galleryAlbum.delete({ where: { id } });

  await createAuditLog({
    actorUserId: user.id,
    actionType: "DELETE",
    entityType: "GALLERY_ALBUM",
    entityId: id,
    summary: `Deleted gallery album "${album.title}" (photos kept as unsorted)`,
    before: album,
  });

  revalidateGallery();
}

/** Sets the same photo credit on every photo in an album. */
export async function setAlbumCredit(albumId: string, creditName: string | null, creditUrl: string | null) {
  const user = await requireOfficer();

  const { count } = await prisma.galleryImage.updateMany({
    where: { albumId },
    data: { creditName: creditName?.trim() || null, creditUrl: creditUrl?.trim() || null },
  });

  await createAuditLog({
    actorUserId: user.id,
    actionType: "UPDATE",
    entityType: "GALLERY_ALBUM",
    entityId: albumId,
    summary: `Set photo credit on ${count} photos in album ${albumId}`,
    after: { creditName, creditUrl },
  });

  revalidateGallery();
  return count;
}
