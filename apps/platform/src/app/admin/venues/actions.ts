"use server"

import { revalidatePath } from "next/cache";
import { PUBLIC_DATA, expirePublicData } from "@/server/cache/public-data";
import { redirect } from "next/navigation";
import { createVenue as createVenueInDb, updateVenue as updateVenueInDb, deleteVenue as deleteVenueInDb } from "@/server/repos/venue.repo";
import { createAuditLog } from "@/server/audit/log";
import { requireOfficer } from "@/server/auth/guards";

export async function createVenue(formData: FormData) {
  const user = await requireOfficer();

  const name = formData.get("name") as string;
  const addressLine1 = formData.get("addressLine1") as string;
  const addressLine2 = formData.get("addressLine2") as string;
  const city = formData.get("city") as string;
  const state = formData.get("state") as string;
  const postalCode = formData.get("postalCode") as string;
  const country = formData.get("country") as string;
  const room = formData.get("room") as string;
  const googleMapsUrl = (formData.get("googleMapsUrl") as string) || null;
  const appleMapsUrl = (formData.get("appleMapsUrl") as string) || null;

  const venue = await createVenueInDb({
    name,
    addressLine1,
    addressLine2,
    city,
    state,
    postalCode,
    country,
    room,
    googleMapsUrl,
    appleMapsUrl,
  });

  await createAuditLog({
    actorUserId: user.id,
    actionType: "CREATE",
    entityType: "VENUE",
    entityId: venue.id,
    summary: `Created venue: ${venue.name}`,
    after: { name, addressLine1, city, state },
  });

  revalidatePath("/admin/venues");
  redirect("/admin/venues");
}

export async function updateVenue(id: string, formData: FormData) {
  const user = await requireOfficer();

  const name = formData.get("name") as string;
  const addressLine1 = formData.get("addressLine1") as string;
  const addressLine2 = formData.get("addressLine2") as string;
  const city = formData.get("city") as string;
  const state = formData.get("state") as string;
  const postalCode = formData.get("postalCode") as string;
  const country = formData.get("country") as string;
  const room = formData.get("room") as string;
  const googleMapsUrl = (formData.get("googleMapsUrl") as string) || null;
  const appleMapsUrl = (formData.get("appleMapsUrl") as string) || null;

  await updateVenueInDb(id, {
    name,
    addressLine1,
    addressLine2,
    city,
    state,
    postalCode,
    country,
    room,
    googleMapsUrl,
    appleMapsUrl,
  });

  await createAuditLog({
    actorUserId: user.id,
    actionType: "UPDATE",
    entityType: "VENUE",
    entityId: id,
    summary: `Updated venue: ${name}`,
    after: { name, addressLine1, city, state },
  });

  revalidatePath("/admin/venues");
  // The cached schedule shows each event's venue
  expirePublicData(PUBLIC_DATA.events);
  redirect("/admin/venues");
}

export async function deleteVenue(id: string) {
  const user = await requireOfficer();

  await deleteVenueInDb(id);

  await createAuditLog({
    actorUserId: user.id,
    actionType: "DELETE",
    entityType: "VENUE",
    entityId: id,
    summary: `Deleted venue ${id}`,
  });

  revalidatePath("/admin/venues");
  expirePublicData(PUBLIC_DATA.events);
}
