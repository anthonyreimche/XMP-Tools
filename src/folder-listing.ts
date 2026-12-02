// The desktop build's folder handles open any name lazily, so short of a
// listing only a failed read tells a missing sidecar, and Safelight 3.2.8 logs
// every such read as an error. One listing serves a whole import, and a write
// batch shares one taken after its changes were made: a listing older than the
// change could miss a sidecar another app made since, and a fresh packet would
// then replace it.

const LISTING_TTL_MS = 1000;

interface Listing {
  at: number;
  seq: number;
  names: Promise<Set<string>>;
}

const listings = new WeakMap<FileSystemDirectoryHandle, Listing>();
let lastSeq = 0;

/** A point in time for `folderLists`: only a listing started after it is used. */
export function listingMark(): number {
  return lastSeq;
}

async function listNames(dir: FileSystemDirectoryHandle): Promise<Set<string>> {
  const names = new Set<string>();
  for await (const name of dir.keys()) names.add(name.toLowerCase());
  return names;
}

function currentListing(dir: FileSystemDirectoryHandle, listedAfter: number | undefined): Listing {
  const now = Date.now();
  const cached = listings.get(dir);
  if (cached && (listedAfter === undefined ? now - cached.at <= LISTING_TTL_MS : cached.seq > listedAfter)) {
    return cached;
  }
  const listing: Listing = { at: now, seq: ++lastSeq, names: listNames(dir) };
  listings.set(dir, listing);
  return listing;
}

/** Whether the folder lists `name`, or null when it can't be listed. With
 *  `listedAfter` (from `listingMark`), the listing is one started after it. */
export async function folderLists(
  dir: FileSystemDirectoryHandle,
  name: string,
  listedAfter?: number,
): Promise<boolean | null> {
  try {
    return (await currentListing(dir, listedAfter).names).has(name.toLowerCase());
  } catch {
    return null;
  }
}

/** Add a file just written to the folder's listing, so a write moments later
 *  reads it rather than replacing it. */
export async function recordInListing(dir: FileSystemDirectoryHandle, name: string): Promise<void> {
  const listing = listings.get(dir);
  if (!listing) return;
  try {
    (await listing.names).add(name.toLowerCase());
  } catch {
    // A listing that failed is never trusted, so it needs nothing added.
  }
}
