// Android's photo picker reports a picked photo's MediaStore id as its file
// name ("39.jpg", "1000000039.jpg"), and some pickers report a bare UUID. That
// name is what the buyer sees in the file list and what the admin sees on the
// KYC submission or payment proof. Such names are replaced with a readable,
// dated one: "photo-2026-12-14-193205.jpg". Real names ("Passport.pdf",
// "IMG_20261213_101010.jpg") are kept as they are.

const MEANINGLESS = /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\.[a-z0-9]{1,5})?$/i;

function extensionFor(name: string, mimeType: string | null | undefined): string {
  const fromName = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1]?.toLowerCase();
  if (fromName) return fromName === "jpeg" ? "jpg" : fromName;
  const m = (mimeType ?? "").toLowerCase();
  if (m === "application/pdf") return "pdf";
  if (m === "image/png") return "png";
  if (m === "image/heic" || m === "image/heif") return "heic";
  return "jpg";
}

export function readablePickedName(
  name: string | null | undefined,
  mimeType: string | null | undefined,
  prefix: "photo" | "document" = "photo",
): string {
  const n = (name ?? "").trim();
  if (n && !MEANINGLESS.test(n)) return n;
  const d = new Date();
  const p = (x: number) => String(x).padStart(2, "0");
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `${prefix}-${stamp}.${extensionFor(n, mimeType)}`;
}
