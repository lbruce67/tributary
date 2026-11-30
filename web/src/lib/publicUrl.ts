import { api } from "./api";

let base: string | null = null;

/** Load the studio's public address once (TRIBUTARY_PUBLIC_URL on the server). Safe to call more than once. */
export async function loadPublicUrl(): Promise<void> {
  try {
    const res = await api<{ public_url: string | null }>("/api/config");
    base = res.public_url;
  } catch {
    base = null;
  }
}

/** Where links handed to guests point: the configured public address, else this page's own address. */
export function publicOrigin(): string {
  return base ?? location.origin;
}
